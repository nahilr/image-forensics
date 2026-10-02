#!/usr/bin/env python3
"""
04 - Keypoint Based Matching  (Investigative Approach #4, ImageForensics.pdf)

Finds distinctive keypoints with SIFT, describes each with a descriptor
("fingerprint") and matches those descriptors to locate duplicated or
spliced content.

Two modes:

  Copy-move (intra-image)   the default. Keypoints are matched against other
      keypoints in the *same* image. A cloned region matches another part of the
      same picture, which is invisible to a comparison against an external
      reference. Matches are then reduced to a displacement histogram, because a
      real clone produces a coherent, repeated shift while incidental matches
      scatter. This is what a raw match count cannot tell you.

  Pairwise (--compare)     matches one image against another and fits a
      homography, which establishes that two files show the same scene and, via
      the difference map, where they diverge.

Note on the deck's SURF comparison: SURF is patented and was removed from
opencv-python's default build, so it is not available here. SIFT is the stronger
of the two on complex scenes anyway, which is the trade-off the deck describes.

Usage
    python 04_keypoint_matching.py IMAGE [--compare OTHER]
                                         [--ratio 0.75] [--min-matches 15]
                                         [--out DIR] [--json] [--strict]

Verdicts
    COPY_MOVE_DETECTED      a coherent, repeated displacement links two regions
    MATCHED_TO_REFERENCE    same scene as the comparison image (not itself tampering)
    DIFFERENT_SCENE         the comparison image shares no geometry
    NO_TAMPER_SIGNAL        no duplication and no geometric match
    INCONCLUSIVE            too few keypoints to judge
"""

import argparse
import json
import sys
from pathlib import Path

import cv2
import numpy as np

# Lowe ratio: a good match is much closer to its best alternative than to the
# next one. Higher is stricter.
DEFAULT_RATIO = 0.75
# Matches closer together than this fraction of the frame are neighbours, not clones.
MIN_SEP_FRAC = 0.02
# A cluster must hold at least this many matches to be a clone rather than noise.
MIN_CLUSTER = 12
# ...and to be *declared* a clone it must clear both of these.
#
# Thresholds calibrated on the supplied set, where the ground truth is known: only
# img9.jpg contains a real duplication (two red-dress performers). Its cluster
# holds 144 inliers and spans 48% of the frame. Every other candidate was
# self-similarity in repeating texture - building windows in IMG5.JPG (13
# inliers, 2.2%), document typography in img2.jpg (26, 13.9%), wool in img3.jpg
# (98, 13.3%) and gravel in IMG6.jpg (206, 2.0%).
#
# Inlier count alone is not enough - gravel produced more inliers than the true
# clone - and the repeated-texture clusters are not reliably separable by match
# density or convex-hull fill either. The combination is what separates them, and
# the area requirement is the part that carries it: a duplicated pair that spans
# a large part of the frame is a pasted object, not a texture.
DECLARE_MIN_INLIERS = 30
DECLARE_MIN_AREA_FRAC = 0.20
# Homography inliers required to call two images the same scene. Calibrated on
# the supplied set: the two genuine same-scene pairs produced 26172 and 658
# inliers, while unrelated images produced 3 to 6. The original threshold of 12
# sat inside that noise and reported unrelated pairs as matching.
PAIR_MIN_INLIERS = 30
# Displacements are binned to this many pixels when grouping shift modes.
DISP_BIN = 10
# The dominant mode must beat the next *distinct* one by this factor.
MODE_DOMINANCE = 2.0
# Keypoints below this count mean there is not enough texture to match on.
MIN_KEYPOINTS = 60

LIMITATIONS = [
    "A copy-move finding means two regions are near-identical. It does not by",
    "  itself distinguish deliberate forgery from legitimate repetition - tiled",
    "  architecture, uniform fabric, foliage and crowd scenes all repeat.",
    "A pure translation is found reliably; a rotated, scaled or mirrored clone is",
    "  much harder, and a clone that was subsequently blurred or re-noised to match",
    "  its surroundings may not be found at all.",
    "Smooth or low-texture regions produce no keypoints, so a clone placed there",
    "  is invisible to this method.",
    "The declaration thresholds (30 inliers, 20% of the frame) were calibrated on",
    "  a small set and deliberately favour precision over recall. A clone smaller",
    "  than 20% of the frame is reported as a candidate but not declared, because",
    "  on this set repeating texture produced the same signature.",
    "For pairwise mode, a geometric match proves the two files share a scene. It is",
    "  not evidence that either is authentic, and two crops of one photo will match.",
]


