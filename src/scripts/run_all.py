#!/usr/bin/env python3
"""
run_all.py - run every forensic analysis over one image or a set of images.

Each analysis is a standalone script that can be run on its own. This runner
simply invokes all of them for each image, collects the verdicts they write, and
presents them together: a matrix on the console, a machine-readable report.json,
a readable summary.md, and a contact sheet of the principal proof images.

Verdicts are not averaged into a single score. The techniques measure different
things, and combining them would hide exactly the information that matters -
which technique saw what, and which ones saw nothing. A row of the matrix is
more informative than a single number, and disagreement between techniques is a
result in its own right.

Usage
    python run_all.py IMAGE [IMAGE ...]
    python run_all.py --dir . --pattern "img*"
    python run_all.py --dir ./evidence --reference ./refset/
    python run_all.py IMG6.jpg --compare IMG5.JPG --tz-offset 5.5

Options
    --out DIR          output root (default forensics_outputs/runs)
    --reference ...    reference set for PRNU; without it PRNU reports why it
                       cannot run rather than being silently skipped
    --compare IMG      comparison image for keypoint matching
    --tz-offset HOURS  UTC offset to assume when a file has no offset tag
    --no-proof         skip the contact sheet
    --strict           exit non-zero if any technique reports a positive finding
"""

import argparse
import json
import subprocess
import sys
import time
from datetime import datetime
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent

# (key, script filename, human name, the proof image that best shows the result)
ANALYSES = [
    ("metadata",   "01_metadata_analysis.py",   "Metadata",        None),
    ("ela",        "02_error_level_analysis.py", "Error level",     "ela_anomaly_regions.png"),
    ("statistical", "03_statistical_analysis.py", "Statistical",    "fft_spectrum.png"),
    ("keypoint",   "04_keypoint_matching.py",   "Keypoint match",  "copymove_matches.png"),
    ("prnu",       "05_prnu_detection.py",      "PRNU",            "prnu_region_marked.png"),
    ("shadow",     "06_shadow_analysis.py",     "Shadow",          "shadow_rose_plot.png"),
]

# Verdict severity, worst first. Used for the run summary and --strict.
SEVERITY = {
    "SHADOWS_CONFLICT": 0, "SPLICED": 0, "DIFFERENT_SOURCE": 0, "COPY_MOVE_DETECTED": 0,
    "TAMPERED": 0,
    "STATISTICAL_ANOMALY": 1, "LOCALIZED_ANOMALY": 1, "MATCHED_TO_REFERENCE": 1,
    "LIKELY_TAMPERED": 1,
    "INCONCLUSIVE": 2, "INSUFFICIENT_REFERENCE": 2, "NO_SHADOW_EVIDENCE": 2,
    "CONSISTENT": 3, "SAME_SOURCE": 3, "NORMAL_STATISTICS": 3, "NO_TAMPER_SIGNAL": 3,
    "DIFFUSE_RECOMPRESSION": 3, "NOT_APPLICABLE": 4,
}

POSITIVE = {"SHADOWS_CONFLICT", "SPLICED", "COPY_MOVE_DETECTED", "TAMPERED",
            "STATISTICAL_ANOMALY", "LOCALIZED_ANOMALY"}

IMAGE_EXT = {".jpg", ".jpeg", ".png", ".tif", ".tiff", ".bmp", ".webp"}


def run_script(key, script, image, out_root, extra_args):
    """Invoke one analysis script and return (verdict_dict, stdout, seconds)."""
    path = HERE / script
    if not path.is_file():
        return None, f"script not found: {path}", 0.0
    cmd = [sys.executable, str(path), str(image), "--out", str(out_root), "--json"]
    cmd += [str(a) for a in extra_args]
    t0 = time.time()
    try:
        p = subprocess.run(cmd, capture_output=True, text=True, timeout=1800)
    except subprocess.TimeoutExpired:
        return None, "timed out after 30 minutes", time.time() - t0
    dt = time.time() - t0

    # each script writes <out>/<stem>/<key>/verdict.json
    vj = Path(out_root) / Path(image).stem / key / "verdict.json"
    if vj.is_file():
        try:
            return json.loads(vj.read_text()), p.stdout, dt
        except json.JSONDecodeError:
            pass
    return None, (p.stdout or p.stderr).strip()[-400:], dt


def gather_images(args):
    if args.image:
        return [Path(p) for p in args.image]
    d = Path(args.dir)
    if not d.is_dir():
        sys.exit(f"--dir is not a directory: {d}")
    out = [p for p in sorted(d.iterdir())
           if p.is_file() and p.suffix.lower() in IMAGE_EXT
           and p.match(args.pattern)]
    # skip files this runner or the analyses produced
    skip = {"verdict.json"}
    out = [p for p in out if p.name not in skip and p.parent == d]
    if not out:
        sys.exit(f"no images matched {args.pattern!r} in {d}")
    return out


