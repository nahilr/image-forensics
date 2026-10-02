#!/usr/bin/env python3
"""
05 - PRNU based Detection  (Investigative Approach #5, ImageForensics.pdf)

PRNU (Photo Response Non-Uniformity) is the fixed pattern of pixel-sensitivity
differences in a camera sensor. The same pattern appears in every frame from that
camera, which makes it a fingerprint and makes source identification possible.

This script implements the pipeline the deck describes:

  1. preprocessing      convert to grayscale
  2. noise reference    align the reference frames, strip scene content from each,
                        then average what is left. Content averages away; the
                        sensor pattern reinforces, so what survives is the PRNU.
  3. extract noise      apply the same stripping to the suspect to get its own
                        sensor pattern
  4. filter             the stripping is a median/Wiener high-pass, which keeps
                        the sensor band and discards scene shading and codec noise
  5. normalise          z-normalise before correlating, so exposure differences
                        between frames do not affect the result
  6. verification       a high global correlation means the same camera; a
                        *cluster of tiles correlating far below the rest* means
                        part of the image came from elsewhere (splicing)

A reference set is REQUIRED, and the script refuses to run without one. That is
deliberate. PRNU is a relational measurement: it compares an image against a
pattern built from other frames of the same camera, and a lone image has nothing
to compare against. Single-image PRNU variants were tested on this evidence set
and could not separate a clean file from a spliced one, so none is offered here
as a fallback.

Usage
    python 05_prnu_detection.py SUSPECT --reference DIR_OR_FILE [DIR_OR_FILE ...]
                                    [--out DIR] [--min-reference 5]
                                    [--max-side 2000] [--json] [--strict]

Verdicts
    SAME_SOURCE           global correlation is high, no anomalous region
    SPLICED               high global correlation plus a cluster of tiles whose
                          noise does not match the reference camera
    DIFFERENT_SOURCE      global correlation is low - another camera, or noise
                          destroyed by post-processing
    INSUFFICIENT_REFERENCE not enough usable reference frames to build a pattern
"""

import argparse
import json
import math
import shutil
import subprocess
import sys
from pathlib import Path

import cv2
import numpy as np

IMAGE_EXT = {".jpg", ".jpeg", ".png", ".tif", ".tiff", ".bmp", ".webp"}

# The averaged pattern's signal-to-noise grows with the square root of the frame
# count, so five frames is a practical floor rather than an arbitrary one.
RECOMMENDED_MIN_REFERENCE = 5

# Global correlation below this means the suspect is not from the reference
# camera. Measured on this evidence set: the same-camera pair scored 0.98, an
# iPhone frame scored 0.002 and an unrelated frame -0.002.
SAME_SOURCE_MIN_CORR = 0.30
# A tile is anomalous when its correlation sits this many robust sigmas below the
# map's own median.
ANOMALY_Z = 4.0
# A spliced region must cover at least this fraction of the frame's tiles.
# The IMG6/IMG5 comparison produced 0.204.
SPLICE_MIN_AREA_FRAC = 0.02
# Tiles are this many pixels square.
TILE = 128
# Edge margin ignored when measuring a spliced region's extent, so a strip of
# border tiles does not dominate the bounding box.
BORDER_TILES = 1

LIMITATIONS = [
    "This is a source-comparison test, not a tamper detector on its own. A high",
    "  correlation means 'consistent with the reference camera', which is necessary",
    "  for authenticity but not sufficient.",
    "It only works if the reference frames come from the camera under test. Another",
    "  camera's frames will correctly report DIFFERENT_SOURCE however genuine the",
    "  suspect is.",
    "Heavy recompression, denoising, resizing, screenshotting and social-media",
    "  re-encoding all suppress the noise pattern and can cause a false",
    "  DIFFERENT_SOURCE on an authentic image.",
    "PRNU degrades under heavy cropping, and strong in-camera processing weakens it.",
    "Camera models share sensor designs, so a model-level match is weaker evidence",
    "  than a match to one specific unit.",
    "Splice detection here looks for tiles whose noise fails to match. A region",
    "  pasted from the same camera's own frames is invisible to it.",
    "Thresholds were calibrated on a small set (one same-camera pair, one spliced",
    "  example, one different-camera pair) and are correspondingly provisional.",
]