# --------------------------------------------------------------------------- #
# shared helpers (these scripts are intentionally standalone)
# --------------------------------------------------------------------------- #

def rank_ok(v):
    return v in ("TAMPERED", "LIKELY_TAMPERED", "COPY_MOVE_DETECTED")


def _jsonable(obj):
    """Strip the numpy arrays and private members used for drawing.

    Cluster records carry their match points in `_members` as numpy arrays so
    the overlay can be drawn; those must not reach the JSON output.
    """
    if isinstance(obj, dict):
        return {k: _jsonable(v) for k, v in obj.items() if not k.startswith("_")}
    if isinstance(obj, (list, tuple)):
        return [_jsonable(v) for v in obj]
    if isinstance(obj, np.ndarray):
        return obj.tolist()
    if isinstance(obj, (np.integer,)):
        return int(obj)
    if isinstance(obj, (np.floating,)):
        return float(obj)
    return obj


def make_outdir(root, stem, name):
    d = Path(root) / stem / name
    d.mkdir(parents=True, exist_ok=True)
    return d


def emit(verdict, confidence, findings, evidence, out, as_json, strict, image_name,
          extra=None):
    payload = {
        "analysis": "keypoint_matching",
        "script": Path(__file__).name,
        "image": image_name,
        "verdict": verdict,
        "confidence": confidence,
        "findings": [f"{t} {m}" for t, m in findings],
        "evidence": [str(e) for e in evidence],
        "limitations": LIMITATIONS,
    }
    if extra:
        payload.update(_jsonable(extra))
    if as_json:
        (out / "verdict.json").write_text(
            json.dumps(payload, indent=2, default=str), encoding="utf-8")
    colour = {"COPY_MOVE_DETECTED": "\033[1;31m", "TAMPERED": "\033[1;31m",
              "MATCHED_TO_REFERENCE": "\033[1;33m", "DIFFERENT_SCENE": "\033[1;33m",
              "NO_TAMPER_SIGNAL": "\033[1;32m", "INCONCLUSIVE": "\033[1;35m"}
    c = colour.get(verdict, "") if sys.stdout.isatty() else ""
    r = "\033[0m" if sys.stdout.isatty() else ""
    print("=" * 74)
    print(f"  KEYPOINT MATCHING   {image_name}")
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


def load_gray(path, max_side):
    bgr = cv2.imread(str(path), cv2.IMREAD_COLOR)
    if bgr is None:
        return None, None
    h, w = bgr.shape[:2]
    if max_side and max(h, w) > max_side:
        sc = max_side / max(h, w)
        bgr = cv2.resize(bgr, (int(w * sc), int(h * sc)), interpolation=cv2.INTER_AREA)
    return bgr, cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY)


def sift_features(gray, nfeatures=0):
    sift = cv2.SIFT_create(nfeatures=nfeatures)
    kp, des = sift.detectAndCompute(gray, None)
    return kp, des


# --------------------------------------------------------------------------- #
# copy-move
# --------------------------------------------------------------------------- #

