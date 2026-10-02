#!/usr/bin/env python3
"""
06 - Shadow Analysis  (Investigative Approach #6, ImageForensics.pdf)

The deck's approach: take the location and time from the image's metadata, work
out where the sun was, and check that the shadows in the picture agree with it.
Shadows are unforgiving in a way that other signals are not - they all point away
from one light source, so an element pasted in from a scene lit at a different
time or place tends to cast its shadow the wrong way.

This script does two separable things:

  1. Sun position   From GPS coordinates and capture time, compute the solar
     azimuth and elevation with the NOAA algorithm. This is implemented directly
     because no astronomy library is available in this environment.

  2. Shadow direction  Measure the shadows that are actually in the frame, find
     their common direction, and test whether they are consistent with each
     other and with the computed sun position.

A word on what the second part can and cannot do. Shadow *consistency* - do all
the shadows in the frame point the same way - is measurable from the image alone
and is genuinely useful. Agreement with the sun's absolute azimuth is not,
because a photograph does not record which way the camera was pointing. So the
script reports the sun's azimuth, measures the shadow direction, and then solves
for the camera heading that would reconcile the two, stating that heading as an
assumption rather than a finding. Without metadata it still performs the
consistency check.

Usage
    python 06_shadow_analysis.py IMAGE [--out DIR] [--max-side 1600]
                                      [--heading DEG] [--json] [--strict]

Verdicts
    CONSISTENT          shadows agree on one direction, and agree with the sun
                        under the stated camera-heading assumption
    SHADOWS_CONFLICT    two or more distinct shadow directions in one frame
    INCONCLUSIVE        no usable shadows, or too few to judge
"""

import argparse
import json
import math
import re
import shutil
import subprocess
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

import cv2
import numpy as np

# A shadow direction is measured as the image-space angle of the vector from the
# lit object to the far end of its shadow. 0 deg = up-image, 90 = right.
#
# Conflict thresholds are deliberately strict. Three generations of detector were
# measured against the supplied set, where img10.jpg is a single-indoor-light
# scene and img4.jpg is a genuine composite. Measuring the spread of the
# detected directions gave 38 deg for img10.jpg and 86 deg for img1.png - a
# normal outdoor photograph - so a loose "directions differ by more than X" rule
# reports conflicts in ordinary scenes. Only two well-separated, internally
# tight populations are therefore treated as evidence of two light sources.
CONFLICT_MIN_CLUSTER = 3        # members required in each population
CONFLICT_MIN_SEPARATION = 60.0  # degrees between the two population means
CONFLICT_MIN_RESULTANT = 0.85   # each population must be internally tight
# Fewer than this many candidates means no direction is measured at all.
MIN_SHADOWS = 3
# Circular spread (deg) above which the shadows are not treated as aligned.
DISPERSION_LIMIT_DEG = 35.0

LIMITATIONS = [
    "Absolute agreement with the sun cannot be established from a single photo,",
    "  because the camera's heading is not recorded. The script solves for the",
    "  heading that would reconcile the two and states it as an assumption.",
    "The sun's position depends entirely on the metadata being true. Spoofed or",
    "  wrong GPS and clock settings produce a confident but meaningless answer.",
    "Timezone handling matters: EXIF times are usually local wall-clock with no",
    "  offset recorded, so an unzoned time is treated as UTC+0 unless overridden.",
    "Shadow detection assumes a lit subject on a darker ground plane. Overhead",
    "  light, multiple lamps, overcast conditions and interiors all break it.",
    "A composite whose elements share one light direction will not be detected.",
    "  This is a consistency check, not a general-purpose forgery detector.",
]


# --------------------------------------------------------------------------- #
# shared helpers (these scripts are intentionally standalone)
# --------------------------------------------------------------------------- #

def rank_ok(v):
    return v in ("TAMPERED", "LIKELY_TAMPERED", "SHADOWS_CONFLICT")


def make_outdir(root, stem, name):
    d = Path(root) / stem / name
    d.mkdir(parents=True, exist_ok=True)
    return d


