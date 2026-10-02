#!/usr/bin/env python3
"""
01 - Metadata Analysis  (Investigative Approach #1, ImageForensics.pdf)

Reads EXIF / IPTC / XMP / JFIF metadata from an image and reports whether the
file is consistent with an unedited camera original, shows an editing history,
or has had its provenance stripped.

Checks performed
  1. Metadata block presence        EXIF / IPTC / XMP / JFIF
  2. Capture identity               Make, Model, lens, exposure
  3. Editing software               Software / ProcessingSoftware / HostComputer
  4. Timestamp coherence            DateTimeOriginal vs ModifyDate vs file mtime
  5. GPS coherence                  presence, GPSDateStamp/GPSTimeStamp vs capture
  6. Structural sanity              orientation, dimensions, exiftool warnings
  7. Embedded thumbnail             does the EXIF thumbnail still match the pixels?

Usage
    python 01_metadata_analysis.py IMAGE [--out DIR] [--json] [--strict]

Verdicts
    TAMPERED          editing software and/or post-capture processing recorded
    LIKELY_TAMPERED   suspicious but not conclusive metadata anomaly
    NO_TAMPER_SIGNAL  metadata is coherent, nothing suspicious found
    INCONCLUSIVE      provenance absent, authenticity cannot be established
"""

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
from datetime import datetime
from pathlib import Path

import numpy as np

try:
    import cv2
except ImportError:
    sys.exit("this script requires opencv-python (cv2)")

# --------------------------------------------------------------------------- #
# constants
# --------------------------------------------------------------------------- #

EDITING_SOFTWARE = [
    (r"photoshop", "Adobe Photoshop"),
    (r"lightroom", "Adobe Lightroom"),
    (r"illustrator", "Adobe Illustrator"),
    (r"gimp", "GIMP"),
    (r"affinity photo", "Affinity Photo"),
    (r"pixelmator", "Pixelmator"),
    (r"paint\.net", "Paint.NET"),
    (r"canva", "Canva"),
    (r"\bsnapseed\b", "Snapseed"),
    (r"face2face", "Face2Face"),
    (r"wetransfer", "WeTransfer"),
    (r"inkscape", "Inkscape"),
]

# tags whose mere presence indicates the file passed through an editor
SOFTWARE_TAGS = ("Software", "ProcessingSoftware", "CreatorTool", "HostComputer")

THUMB_TAGS = ("ThumbnailImage", "JpgFromRaw", "PreviewImage", "OtherImage")

DATE_FIELDS = (
    "DateTimeOriginal",
    "CreateDate",
    "ModifyDate",
    "DateTimeDigitized",
)

LIMITATIONS = [
    "Metadata is trivially strippable or editable; absence is not evidence of authenticity.",
    "A Software tag proves processing history, not which pixels were changed.",
    "Timestamps are not timezone-aware unless an OffsetTime tag is present; a naive",
    "  device can also write a wrong wall-clock time. Compare with the scene, not the tag.",
    "GPS can be spoofed by software. Coherence here is a consistency check only.",
    "A matching EXIF block is a necessary but not sufficient condition for authenticity.",
]


# --------------------------------------------------------------------------- #
# shared helpers (intentionally duplicated: these scripts are standalone)
# --------------------------------------------------------------------------- #

def rank_ok(verdict):
    """True when a verdict counts as a positive tamper finding (for --strict)."""
    return verdict in ("TAMPERED", "LIKELY_TAMPERED")


def make_outdir(root, stem, name):
    d = Path(root) / stem / name
    d.mkdir(parents=True, exist_ok=True)
    return d


def emit(verdict, confidence, findings, evidence, out, as_json, strict, image_name):
    """Print the uniform verdict block and optionally write verdict.json."""
    payload = {
        "analysis": "metadata",
        "script": Path(__file__).name,
        "image": image_name,
        "verdict": verdict,
        "confidence": confidence,
        "findings": [f"{t} {m}" for t, m in findings],
        "evidence": [str(e) for e in evidence],
        "limitations": LIMITATIONS,
    }
    if as_json:
        (out / "verdict.json").write_text(json.dumps(payload, indent=2), encoding="utf-8")

    colour = {"TAMPERED": "\033[1;31m", "LIKELY_TAMPERED": "\033[1;33m",
              "INCONCLUSIVE": "\033[1;35m", "NO_TAMPER_SIGNAL": "\033[1;32m",
              "NOT_APPLICABLE": "\033[0;37m"}
    c = colour[verdict] if sys.stdout.isatty() else ""
    r = "\033[0m" if sys.stdout.isatty() else ""

    print("=" * 74)
    print(f"  METADATA ANALYSIS   {payload['image']}")
    print("=" * 74)
    print(f"VERDICT    : {c}{verdict}{r}")
    print(f"CONFIDENCE : {confidence}")
    print("FINDINGS   :")
    for tag, text in findings:
        print(f"  {tag} {text}")
    print("EVIDENCE   :")
    for e in evidence:
        print(f"  - {e}")
    print("LIMITATIONS:")
    for l in LIMITATIONS:
        print(f"  ! {l}")
    print("=" * 74)


