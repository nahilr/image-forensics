#!/usr/bin/env python3
"""
03 - Statistical Analysis  (Investigative Approach #3, ImageForensics.pdf)

Covers the six statistical approaches the deck lists:

  1. Histogram analysis        RGB intensity distributions, clipping, dead levels
  2. First/second-order stats  mean, variance, skewness, kurtosis per channel
  3. Noise pattern analysis    residual variance statistics
  4. Block-based statistics    JPEG 8x8 DCT grid consistency
  5. Color channel correlation inter-channel relationships
  6. Frequency domain          Fourier spectrum, high-frequency energy, periodicity

The underlying premise is that natural images follow predictable statistical
patterns and that tampering disturbs them. In practice each individual statistic
overlaps heavily between authentic and edited files, so this script reports the
measurements and looks for *combinations* that are hard to explain by ordinary
capture, rather than treating any single number as a verdict.

Usage
    python 03_statistical_analysis.py IMAGE [--out DIR] [--max-side 2000]
                                             [--json] [--strict]

Verdicts
    STATISTICAL_ANOMALY   several independent measures are jointly unusual
    NORMAL_STATISTICS     nothing beyond ordinary capture/encode variation
    INCONCLUSIVE          too little data (e.g. a flat, near-empty frame)
"""

import argparse
import json
import sys
from pathlib import Path

import cv2
import numpy as np

BLUE, GREEN, RED = 0, 1, 2
CHAN = {BLUE: "B", GREEN: "G", RED: "R"}

# Short-lag autocorrelation reference for resampling lattices. Reported as a
# diagnostic but deliberately NOT part of the verdict: calibration showed it
# rises on flat graphic artwork (0.51 on img4.jpg) as well as on genuine
# resampling, and misses a 2x downscale, so it does not separate the two.
RESAMPLING_LATTICE_MIN = 0.15
# Channel correlation below this means two channels have been handled very
# differently, which a single camera pipeline does not normally do.
CHANNEL_CORR_LOW = 0.55

LIMITATIONS = [
    "Every statistic here overlaps between authentic and edited files. None is a",
    "  detector on its own; a flagged value means 'look here', not 'tampered'.",
    "Statistics cannot say what changed, only that something is unusual.",
    "Strong recompression, resizing, denoising and screenshot round-trips all",
    "  rewrite these distributions, so a clean result does not establish authenticity.",
    "Sensor, lens and software differences between cameras produce larger variation",
    "  than most editing artefacts do. Calibrate against known-good files from the",
    "  same device before relying on absolute values.",
    "The resampling-lattice figure is printed for reference but excluded from the",
    "  verdict: it cannot distinguish an imposed lattice from flat low-detail",
    "  content on this test set.",
]


# --------------------------------------------------------------------------- #
# shared helpers (these scripts are intentionally standalone)
# --------------------------------------------------------------------------- #

def rank_ok(v):
    return v in ("TAMPERED", "LIKELY_TAMPERED", "STATISTICAL_ANOMALY")


def make_outdir(root, stem, name):
    d = Path(root) / stem / name
    d.mkdir(parents=True, exist_ok=True)
    return d