def copy_move(kp, des, shape, ratio, min_matches):
    """Self-match, then look for a coherent displacement mode."""
    h, w = shape[:2]
    if des is None or len(kp) < 4:
        return None
    bf = cv2.BFMatcher()
    knn = bf.knnMatch(des, des, k=3)

    min_sep = MIN_SEP_FRAC * min(h, w)
    pairs = []
    for mlist in knn:
        v = [m for m in mlist if m.queryIdx != m.trainIdx]
        if len(v) < 2:
            continue
        m, n = v[0], v[1]
        if m.distance >= ratio * n.distance:
            continue
        p = np.array(kp[m.queryIdx].pt, dtype=np.float64)
        q = np.array(kp[m.trainIdx].pt, dtype=np.float64)
        d = q - p
        if np.hypot(d[0], d[1]) < min_sep:
            continue
        pairs.append({"p": p, "q": q, "dx": float(d[0]), "dy": float(d[1]),
                      "dist": float(m.distance)})
    if not pairs:
        return {"candidate_pairs": 0, "clusters": [], "keypoints": len(kp)}

    # Displacement clustering. A clone gives a sharp concentration of shifts;
    # incidental matches scatter. Binning alone was not enough: the same physical
    # duplication lands in several neighbouring bins (310, 320 and 325 px) and in
    # both directions, so exact bin equality split one clone into three rival
    # "modes" and none of them looked dominant. Grouping vectors by proximity,
    # with +/- folded together, recovers it.
    def canon(p):
        # +v and -v describe the same duplicated pair, so fold to a half-plane
        # and swap p, q so member displacements point in the same direction for RANSAC
        dx, dy = p["dx"], p["dy"]
        if dx < 0 or (dx == 0 and dy < 0):
            return {"p": p["q"], "q": p["p"], "dx": -dx, "dy": -dy, "dist": p["dist"]}
        return p

    tol = DISP_BIN * 1.5
    groups = []          # each: {"centre": (x, y), "members": [...]}
    for p in pairs:
        cp = canon(p)
        vx, vy = cp["dx"], cp["dy"]
        best_g, best_d = None, None
        for g in groups:
            d = np.hypot(g["centre"][0] - vx, g["centre"][1] - vy)
            if d <= tol and (best_d is None or d < best_d):
                best_g, best_d = g, d
        if best_g is None:
            groups.append({"centre": (vx, vy), "members": [cp]})
        else:
            best_g["members"].append(cp)
            cx = float(np.mean([m["dx"] for m in best_g["members"]]))
            cy = float(np.mean([m["dy"] for m in best_g["members"]]))
            best_g["centre"] = (cx, cy)
    groups.sort(key=lambda g: -len(g["members"]))

    clusters = []
    for g in groups:
        members = g["members"]
        if len(members) < min_matches:
            continue
        bx = int(round(g["centre"][0] / DISP_BIN)) * DISP_BIN
        by = int(round(g["centre"][1] / DISP_BIN)) * DISP_BIN

        src = np.float32([m["p"] for m in members])
        dst = np.float32([m["q"] for m in members])
        # a clone is a translation, so fit exactly that first
        shift, inliers = cv2.estimateAffinePartial2D(
            src, dst, method=cv2.RANSAC, ransacReprojThreshold=3.0,
            maxIters=5000, confidence=0.995)
        n_in = int(inliers.sum()) if inliers is not None else 0
        rec = {
            "displacement": [bx, by],
            "displacement_px": [round(float(np.median([m["dx"] for m in members])), 1),
                                round(float(np.median([m["dy"] for m in members])), 1)],
            "members": len(members),
            "ransac_inliers": n_in,
            "inlier_ratio": round(n_in / max(len(members), 1), 3),
            "magnitude_px": round(float(np.hypot(bx, by)), 1),
        }
        if shift is not None:
            rec["fitted_translation"] = [round(float(shift[0, 2]), 2),
                                         round(float(shift[1, 2]), 2)]
            rec["fitted_rotation_deg"] = round(
                float(np.degrees(np.arctan2(shift[1, 0], shift[0, 0]))), 3)
        kept = [m for m, keep in zip(members, inliers.ravel())] if inliers is not None \
            else members
        rec["_members"] = kept
        rec["area_frac"] = cluster_area(kept, (h, w))
        clusters.append(rec)

    clusters.sort(key=lambda r: -r["ransac_inliers"])
    # Dominance is judged against the next *distinct* clone, so one duplication
    # appearing at several slightly different shifts does not dilute itself.
    distinct = [c for c in clusters
                if abs(abs(c["displacement"][0]) - abs(clusters[0]["displacement"][0]))
                > DISP_BIN * 2 or
                abs(abs(c["displacement"][1]) - abs(clusters[0]["displacement"][1]))
                > DISP_BIN * 2] if clusters else []
    top = clusters[0]["ransac_inliers"] if clusters else 0
    second = distinct[0]["ransac_inliers"] if distinct else 0
    return {
        "keypoints": len(kp),
        "candidate_pairs": len(pairs),
        "clusters": clusters,
        "dominance": round(top / max(second, 1), 2),
        "distinct_competing_modes": len(distinct),
        "mode_is_dominant": bool(clusters and top >= MODE_DOMINANCE * max(second, 1)),
    }