def which_exiftool():
    return shutil.which("exiftool")


def exiftool_json(path):
    """Full grouped metadata as a dict. Returns (dict, raw_text).

    exiftool output is not guaranteed to be UTF-8 (IPTC blocks with a
    mismatched CodedCharacterSet are the usual culprit), so both calls decode
    defensively rather than raising.
    """
    if not which_exiftool():
        return {}, ""
    raw = subprocess.run(
        ["exiftool", "-j", "-G", "-a", "-u", "-b", "-n", str(path)],
        capture_output=True,
    ).stdout.decode("utf-8", "replace")
    text = subprocess.run(
        ["exiftool", "-a", "-u", "-G1", str(path)],
        capture_output=True,
    ).stdout.decode("utf-8", "replace")
    try:
        data = json.loads(raw or "[]")
    except json.JSONDecodeError:
        return {}, text
    return (data[0] if data else {}), text


def parse_exif_datetime(s):
    """'2024:02:10 18:02:46' -> datetime, tolerating junk."""
    if not s:
        return None
    m = re.match(r"(\d{4})[:-](\d{2})[:-](\d{2})[ T](\d{2}):(\d{2}):(\d{2})", str(s))
    if not m:
        return None
    try:
        return datetime(*(int(g) for g in m.groups()))
    except ValueError:
        return None


def strip_group(tags, group):
    """{'EXIF:Software': 'x'} -> {'Software': 'x'} for one group prefix."""
    pre = group + ":"
    return {k[len(pre):]: v for k, v in tags.items() if k.startswith(pre)}


# --------------------------------------------------------------------------- #
# individual checks
# --------------------------------------------------------------------------- #

def check_blocks(meta):
    """Which metadata families are present."""
    groups = sorted({k.split(":")[0] for k in meta if ":" in k})
    have = {}
    for name, test in [
        ("EXIF", lambda g: g in ("EXIF", "IFD0", "ExifIFD", "GPS", "Interop")),
        ("IPTC", lambda g: g.startswith("IPTC") or g == "Photoshop"),
        ("XMP", lambda g: g == "XMP" or g == "XMP-dc"),
        ("JFIF", lambda g: g == "JFIF"),
        ("ICC", lambda g: g == "ICC_Profile"),
    ]:
        have[name] = any(test(g) for g in groups)
    return have, groups


def check_software(meta):
    """Editing-software detection across all groups."""
    hits = []
    for key, val in meta.items():
        if not isinstance(val, str):
            continue
        tag = key.split(":")[-1]
        if tag not in SOFTWARE_TAGS:
            continue
        for pattern, name in EDITING_SOFTWARE:
            if re.search(pattern, val, re.I):
                hits.append({"tag": key, "value": val, "software": name})
    # de-duplicate by software name, keep first sighting
    seen, uniq = set(), []
    for h in hits:
        if h["software"] in seen:
            continue
        seen.add(h["software"])
        uniq.append(h)
    return uniq


def check_timestamps(meta):
    """DateTimeOriginal vs ModifyDate vs filesystem mtime."""
    dates = {}
    for key, val in meta.items():
        tag = key.split(":")[-1]
        if tag in DATE_FIELDS:
            d = parse_exif_datetime(val)
            if d:
                dates.setdefault(tag, d)
    st = Path(meta.get("__path__", "")) if meta.get("__path__") else None
    try:
        dates["FileModifyDate"] = datetime.fromtimestamp(os.path.getmtime(str(st)))
    except Exception:
        pass

    out = {"parsed": {k: v.isoformat() for k, v in dates.items()}, "anomalies": []}
    dto = dates.get("DateTimeOriginal")
    mod = dates.get("ModifyDate")
    if dto and mod:
        gap = abs((mod - dto).total_seconds())
        out["modify_gap_days"] = round(gap / 86400.0, 3)
        if gap > 86400 * 2:                      # more than 2 days
            out["anomalies"].append(
                f"ModifyDate is {gap/86400:.1f} days after DateTimeOriginal "
                f"({dto} -> {mod}); consistent with later editing/re-export")
    if dto and dates.get("CreateDate") and dto > dates["CreateDate"]:
        out["anomalies"].append(
            f"DateTimeOriginal {dto} is later than CreateDate {dates['CreateDate']}")
    if dates.get("FileModifyDate") and dto:
        if dates["FileModifyDate"] < dto:
            out["anomalies"].append(
                f"filesystem mtime {dates['FileModifyDate']} predates the claimed "
                f"capture time {dto}; the file was likely copied/recreated")
    return out