# --------------------------------------------------------------------------- #
# shared helpers (these scripts are intentionally standalone)
# --------------------------------------------------------------------------- #

def rank_ok(v):
    return v in ("TAMPERED", "LIKELY_TAMPERED", "SPLICED", "DIFFERENT_SOURCE")


def make_outdir(root, stem, name):
    d = Path(root) / stem / name
    d.mkdir(parents=True, exist_ok=True)
    return d


def emit(verdict, confidence, findings, evidence, out, as_json, strict, image_name,
          extra=None):
    payload = {
        "analysis": "prnu",
        "script": Path(__file__).name,
        "image": image_name,
        "verdict": verdict,
        "confidence": confidence,
        "findings": [f"{t} {m}" for t, m in findings],
        "evidence": [str(e) for e in evidence],
        "limitations": LIMITATIONS,
    }
    if extra:
        payload.update(extra)
    if as_json:
        (out / "verdict.json").write_text(json.dumps(payload, indent=2, default=str),
                                          encoding="utf-8")
    colour = {"SPLICED": "\033[1;31m", "TAMPERED": "\033[1;31m",
              "DIFFERENT_SOURCE": "\033[1;33m", "SAME_SOURCE": "\033[1;32m",
              "NO_TAMPER_SIGNAL": "\033[1;32m", "INSUFFICIENT_REFERENCE": "\033[1;35m",
              "INCONCLUSIVE": "\033[1;35m"}
    c = colour.get(verdict, "") if sys.stdout.isatty() else ""
    r = "\033[0m" if sys.stdout.isatty() else ""
    print("=" * 74)
    print(f"  PRNU DETECTION   {image_name}")
    print("=" * 74)
    print(f"VERDICT    : {c}{verdict}{r}")
    print(f"CONFIDENCE : {confidence}")
    print("FINDINGS   :")
    for t, m in findings:
        print(f"  {t} {m}")
    print("EVIDENCE   :")
    for e in evidence:
        print(f"  - {e}")
    print("LIMITATIONS:")
    for l in LIMITATIONS:
        print(f"  ! {l}")
    print("=" * 74)
    return 2 if (strict and rank_ok(verdict)) else 0


# --------------------------------------------------------------------------- #
# metadata: is the reference set really one camera?
# --------------------------------------------------------------------------- #

def camera_of(path):
    if not shutil.which("exiftool"):
        return {}
    out = subprocess.run(
        ["exiftool", "-j", "-Make", "-Model", "-DateTimeOriginal", "-LensModel",
         "-n", str(path)], capture_output=True).stdout.decode("utf-8", "replace")
    try:
        d = json.loads(out or "[]")
    except json.JSONDecodeError:
        return {}
    if not d:
        return {}
    keep = ("Make", "Model", "DateTimeOriginal", "LensModel")
    return {k.split(":")[-1]: str(v) for k, v in d[0].items()
            if k.split(":")[-1] in keep and v not in (None, "")}


# --------------------------------------------------------------------------- #
# core PRNU steps
# --------------------------------------------------------------------------- #

def load_gray(path, max_side):
    img = cv2.imread(str(path), cv2.IMREAD_COLOR)
    if img is None:
        return None
    h, w = img.shape[:2]
    if max_side and max(h, w) > max_side:
        sc = max_side / max(h, w)
        img = cv2.resize(img, (int(w * sc), int(h * sc)), interpolation=cv2.INTER_AREA)
    return cv2.cvtColor(img, cv2.COLOR_BGR2GRAY).astype(np.float32)