def cluster_area(members, shape):
    """Fraction of the frame covered by the two halves of a clone pair."""
    h, w = shape
    if not members:
        return 0.0
    pts = np.array([m["p"] for m in members] + [m["q"] for m in members])
    x0, y0 = pts.min(axis=0)
    x1, y1 = pts.max(axis=0)
    return round(float((x1 - x0) * (y1 - y0)) / float(h * w), 4)


# --------------------------------------------------------------------------- #
# proof images
# --------------------------------------------------------------------------- #

def save_keypoints(bgr, kp, dest):
    img = bgr.copy()
    for p in kp:
        cv2.circle(img, (int(p.pt[0]), int(p.pt[1])), 2, (0, 255, 255), -1)
    cv2.imwrite(str(dest), img)


def save_copymove_overlay(bgr, kp, members, dest, label):
    """Match lines between the two copies, plus boxes around each."""
    img = bgr.copy()
    for m in members:
        p = (int(m["p"][0]), int(m["p"][1]))
        q = (int(m["q"][0]), int(m["q"][1]))
        cv2.line(img, p, q, (0, 0, 255), 1, cv2.LINE_AA)
    for side in ("p", "q"):
        pts = np.array([m[side] for m in members])
        if not len(pts):
            continue
        x0, y0 = pts.min(axis=0).astype(int)
        x1, y1 = pts.max(axis=0).astype(int)
        cv2.rectangle(img, (x0, y0), (x1, y1), (0, 255, 255), 2)
    # darken so the overlay reads clearly
    out = cv2.addWeighted(img, 0.45, (bgr.astype(np.float32) * 0.55).astype(np.uint8), 0.55, 0)
    cv2.putText(out, label, (10, 26), cv2.FONT_HERSHEY_SIMPLEX, 0.7, (0, 255, 255), 2)
    cv2.imwrite(str(dest), out)


def save_displacement_histogram(pairs, dest, w=520, h=340):
    img = np.full((h, w, 3), 24, np.uint8)
    if not pairs:
        cv2.imwrite(str(dest), img)
        return
    xs = [p["dx"] for p in pairs]
    ys = [p["dy"] for p in pairs]
    lim = max(max(abs(min(xs)), abs(max(xs))), max(abs(min(ys)), abs(max(ys))), 1)
    scale = (min(w, h) / 2 - 24) / lim
    cx, cy = w // 2, h // 2
    cv2.circle(img, (cx, cy), 4, (90, 90, 90), -1)
    for p in pairs:
        x = int(cx + p["dx"] * scale)
        y = int(cy - p["dy"] * scale)
        if 0 <= x < w and 0 <= y < h:
            cv2.circle(img, (x, y), 2, (80, 200, 255), -1)
    cv2.line(img, (cx, 0), (cx, h), (60, 60, 60), 1)
    cv2.line(img, (0, cy), (w, cy), (60, 60, 60), 1)
    cv2.putText(img, "self-match displacements (px)", (10, 22),
                cv2.FONT_HERSHEY_SIMPLEX, 0.5, (230, 230, 230), 1, cv2.LINE_AA)
    cv2.putText(img, f"+x right, +y up   span +-{int(lim)} px", (10, h - 12),
                cv2.FONT_HERSHEY_SIMPLEX, 0.42, (150, 150, 150), 1, cv2.LINE_AA)
    cv2.imwrite(str(dest), img)


# --------------------------------------------------------------------------- #
# pairwise
# --------------------------------------------------------------------------- #