def contact_sheet(images, out_root, dest, cell=300, cols=6):
    """Grid of the principal proof image from each analysis that produced one."""
    tiles = []
    for img in images:
        stem = img.stem
        row = []
        for key, _s, _n, proof in ANALYSES:
            if not proof:
                continue
            cand = []
            if key == "shadow":
                cand = list((Path(out_root) / stem).rglob("shadow_convergence.png"))
            if not cand:
                cand = list((Path(out_root) / stem).rglob(proof))
            if cand:
                row.append((f"{stem} / {key}", cand[0]))
        if row:
            tiles.append((stem, row))

    if not tiles:
        return None
    import cv2
    import numpy as np

    rows = []
    for stem, row in tiles:
        cells = []
        for label, p in row:
            im = cv2.imread(str(p))
            if im is None:
                continue
            h, w = im.shape[:2]
            sc = cell / max(h, w)
            im = cv2.resize(im, (max(1, int(w * sc)), max(1, int(h * sc))))
            canvas = np.full((cell, cell, 3), 30, np.uint8)
            oy, ox = (cell - im.shape[0]) // 2, (cell - im.shape[1]) // 2
            canvas[oy:oy + im.shape[0], ox:ox + im.shape[1]] = im
            cv2.putText(canvas, label.split(" / ")[1], (4, 14),
                        cv2.FONT_HERSHEY_SIMPLEX, 0.4, (0, 255, 255), 1)
            cells.append(canvas)
        if not cells:
            continue
        while len(cells) < cols:
            cells.append(np.full((cell, cell, 3), 30, np.uint8))
        band = np.hstack(cells[:cols])
        lab = np.full((22, band.shape[1], 3), 15, np.uint8)
        cv2.putText(lab, stem, (4, 16), cv2.FONT_HERSHEY_SIMPLEX, 0.45,
                    (255, 255, 255), 1)
        rows.append(np.vstack([lab, band]))
    if not rows:
        return None
    wmax = max(r.shape[1] for r in rows)
    rows = [np.hstack([r, np.full((r.shape[0], wmax - r.shape[1], 3), 15, np.uint8)])
            for r in rows]
    sheet = np.vstack(rows)
    cv2.imwrite(str(dest), sheet)
    return dest