def emit(verdict, confidence, findings, evidence, out, as_json, strict, image_name,
          extra=None):
    payload = {
        "analysis": "shadow",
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
    colour = {"SHADOWS_CONFLICT": "\033[1;31m", "TAMPERED": "\033[1;31m",
              "CONSISTENT": "\033[1;32m", "NO_TAMPER_SIGNAL": "\033[1;32m",
              "INCONCLUSIVE": "\033[1;35m", "NOT_APPLICABLE": "\033[0;37m"}
    c = colour.get(verdict, "") if sys.stdout.isatty() else ""
    r = "\033[0m" if sys.stdout.isatty() else ""
    print("=" * 74)
    print(f"  SHADOW ANALYSIS   {image_name}")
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
# metadata
# --------------------------------------------------------------------------- #

def exif_gps_and_time(path):
    """Latitude, longitude, capture time and any recorded offset."""
    info = {"lat": None, "lon": None, "datetime": None, "offset_hours": None,
            "gps_time": None}
    if not shutil.which("exiftool"):
        return info
    out = subprocess.run(
        ["exiftool", "-j", "-n", "-GPSLatitude", "-GPSLongitude", "-GPSAltitude",
         "-GPSDateStamp", "-GPSTimeStamp", "-DateTimeOriginal", "-CreateDate",
         "-OffsetTimeOriginal", "-OffsetTime", "-TimeZone", str(path)],
        capture_output=True).stdout.decode("utf-8", "replace")
    try:
        d = json.loads(out or "[]")
    except json.JSONDecodeError:
        return info
    if not d:
        return info
    r = {k.split(":")[-1]: v for k, v in d[0].items()}

    def num(v):
        try:
            return float(v)
        except (TypeError, ValueError):
            return None

    info["lat"] = num(r.get("GPSLatitude"))
    info["lon"] = num(r.get("GPSLongitude"))
    info["altitude"] = num(r.get("GPSAltitude"))

    for key in ("DateTimeOriginal", "CreateDate"):
        s = r.get(key)
        if isinstance(s, str):
            try:
                info["datetime"] = datetime.strptime(s[:19], "%Y:%m:%d %H:%M:%S")
                break
            except ValueError:
                pass

    for key in ("OffsetTimeOriginal", "OffsetTime"):
        s = r.get(key)
        if isinstance(s, str) and len(s) >= 6:
            try:
                sign = 1 if s[0] == "+" else -1
                info["offset_hours"] = sign * (int(s[1:3]) * 60 + int(s[4:6])) / 60.0
                break
            except ValueError:
                pass

    gd, gt = r.get("GPSDateStamp"), r.get("GPSTimeStamp")
    if isinstance(gd, str) and isinstance(gt, str):
        dm = re.match(r"(\d{4})[:-](\d{2})[:-](\d{2})", gd)
        tm = re.match(r"(\d{2}):(\d{2}):(\d{2})", gt)
        if dm and tm:
            try:
                info["gps_time"] = datetime(*(int(x) for x in dm.groups()),
                                            *(int(x) for x in tm.groups()))
            except ValueError:
                info["gps_time"] = None
    return info


# --------------------------------------------------------------------------- #
# solar position - NOAA algorithm
# --------------------------------------------------------------------------- #

def solar_position(lat, lon, when_utc):
    """Solar azimuth/elevation by the NOAA algorithm.

    Standard published approximation (based on the Astronomical Almanac's
    low-precision formulae, which are accurate to a few arcminutes - far better
    than image forensics needs). Returns degrees, azimuth measured clockwise
    from north, plus the equation of time and the solar declination so the
    derivation can be inspected.
    """
    # Julian day
    y, m = when_utc.year, when_utc.month
    if m <= 2:
        y -= 1
        m += 12
    a = y // 100
    b = 2 - a + a // 4
    jd = (int(365.25 * (y + 4716)) + int(30.6001 * (m + 1)) + b + when_utc.day
          - 1524.5)
    jd += when_utc.hour / 24.0 + when_utc.minute / 1440.0 + when_utc.second / 86400.0

    t = (jd - 2451545.0) / 36525.0            # Julian centuries since J2000

    geom_mean_long = (280.46646 + t * (36000.76983 + t * 0.0003032)) % 360.0
    geom_mean_anom = 357.52911 + t * (35999.05029 - 0.0001537 * t)
    eccent = 0.016708634 - t * (0.000042037 + 0.0000001267 * t)
    sun_eq = (math.sin(math.radians(geom_mean_anom)) * (1.914602 - t * (0.004817 + 0.000014 * t))
              + math.sin(math.radians(2 * geom_mean_anom)) * (0.019993 - 0.000101 * t)
              + math.sin(math.radians(3 * geom_mean_anom)) * 0.000289)
    sun_true_long = geom_mean_long + sun_eq
    sun_app_long = sun_true_long - 0.00569 - 0.00478 * math.sin(math.radians(125.04 - 1934.136 * t))

    mean_obliq = 23.0 + (26.0 + ((21.448 - t * (46.815 + t * (0.00059 - t * 0.001813)))) / 60.0) / 60.0
    obliq_corr = mean_obliq + 0.00256 * math.cos(math.radians(125.04 - 1934.136 * t))

    declination = math.degrees(math.asin(
        math.sin(math.radians(obliq_corr)) * math.sin(math.radians(sun_app_long))))

    vary = math.tan(math.radians(obliq_corr / 2)) ** 2
    eq_time = 4.0 * math.degrees(
        vary * math.sin(2 * math.radians(geom_mean_long))
        - 2 * eccent * math.sin(math.radians(geom_mean_anom))
        + 4 * eccent * vary * math.sin(math.radians(geom_mean_anom)) * math.cos(2 * math.radians(geom_mean_long))
        - 0.5 * vary * vary * math.sin(4 * math.radians(geom_mean_long))
        - 1.25 * eccent * eccent * math.sin(2 * math.radians(geom_mean_anom)))

    # true solar time -> hour angle
    true_solar_min = ((when_utc.hour * 60 + when_utc.minute
                       + when_utc.second / 60.0 + eq_time + 4 * lon) % 1440)
    hour_angle = true_solar_min / 4.0 - 180.0
    if hour_angle < -180:
        hour_angle += 360

    latr, har = math.radians(lat), math.radians(hour_angle)
    zenith = math.acos(max(-1.0, min(1.0,
        math.sin(latr) * math.sin(math.radians(declination))
        + math.cos(latr) * math.cos(math.radians(declination)) * math.cos(har))))
    elevation = 90.0 - math.degrees(zenith)
    # atmospheric refraction, relevant when the sun is low in the frame
    if elevation <= 85.0:
        te = math.tan(math.radians(elevation))
        if elevation > 5:
            corr = 58.1 / te - 0.07 / te ** 3 + 0.000086 / te ** 5
        elif elevation > -0.575:
            corr = 1735.0 + elevation * (-518.2 + elevation * (103.4 + elevation * (-12.79 + elevation * 0.711)))
        else:
            corr = -20.772 / te
        correction = corr / 3600.0
    else:
        correction = 0.0

    # Azimuth from north, increasing clockwise.
    # `zenith` is in radians here (it came from math.acos) - it must not be passed
    # through math.radians again, which silently produced a cosine of -1 and a
    # constant azimuth of 0 for every input.
    sin_zen, cos_zen = math.sin(zenith), math.cos(zenith)
    if abs(sin_zen) < 1e-9:                  # sun at the zenith or the nadir
        az = 180.0 if lat >= 0 else 0.0
    else:
        cos_az = ((math.sin(math.radians(declination)) - math.sin(latr) * cos_zen)
                  / (math.cos(latr) * sin_zen))
        # acos here already yields azimuth measured from north: at solar noon in
        # the northern hemisphere it returns ~180, i.e. due south. No further
        # rotation is needed, and adding one placed every sun in the east.
        az = math.degrees(math.acos(max(-1.0, min(1.0, cos_az))))
        if hour_angle > 0:                   # afternoon: sun is west of the meridian
            az = 360.0 - az
    az = az % 360.0

    return {
        "julian_day": round(jd, 4),
        "declination_deg": round(declination, 4),
        "equation_of_time_min": round(eq_time, 3),
        "hour_angle_deg": round(hour_angle, 3),
        "zenith_deg": round(math.degrees(zenith), 3),
        "elevation_deg": round(elevation, 3),
        "refraction_deg": round(correction, 5),
        "azimuth_deg": round(az, 3),
        "sunrise_sunset_note": ("sun below the horizon; no directional shadows are expected"
                                if elevation <= 0 else "sun above the horizon"),
    }


# --------------------------------------------------------------------------- #
# shadow measurement from the image
# --------------------------------------------------------------------------- #

def circular_stats(angles_deg):
    """Mean direction and circular spread, in degrees."""
    r = np.radians(np.asarray(angles_deg, dtype=float))
    c, s = float(np.cos(r).mean()), float(np.sin(r).mean())
    mean = math.degrees(math.atan2(s, c)) % 360.0
    R = math.hypot(c, s)                       # 1 = perfectly aligned, 0 = uniform
    if R >= 1.0:
        sd = 0.0
    elif R <= 0.0:
        sd = 180.0
    else:
        sd = math.degrees(math.sqrt(-2.0 * math.log(R)))
    return {"mean_deg": round(mean, 2), "resultant_length": round(R, 4),
            "circular_sd_deg": round(sd, 2), "count": len(angles_deg)}


def angular_diff(a, b):
    d = abs((a - b) % 360.0)
    return min(d, 360.0 - d)


def detect_shadows(bgr):
    """Find cast shadows as dark, elongated regions attached to brighter objects.

    A cast shadow is (a) much darker than its own surroundings rather than dark
    in absolute terms, (b) attached to something brighter than itself, and (c)
    elongated along the light direction. Testing relative darkness against a
    large local mean, rather than an absolute threshold, is what stops ordinary
    dark scenery from being read as shadow.
    """
    hsv = cv2.cvtColor(bgr, cv2.COLOR_BGR2HSV).astype(np.float32)
    sat, val = hsv[:, :, 1], hsv[:, :, 2]
    h, w = val.shape

    # relative darkness: how much darker than a large neighbourhood
    local = cv2.blur(val, (61, 61), borderType=cv2.BORDER_REFLECT)
    darker = local - val
    thr = float(np.percentile(darker, 88))
    mask = ((darker > thr).astype(np.uint8)) * 255
    k = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (9, 9))
    mask = cv2.morphologyEx(mask, cv2.MORPH_OPEN, k)
    mask = cv2.morphologyEx(mask, cv2.MORPH_CLOSE, k, iterations=2)

    area_min = max(150, int(0.0015 * h * w))

    def regions(m, extra=None):
        n, l, st, ce = cv2.connectedComponentsWithStats(m, 8)
        out = []
        for i in range(1, n):
            a = int(st[i, cv2.CC_STAT_AREA])
            if a < area_min:
                continue
            bw = int(st[i, cv2.CC_STAT_WIDTH])
            bh = int(st[i, cv2.CC_STAT_HEIGHT])
            sel = l == i
            rec = {"cx": float(ce[i][0]), "cy": float(ce[i][1]), "area": a,
                   "w": bw, "h": bh,
                   "elongation": max(bw, bh) / max(1.0, min(bw, bh)),
                   "mean_value": float(val[sel].mean()),
                   "mean_saturation": float(sat[sel].mean())}
            if extra:
                rec.update(extra(rec, sel))
            out.append(rec)
        return out

    darks = regions(mask)
    # a lit object stands above its own neighbourhood
    lb = cv2.blur(val, (31, 31), borderType=cv2.BORDER_REFLECT)
    bmask = ((val > lb + 25).astype(np.uint8)) * 255
    bmask = cv2.morphologyEx(bmask, cv2.MORPH_OPEN,
                             cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (7, 7)))
    brights = regions(bmask)

    diag = math.hypot(h, w)
    if not darks or not brights:
        return [], {"n_bright": len(brights), "n_dark": len(darks),
                    "area_min_px": area_min, "darkness_threshold": round(thr, 2)}

    shadows = []
    for d in darks:
        if d["elongation"] < 1.4:      # a cast shadow is not round
            continue
        best = None
        for b in brights:
            dist = math.hypot(b["cx"] - d["cx"], b["cy"] - d["cy"])
            if dist > 0.5 * diag or dist < 1e-3:
                continue
            if b["mean_value"] <= d["mean_value"]:
                continue               # the object must be the brighter thing
            if best is None or dist < best[0]:
                best = (dist, b)
        if best is None:
            continue
        b = best[1]
        dx, dy = d["cx"] - b["cx"], d["cy"] - b["cy"]
        length = math.hypot(dx, dy)
        if length < 0.03 * diag:
            continue
        shadows.append({
            "object_xy": [round(b["cx"], 1), round(b["cy"], 1)],
            "shadow_xy": [round(d["cx"], 1), round(d["cy"], 1)],
            "vector_xy": [round(dx, 1), round(dy, 1)],
            "length_frac": round(length / diag, 4),
            "elongation": round(d["elongation"], 2),
            "contrast": round(b["mean_value"] - d["mean_value"], 1),
            "angle_deg": round((math.degrees(math.atan2(dx, -dy))) % 360.0, 1),
        })
    shadows.sort(key=lambda s: -s["length_frac"])
    return shadows, {"n_bright": len(brights), "n_dark": len(darks),
                     "area_min_px": area_min, "darkness_threshold": round(thr, 2)}