def pairwise(a_gray, b_gray, ratio, min_inliers, out, a_name, b_name):
    ka, da = sift_features(a_gray)
    kb, db = sift_features(b_gray)
    res = {"image_a": a_name, "image_b": b_name,
           "keypoints_a": len(ka) if ka else 0,
           "keypoints_b": len(kb) if kb else 0}
    if da is None or db is None or len(ka) < 4 or len(kb) < 4:
        res["verdict"] = "INCONCLUSIVE"
        res["note"] = "not enough keypoints in one of the images"
        return res, None

    bf = cv2.BFMatcher()
    knn = bf.knnMatch(da, db, k=2)
    good = [m for m, n in knn if m.distance < ratio * n.distance]
    res["good_matches"] = len(good)

    H = None
    inl = 0
    if len(good) >= 4:
        pa = np.float32([ka[m.queryIdx].pt for m in good])
        pb = np.float32([kb[m.trainIdx].pt for m in good])
        H, mask = cv2.findHomography(pa, pb, cv2.RANSAC, 5.0)
        inl = int(mask.sum()) if mask is not None else 0
    res["homography_inliers"] = inl
    res["inlier_ratio"] = round(inl / max(len(good), 1), 3)
    res["min_inliers"] = min_inliers
    res["verdict"] = "MATCHED_TO_REFERENCE" if inl >= min_inliers else "DIFFERENT_SCENE"

    if H is not None and inl >= min_inliers:
        ha, wa = a_gray.shape[:2]
        hb, wb = b_gray.shape[:2]
        # warp b onto a, then diff: bright areas are where the two disagree
        H_inv = np.linalg.inv(H)
        warped = cv2.warpPerspective(b_gray, H_inv, (wa, ha),
                                     flags=cv2.INTER_LINEAR)
        valid = cv2.warpPerspective(np.full((hb, wb), 255, np.uint8), H_inv, (wa, ha),
                                    flags=cv2.INTER_NEAREST)
        d = cv2.absdiff(a_gray.astype(np.float32), warped.astype(np.float32))
        d[valid == 0] = 0
        p = float(np.percentile(d, 99.5))
        vis = np.clip(d * (255.0 / max(p, 1.0)), 0, 255).astype(np.uint8)
        cv2.imwrite(str(out / "pairwise_diffmap.png"),
                    cv2.applyColorMap(vis, cv2.COLORMAP_JET))
        res["diff_mean"] = round(float(d[valid > 0].mean()) if (valid > 0).any() else 0.0, 4)
        res["diff_p99_5"] = round(p, 3)

        # match overlay
        vis2 = cv2.cvtColor(a_gray, cv2.COLOR_GRAY2BGR)
        for m, keep in zip(good, (mask.ravel() if mask is not None
                                  else np.ones(len(good), bool))):
            if not keep:
                continue
            p0 = ka[m.queryIdx].pt
            pt_b = np.array([kb[m.trainIdx].pt[0], kb[m.trainIdx].pt[1], 1.0], dtype=np.float64)
            pt_proj = np.dot(H_inv, pt_b)
            if abs(pt_proj[2]) > 1e-9:
                q0 = (pt_proj[0] / pt_proj[2], pt_proj[1] / pt_proj[2])
                cv2.line(vis2, (int(round(p0[0])), int(round(p0[1]))),
                         (int(round(q0[0])), int(round(q0[1]))),
                         (0, 0, 255), 1, cv2.LINE_AA)
        cv2.imwrite(str(out / "pairwise_matches.png"), vis2)
    return res, H


# --------------------------------------------------------------------------- #
# main
# --------------------------------------------------------------------------- #