def check_gps(meta):
    """GPS presence and GPS-time vs capture-time coherence."""
    gps = strip_group(meta, "GPS")
    if not gps:
        return {"present": False, "anomalies": []}

    info = {"present": True, "raw": {k: str(v) for k, v in gps.items()
                                     if k.startswith(("GPSLatitude", "GPSLongitude",
                                                      "GPSAltitude", "GPSDate",
                                                      "GPSTime", "GPSVersion",
                                                      "GPSStatus", "GPSMapDatum"))},
            "anomalies": []}

    lat, lon = gps.get("GPSLatitude"), gps.get("GPSLongitude")
    if isinstance(lat, (int, float)) and isinstance(lon, (int, float)):
        info["lat"], info["lon"] = round(float(lat), 6), round(float(lon), 6)
        if not (-90 <= lat <= 90 and -180 <= lon <= 180):
            info["anomalies"].append("GPS coordinates are outside the valid range")
    else:
        info["anomalies"].append("GPS block present but latitude/longitude unparsable")

    if "GPSVersion" not in gps:
        info["anomalies"].append(
            "GPSVersionID missing - a required GPS tag, seen in files whose GPS "
            "block was injected or rewritten after capture")

    # GPS date/time vs DateTimeOriginal
    gd, gt = gps.get("GPSDateStamp"), gps.get("GPSTimeStamp")
    if gd and gt:
        gm = re.match(r"(\d{4}):(\d{2}):(\d{2})", str(gd))
        tm = re.match(r"(\d{2}):(\d{2}):(\d{2})", str(gt))
        dto = None
        for key, val in meta.items():
            if key.split(":")[-1] == "DateTimeOriginal":
                dto = parse_exif_datetime(val)
        if gm and tm and dto:
            try:
                gdt = datetime(*[int(x) for x in gm.groups()], *[int(x) for x in tm.groups()])
            except ValueError:
                gdt = None
            if gdt:
                info["gps_datetime"] = gdt.isoformat()
                delta = abs((gdt - dto).total_seconds())
                info["gps_capture_delta_s"] = round(delta, 1)
                if delta > 3600:
                    info["anomalies"].append(
                        f"GPS timestamp {gdt} differs from DateTimeOriginal {dto} by "
                        f"{delta/3600:.1f} h; possible timezone mishandling or injected GPS")
    return info


MATCH_CORR = 0.75      # thumbnail is a faithful reduction of the stored pixels
MISMATCH_CORR = 0.35   # below this, the thumbnail cannot be reconciled with the pixels