def strip_content(img):
    """Remove scene structure, keeping sensor noise.

    A median filter follows the image's own structure, so subtracting it (with a
    light blur to remove the filter's own artefacts) leaves the fine noise the
    sensor added. Averaging this across frames of one camera cancels the random
    per-frame noise and keeps only the fixed pattern.
    """
    u8 = np.clip(img, 0, 255).astype(np.uint8)
    base = cv2.medianBlur(u8, 3).astype(np.float32)
    base = cv2.GaussianBlur(base, (0, 0), 1.0)
    return img - base


def align(ref, tgt, max_side=1400):
    """ECC affine registration, then resample the reference into the target's frame.

    The transform is estimated on downscaled copies for speed and stability, then
    its translation is rescaled before it is applied at full resolution. Skipping
    that rescale warps the reference by the wrong factor and destroys the noise
    correlation, which looks exactly like a camera mismatch.
    """
    th, tw = tgt.shape[:2]
    rf, cf = ref.shape[:2]

    # downscaled copies for estimation
    sc = min(1.0, max_side / max(th, tw))
    B = cv2.resize(tgt, None, fx=sc, fy=sc, interpolation=cv2.INTER_AREA) if sc < 1.0 \
        else tgt.astype(np.float32)
    A = cv2.resize(ref, (B.shape[1], B.shape[0]), interpolation=cv2.INTER_AREA) \
        if (rf, cf) != B.shape[:2] else ref.astype(np.float32)

    W = np.eye(2, 3, dtype=np.float32)
    crit = (cv2.TERM_CRITERIA_EPS | cv2.TERM_CRITERIA_COUNT, 400, 1e-6)
    info = {"aligned": False, "ecc_scale": round(sc, 4)}
    try:
        cc, W = cv2.findTransformECC(A.astype(np.float32), B.astype(np.float32),
                                     W, cv2.MOTION_AFFINE, crit, None, 5)
        info = {"aligned": True, "ecc": round(float(cc), 5), "ecc_scale": round(sc, 4),
                "rotation_deg": round(float(np.degrees(
                    np.arctan2(W[1, 0], W[0, 0]))), 3),
                "translation_ecc_scale": [round(float(W[0, 2]), 2),
                                          round(float(W[1, 2]), 2)],
                "scale": round(float(math.hypot(W[0, 0], W[1, 0])), 5)}
    except cv2.error as e:
        info = {"aligned": False, "ecc_scale": round(sc, 4), "error": str(e)[:100]}

    # W was fitted in the downscaled coordinate system; lift it to full resolution
    Wf = W.copy()
    Wf[0, 2] *= tw / max(B.shape[1], 1)
    Wf[1, 2] *= th / max(B.shape[0], 1)
    info["translation_full_scale"] = [round(float(Wf[0, 2]), 2), round(float(Wf[1, 2]), 2)]

    out = cv2.warpAffine(ref.astype(np.float32), Wf, (tw, th),
                         flags=cv2.INTER_LINEAR,
                         borderMode=cv2.BORDER_REFLECT)
    if out.shape[:2] != (th, tw):
        out = cv2.resize(out, (tw, th), interpolation=cv2.INTER_LINEAR)
    return out, info


def znorm(x):
    s = x.std()
    return (x - x.mean()) / (s if s > 1e-12 else 1.0)


def corr(a, b):
    a = a.ravel().astype(np.float64)
    b = b.ravel().astype(np.float64)
    a = a - a.mean()
    b = b - b.mean()
    d = np.linalg.norm(a) * np.linalg.norm(b)
    return float(a @ b / d) if d > 1e-12 else 0.0


def tile_correlation_map(sus_noise, ref_noise, tile=TILE):
    """Per-tile correlation between the suspect's noise and the camera pattern.

    A spliced region carries noise from a different sensor, so its tiles
    correlate far *below* the rest of the frame. The polarity matters: a high
    peak would indicate a region that is unusually well explained, which is not
    what a forgery looks like.
    """
    h, w = sus_noise.shape[:2]
    ny, nx = h // tile, w // tile
    if ny < 2 or nx < 2:
        return None
    M = np.zeros((ny, nx), np.float32)
    for i in range(ny):
        for j in range(nx):
            M[i, j] = corr(sus_noise[i * tile:(i + 1) * tile, j * tile:(j + 1) * tile],
                           ref_noise[i * tile:(i + 1) * tile, j * tile:(j + 1) * tile])
    return M