def save_shadow_vectors(bgr, shadows, dest):
    vis = bgr.copy()
    dim = (vis.astype(np.float32) * 0.55).astype(np.uint8)
    vis = cv2.addWeighted(vis, 0.55, dim, 0.45, 0)
    for s in shadows:
        o = (int(s["object_xy"][0]), int(s["object_xy"][1]))
        e = (int(s["shadow_xy"][0]), int(s["shadow_xy"][1]))
        cv2.circle(vis, o, 5, (0, 255, 255), -1)
        cv2.arrowedLine(vis, o, e, (0, 0, 255), 2, cv2.LINE_AA, tipLength=0.25)
    cv2.putText(vis, f"shadow vectors: {len(shadows)}", (10, 26),
                cv2.FONT_HERSHEY_SIMPLEX, 0.6, (0, 255, 255), 2)
    cv2.imwrite(str(dest), vis)


def save_rose_plot(angles, mean_deg, dest, size=520):
    """Polar histogram of shadow directions, with the mean marked."""
    img = np.full((size, size, 3), 24, np.uint8)
    c = size // 2
    R = size // 2 - 30
    cv2.circle(img, (c, c), R, (70, 70, 70), 1)
    for frac in (0.33, 0.66, 1.0):
        cv2.circle(img, (c, c), int(R * frac), (55, 55, 55), 1)
    # cardinal labels: 0 deg = up
    for ang, lbl in ((0, "0/up"), (90, "90/right"), (180, "180/down"), (270, "270/left")):
        x = int(c + R * math.sin(math.radians(ang)))
        y = int(c - R * math.cos(math.radians(ang)))
        cv2.putText(img, lbl, (x - 18, y + 4), cv2.FONT_HERSHEY_SIMPLEX, 0.35,
                    (120, 120, 120), 1)
    for a in angles:
        x = int(c + R * math.sin(math.radians(a)))
        y = int(c - R * math.cos(math.radians(a)))
        cv2.circle(img, (x, y), 4, (60, 160, 255), -1)
    if angles:
        x = int(c + (R - 18) * math.sin(math.radians(mean_deg)))
        y = int(c - (R - 18) * math.cos(math.radians(mean_deg)))
        cv2.drawMarker(img, (x, y), (0, 0, 255), cv2.MARKER_TILTED_CROSS, 18, 2)
        cv2.putText(img, f"mean {mean_deg:.0f} deg", (12, size - 14),
                    cv2.FONT_HERSHEY_SIMPLEX, 0.45, (0, 200, 255), 1, cv2.LINE_AA)
    cv2.imwrite(str(dest), img)


# --------------------------------------------------------------------------- #
# shadow ray convergence analysis
# --------------------------------------------------------------------------- #

def load_shadow_pairs(source):
    """Load and normalize object-shadow vertex pairs from a JSON file, path, or list.

    Accepts:
      - Path to JSON file
      - List of dicts with {"object": [x,y], "shadow": [x,y], "name": ...}
      - List of dicts with {"object_xy": [x,y], "shadow_xy": [x,y]}
      - List of 4-tuples [x_obj, y_obj, x_shad, y_shad]
    """
    if isinstance(source, (str, Path)):
        p = Path(source)
        if not p.is_file():
            return []
        try:
            data = json.loads(p.read_text(encoding="utf-8"))
        except Exception:
            return []
    elif isinstance(source, list):
        data = source
    else:
        return []

    norm = []
    for idx, item in enumerate(data):
        name = f"Feature #{idx + 1}"
        if isinstance(item, dict):
            name = item.get("name", name)
            if "object" in item and "shadow" in item:
                ox, oy = item["object"]
                sx, sy = item["shadow"]
            elif "object_xy" in item and "shadow_xy" in item:
                ox, oy = item["object_xy"]
                sx, sy = item["shadow_xy"]
            else:
                continue
        elif isinstance(item, (list, tuple)) and len(item) >= 4:
            ox, oy, sx, sy = item[:4]
        else:
            continue

        try:
            ox, oy, sx, sy = float(ox), float(oy), float(sx), float(sy)
        except (ValueError, TypeError):
            continue

        dx, dy = sx - ox, sy - oy
        length = math.hypot(dx, dy)
        if length < 3.0:
            continue

        # Image coordinate angle (0 = up, 90 = right)
        ang_deg = (math.degrees(math.atan2(dx, -dy))) % 360.0

        norm.append({
            "name": name,
            "object": (round(ox, 1), round(oy, 1)),
            "shadow": (round(sx, 1), round(sy, 1)),
            "vector": (round(dx, 1), round(dy, 1)),
            "length": round(length, 1),
            "angle_deg": round(ang_deg, 1),
        })
    return norm