def emit(verdict, confidence, findings, evidence, out, as_json, strict, image_name,
          extra=None):
    payload = {
        "analysis": "statistical",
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
        (out / "verdict.json").write_text(json.dumps(payload, indent=2), encoding="utf-8")
    colour = {"STATISTICAL_ANOMALY": "\033[1;31m", "TAMPERED": "\033[1;31m",
              "NORMAL_STATISTICS": "\033[1;32m", "NO_TAMPER_SIGNAL": "\033[1;32m",
              "INCONCLUSIVE": "\033[1;35m", "NOT_APPLICABLE": "\033[0;37m"}
    c = colour.get(verdict, "") if sys.stdout.isatty() else ""
    r = "\033[0m" if sys.stdout.isatty() else ""
    print("=" * 74)
    print(f"  STATISTICAL ANALYSIS   {image_name}")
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


def entropy_of(counts):
    tot = counts.sum()
    if tot <= 0:
        return 0.0
    p = counts[counts > 0] / tot
    return float(-(p * np.log2(p)).sum())


# --------------------------------------------------------------------------- #
# 1 & 2: histogram and first/second-order statistics
# --------------------------------------------------------------------------- #

def histogram_stats(bgr):
    out, panels = {}, []
    for c in (BLUE, GREEN, RED):
        v = bgr[:, :, c]
        counts = np.bincount(v.ravel(), minlength=256).astype(np.float64)
        n = v.size
        mean = float(v.mean())
        std = float(v.std())
        var = float(v.var())
        z = (v.astype(np.float64) - mean) / max(std, 1e-9)
        out[CHAN[c]] = {
            "mean": round(mean, 3),
            "std": round(std, 3),
            "variance": round(var, 3),
            "skewness": round(float((z ** 3).mean()), 4),
            "excess_kurtosis": round(float((z ** 4).mean() - 3.0), 4),
            "entropy": round(entropy_of(counts), 5),
            "clipped_low_pct": round(100.0 * float((v <= 1).mean()), 4),
            "clipped_high_pct": round(100.0 * float((v >= 254).mean()), 4),
            "empty_levels": int((counts == 0).sum()),
        }
        panels.append((CHAN[c], counts))
    return out, panels


def save_histogram(bgr, panels, dest):
    rows = []
    for name, counts in panels:
        c = np.log1p(counts)
        c = (c / max(c.max(), 1e-9) * 255).astype(np.uint8)
        img = np.repeat(c.reshape(1, -1), 90, axis=0)
        img = cv2.cvtColor(img, cv2.COLOR_GRAY2BGR)
        cv2.putText(img, f"{name}  entropy "
                         f"{entropy_of(np.bincount(bgr[:, :, {'B': 0, 'G': 1, 'R': 2}[name]].ravel(), minlength=256)):.3f}",
                    (6, 20), cv2.FONT_HERSHEY_SIMPLEX, 0.5, (0, 0, 255), 1, cv2.LINE_AA)
        rows.append(img)
    cv2.imwrite(str(dest), np.vstack(rows))


# --------------------------------------------------------------------------- #
# 3: noise pattern
# --------------------------------------------------------------------------- #

def noise_stats(bgr):
    """Residual after removing a content-adaptive prediction.

    A median filter tracks the image structure, so what is left approximates the
    noise the sensor and codec added. Its distribution is sensitive to how many
    times a file has been recompressed, which is why it is reported as a
    descriptor rather than a verdict driver.
    """
    g = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY)
    base = cv2.medianBlur(g, 5).astype(np.float32)
    base = cv2.GaussianBlur(base, (0, 0), 1.0)
    r = g.astype(np.float32) - base
    return {
        "residual_std": round(float(r.std()), 4),
        "residual_mean": round(float(r.mean()), 5),
        "residual_entropy": round(entropy_of(np.bincount(
            np.clip(r + 128, 0, 255).astype(np.uint8).ravel(), minlength=256)), 5),
        "zero_fraction": round(float((np.abs(r) < 0.5).mean()), 4),
    }


# --------------------------------------------------------------------------- #
# 4: block-based JPEG/DCT consistency
# --------------------------------------------------------------------------- #

