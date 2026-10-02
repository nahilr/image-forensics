"""
inspector_service.py - Fast file inspection, cryptographic digests, string extraction,
and geolocation extraction for the Image Forensics Toolkit.
"""

import hashlib
import json
import os
import re
import shutil
import subprocess
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import cv2


def compute_hashes(file_path: Path) -> Dict[str, str]:
    """Calculate MD5, SHA1, and SHA256 hashes of a file in chunks."""
    md5 = hashlib.md5()
    sha1 = hashlib.sha1()
    sha256 = hashlib.sha256()

    with open(file_path, "rb") as f:
        while chunk := f.read(65536):
            md5.update(chunk)
            sha1.update(chunk)
            sha256.update(chunk)

    return {
        "md5": md5.hexdigest(),
        "sha1": sha1.hexdigest(),
        "sha256": sha256.hexdigest(),
    }


def extract_ascii_strings(file_path: Path, min_len: int = 4, max_strings: int = 300) -> Dict[str, Any]:
    """
    Extract printable ASCII strings from binary image data.
    Inspired by Unix 'strings' tool and FotoForensics/Forensically.
    Highlights notable forensic markers (Photoshop, GIMP, URLs, Facebook bFBMD, etc.).
    """
    with open(file_path, "rb") as f:
        data = f.read()

    # Match sequences of printable ASCII chars (hex 0x20 to 0x7E)
    pattern = re.compile(rb"[\x20-\x7e]{" + str(min_len).encode() + rb",}")
    raw_strings = [m.group(0).decode("latin-1", errors="ignore") for m in pattern.finditer(data)]

    INTERESTING_TAGS = [
        "photoshop", "adobe", "gimp", "lightroom", "canva", "snapseed",
        "paint.net", "affinity", "exif", "xmp", "jfif", "icc",
        "http://", "https://", "bfbmd", "creatortool", "software",
        "history", "gps", "dng", "apple", "samsung", "nikon", "canon", "sony"
    ]

    flagged = []
    normal = []

    for s in raw_strings:
        lower = s.lower()
        matched_tag = None
        for tag in INTERESTING_TAGS:
            if tag in lower:
                matched_tag = tag
                break
        
        clean_s = s.strip()
        if not clean_s:
            continue

        if matched_tag:
            flagged.append({"text": clean_s, "marker": matched_tag})
        else:
            normal.append(clean_s)

    # Combine with flagged on top, truncated to max_strings
    combined = flagged[:100] + [{"text": s, "marker": None} for s in normal[:max_strings - len(flagged[:100])]]

    return {
        "total_extracted": len(raw_strings),
        "flagged_count": len(flagged),
        "sample_strings": combined,
    }


def extract_quick_metadata(file_path: Path) -> Dict[str, Any]:
    """
    Fast extraction of image dimensions, format, basic EXIF tags,
    and decimal GPS coordinates (for OpenStreetMap integration).
    Uses exiftool if available.
    """
    res: Dict[str, Any] = {
        "dimensions": None,
        "format": file_path.suffix.lstrip(".").upper(),
        "size_bytes": file_path.stat().st_size,
        "has_gps": False,
        "gps": None,
        "camera": None,
        "software": None,
        "date_original": None,
        "date_modified": None,
        "raw_tags": {},
    }

    # Dimensions via OpenCV
    im = cv2.imread(str(file_path))
    if im is not None:
        h, w = im.shape[:2]
        channels = im.shape[2] if len(im.shape) > 2 else 1
        res["dimensions"] = {"width": w, "height": h, "channels": channels}

    # ExifTool quick extraction
    exiftool = shutil.which("exiftool")
    if exiftool:
        try:
            cmd = [exiftool, "-j", "-c", "%.6f", str(file_path)]
            out = subprocess.run(cmd, capture_output=True, text=True, timeout=10)
            if out.returncode == 0 and out.stdout:
                parsed = json.loads(out.stdout)
                if parsed and isinstance(parsed, list):
                    tags = parsed[0]
                    res["raw_tags"] = tags

                    # Camera make/model
                    make = tags.get("Make", "")
                    model = tags.get("Model", "")
                    if make or model:
                        res["camera"] = f"{make} {model}".strip()

                    # Software
                    for stag in ("Software", "ProcessingSoftware", "CreatorTool", "HostComputer"):
                        if stag in tags:
                            res["software"] = str(tags[stag])
                            break

                    # Timestamps
                    res["date_original"] = tags.get("DateTimeOriginal") or tags.get("CreateDate")
                    res["date_modified"] = tags.get("ModifyDate") or tags.get("FileModifyDate")

                    # GPS extraction
                    gps_pos = tags.get("GPSPosition")
                    lat = tags.get("GPSLatitude")
                    lon = tags.get("GPSLongitude")

                    def _parse_coord(val: Any) -> Optional[float]:
                        if val is None:
                            return None
                        if isinstance(val, (int, float)):
                            return float(val)
                        s = str(val).strip()
                        # e.g., "51.5074 N" or "-0.1278 W"
                        parts = s.split()
                        try:
                            num = float(parts[0])
                            if len(parts) > 1 and parts[1].upper() in ("S", "W"):
                                num = -abs(num)
                            return num
                        except ValueError:
                            return None

                    flat = _parse_coord(lat)
                    flon = _parse_coord(lon)

                    if flat is not None and flon is not None:
                        res["has_gps"] = True
                        res["gps"] = {
                            "latitude": flat,
                            "longitude": flon,
                            "formatted": f"{flat:.6f}, {flon:.6f}"
                        }
        except Exception:
            pass

    return res


def inspect_file(file_path: Path) -> Dict[str, Any]:
    """Complete instant inspection bundle."""
    return {
        "hashes": compute_hashes(file_path),
        "metadata": extract_quick_metadata(file_path),
        "strings": extract_ascii_strings(file_path),
    }