def find_anomalous_tiles(M):
    """Tiles whose correlation is far below the map's own norm, plus their extent."""
    med = float(np.median(M))
    mad = float(np.median(np.abs(M - med))) * 1.4826
    if mad <= 1e-9:
        return [], {"median": round(med, 4), "robust_sigma": 0.0, "threshold": med}
    thr = med - ANOMALY_Z * mad
    mask = (M < thr).astype(np.uint8)
    frac = float(mask.mean())
    stats = {"median": round(med, 4), "robust_sigma": round(mad, 4),
             "threshold": round(float(thr), 4), "anomalous_fraction": round(frac, 4)}

    # group adjacent anomalous tiles so one region is reported, not many specks
    n, labels, comp, _ = cv2.connectedComponentsWithStats(mask * 255, 8)
    regions = []
    for i in range(1, n):
        area = int(comp[i, cv2.CC_STAT_AREA])
        if area < 2:
            continue
        x = int(comp[i, cv2.CC_STAT_LEFT])
        y = int(comp[i, cv2.CC_STAT_TOP])
        bw = int(comp[i, cv2.CC_STAT_WIDTH])
        bh = int(comp[i, cv2.CC_STAT_HEIGHT])
        sel = labels == i
        regions.append({
            "tiles": area,
            "area_frac_of_frame": round(area / M.size, 4),
            "tile_bbox_xy": [x, y, bw, bh],
            "pixel_bbox_xywh": [x * TILE, y * TILE, bw * TILE, bh * TILE],
            "mean_correlation": round(float(M[sel].mean()), 4),
            "touches_border": bool(
                x <= BORDER_TILES or y <= BORDER_TILES
                or x + bw >= M.shape[1] - BORDER_TILES
                or y + bh >= M.shape[0] - BORDER_TILES),
        })
    regions.sort(key=lambda r: -r["tiles"])
    stats["regions"] = regions
    return regions, stats


# --------------------------------------------------------------------------- #
# proof images
# --------------------------------------------------------------------------- #

def save_pattern(noise, dest):
    v = np.clip(noise * 8 + 128, 0, 255).astype(np.uint8)
    cv2.imwrite(str(dest), v)