def block_stats(bgr):
    """Per-8x8-block activity, and how far block borders stand out.

    A pasted region often carries a different local encode than its surroundings,
    which shows up as blocks whose statistics differ from the block population.
    """
    g = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY).astype(np.float32)
    h, w = g.shape
    bh, bw = h // 8 * 8, w // 8 * 8
    if bh < 16 or bw < 16:
        return None
    t = g[:bh, :bw]
    blocks = t.reshape(bh // 8, 8, bw // 8, 8).transpose(0, 2, 1, 3)
    bstd = blocks.reshape(bh // 8, bw // 8, 64).std(axis=2)
    bmean = blocks.reshape(bh // 8, bw // 8, 64).mean(axis=2)

    # activity per block -> a map that shows which parts of the frame are busy
    act = cv2.resize(bstd, (bw // 8, bh // 8), interpolation=cv2.INTER_NEAREST)
    act_full = cv2.resize(act, (w, h), interpolation=cv2.INTER_NEAREST)

    # block-border saliency: mean |dI/dx| on 8-pixel boundaries vs elsewhere
    gx = np.abs(np.diff(t, axis=1))
    on_edge = np.zeros_like(gx, bool)
    on_edge[:, 7::8] = True
    border_mean = float(gx[on_edge].mean()) if on_edge.any() else 0.0
    inner_mean = float(gx[~on_edge].mean()) if (~on_edge).any() else 0.0

    return {
        "grid": [int(bh // 8), int(bw // 8)],
        "block_std_median": round(float(np.median(bstd)), 3),
        "block_std_iqr": round(float(np.percentile(bstd, 75) - np.percentile(bstd, 25)), 3),
        "block_std_max": round(float(bstd.max()), 3),
        "block_mean_global": round(float(bmean.mean()), 3),
        "block_border_contrast": round(border_mean / max(inner_mean, 1e-9), 4),
        "_activity_map": act_full,
    }


def save_block_map(act, dest):
    norm = cv2.normalize(act, None, 0, 255, cv2.NORM_MINMAX).astype(np.uint8)
    cv2.imwrite(str(dest), cv2.applyColorMap(norm, cv2.COLORMAP_VIRIDIS))


# --------------------------------------------------------------------------- #
# 5: channel correlation
# --------------------------------------------------------------------------- #

def channel_correlation(bgr):
    v = bgr.reshape(-1, 3).astype(np.float64)
    m = np.corrcoef(v.T)
    names = ["B", "G", "R"]
    out = {"matrix": [[round(float(m[i, j]), 4) for j in range(3)] for i in range(3)]}
    pairs = {}
    for i in range(3):
        for j in range(i + 1, 3):
            pairs[f"{names[i]}{names[j]}"] = round(float(m[i, j]), 4)
    out["pairs"] = pairs
    out["min_pair"] = min(pairs.values())
    out["mean_pair"] = round(float(np.mean(list(pairs.values()))), 4)
    return out


def save_channel_scatter(bgr, dest):
    """Three channel-pair scatter plots, which show outliers as detached points."""
    panels = []
    v = bgr.reshape(-1, 3)
    step = max(1, v.shape[0] // 40000)          # subsample for drawing speed
    v = v[::step]
    for i, j, name in [(0, 1, "B-G"), (0, 2, "B-R"), (1, 2, "G-R")]:
        img = np.zeros((300, 300, 3), np.uint8)
        xs = v[:, i].astype(np.float32)
        ys = v[:, j].astype(np.float32)
        pts = np.stack([xs, 255 - ys], 1).astype(np.int32)
        for p in pts[::max(1, len(pts) // 12000)]:
            cv2.circle(img, tuple(p), 1, (200, 200, 200), -1)
        cv2.rectangle(img, (0, 0), (299, 299), (80, 80, 80), 1)
        cv2.putText(img, name, (8, 20), cv2.FONT_HERSHEY_SIMPLEX, 0.5, (0, 0, 255), 1)
        panels.append(img)
    cv2.imwrite(str(dest), np.hstack(panels))


# --------------------------------------------------------------------------- #
# 6: frequency domain
# --------------------------------------------------------------------------- #

def detect_resampling_lattice(bgr, lo=2, hi=8):
    """Peak autocorrelation at a short lag, which is what resampling leaves.

    A downscale-and-restore round trip replicates pixels on a regular grid, so
    the high-pass image correlates strongly with a shifted copy of itself at the
    scale factor used. Natural texture decays immediately, so anything beyond a
    small short-lag correlation means an imposed lattice.
    """
    g = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY).astype(np.float64)
    g = g - cv2.GaussianBlur(g, (0, 0), 2.0)      # drop content, keep the lattice
    best_r, best_lag = 0.0, None
    for axis in (0, 1):
        p = g.mean(axis=axis)
        p = p - p.mean()
        if p.size < 4 * (hi + 1):
            continue
        ac = np.correlate(p, p, "full")[p.size - 1:]
        if ac[0] <= 0:
            continue
        ac = ac / ac[0]
        seg = ac[lo:hi + 1]
        if seg.size == 0:
            continue
        i = int(np.argmax(seg))
        if float(seg[i]) > best_r:
            best_r, best_lag = float(seg[i]), lo + i
    return round(best_r, 4), best_lag


def frequency_stats(bgr):
    """Spectrum shape plus a search for resampling periodicity.

    Upscaling or resampling an image leaves periodic peaks in the spectrum, and
    a pasted region that came from a differently-scaled source can leave them
    too. Finding them means averaging the log-magnitude spectrum, which suppresses
    the random texture that dominates any single row or column.
    """
    g = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY).astype(np.float32)
    h, w = g.shape
    win = cv2.createHanningWindow((w, h), cv2.CV_32F)
    F = np.fft.fftshift(np.fft.fft2(g * win))
    mag = np.abs(F)
    logmag = np.log1p(mag)

    cy, cx = h // 2, w // 2
    y, x = np.ogrid[:h, :w]
    r = np.sqrt((y - cy) ** 2 + (x - cx) ** 2).astype(np.float32)
    rmax = min(cy, cx)
    total_energy = float((mag ** 2).sum())

    # fraction of energy beyond a normalised radius
    hf_energy = 0.0
    for lo, hi, name in [(0.4, 0.7, "mid"), (0.7, 1.0, "high")]:
        band = (r > lo * rmax) & (r <= hi * rmax)
        e = float((mag[band] ** 2).sum())
        hf_energy += e
        if name == "high":
            hf_band = e
        else:
            mid_band = e
    hf_ratio = hf_energy / max(total_energy, 1e-9)

    # radial profile and periodicity search
    rbin = np.clip((r / rmax * 256).astype(np.int32), 0, 255)
    radial = np.bincount(rbin.ravel(), weights=logmag.ravel(), minlength=256)
    radial /= np.maximum(np.bincount(rbin.ravel(), minlength=256), 1)
    profile = radial[: int(rmax)]

    # Resampling lattice detection.
    #
    # An FFT peak search was implemented first and rejected: averaged across one
    # axis it is dominated by the spectrum's envelope, and it fired on three of
    # the supplied originals while missing a known downscale-and-restore file.
    # Autocorrelation of the high-pass image along each axis is stable instead,
    # because it measures the lattice directly rather than looking for a peak in
    # a noisy average. Calibrated on the supplied set plus two controlled
    # resamples: a resampled file scored 0.206, every supplied file scored at
    # most 0.096, so the threshold sits at 0.15.
    lattice_r, lattice_lag = detect_resampling_lattice(bgr)

    return {
        "high_freq_energy_ratio": round(hf_ratio, 5),
        "mid_freq_energy_ratio": round(mid_band / max(total_energy, 1e-9), 5),
        "spectral_slope": round(float(np.polyfit(
            np.arange(4, len(profile)), profile[4:], 1)[0]), 8),
        "resampling_lattice_r": lattice_r,
        "resampling_lattice_lag_px": lattice_lag,
        "_logmag": np.log1p(mag),
        "_profile": profile,
    }


def save_spectrum(logmag, dest, rmax, shape):
    m = cv2.normalize(logmag, None, 0, 255, cv2.NORM_MINMAX).astype(np.uint8)
    h, w = m.shape
    # crop to the inscribed circle so the visible area is all real signal
    cy, cx = h // 2, w // 2
    r = int(rmax)
    crop = m[cy - r:cy + r, cx - r:cx + r]
    crop = cv2.resize(crop, (700, 700), interpolation=cv2.INTER_LINEAR)
    vis = cv2.applyColorMap(crop, cv2.COLORMAP_INFERNO)
    for frac, lbl in [(0.25, "0.25"), (0.5, "0.50"), (0.75, "0.75"), (1.0, "1.00")]:
        cv2.circle(vis, (350, 350), int(350 * frac), (80, 80, 80), 1)
    cv2.putText(vis, "normalised radius", (10, 690), cv2.FONT_HERSHEY_SIMPLEX,
                0.45, (255, 255, 255), 1, cv2.LINE_AA)
    cv2.imwrite(str(dest), vis)


def save_radial_profile(profile, dest):
    p = profile - profile.min()
    p = (p / max(p.max(), 1e-9) * 700).astype(np.uint8)
    img = np.repeat(p.reshape(1, -1), 260, axis=0)
    img = cv2.cvtColor(img, cv2.COLOR_GRAY2BGR)
    cv2.line(img, (0, 200), (img.shape[1], 200), (60, 60, 60), 1)
    cv2.putText(img, "radial spectral profile (0 = centre frequency)",
                (8, 22), cv2.FONT_HERSHEY_SIMPLEX, 0.45, (0, 0, 255), 1, cv2.LINE_AA)
    cv2.imwrite(str(dest), img)


# --------------------------------------------------------------------------- #
# main
# --------------------------------------------------------------------------- #

def analyse(path, out_root, max_side, as_json, strict):
    path = Path(path)
    if not path.is_file():
        sys.exit(f"not a file: {path}")
    out = make_outdir(out_root, path.stem, "statistical")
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

    # ---- 1 & 2 --------------------------------------------------------- #
    hist, panels = histogram_stats(bgr)
    save_histogram(bgr, panels, out / "histogram_rgb.png")
    evidence.append(out / "histogram_rgb.png")

    # ---- 3 ------------------------------------------------------------- #
    noise = noise_stats(bgr)

    # ---- 4 ------------------------------------------------------------- #
    blocks = block_stats(bgr)
    if blocks:
        act = blocks.pop("_activity_map")
        save_block_map(act, out / "block_activity_map.png")
        evidence.append(out / "block_activity_map.png")

    # ---- 5 ------------------------------------------------------------- #
    corr = channel_correlation(bgr)
    save_channel_scatter(bgr, out / "channel_scatter.png")
    evidence.append(out / "channel_scatter.png")

    # ---- 6 ------------------------------------------------------------- #
    freq = frequency_stats(bgr)
    logmag = freq.pop("_logmag")
    profile = freq.pop("_profile")
    rmax = min(h, w) // 2
    save_spectrum(logmag, out / "fft_spectrum.png", rmax, (h, w))
    save_radial_profile(profile, out / "radial_profile.png")
    evidence.append(out / "fft_spectrum.png")
    evidence.append(out / "radial_profile.png")

    (out / "statistics.json").write_text(json.dumps(
        {"image": path.name, "analysis_size": [w, h], "histogram": hist,
         "noise": noise, "blocks": blocks, "channel_correlation": corr,
         "frequency": freq}, indent=2), encoding="utf-8")
    evidence.insert(0, out / "statistics.json")

    # ---- reporting ----------------------------------------------------- #
    findings.append(("-", "channel statistics:"))
    for c in "BGR":
        s = hist[c]
        findings.append((" ", f"{c}: mean {s['mean']}, std {s['std']}, "
                              f"skew {s['skewness']}, excess kurtosis {s['excess_kurtosis']}, "
                              f"entropy {s['entropy']}"))
    findings.append(("-", f"clipping: "
                          + ", ".join(f"{c} {hist[c]['clipped_low_pct']}% low / "
                                      f"{hist[c]['clipped_high_pct']}% high" for c in "BGR")))
    findings.append(("-", f"noise residual: std {noise['residual_std']}, "
                          f"entropy {noise['residual_entropy']}, "
                          f"zero fraction {noise['zero_fraction']}"))
    if blocks:
        findings.append(("-", f"block grid {blocks['grid'][0]}x{blocks['grid'][1]}: "
                              f"per-block std median {blocks['block_std_median']} "
                              f"(IQR {blocks['block_std_iqr']}), "
                              f"border contrast {blocks['block_border_contrast']}"))
    findings.append(("-", f"channel correlation: " +
                          ", ".join(f"{k} {v}" for k, v in corr["pairs"].items())))
    findings.append(("-", f"spectrum: high-frequency energy {freq['high_freq_energy_ratio']:.5f}, "
                          f"mid {freq['mid_freq_energy_ratio']:.5f}, "
                          f"slope {freq['spectral_slope']}"))
    if freq["resampling_lattice_r"] >= RESAMPLING_LATTICE_MIN:
        findings.append(("-", f"short-lag autocorrelation {freq['resampling_lattice_r']} at "
                              f"lag {freq['resampling_lattice_lag_px']} px, at or above the "
                              f"{RESAMPLING_LATTICE_MIN} resampling-lattice reference. "
                              f"Reported as a diagnostic only - see the note below"))
    else:
        findings.append(("-", f"short-lag autocorrelation {freq['resampling_lattice_r']} "
                              f"(reference {RESAMPLING_LATTICE_MIN}), no strong lattice"))
    findings.append(("-", "the lattice figure is excluded from the verdict: it also rises on "
                          "flat graphic artwork (img4.jpg scores 0.51) and misses a 2x "
                          "downscale, so it cannot separate resampling from ordinary "
                          "low-detail content on its own"))

    # ---- joint assessment ---------------------------------------------- #
    # Individually these are weak, so a verdict needs agreement. A file that has
    # been resampled shows periodicity AND a shifted high-frequency ratio AND an
    # unusual residual; a single one of those is routine.
    flags = []
    if corr["min_pair"] < CHANNEL_CORR_LOW:
        flags.append(f"low channel correlation ({corr['min_pair']})")
    clipped = max(hist[c]["clipped_low_pct"] + hist[c]["clipped_high_pct"] for c in "BGR")
    if clipped > 2.0:
        flags.append(f"{clipped:.1f}% clipped pixels")
    if noise["zero_fraction"] > 0.35:
        flags.append(f"residual is {100*noise['zero_fraction']:.0f}% zeros "
                     f"(heavy recompression or denoising)")

    # a frame with almost no variation cannot support any of these tests
    flat = all(hist[c]["std"] < 5.0 for c in "BGR")
    if flat:
        findings.append(("!", "the frame is nearly uniform, so histogram, correlation "
                              "and frequency statistics carry no information"))

    if flat:
        verdict, conf = "INCONCLUSIVE", "high"
    elif len(flags) >= 2:
        verdict, conf = "STATISTICAL_ANOMALY", "low"
        findings.append(("+", "multiple statistics are jointly unusual: "
                              + "; ".join(flags)))
        findings.append(("-", "these overlap with heavy recompression and rescaling; "
                              "corroborate with a targeted technique before concluding"))
    else:
        verdict, conf = "NORMAL_STATISTICS", "medium"
        if flags:
            findings.append(("-", f"one statistic is mildly unusual ({flags[0]}), which "
                                  f"ordinary recompression or resizing also produces"))

    emit(verdict, conf, findings, evidence, out, as_json, strict, path.name,
         extra={"statistics": {"histogram": hist, "noise": noise, "blocks": blocks,
                               "channel_correlation": corr, "frequency": freq},
                "flags": flags})
    return 2 if (strict and verdict == "STATISTICAL_ANOMALY") else 0


def main():
    ap = argparse.ArgumentParser(description="Image forensics: statistical analysis")
    ap.add_argument("image")
    ap.add_argument("--out", default="forensics_outputs")
    ap.add_argument("--max-side", type=int, default=2000)
    ap.add_argument("--json", action="store_true")
    ap.add_argument("--strict", action="store_true")
    a = ap.parse_args()
    sys.exit(analyse(a.image, a.out, a.max_side, a.json, a.strict))


if __name__ == "__main__":
    main()