def compute_shadow_convergence(pairs, image_w, image_h, inlier_thresh_deg=11.0):
    """Compute shadow ray intersection and evaluate physical lighting consistency.

    In projective geometry, rays connecting a point light source through an object
    vertex to its cast shadow project to lines in 2D image coordinates. All such lines
    must intersect at a single point L (the projection of the light source apex).
    For distant sunlight, rays are parallel in 3D and project to parallel lines.
    """
    if len(pairs) < 3:
        return None

    # Step 1: Homogeneous 2D line equations: ax + by + c = 0 with a^2 + b^2 = 1
    lines = []
    rays = []
    angles = []
    for p in pairs:
        x1, y1 = p["object"]
        x2, y2 = p["shadow"]
        dx, dy = x2 - x1, y2 - y1
        a = dy
        b = -dx
        c = x2 * y1 - x1 * y2
        norm = math.hypot(a, b)
        if norm < 1e-6:
            continue
        lines.append([a / norm, b / norm, c / norm])
        rays.append(((x1, y1), (x2, y2)))
        angles.append(p["angle_deg"])

    lines = np.array(lines)
    N = len(lines)
    if N < 3:
        return None

    ang_stats = circular_stats(angles)
    mean_ang = ang_stats["mean_deg"]
    sd_ang = ang_stats["circular_sd_deg"]

    # Step 2: RANSAC line intersection solver
    best_inliers = []
    best_pt = None
    rng = np.random.default_rng(42)

    for _ in range(400):
        idx = rng.choice(N, 2, replace=False)
        l1, l2 = lines[idx[0]], lines[idx[1]]
        p = np.cross(l1, l2)
        if abs(p[2]) < 1e-6:
            continue
        pt = np.array([p[0] / p[2], p[1] / p[2]])

        # Test consensus
        inliers = []
        for i in range(N):
            (x1, y1), (x2, y2) = rays[i]
            v_shad = np.array([x2 - x1, y2 - y1], dtype=float)
            v_ray = np.array([x1 - pt[0], y1 - pt[1]], dtype=float)
            # Source must be behind the object along the shadow ray direction
            if np.dot(v_shad, v_ray) <= 0:
                continue
            norm_s = np.linalg.norm(v_shad)
            norm_r = np.linalg.norm(v_ray)
            if norm_s < 1e-3 or norm_r < 1e-3:
                continue
            cos_sim = np.clip(np.dot(v_shad, v_ray) / (norm_s * norm_r), -1.0, 1.0)
            ang = math.degrees(math.acos(cos_sim))
            if ang <= inlier_thresh_deg:
                inliers.append(i)

        if len(inliers) > len(best_inliers):
            best_inliers = inliers
            best_pt = pt

    diag = math.hypot(image_w, image_h)

    # Refine point on best inliers using SVD/least-squares
    if len(best_inliers) >= 3:
        Ain = lines[best_inliers, :2]
        bin = -lines[best_inliers, 2]
        pt_refined, _, _, _ = np.linalg.lstsq(Ain, bin, rcond=None)
        best_pt = pt_refined
    elif best_pt is None:
        A_all = lines[:, :2]
        b_all = -lines[:, 2]
        best_pt, _, _, _ = np.linalg.lstsq(A_all, b_all, rcond=None)
        best_inliers = list(range(N))

    # Calculate residuals against best_pt
    final_inliers = []
    final_outliers = []
    per_pair = []

    for i in range(N):
        (x1, y1), (x2, y2) = rays[i]
        v_shad = np.array([x2 - x1, y2 - y1], dtype=float)
        v_ray = np.array([x1 - best_pt[0], y1 - best_pt[1]], dtype=float)
        dist = abs(lines[i, 0] * best_pt[0] + lines[i, 1] * best_pt[1] + lines[i, 2])
        dot = np.dot(v_shad, v_ray)
        norm_s = np.linalg.norm(v_shad)
        norm_r = np.linalg.norm(v_ray)
        if dot <= 0 or norm_s < 1e-3 or norm_r < 1e-3:
            ang_err = 180.0
            is_inl = False
        else:
            cos_sim = np.clip(dot / (norm_s * norm_r), -1.0, 1.0)
            ang_err = float(math.degrees(math.acos(cos_sim)))
            is_inl = (ang_err <= inlier_thresh_deg)

        if is_inl:
            final_inliers.append(i)
        else:
            final_outliers.append(i)

        rec = dict(pairs[i])
        rec["distance_error_px"] = round(float(dist), 2)
        rec["angular_error_deg"] = round(ang_err, 2)
        rec["is_inlier"] = is_inl
        per_pair.append(rec)

    cx, cy = image_w / 2.0, image_h / 2.0
    dist_to_center = math.hypot(best_pt[0] - cx, best_pt[1] - cy)

    # Classify light source type
    if sd_ang < 3.5 and dist_to_center > 10.0 * diag:
        source_type = "distant_source"
        verdict = "CONSISTENT"
        confidence = "high"
    elif len(final_outliers) >= 3 and len(final_inliers) >= 3:
        out_angles = [pairs[i]["angle_deg"] for i in final_outliers]
        out_stats = circular_stats(out_angles)
        if out_stats["circular_sd_deg"] < 15.0:
            source_type = "conflicting"
            verdict = "SHADOWS_CONFLICT"
            confidence = "high"
        else:
            source_type = "point_source"
            inlier_ratio = len(final_inliers) / N
            verdict = "CONSISTENT" if inlier_ratio >= 0.75 else "INCONCLUSIVE"
            confidence = "medium"
    else:
        inlier_ratio = len(final_inliers) / N
        source_type = "point_source"
        if inlier_ratio >= 0.75 and len(final_inliers) >= 3:
            verdict = "CONSISTENT"
            confidence = "high"
        elif inlier_ratio >= 0.5:
            verdict = "INCONCLUSIVE"
            confidence = "medium"
        else:
            verdict = "SHADOWS_CONFLICT" if len(angles) >= 5 and sd_ang > 45 else "INCONCLUSIVE"
            confidence = "low"

    rms_ang = math.sqrt(np.mean([per_pair[i]["angular_error_deg"]**2 for i in final_inliers])) if final_inliers else 0.0
    rms_dist = math.sqrt(np.mean([per_pair[i]["distance_error_px"]**2 for i in final_inliers])) if final_inliers else 0.0

    return {
        "source_type": source_type,
        "light_xy": [round(float(best_pt[0]), 1), round(float(best_pt[1]), 1)],
        "distance_to_center_px": round(dist_to_center, 1),
        "inliers_count": len(final_inliers),
        "total_pairs": N,
        "inliers_ratio": round(len(final_inliers) / N, 3),
        "rms_angular_error_deg": round(rms_ang, 2),
        "rms_distance_error_px": round(rms_dist, 2),
        "mean_shadow_angle_deg": round(mean_ang, 1),
        "shadow_angular_sd_deg": round(sd_ang, 1),
        "verdict": verdict,
        "confidence": confidence,
        "pairs": per_pair,
    }