def analyse(path, out_root, compare, ratio, min_matches, max_side, as_json, strict):
    path = Path(path)
    if not path.is_file():
        sys.exit(f"not a file: {path}")
    out = make_outdir(out_root, path.stem, "keypoint")
    findings, evidence = [], []
    extra = {}

    bgr, gray = load_gray(path, max_side)
    if gray is None:
        sys.exit(f"could not decode image: {path}")
    h, w = gray.shape[:2]
    orig = cv2.imread(str(path), cv2.IMREAD_COLOR)
    oh, ow = orig.shape[:2] if orig is not None else (h, w)
    findings.append(("-", f"analysed at {w} x {h}"
                        + (f" (downscaled from {ow} x {oh})" if (h, w) != (oh, ow) else "")))

    kp, des = sift_features(gray)
    findings.append(("-", f"SIFT found {len(kp)} keypoints"
                        + ("; image is too smooth to match on" if len(kp) < MIN_KEYPOINTS
                           else "")))
    if len(kp) >= 8:
        save_keypoints(bgr, kp, out / "keypoints.png")
        evidence.append(out / "keypoints.png")

    result = {"image": path.name, "analysis_size": [w, h],
              "ratio": ratio, "min_matches": min_matches}

    if len(kp) < MIN_KEYPOINTS or des is None:
        findings.append(("!", f"only {len(kp)} keypoints; there is not enough texture "
                              f"for either copy-move or pairwise matching to be meaningful"))
        result["verdict"] = "INCONCLUSIVE"
        result["keypoints"] = len(kp)
        extra["copy_move"] = result
        (out / "keypoints.json").write_text(json.dumps(result, indent=2), encoding="utf-8")
        evidence.insert(0, out / "keypoints.json")
        emit("INCONCLUSIVE", "high", findings, evidence, out, as_json, strict, path.name,
             extra=extra)
        return 0

    # ---- copy-move ------------------------------------------------------ #
    cm = copy_move(kp, des, (h, w), ratio, min_matches)
    if cm:
        all_members = [m for c in cm.get("clusters", []) for m in c.get("_members", [])]
        save_displacement_histogram(all_members, out / "displacement_histogram.png")
        evidence.append(out / "displacement_histogram.png")
        findings.append(("-", f"{cm['candidate_pairs']} separated self-match candidate(s) "
                              f"passed the ratio and separation filters"))
        for c in cm["clusters"][:3]:
            findings.append(("+" if c["ransac_inliers"] >= min_matches else "-",
                             f"displacement {c['displacement_px']} px "
                             f"({c['magnitude_px']} px away): {c['members']} members, "
                             f"{c['ransac_inliers']} RANSAC inliers "
                             f"({c['inlier_ratio']}), spanning "
                             f"{100*c['area_frac']:.2f}% of the frame"))
        if cm["clusters"]:
            top = cm["clusters"][0]
            if top["ransac_inliers"] >= min_matches and cm.get("mode_is_dominant", False):
                rp = out / "copymove_matches.png"
                save_copymove_overlay(bgr, kp, top["_members"], rp,
                                      f"copy-move {top['displacement_px']} px, "
                                      f"{top['ransac_inliers']} inliers")
                evidence.append(rp)
    result["copy_move"] = cm
    extra["copy_move"] = cm

    # ---- pairwise ------------------------------------------------------- #
    pair = None
    if compare:
        cpath = Path(compare)
        if not cpath.is_file():
            sys.exit(f"comparison image not found: {compare}")
        cbgr, cgray = load_gray(cpath, max_side)
        if cgray is None:
            sys.exit(f"could not decode comparison image: {compare}")
        pair, _ = pairwise(gray, cgray, ratio, PAIR_MIN_INLIERS, out, path.name, cpath.name)
        result["pairwise"] = pair
        extra["pairwise"] = pair
        findings.append(("-", f"compared against {cpath.name}: "
                              f"{pair.get('keypoints_a')} / {pair.get('keypoints_b')} "
                              f"keypoints, {pair.get('good_matches', 0)} good matches, "
                              f"{pair.get('homography_inliers', 0)} homography inliers "
                              f"(bar {PAIR_MIN_INLIERS})"))
        for f in ("pairwise_matches.png", "pairwise_diffmap.png"):
            if (out / f).exists():
                evidence.append(out / f)
        if pair.get("verdict") == "MATCHED_TO_REFERENCE":
            findings.append(("+", f"the two images depict the same scene; the difference "
                                  f"map marks where they diverge"))
            findings.append(("-", "a shared scene is not itself evidence of tampering - two "
                                  "crops or exports of one photograph also match"))
        else:
            findings.append(("-", "the two images share no consistent geometry"))

    # members carry numpy arrays, so strip them before serialising
    serialisable = _jsonable(result)
    (out / "keypoints.json").write_text(
        json.dumps(serialisable, indent=2, default=str), encoding="utf-8")
    evidence.insert(0, out / "keypoints.json")

    # ---- verdict -------------------------------------------------------- #
    cm = extra.get("copy_move") or {}
    top = cm["clusters"][0] if cm.get("clusters") else None
    strong = bool(top
                  and top["ransac_inliers"] >= DECLARE_MIN_INLIERS
                  and top["area_frac"] >= DECLARE_MIN_AREA_FRAC
                  and cm.get("mode_is_dominant", False))

    if strong:
        verdict, conf = "COPY_MOVE_DETECTED", "high"
        findings.append(("+", f"a coherent displacement of {top['displacement_px']} px links "
                              f"two regions spanning {100*top['area_frac']:.2f}% of the frame, "
                              f"supported by {top['ransac_inliers']} RANSAC inliers and "
                              f"{cm.get('dominance')}x stronger than the next distinct mode"))
        findings.append(("-", "confirm the two regions are a duplication rather than a "
                              "legitimately repeated pattern before calling this forgery"))
    elif pair and pair.get("verdict") == "MATCHED_TO_REFERENCE":
        verdict, conf = "MATCHED_TO_REFERENCE", "high"
        if top and top["ransac_inliers"] >= min_matches:
            findings.append(("-", f"intra-image candidate: {top['ransac_inliers']} inliers "
                                  f"over {100*top['area_frac']:.2f}% of the frame, below "
                                  f"the {DECLARE_MIN_INLIERS}-inlier / "
                                  f"{100*DECLARE_MIN_AREA_FRAC:.0f}%-area bar, so not "
                                  f"declared a clone"))
    elif top and top["ransac_inliers"] >= min_matches:
        verdict, conf = "NO_TAMPER_SIGNAL", "medium"
        findings.append(("-", f"best candidate: {top['ransac_inliers']} inliers over "
                              f"{100*top['area_frac']:.2f}% of the frame, below the "
                              f"{DECLARE_MIN_INLIERS}-inlier / "
                              f"{100*DECLARE_MIN_AREA_FRAC:.0f}%-area bar. Repetitive texture "
                              f"produces exactly this signature, so it is not declared a "
                              f"clone"))
    elif pair and pair.get("verdict") == "DIFFERENT_SCENE":
        verdict, conf = "NO_TAMPER_SIGNAL", "medium"
    else:
        verdict, conf = "NO_TAMPER_SIGNAL", "medium"
        if cm.get("candidate_pairs"):
            findings.append(("-", f"{cm['candidate_pairs']} self-match candidate(s) "
                                  f"survived filtering, but none formed a displacement "
                                  f"mode with {DECLARE_MIN_INLIERS}+ inliers, so no "
                                  f"duplication is established"))

    emit(verdict, conf, findings, evidence, out, as_json, strict, path.name,
         extra={k: v for k, v in extra.items()})
    return 2 if (strict and verdict == "COPY_MOVE_DETECTED") else 0


def main():
    ap = argparse.ArgumentParser(description="Image forensics: keypoint based matching")
    ap.add_argument("image")
    ap.add_argument("--compare", help="second image to match against")
    ap.add_argument("--ratio", type=float, default=DEFAULT_RATIO,
                    help="Lowe ratio threshold (default 0.75)")
    ap.add_argument("--min-matches", type=int, default=MIN_CLUSTER,
                    help="inliers required to declare a clone (default 12)")
    ap.add_argument("--max-side", type=int, default=2400)
    ap.add_argument("--out", default="forensics_outputs")
    ap.add_argument("--json", action="store_true")
    ap.add_argument("--strict", action="store_true")
    a = ap.parse_args()
    sys.exit(analyse(a.image, a.out, a.compare, a.ratio, a.min_matches,
                     a.max_side, a.json, a.strict))


if __name__ == "__main__":
    main()