def check_thumbnail(path, out):
    """Does the embedded EXIF thumbnail still depict the stored pixels?

    Cameras do not all follow one convention here: the thumbnail may be stored
    rotated relative to the orientation tag, and it may be a differently framed
    crop of the scene. So the comparison searches all four rotations and
    center-crops to the thumbnail's aspect ratio, and the thresholds are
    calibrated so that a genuine original with unusual framing is not reported
    as tampering. The check detects wholesale pixel replacement; a small local
    edit usually leaves the thumbnail still matching.
    """
    result = {"present": False, "best_corr": None, "rotation": None,
              "assessment": "no embedded thumbnail", "note": ""}
    if not which_exiftool():
        return result

    raw = subprocess.run(
        ["exiftool", "-b", "-ThumbnailImage", str(path)], capture_output=True
    ).stdout
    if not raw:
        return result

    result["present"] = True
    tmp = out / "embedded_thumbnail.jpg"
    tmp.write_bytes(raw)
    try:
        thumb = cv2.imread(str(tmp), cv2.IMREAD_GRAYSCALE)
        full = cv2.imread(str(path), cv2.IMREAD_GRAYSCALE)
        if thumb is None or full is None:
            result["assessment"] = "undecodable"
            return result
        result["thumb_size"] = [int(thumb.shape[0]), int(thumb.shape[1])]
        result["full_size"] = [int(full.shape[0]), int(full.shape[1])]

        fh, fw = full.shape
        best = (-2.0, 0, None, None)
        for rot in (0, 90, 180, 270):
            tr = np.rot90(thumb, rot // 90)
            ar_t = tr.shape[1] / tr.shape[0]
            if ar_t > fw / fh:                      # thumbnail wider -> crop height
                nh = max(2, int(fw / ar_t)); y0 = (fh - nh) // 2
                crop = full[y0:y0 + nh, :]
            else:                                    # thumbnail taller -> crop width
                nw = max(2, int(fh * ar_t)); x0 = (fw - nw) // 2
                crop = full[:, x0:x0 + nw]
            cand = cv2.resize(crop, (tr.shape[1], tr.shape[0]), interpolation=cv2.INTER_AREA)
            a = cand.astype(np.float32).ravel(); b = tr.astype(np.float32).ravel()
            a = a - a.mean(); b = b - b.mean()
            den = float(np.linalg.norm(a) * np.linalg.norm(b))
            c = float(a @ b / den) if den > 1e-9 else 0.0
            if c > best[0]:
                best = (c, rot, cand, np.ascontiguousarray(tr))

        corr, rot, cand, tr = best
        result["best_corr"] = round(corr, 4)
        result["rotation"] = rot
        if corr >= MATCH_CORR:
            result["assessment"] = "match"
            result["note"] = "embedded thumbnail is a faithful reduction of the stored pixels"
        elif corr >= MISMATCH_CORR:
            result["assessment"] = "indeterminate"
            result["note"] = (f"best alignment correlation {corr:.3f} is in the grey zone; "
                              "some cameras store a differently framed thumbnail, which "
                              "was observed on a genuine original, so this is not evidence "
                              "of tampering")
        else:
            result["assessment"] = "mismatch"
            result["note"] = (f"even the best rotation/alignment only reaches {corr:.3f}; "
                              "the thumbnail does not depict the stored pixels, so the "
                              "pixel data was replaced after the thumbnail was written")
        result["_panels"] = (cand, tr)
    except Exception as e:
        result["assessment"] = "error"
        result["note"] = f"comparison failed: {e}"
    return result


def save_thumbnail_proof(panels, dest):
    """Proof image: registered pixels next to the thumbnail, amplified diff below."""
    if not panels:
        return
    cand, tr = panels
    d = cv2.absdiff(cand.astype(np.float32), tr.astype(np.float32))
    amp = np.clip(d * 12, 0, 255).astype(np.uint8)
    top = np.hstack([cand, tr])
    bot = np.hstack([amp, amp])
    cv2.imwrite(str(dest), np.vstack([top, bot]))


# --------------------------------------------------------------------------- #
# main
# --------------------------------------------------------------------------- #

def analyse(path, out_root, as_json=False, strict=False):
    path = Path(path)
    if not path.is_file():
        sys.exit(f"not a file: {path}")
    out = make_outdir(out_root, path.stem, "metadata")
    findings = []
    data = {}

    if not which_exiftool():
        findings.append(("-", "exiftool not on PATH; falling back to Pillow only "
                              "(reduced coverage)"))
    meta, dump = exiftool_json(path)
    meta["__path__"] = str(path)
    (out / "exiftool_dump.txt").write_text(dump, encoding="utf-8")

    if not meta or list(meta.keys()) == ["__path__"]:
        # exiftool unavailable or failed: Pillow fallback
        try:
            from PIL import Image, ExifTags
            im = Image.open(path)
            ex = im.getexif()
            meta = {f"EXIF:{ExifTags.TAGS.get(k, str(k))}": v
                    for k, v in ex.items()}
            meta["__path__"] = str(path)
            findings.append(("-", "used Pillow EXIF fallback"))
        except Exception as e:
            findings.append(("!", f"could not read metadata: {e}"))

    blocks, groups = check_blocks(meta)
    data["blocks_present"] = blocks
    data["groups"] = groups
    present = [k for k, v in blocks.items() if v]
    # JFIF and ICC are written by virtually every encoder, so on their own they
    # say nothing about provenance. Only these three carry real history.
    substantive = [k for k in ("EXIF", "IPTC", "XMP") if blocks.get(k)]

    size = (meta.get("File:ImageWidth"), meta.get("File:ImageHeight"))
    data["dimensions"] = [int(size[0]), int(size[1])] if size[0] and size[1] else None
    data["file_type"] = meta.get("File:FileType")
    data["filesize"] = meta.get("File:FileSize")

    ident = {}
    for key, val in meta.items():
        tag = key.split(":")[-1]
        if tag in ("Make", "Model", "LensModel", "LensID", "FNumber", "ExposureTime",
                   "ISO", "FocalLength", "ExposureProgram", "Flash"):
            ident[tag] = str(val)
    data["capture_identity"] = ident

    soft = check_software(meta)
    data["editing_software"] = soft
    ts = check_timestamps(meta)
    data["timestamps"] = ts
    gps = check_gps(meta)
    data["gps"] = gps
    thumb = check_thumbnail(path, out)
    data["embedded_thumbnail"] = thumb

    orientation = next((v for k, v in meta.items() if k.split(":")[-1] == "Orientation"), None)
    data["orientation"] = str(orientation) if orientation else None
    data["warnings"] = [v for k, v in meta.items() if isinstance(v, str) and "Warning" in k]

    (out / "metadata.json").write_text(json.dumps(data, indent=2, default=str), encoding="utf-8")

    evidence = [out / "metadata.json", out / "exiftool_dump.txt"]
    proof = out / "thumbnail_vs_pixels.png"
    save_thumbnail_proof(thumb.pop("_panels", None), proof)
    if thumb.get("present"):
        evidence.append(out / "embedded_thumbnail.jpg")
        if proof.exists():
            evidence.append(proof)

    # ---------------- verdict logic ----------------
    suspicious = 0
    if soft:
        names = ", ".join(sorted({h["software"] for h in soft}))
        findings.append(("+", f"editing software recorded: {names}"))
        suspicious += 2
    for a in ts["anomalies"]:
        findings.append(("+", f"timestamp anomaly: {a}"))
        suspicious += 1
    for a in gps["anomalies"]:
        findings.append(("+", f"GPS anomaly: {a}"))
        suspicious += 1
    if thumb.get("present") and thumb.get("assessment") == "mismatch":
        findings.append(("+", f"embedded thumbnail mismatch: {thumb.get('note','')}"))
        suspicious += 2
    elif thumb.get("present") and thumb.get("assessment") == "indeterminate":
        findings.append(("-", f"embedded thumbnail check: {thumb.get('note','')}"))

    if substantive:
        findings.append(("-", f"provenance metadata present: {', '.join(substantive)}"))
        if len(present) > len(substantive):
            findings.append(("-", f"also present: {', '.join(present)}"))
    else:
        findings.append(("-", "no EXIF/IPTC/XMP metadata found - provenance is absent, "
                              "which is the expected result after any messaging app, "
                              "screenshot or deliberate scrub"))

    if ident:
        cam = f"{ident.get('Make','')} {ident.get('Model','')}".strip()
        if cam:
            findings.append(("-", f"capture device recorded: {cam}"))
    if orientation and "Rotate" in str(orientation):
        findings.append(("-", f"orientation tag present: {orientation}"))
    if data["warnings"]:
        findings.append(("-", f"exiftool reported {len(data['warnings'])} validation warning(s)"))
    if not ts["anomalies"]:
        if any(k in ts["parsed"] for k in DATE_FIELDS):
            findings.append(("-", "EXIF timestamps are internally consistent"))
        else:
            findings.append(("-", "no EXIF capture timestamps present"))
    if gps["present"] and "lat" in gps:
        findings.append(("-", f"GPS present: {gps['lat']}, {gps['lon']}"))
    if thumb.get("present") and thumb.get("assessment") == "match":
        findings.append(("-", f"embedded thumbnail matches the stored pixels "
                              f"(correlation {thumb.get('best_corr')})"))

    if suspicious >= 3:
        verdict, conf = "TAMPERED", "high"
    elif suspicious >= 2:
        verdict, conf = "LIKELY_TAMPERED", "medium"
    elif not substantive:
        verdict, conf = "INCONCLUSIVE", "high"
    else:
        verdict, conf = "NO_TAMPER_SIGNAL", "medium"

    emit(verdict, conf, findings, evidence, out, as_json, strict, path.name)
    if strict and rank_ok(verdict):
        return 2
    return 0


def main():
    ap = argparse.ArgumentParser(description="Image forensics: metadata analysis")
    ap.add_argument("image", help="image file to examine")
    ap.add_argument("--out", default="forensics_outputs", help="output root directory")
    ap.add_argument("--json", action="store_true", help="also write verdict.json")
    ap.add_argument("--strict", action="store_true",
                    help="exit 2 when verdict is TAMPERED or LIKELY_TAMPERED")
    a = ap.parse_args()
    sys.exit(analyse(a.image, a.out, a.json, a.strict))


if __name__ == "__main__":
    main()