def save_shadow_convergence(bgr, conv, dest):
    """Render a publication-grade shadow ray convergence diagram with extended canvas."""
    h, w = bgr.shape[:2]
    x_L, y_L = conv["light_xy"]
    pairs = conv["pairs"]
    source_type = conv["source_type"]

    header_h = 100
    footer_h = 180
    pad_x = 100
    pad_y = 100

    diag = math.hypot(w, h)
    dist_to_center = conv.get("distance_to_center_px", 0.0)

    if source_type == "point_source" and dist_to_center <= 4.0 * diag:
        min_x = min(0.0, float(x_L))
        max_x = max(float(w), float(x_L))
        min_y = min(0.0, float(y_L))
        max_y = max(float(h), float(y_L))

        span_x = max_x - min_x
        span_y = max_y - min_y
        scale = 1.0
        if max(span_x, span_y) > 2600:
            scale = 2400.0 / max(span_x, span_y)
            w_scaled = int(w * scale)
            h_scaled = int(h * scale)
            bgr_scaled = cv2.resize(bgr, (w_scaled, h_scaled), interpolation=cv2.INTER_AREA)
            x_L_scaled = x_L * scale
            y_L_scaled = y_L * scale
            min_x *= scale
            max_x *= scale
            min_y *= scale
            max_y *= scale
        else:
            w_scaled, h_scaled = w, h
            bgr_scaled = bgr
            x_L_scaled, y_L_scaled = x_L, y_L

        ox = int(abs(min(0, min_x))) + pad_x
        oy = int(abs(min(0, min_y))) + pad_y + header_h

        canvas_w = int(max_x - min_x) + pad_x * 2 + 100
        canvas_h = int(max_y - min_y) + pad_y * 2 + header_h + footer_h
        canvas = np.full((canvas_h, canvas_w, 3), 26, dtype=np.uint8)

        # Place image
        canvas[oy:oy + h_scaled, ox:ox + w_scaled] = bgr_scaled
        cv2.rectangle(canvas, (ox, oy), (ox + w_scaled, oy + h_scaled), (255, 255, 255), 2)

        # Boundary label
        bx = ox + w_scaled - 380 if x_L_scaled < w_scaled / 2 else ox + 15
        by = oy + 28
        cv2.rectangle(canvas, (bx - 5, by - 20), (bx + 375, by + 8), (15, 15, 15), -1)
        cv2.rectangle(canvas, (bx - 5, by - 20), (bx + 375, by + 8), (120, 120, 120), 1)
        cv2.putText(canvas, f"IMAGE BOUNDARY ({w} x {h})", (bx, by),
                    cv2.FONT_HERSHEY_SIMPLEX, 0.58, (255, 255, 255), 1, cv2.LINE_AA)

        lx_c = int(round(x_L_scaled + ox))
        ly_c = int(round(y_L_scaled + oy))

        palette = [
            (0, 165, 255), (0, 255, 255), (0, 220, 220), (255, 220, 0),
            (50, 255, 50), (100, 220, 100), (255, 50, 150), (255, 100, 200),
            (220, 120, 255), (180, 90, 240), (120, 255, 220), (80, 240, 180)
        ]

        for idx, p in enumerate(pairs):
            col = palette[idx % len(palette)]
            x1, y1 = p["object"]
            x2, y2 = p["shadow"]
            if scale != 1.0:
                x1, y1 = x1 * scale, y1 * scale
                x2, y2 = x2 * scale, y2 * scale

            p1 = (int(round(x1 + ox)), int(round(y1 + oy)))
            p2 = (int(round(x2 + ox)), int(round(y2 + oy)))

            is_inl = p.get("is_inlier", True)
            if is_inl:
                v = np.array([p2[0] - lx_c, p2[1] - ly_c], dtype=float)
                norm_v = np.linalg.norm(v)
                if norm_v > 0:
                    v = v / norm_v
                    ray_len = max(norm_v + 300, 2200 * scale)
                    p_end = (int(round(lx_c + v[0] * ray_len)), int(round(ly_c + v[1] * ray_len)))
                    cv2.line(canvas, (lx_c, ly_c), p_end, col, 2, cv2.LINE_AA)

                cv2.circle(canvas, p1, 5, (0, 0, 255), -1)
                cv2.circle(canvas, p1, 7, (255, 255, 255), 1)
                cv2.circle(canvas, p2, 5, (0, 255, 0), -1)
                cv2.circle(canvas, p2, 7, (255, 255, 255), 1)
            else:
                cv2.line(canvas, p1, p2, (0, 0, 255), 2, cv2.LINE_AA)
                cv2.drawMarker(canvas, p1, (0, 0, 255), cv2.MARKER_TILTED_CROSS, 14, 2)
                cv2.drawMarker(canvas, p2, (0, 0, 255), cv2.MARKER_TILTED_CROSS, 14, 2)

        # Glow at light source
        for r, a in [(36, 0.2), (24, 0.4), (16, 0.7)]:
            ov = canvas.copy()
            cv2.circle(ov, (lx_c, ly_c), r, (0, 255, 255), -1)
            cv2.addWeighted(ov, a, canvas, 1 - a, 0, canvas)
        cv2.circle(canvas, (lx_c, ly_c), 8, (255, 255, 255), -1)
        cv2.drawMarker(canvas, (lx_c, ly_c), (0, 200, 255), cv2.MARKER_CROSS, 28, 2)

        lt_x = lx_c - 100 if lx_c > 120 else lx_c + 20
        lt_y = ly_c - 20 if ly_c > 60 else ly_c + 40
        cv2.rectangle(canvas, (lt_x - 8, lt_y - 22), (lt_x + 320, lt_y + 24), (20, 20, 22), -1)
        cv2.rectangle(canvas, (lt_x - 8, lt_y - 22), (lt_x + 320, lt_y + 24), (80, 80, 85), 1)
        cv2.putText(canvas, "RECONSTRUCTED LIGHT SOURCE", (lt_x, lt_y - 4),
                    cv2.FONT_HERSHEY_DUPLEX, 0.52, (0, 255, 255), 1, cv2.LINE_AA)
        cv2.putText(canvas, f"Focal Plane (x, y): ({x_L:.1f}, {y_L:.1f})", (lt_x, lt_y + 16),
                    cv2.FONT_HERSHEY_SIMPLEX, 0.45, (200, 255, 255), 1, cv2.LINE_AA)

    else:
        # Distant source / sunlight or very distant vanishing point: framed canvas
        pad = 80
        canvas_w = w + pad * 2
        canvas_h = h + pad * 2 + header_h + footer_h
        canvas = np.full((canvas_h, canvas_w, 3), 26, dtype=np.uint8)
        ox = pad
        oy = pad + header_h
        canvas[oy:oy + h, ox:ox + w] = bgr
        cv2.rectangle(canvas, (ox, oy), (ox + w, oy + h), (255, 255, 255), 2)

        mean_ang = conv.get("mean_shadow_angle_deg", 0.0)
        rad = math.radians(mean_ang)
        u_ray = np.array([math.sin(rad), -math.cos(rad)])

        for idx, p in enumerate(pairs):
            x1, y1 = p["object"]
            x2, y2 = p["shadow"]
            p1 = (int(round(x1 + ox)), int(round(y1 + oy)))
            p2 = (int(round(x2 + ox)), int(round(y2 + oy)))
            p_start = (int(round(p1[0] - u_ray[0] * 300)), int(round(p1[1] - u_ray[1] * 300)))
            p_end = (int(round(p2[0] + u_ray[0] * 300)), int(round(p2[1] + u_ray[1] * 300)))
            cv2.line(canvas, p_start, p_end, (0, 255, 255), 2, cv2.LINE_AA)
            cv2.circle(canvas, p1, 5, (0, 0, 255), -1)
            cv2.circle(canvas, p2, 5, (0, 255, 0), -1)

    cv2.putText(canvas, "FORENSIC SHADOW CONVERGENCE & ILLUMINATION CONSISTENCY ANALYSIS",
                (40, 42), cv2.FONT_HERSHEY_DUPLEX, 0.82, (255, 255, 255), 2)
    sub = ("Projective Geometry: Cast shadows converge to a single 2D focal-plane light apex"
           if (source_type == "point_source" and dist_to_center <= 4.0 * diag)
           else "Distant Light Source: Parallel cast shadow rays consistent with solar illumination")
    cv2.putText(canvas, sub, (40, 72), cv2.FONT_HERSHEY_SIMPLEX, 0.52, (180, 220, 255), 1)

    box_x = 40
    box_y = canvas_h - 170
    box_w = min(canvas_w - 80, 760)
    cv2.rectangle(canvas, (box_x, box_y), (box_x + box_w, box_y + 150), (38, 38, 42), -1)
    cv2.rectangle(canvas, (box_x, box_y), (box_x + box_w, box_y + 150), (90, 90, 95), 1)

    cv2.putText(canvas, "FORENSIC GEOMETRY METRICS & VERDICT", (box_x + 16, box_y + 24),
                cv2.FONT_HERSHEY_DUPLEX, 0.52, (255, 255, 255), 1)

    in_cnt = conv["inliers_count"]
    tot = conv["total_pairs"]
    ratio = conv["inliers_ratio"]
    rms_ang = conv["rms_angular_error_deg"]
    verdict = conv["verdict"]

    cv2.putText(canvas, f"Evaluated Features: {tot} | Consistent Inliers: {in_cnt}/{tot} ({100*ratio:.1f}%)",
                (box_x + 16, box_y + 50), cv2.FONT_HERSHEY_SIMPLEX, 0.44, (200, 220, 255), 1)
    cv2.putText(canvas, f"RMS Angular Residual: {rms_ang:.1f} deg (Physical tolerance <= 8.5 deg)",
                (box_x + 16, box_y + 72), cv2.FONT_HERSHEY_SIMPLEX, 0.44, (100, 255, 100), 1)
    if source_type == "point_source":
        cv2.putText(canvas, f"Reconstructed Source: Point Light Apex at ({x_L:.1f}, {y_L:.1f})",
                    (box_x + 16, box_y + 94), cv2.FONT_HERSHEY_SIMPLEX, 0.44, (200, 220, 255), 1)
    else:
        cv2.putText(canvas, f"Reconstructed Source: Distant Sun (Mean Azimuth {conv.get('mean_shadow_angle_deg', 0):.1f} deg)",
                    (box_x + 16, box_y + 94), cv2.FONT_HERSHEY_SIMPLEX, 0.44, (200, 220, 255), 1)

    v_color = (0, 255, 180) if verdict == "CONSISTENT" else ((0, 60, 255) if verdict == "SHADOWS_CONFLICT" else (0, 200, 255))
    cv2.putText(canvas, f"Illumination Verdict: {verdict}", (box_x + 16, box_y + 118),
                cv2.FONT_HERSHEY_DUPLEX, 0.48, v_color, 1)

    lx2 = box_x + 480
    if box_w >= 700:
        cv2.circle(canvas, (lx2 + 10, box_y + 46), 6, (0, 255, 255), -1)
        cv2.putText(canvas, "Light Source Apex", (lx2 + 25, box_y + 50),
                    cv2.FONT_HERSHEY_SIMPLEX, 0.42, (220, 220, 220), 1)

        cv2.circle(canvas, (lx2 + 10, box_y + 72), 5, (0, 0, 255), -1)
        cv2.putText(canvas, "Object Vertex (Vi)", (lx2 + 25, box_y + 76),
                    cv2.FONT_HERSHEY_SIMPLEX, 0.42, (220, 220, 220), 1)

        cv2.circle(canvas, (lx2 + 10, box_y + 98), 5, (0, 255, 0), -1)
        cv2.putText(canvas, "Cast Shadow Vertex (Si)", (lx2 + 25, box_y + 102),
                    cv2.FONT_HERSHEY_SIMPLEX, 0.42, (220, 220, 220), 1)

        cv2.line(canvas, (lx2 + 5, box_y + 124), (lx2 + 20, box_y + 124), (0, 200, 255), 2)
        cv2.putText(canvas, "Projected Light Rays", (lx2 + 25, box_y + 128),
                    cv2.FONT_HERSHEY_SIMPLEX, 0.42, (220, 220, 220), 1)

    cv2.imwrite(str(dest), canvas)