def main():
    ap = argparse.ArgumentParser(description="Run all image-forensics analyses")
    ap.add_argument("image", nargs="*", help="image files")
    ap.add_argument("--dir", help="directory of images to scan")
    ap.add_argument("--pattern", default="*", help="glob for --dir (default *)")
    ap.add_argument("--out", default=str(ROOT / "forensics_outputs" / "runs"))
    ap.add_argument("--reference", nargs="+", default=None,
                    help="reference set for the PRNU analysis")
    ap.add_argument("--compare", help="comparison image for keypoint matching")
    ap.add_argument("--tz-offset", type=float, default=None,
                    help="UTC offset in hours to assume for shadow analysis")
    ap.add_argument("--pairs", default=None,
                    help="calibrated shadow vertex pairs JSON file for shadow analysis")
    ap.add_argument("--no-proof", action="store_true")
    ap.add_argument("--strict", action="store_true")
    a = ap.parse_args()

    if not a.image and not a.dir:
        ap.print_help()
        sys.exit(2)

    images = gather_images(a)
    out_root = Path(a.out)
    out_root.mkdir(parents=True, exist_ok=True)
    print(f"Running {len(ANALYSES)} analyses over {len(images)} image(s)")
    print(f"Output: {out_root}")
    if a.compare:
        print(f"Keypoint comparison image: {a.compare}")
    if a.pairs:
        print(f"Shadow vertex pairs: {a.pairs}")
    if a.reference:
        print(f"PRNU reference set: {' '.join(a.reference)}")
    else:
        print("PRNU reference set: none supplied - PRNU will report that it cannot run")
    print()

    report = {"started": datetime.now().isoformat(timespec="seconds"),
              "images": [], "options": {"reference": a.reference,
                                        "compare": a.compare,
                                        "pairs": a.pairs,
                                        "tz_offset": a.tz_offset}}
    t_start = time.time()

    for img in images:
        if not img.is_file():
            print(f"!! not a file, skipping: {img}")
            continue
        print(f"--- {img.name} " + "-" * max(0, 60 - len(img.name)))
        entry = {"image": str(img), "name": img.name, "analyses": {}}

        for key, script, label, _proof in ANALYSES:
            extra = []
            if key == "prnu" and a.reference:
                extra += ["--reference"] + list(a.reference)
            if key == "keypoint" and a.compare:
                extra += ["--compare", str(a.compare)]
            if key == "shadow":
                if a.tz_offset is not None:
                    extra += ["--tz-offset", str(a.tz_offset)]
                if a.pairs:
                    extra += ["--pairs", str(a.pairs)]

            verdict, msg, dt = run_script(key, script, img, out_root, extra)
            if verdict is None:
                entry["analyses"][key] = {"label": label, "verdict": "ERROR",
                                          "confidence": "none",
                                          "note": msg, "seconds": round(dt, 1)}
                print(f"  {label:16s} ERROR        ({dt:5.1f}s) {msg[:70]}")
            else:
                entry["analyses"][key] = {
                    "label": label,
                    "verdict": verdict.get("verdict", "?"),
                    "confidence": verdict.get("confidence", "?"),
                    "findings": verdict.get("findings", []),
                    "evidence": verdict.get("evidence", []),
                    "limitations": verdict.get("limitations", []),
                    "seconds": round(dt, 1),
                }
                v = verdict.get("verdict", "?")
                c = verdict.get("confidence", "?")
                flag = " *" if v in POSITIVE else "  "
                print(f"  {label:16s} {v:22s} {c:7s}{flag} ({dt:5.1f}s)")
        report["images"].append(entry)
        print()

    # ---- console matrix -------------------------------------------------- #
    keys = [k for k, _s, _n, _p in ANALYSES]
    w = max(len(i["name"]) for i in report["images"]) + 2
    col = 24
    print("=" * (w + col * len(keys)))
    print("SUMMARY".ljust(w) + "".join(
        dict((k, n) for k, _s, n, _p in ANALYSES)[k][:col - 1].ljust(col)
        for k in keys))
    print("=" * (w + col * len(keys)))
    for entry in report["images"]:
        row = entry["name"].ljust(w)
        for k in keys:
            v = entry["analyses"].get(k, {}).get("verdict", "-")
            cell = ("*" + v) if v in POSITIVE else v
            row += cell[:col - 1].ljust(col)
        print(row)
    print("=" * (w + col * len(keys)))
    print("  * = a positive finding from that technique")

    # ---- roll-up --------------------------------------------------------- #
    positives = []
    for entry in report["images"]:
        hit = [f"{v['label']}={v['verdict']}"
               for v in entry["analyses"].values() if v["verdict"] in POSITIVE]
        if hit:
            positives.append((entry["name"], hit))
    print()
    if positives:
        print("Images with at least one positive finding:")
        for name, hit in positives:
            print(f"  {name:24s} {', '.join(hit)}")
    else:
        print("No technique reported a positive finding on any image.")
        print("That is not a clean bill of health: see each technique's limitations.")

    sheet = None
    if not a.no_proof:
        try:
            sheet = contact_sheet([Path(e["image"]) for e in report["images"]],
                                  out_root, out_root / "proof_contact_sheet.png")
        except Exception as e:                       # contact sheet is cosmetic
            print(f"  (contact sheet skipped: {e})")

    report["finished"] = datetime.now().isoformat(timespec="seconds")
    report["elapsed_seconds"] = round(time.time() - t_start, 1)
    report["positive_findings"] = {n: h for n, h in positives}
    report["contact_sheet"] = str(sheet) if sheet else None
    (out_root / "report.json").write_text(json.dumps(report, indent=2, default=str),
                                          encoding="utf-8")

    md = [f"# Image forensics run summary", "",
          f"- started: {report['started']}",
          f"- finished: {report['finished']} ({report['elapsed_seconds']}s)",
          f"- images: {len(report['images'])}",
          f"- techniques: {len(ANALYSES)}", "",
          "`*` marks a positive finding from that technique.", "",
          "| image | " + " | ".join(dict((k, n) for k, _s, n, _p in ANALYSES)[k]
                                    for k in keys) + " |",
          "|" + "---|" * (len(keys) + 1)]
    for entry in report["images"]:
        cells = []
        for k in keys:
            v = entry["analyses"].get(k, {}).get("verdict", "-")
            cells.append(("**" + v + "**") if v in POSITIVE else v)
        md.append("| " + entry["name"] + " | " + " | ".join(cells) + " |")
    md += ["", "## Per-technique findings", ""]
    for entry in report["images"]:
        md.append(f"### {entry['name']}")
        md.append("")
        for k in keys:
            v = entry["analyses"].get(k)
            if not v:
                continue
            md.append(f"**{v['label']}** - `{v['verdict']}` (confidence "
                      f"{v['confidence']}, {v['seconds']}s)")
            if v.get("note"):
                md.append(f"- {v['note']}")
            for f in v.get("findings", []):
                md.append(f"- {f}")
            md.append("")
    if sheet:
        md.append(f"Proof contact sheet: `{sheet}`")
    (out_root / "summary.md").write_text("\n".join(md), encoding="utf-8")

    print()
    print(f"report  : {out_root / 'report.json'}")
    print(f"summary : {out_root / 'summary.md'}")
    if sheet:
        print(f"contact : {sheet}")
    if a.strict and positives:
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