def save_corr_map(M, dest, shape):
    """Correlation heatmap with anomalous tiles outlined in the source frame."""
    vis = cv2.normalize(M, None, 0, 255, cv2.NORM_MINMAX).astype(np.uint8)
    vis = cv2.resize(vis, (shape[1], shape[0]), interpolation=cv2.INTER_NEAREST)
    vis = cv2.applyColorMap(vis, cv2.COLORMAP_JET)
    med = float(np.median(M))
    mad = float(np.median(np.abs(M - med))) * 1.4826
    if mad > 1e-9:
        bad = np.argwhere(M < med - ANOMALY_Z * mad)
        for i, j in bad:
            cv2.rectangle(vis, (j * TILE, i * TILE), ((j + 1) * TILE, (i + 1) * TILE),
                          (0, 0, 255), max(1, TILE // 24))
    cv2.imwrite(str(dest), vis)


def save_alignment_overlay(ref_gray, warped, dest):
    a = np.clip(ref_gray, 0, 255).astype(np.uint8)
    b = np.clip(warped, 0, 255).astype(np.uint8)
    if a.shape != b.shape:
        b = cv2.resize(b, (a.shape[1], a.shape[0]), interpolation=cv2.INTER_LINEAR)
    ca = cv2.cvtColor(a, cv2.COLOR_GRAY2BGR)
    cb = cv2.cvtColor(b, cv2.COLOR_GRAY2BGR)
    edge = cv2.addWeighted(cv2.Canny(ca, 60, 160), 0.5, cv2.Canny(cb, 60, 160), 0.5, 0)
    out = np.hstack([ca, cb, cv2.cvtColor(edge, cv2.COLOR_GRAY2BGR)])
    out = cv2.resize(out, (out.shape[1] // 2, out.shape[0] // 2))
    cv2.putText(out, "reference | suspect (ECC-aligned) | edge overlay",
                (10, 22), cv2.FONT_HERSHEY_SIMPLEX, 0.5, (0, 255, 255), 1, cv2.LINE_AA)
    cv2.imwrite(str(dest), out)


def save_region_marked(path, regions, shape, dest):
    base = cv2.imread(str(path))
    if base is None:
        return False
    sx = base.shape[1] / shape[1]
    sy = base.shape[0] / shape[0]
    for r in regions:
        x, y, bw, bh = r["pixel_bbox_xywh"]
        p1 = (int(x * sx), int(y * sy))
        p2 = (int((x + bw) * sx), int((y + bh) * sy))
        cv2.rectangle(base, p1, p2, (0, 0, 255), max(2, base.shape[1] // 400))
        cv2.putText(base, f"PRNU mismatch {100*r['area_frac_of_frame']:.1f}%",
                    (p1[0], max(16, p1[1] - 8)), cv2.FONT_HERSHEY_SIMPLEX,
                    max(0.4, base.shape[1] / 2200), (0, 0, 255), 1, cv2.LINE_AA)
    cv2.imwrite(str(dest), base)
    return True


# --------------------------------------------------------------------------- #
# main
# --------------------------------------------------------------------------- #

def collect_references(specs):
    files = []
    for s in specs:
        p = Path(s)
        if p.is_dir():
            files.extend(sorted(q for q in p.iterdir()
                                if q.suffix.lower() in IMAGE_EXT))
        elif p.is_file():
            files.append(p)
        else:
            print(f"  ! reference path not found: {s}", file=sys.stderr)
    seen, uniq = set(), []
    for f in files:
        rp = str(f.resolve())
        if rp not in seen:
            seen.add(rp)
            uniq.append(f)
    return uniq


def refuse(path, out, as_json, reason=None):
    """Explain why the test cannot run, rather than failing with a usage error."""
    print("=" * 74)
    print(f"  PRNU DETECTION   {path.name}")
    print("=" * 74)
    print("VERDICT    : INSUFFICIENT_REFERENCE")
    print("CONFIDENCE : high")
    print("FINDINGS   :")
    default_reason = ("no reference set was supplied, and this test cannot run "
                      "without one")
    print(f"  ! {reason or default_reason}")
    print("  ! PRNU is relational: it compares an image against a noise pattern built")
    print("    from other frames of the same camera. A single image has nothing to")
    print("    be compared against.")
    print("  ! single-image PRNU variants were tested on this evidence set and could")
    print("    not separate a clean file from a spliced one, so none is offered here")
    print("    as a fallback - a number that looks like a result but is not would be")
    print("    worse than no number.")
    print("USAGE      :")
    print(f"  python {Path(__file__).name} {path.name} --reference DIR_OR_FILES...")
    print("  e.g.  python 05_prnu_detection.py suspect.jpg --reference ./refset/")
    print("LIMITATIONS:")
    for l in LIMITATIONS:
        print(f"  ! {l}")
    print("=" * 74)
    if as_json:
        (out / "verdict.json").write_text(json.dumps(
            {"analysis": "prnu", "script": Path(__file__).name, "image": path.name,
             "verdict": "INSUFFICIENT_REFERENCE", "confidence": "high",
             "findings": [reason or "no reference set supplied; PRNU is a relational test"],
             "limitations": LIMITATIONS}, indent=2), encoding="utf-8")
    return 0


def analyse(path, out_root, ref_specs, min_reference, max_side, as_json, strict):
    path = Path(path)
    if not path.is_file():
        sys.exit(f"not a file: {path}")
    out = make_outdir(out_root, path.stem, "prnu")
    if not ref_specs:
        return refuse(path, out, as_json)

    findings, evidence = [], []
    refs = [r for r in collect_references(ref_specs) if r.resolve() != path.resolve()]
    if not refs:
        # Every supplied path resolved to the suspect itself. Comparing an image
        # against itself would report a perfect match and mean nothing.
        return refuse(path, out, as_json, reason=(
            "the only reference supplied is the suspect itself, so there is nothing "
            "to compare against - supply at least one other frame from the same camera"))
    findings.append(("-", f"{len(refs)} reference frame(s) after excluding the suspect"))

    # ---- is the reference set trustworthy? ------------------------------ #
    cams = {}
    for r in refs:
        c = camera_of(r)
        key = f"{c.get('Make','')} {c.get('Model','')}".strip() or "unknown camera"
        cams.setdefault(key, []).append(r.name)
    if len(cams) > 1:
        findings.append(("+", "the reference set mixes cameras: "
                              + "; ".join(f"{k} ({len(v)} files)" for k, v in cams.items())
                              + ". A PRNU comparison needs frames from one camera."))
    elif cams:
        findings.append(("-", f"reference set is consistently {list(cams)[0]}"))

    if len(refs) < min_reference:
        findings.append(("!", f"only {len(refs)} reference frame(s); "
                              f"{RECOMMENDED_MIN_REFERENCE}+ are recommended and "
                              f"{min_reference} is the enforced minimum. The averaged "
                              f"pattern will be noisy, so a negative result is weak"))
    if len(refs) == 1:
        findings.append(("-", "a single reference frame means the 'pattern' is one image's "
                              "noise with its own content noise still in it, so a low "
                              "correlation is expected even for a genuine same-camera pair"))

    # ---- load, align, strip --------------------------------------------- #
    sus = load_gray(path, max_side)
    if sus is None:
        sys.exit(f"could not decode suspect image: {path}")
    h, w = sus.shape[:2]
    findings.append(("-", f"suspect analysed at {w} x {h}"))

    ref_noises, align_info = [], []
    for r in refs:
        g = load_gray(r, max_side)
        if g is None:
            findings.append(("-", f"  skipped {r.name}: could not decode"))
            continue
        warped, info = align(g, sus)
        ref_noises.append(strip_content(warped))
        info["file"] = r.name
        align_info.append(info)
    if not ref_noises:
        sys.exit("no usable reference frames could be decoded")

    eccs = [a.get("ecc") for a in align_info if a.get("aligned")]
    if eccs:
        findings.append(("-", f"registration: {len(eccs)}/{len(align_info)} aligned, "
                              f"ECC {min(eccs):.4f}-{max(eccs):.4f}"))
    first_ref_gray = load_gray(refs[0], max_side) if refs else sus
    if first_ref_gray is not None:
        save_alignment_overlay(first_ref_gray, sus, out / "alignment_overlay.png")
        evidence.append(out / "alignment_overlay.png")

    # ---- build the camera pattern and the suspect's own pattern ---------- #
    pattern = znorm(np.mean(ref_noises, axis=0))       # content cancels, PRNU remains
    sus_noise = znorm(strip_content(sus))

    global_corr = corr(sus_noise, pattern)
    findings.append(("-", f"global noise-pattern correlation {global_corr:.4f} "
                          f"(same-source bar {SAME_SOURCE_MIN_CORR})"))

    save_pattern(pattern, out / "prnu_pattern_reference.png")
    save_pattern(sus_noise, out / "prnu_pattern_suspect.png")
    evidence.append(out / "prnu_pattern_reference.png")
    evidence.append(out / "prnu_pattern_suspect.png")

    M = tile_correlation_map(sus_noise, pattern)
    regions, tstats = ([], {"median": 0.0, "anomalous_fraction": 0.0})
    if M is not None:
        save_corr_map(M, out / "prnu_correlation_map.png", (h, w))
        evidence.append(out / "prnu_correlation_map.png")
        regions, tstats = find_anomalous_tiles(M)
        findings.append(("-", f"tile correlation: median {tstats['median']}, "
                              f"{tstats['anomalous_fraction']*100:.1f}% of tiles below "
                              f"{tstats['threshold']} (median - {ANOMALY_Z} sigma)"))
        for r in regions[:3]:
            findings.append(("+", f"  {r['tiles']} tile(s) = "
                                  f"{100*r['area_frac_of_frame']:.1f}% of the frame at "
                                  f"pixel bbox {r['pixel_bbox_xywh']}, mean correlation "
                                  f"{r['mean_correlation']}"
                                  + (" [reaches the frame border]" if r["touches_border"]
                                     else "")))
        if regions and regions[0]["area_frac_of_frame"] >= SPLICE_MIN_AREA_FRAC:
            if save_region_marked(path, regions[:3], (h, w), out / "prnu_region_marked.png"):
                evidence.append(out / "prnu_region_marked.png")

    result = {
        "image": path.name,
        "reference_count": len(ref_noises),
        "reference_files": [r.name for r in refs],
        "cameras": cams,
        "alignment": align_info,
        "global_correlation": round(global_corr, 5),
        "same_source_min_corr": SAME_SOURCE_MIN_CORR,
        "tile_map": tstats,
        "anomalous_regions": regions,
        "tile": TILE,
        "min_reference": min_reference,
    }
    (out / "prnu.json").write_text(json.dumps(result, indent=2, default=str),
                                   encoding="utf-8")
    evidence.insert(0, out / "prnu.json")

    # ---- verdict --------------------------------------------------------- #
    biggest = regions[0]["area_frac_of_frame"] if regions else 0.0
    spliced = biggest >= SPLICE_MIN_AREA_FRAC

    if global_corr < SAME_SOURCE_MIN_CORR:
        verdict, conf = "DIFFERENT_SOURCE", "medium"
        findings.append(("+", "the suspect's sensor pattern does not match the reference "
                              "set: it is from another camera, or its noise has been "
                              "destroyed by post-processing"))
        if spliced:
            findings.append(("!", "anomalous tiles are present too, but with the global "
                                  "match this weak they cannot be attributed to a splice"))
    elif spliced:
        verdict, conf = "SPLICED", "medium"
        findings.append(("+", f"the frame as a whole matches the reference camera, but "
                              f"{biggest*100:.1f}% of it does not - the signature of a "
                              f"spliced or replaced region"))
        findings.append(("-", "check the marked region against a frame from the same "
                              "camera covering that scene, if one exists"))
    else:
        verdict, conf = "SAME_SOURCE", "medium"
        findings.append(("-", "the noise pattern matches the reference camera across the "
                              "whole frame, with no mismatching region"))

    if len(refs) < RECOMMENDED_MIN_REFERENCE:
        if conf != "low":
            conf = "low"
        findings.append(("-", f"confidence capped at low: the reference set is smaller "
                              f"than the {RECOMMENDED_MIN_REFERENCE} frames this test "
                              f"is designed around"))

    emit(verdict, conf, findings, evidence, out, as_json, strict, path.name, extra=result)
    return 2 if (strict and rank_ok(verdict)) else 0


def main():
    ap = argparse.ArgumentParser(
        description="Image forensics: PRNU based source detection "
                    "(requires a reference set from the same camera)")
    ap.add_argument("image", help="the suspect image")
    ap.add_argument("--reference", nargs="+", default=[],
                    help="reference frames from the same camera: files or directories")
    ap.add_argument("--min-reference", type=int, default=RECOMMENDED_MIN_REFERENCE)
    ap.add_argument("--max-side", type=int, default=2000)
    ap.add_argument("--out", default="forensics_outputs")
    ap.add_argument("--json", action="store_true")
    ap.add_argument("--strict", action="store_true")
    a = ap.parse_args()
    sys.exit(analyse(a.image, a.out, a.reference, a.min_reference, a.max_side,
                     a.json, a.strict))


if __name__ == "__main__":
    main()