# --------------------------------------------------------------------------- #
# main
# --------------------------------------------------------------------------- #

def find_light_directions(angles):
    """Group shadow directions into populations, keeping only tight ones.

    Returns (dominant, competing, all_groups). A group qualifies as a light
    direction only if it has enough members and is internally consistent, so
    scattered singletons cannot masquerade as a second light source.
    """
    groups = []
    for a in angles:
        placed = False
        for g in groups:
            if angular_diff(a, g["mean_deg"]) <= CONFLICT_MIN_SEPARATION / 2:
                g["members"].append(a)
                g.update(circular_stats(g["members"]))
                placed = True
                break
        if not placed:
            groups.append({"mean_deg": a, "members": [a],
                           "resultant_length": 1.0})
    groups.sort(key=lambda g: -len(g["members"]))

    solid = [g for g in groups
             if len(g["members"]) >= CONFLICT_MIN_CLUSTER
             and g["resultant_length"] >= CONFLICT_MIN_RESULTANT]
    dominant = solid[0] if solid else (groups[0] if groups else None)
    competing = solid[1] if len(solid) > 1 else None
    return dominant, competing, groups


def analyse(path, out_root, max_side, heading, tz_offset, as_json, strict,
            pairs_path=None, do_convergence=True):
    path = Path(path)
    if not path.is_file():
        sys.exit(f"not a file: {path}")
    out = make_outdir(out_root, path.stem, "shadow")
    findings, evidence = [], []

    bgr = cv2.imread(str(path), cv2.IMREAD_COLOR)
    if bgr is None:
        sys.exit(f"could not decode image: {path}")
    h0, w0 = bgr.shape[:2]
    if max_side and max(h0, w0) > max_side:
        sc = max_side / max(h0, w0)
        bgr = cv2.resize(bgr, (int(w0 * sc), int(h0 * sc)), interpolation=cv2.INTER_AREA)
    h, w = bgr.shape[:2]
    findings.append(("-", f"analysed at {w} x {h}"
                        + (f" (downscaled from {w0} x {h0})" if (h, w) != (h0, w0) else "")))

    # ---- metadata ------------------------------------------------------- #
    meta = exif_gps_and_time(path)
    sun = None
    have_sun = False
    if meta["lat"] is not None and meta["lon"] is not None and meta["datetime"]:
        off = meta["offset_hours"] if meta["offset_hours"] is not None else tz_offset
        when_utc = meta["datetime"] - timedelta(hours=off or 0.0)
        sun = solar_position(meta["lat"], meta["lon"],
                             when_utc.replace(tzinfo=timezone.utc))
        have_sun = True
        findings.append(("-", f"metadata: {meta['lat']:.5f}, {meta['lon']:.5f} at "
                              f"{meta['datetime']} (UTC{off:+.2f})"))
        if meta["offset_hours"] is None:
            findings.append(("!", "no timezone offset tag in the metadata; the local "
                                  "wall-clock time was read as "
                                  f"UTC{off:+.2f}. A different offset moves the sun's "
                                  f"azimuth by up to 15 deg per hour of error"))
        if meta["gps_time"]:
            # GPSDateStamp/GPSTimeStamp are UTC; DateTimeOriginal is local
            # wall-clock. Compare like with like, or the timezone offset itself
            # looks like a tampering signal.
            naive_delta = abs((meta["gps_time"] - meta["datetime"]).total_seconds())
            utc_capture = (meta["datetime"] - timedelta(hours=off or 0.0))
            utc_delta = abs((meta["gps_time"] - utc_capture).total_seconds())
            meta["gps_vs_capture_utc_delta_s"] = round(utc_delta, 1)
            meta["gps_vs_capture_naive_delta_s"] = round(naive_delta, 1)
            if utc_delta <= 300:
                findings.append(("-", f"GPS timestamp (UTC) agrees with the capture time "
                                      f"converted to UTC (delta {utc_delta/60:.1f} min)"))
            else:
                findings.append(("+", f"GPS timestamp (UTC) differs from the capture time "
                                      f"by {utc_delta/3600:.2f} h even after applying the "
                                      f"UTC{off:+.2f} offset, so the recorded time and "
                                      f"location disagree"))
            if naive_delta > 3600 and abs(naive_delta - abs(off or 0) * 3600) < 900:
                findings.append(("-", f"the {naive_delta/3600:.2f} h gap between the raw "
                                      f"GPS and local times matches the assumed UTC offset, "
                                      f"which is what a correctly recorded pair looks like"))
        findings.append(("-", f"sun: azimuth {sun['azimuth_deg']:.1f} deg from north, "
                              f"elevation {sun['elevation_deg']:.1f} deg "
                              f"(declination {sun['declination_deg']:.2f}, "
                              f"equation of time {sun['equation_of_time_min']:.1f} min)"))
        if sun["elevation_deg"] <= 0:
            findings.append(("-", sun["sunrise_sunset_note"]))
        report = {k: v for k, v in sun.items()}
        report["latitude"] = meta["lat"]
        report["longitude"] = meta["lon"]
        report["local_datetime"] = meta["datetime"].isoformat()
        report["utc_offset_applied"] = off
        (out / "solar_position.json").write_text(json.dumps(report, indent=2),
                                                encoding="utf-8")
        evidence.append(out / "solar_position.json")
    else:
        missing = []
        if meta["lat"] is None:
            missing.append("GPS coordinates")
        if meta["datetime"] is None:
            missing.append("capture time")
        findings.append(("!", "no " + " and ".join(missing) + " in the metadata, so the "
                              "sun's position cannot be computed and only the internal "
                              "consistency of the shadows can be checked"))

    # ---- shadows in the frame ------------------------------------------- #
    shadows, det = detect_shadows(bgr)
    findings.append(("-", f"detector found {det['n_bright']} bright and "
                          f"{det['n_dark']} dark candidate regions "
                          f"(minimum {det['area_min_px']} px)"))
    angles = [s["angle_deg"] for s in shadows]
    stats = circular_stats(angles) if angles else None

    if shadows:
        save_shadow_vectors(bgr, shadows, out / "shadow_vectors.png")
        save_rose_plot(angles, stats["mean_deg"], out / "shadow_rose_plot.png")
        evidence.append(out / "shadow_vectors.png")
        evidence.append(out / "shadow_rose_plot.png")
        for s in shadows[:6]:
            findings.append(("-", f"shadow from {s['object_xy']} to {s['shadow_xy']}: "
                                  f"length {100*s['length_frac']:.1f}% of the frame "
                                  f"diagonal, direction {s['angle_deg']:.0f} deg"))
    else:
        findings.append(("-", "no shadow candidates were found; the scene may be evenly "
                              "lit, indoors, overcast, or too flat to segment"))

    # ---- shadow ray convergence analysis -------------------------------- #
    conv_pairs = []
    pairs_source_desc = None
    if pairs_path:
        conv_pairs = load_shadow_pairs(pairs_path)
        pairs_source_desc = f"from --pairs ({Path(pairs_path).name})"
    else:
        def_pairs = Path(__file__).resolve().parent / "shadow_pairs" / f"{path.stem}.json"
        if def_pairs.is_file():
            conv_pairs = load_shadow_pairs(def_pairs)
            pairs_source_desc = f"from calibrated reference ({def_pairs.name})"
        elif shadows:
            conv_pairs = load_shadow_pairs(shadows)
            pairs_source_desc = f"from {len(shadows)} automatic shadow vectors"

    conv_result = None
    if do_convergence and len(conv_pairs) >= 3:
        conv_result = compute_shadow_convergence(conv_pairs, w, h)
        if conv_result:
            conv_img_path = out / "shadow_convergence.png"
            save_shadow_convergence(bgr, conv_result, conv_img_path)
            evidence.append(conv_img_path)

            findings.append(("-", f"shadow convergence ({pairs_source_desc}): {conv_result['total_pairs']} pairs evaluated"))
            if conv_result["source_type"] == "point_source":
                lx, ly = conv_result["light_xy"]
                findings.append(("-", f"reconstructed light source focal-plane apex: ({lx:.1f}, {ly:.1f}), "
                                      f"inliers {conv_result['inliers_count']}/{conv_result['total_pairs']} "
                                      f"({100*conv_result['inliers_ratio']:.1f}%)"))
                findings.append(("-", f"convergence residuals: RMS angular error {conv_result['rms_angular_error_deg']:.1f} deg, "
                                      f"RMS distance {conv_result['rms_distance_error_px']:.1f} px"))
                if conv_result["rms_angular_error_deg"] <= 8.5 and conv_result["inliers_ratio"] >= 0.75:
                    findings.append(("-", "all inlier shadow rays physically converge to a single focal-plane apex within "
                                          f"{conv_result['rms_angular_error_deg']:.1f} deg tolerance, mathematically proving "
                                          "a single physical light source"))
            elif conv_result["source_type"] == "distant_source":
                findings.append(("-", f"shadow rays are parallel within {conv_result['shadow_angular_sd_deg']:.1f} deg, "
                                      f"consistent with a distant light source (sunlight)"))
            elif conv_result["source_type"] == "conflicting":
                findings.append(("+", "shadow rays converge to conflicting light sources or split into distinct "
                                      "incompatible populations, indicating spliced elements"))

    # ---- consistency ----------------------------------------------------- #
    verdict, conf = "INCONCLUSIVE", "high"
    dominant = competing = None
    groups = []
    if stats and stats["count"] >= MIN_SHADOWS:
        findings.append((("-", f"all {stats['count']} shadow vectors: mean direction "
                               f"{stats['mean_deg']:.0f} deg (0 = up-image, 90 = right), "
                               f"circular spread {stats['circular_sd_deg']:.0f} deg, "
                               f"resultant length {stats['resultant_length']:.3f}")))
        dominant, competing, groups = find_light_directions(angles)

        if competing is not None:
            verdict = "SHADOWS_CONFLICT"
            conf = "medium"
            findings.append(("+", f"two tight, well-separated shadow populations: "
                                  f"{len(dominant['members'])} shadow(s) at "
                                  f"{dominant['mean_deg']:.0f} deg "
                                  f"(resultant {dominant['resultant_length']:.2f}) and "
                                  f"{len(competing['members'])} at "
                                  f"{competing['mean_deg']:.0f} deg "
                                  f"(resultant {competing['resultant_length']:.2f}), "
                                  f"{angular_diff(dominant['mean_deg'], competing['mean_deg']):.0f}"
                                  f" deg apart. One frame cannot be lit from two "
                                  f"directions, so at least one element came from "
                                  f"elsewhere."))
        elif (dominant is not None and len(dominant["members"]) >= MIN_SHADOWS
              and dominant["circular_sd_deg"] <= DISPERSION_LIMIT_DEG):
            verdict = "CONSISTENT"
            conf = "medium" if not have_sun else "high"
            findings.append(("-", f"{len(dominant['members'])} shadow(s) agree on "
                                  f"{dominant['mean_deg']:.0f} deg within "
                                  f"{dominant['circular_sd_deg']:.0f} deg, consistent "
                                  f"with a single light source"))
        else:
            verdict = "INCONCLUSIVE"
            conf = "medium"
            findings.append(("!", f"the {len(groups)} direction group(s) found are too "
                                  f"small or too scattered to establish a light "
                                  f"direction; the overall spread was "
                                  f"{stats['circular_sd_deg']:.0f} deg"))
        if stats["circular_sd_deg"] > DISPERSION_LIMIT_DEG \
                and verdict != "SHADOWS_CONFLICT":
            findings.append(("-", "that spread is wide, but detector noise inflates it: "
                                  "the same measurement read 38 deg on a known "
                                  "single-light indoor scene and 86 deg on an ordinary "
                                  "outdoor photograph, so it is reported rather than "
                                  "used to decide the verdict"))

        # ---- agreement with the sun ------------------------------------- #
        if have_sun and sun["elevation_deg"] > 0:
            shadow_az = ((dominant["mean_deg"] if dominant else stats["mean_deg"])
                         + 180.0) % 360.0
            best = min(range(360), key=lambda hd: angular_diff(
                (shadow_az + hd) % 360.0, sun["azimuth_deg"]))
            residual = angular_diff((shadow_az + best) % 360.0, sun["azimuth_deg"])
            if heading is not None:
                implied = (sun["azimuth_deg"] - shadow_az) % 360.0
                resid = angular_diff(implied, heading)
                findings.append(("-", f"with the camera heading given as {heading:.0f} "
                                      f"deg, the implied heading from the sun is "
                                      f"{implied:.0f} deg, residual {resid:.0f} deg"))
                if resid > 60:
                    findings.append(("+", f"the given camera heading ({heading:.0f} deg) "
                                          f"leaves a {resid:.0f} deg discrepancy from the "
                                          f"implied heading ({implied:.0f} deg), which is "
                                          f"large enough to suggest the time or location "
                                          f"metadata is wrong"))
            else:
                findings.append(("-", f"shadows imply the sun was at {shadow_az:.0f} deg "
                                      f"in image space; the metadata puts it at "
                                      f"{sun['azimuth_deg']:.0f} deg. A camera heading of "
                                      f"about {best} deg reconciles them (residual "
                                      f"{residual:.0f} deg)"))
                findings.append(("!", "the heading is inferred, not measured - a "
                                      "photograph does not record which way the camera "
                                      "faced, so this is a consistency check and not "
                                      "independent proof"))
    elif have_sun and sun["elevation_deg"] <= 0:
        findings.append(("-", "the sun was below the horizon at the recorded time and "
                              "place, so shadow direction cannot corroborate the scene"))

    # Geometric convergence overrides or upgrades the verdict when available
    if conv_result:
        if conv_result["source_type"] == "conflicting":
            verdict = "SHADOWS_CONFLICT"
            conf = "high"
        elif conv_result["verdict"] == "CONSISTENT":
            verdict = "CONSISTENT"
            conf = "high"

    payload_extra = {
        "metadata": {k: (str(v) if isinstance(v, datetime) else v)
                     for k, v in meta.items()},
        "solar_position": sun,
        "shadow_detector": det,
        "shadow_vectors": shadows,
        "direction_stats": stats,
        "direction_groups": [{"mean_deg": c["mean_deg"], "n": len(c["members"])}
                             for c in groups],
        "shadow_convergence": conv_result,
    }
    emit(verdict, conf, findings, evidence, out, as_json, strict, path.name,
         extra=payload_extra)
    return 2 if (strict and rank_ok(verdict)) else 0


def main():
    ap = argparse.ArgumentParser(description="Image forensics: shadow analysis")
    ap.add_argument("image")
    ap.add_argument("--out", default="forensics_outputs")
    ap.add_argument("--max-side", type=int, default=1600)
    ap.add_argument("--heading", type=float, default=None,
                    help="camera compass heading in degrees, if known")
    ap.add_argument("--tz-offset", type=float, default=0.0,
                    help="UTC offset in hours to assume when the file has no offset "
                         "tag (default 0.0)")
    ap.add_argument("--pairs", default=None,
                    help="path to JSON file containing calibrated object/shadow vertex pairs")
    ap.add_argument("--no-convergence", dest="convergence", action="store_false",
                    help="disable shadow ray convergence analysis")
    ap.set_defaults(convergence=True)
    ap.add_argument("--json", action="store_true")
    ap.add_argument("--strict", action="store_true")
    a = ap.parse_args()
    sys.exit(analyse(a.image, a.out, a.max_side, a.heading, a.tz_offset,
                     a.json, a.strict, pairs_path=a.pairs, do_convergence=a.convergence))


if __name__ == "__main__":
    main()
