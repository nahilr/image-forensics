# Image Forensics Analysis Scripts

Six standalone analysis scripts — one per investigative approach in
`ImageForensics.pdf` — plus a runner. Each script takes an image, prints a
verdict with the reasoning behind it, and writes proof images and a machine-
readable record to an output directory.

No shared library, no new dependencies: `opencv-python`, `numpy` and (for
metadata) `exiftool` are all that is required.

## The six approaches

| Script | Approach | What it answers |
|---|---|---|
| `01_metadata_analysis.py` | Metadata | Was this processed, and does its provenance hang together? |
| `02_error_level_analysis.py` | Error level | Is there a region that recompresses differently from the rest? |
| `03_statistical_analysis.py` | Statistical | Are the pixel, block, channel and spectral distributions unusual? |
| `04_keypoint_matching.py` | Keypoint matching | Is content duplicated inside the frame, or shared with another file? |
| `05_prnu_detection.py` | PRNU | Does this come from the reference camera, and is any of it foreign? |
| `06_shadow_analysis.py` | Shadow | Where was the sun, and do the shadows agree with each other? |
| `run_all.py` | all six | Runs everything over one image or a set, and reports together |

## Web Forensics Studio (Localhost GUI)

Launch the interactive local web dashboard:

```bash
python3 run_server.py
# or specify host/port
python3 run_server.py --host 127.0.0.1 --port 8000
```
Open **http://127.0.0.1:8000** in your browser.

Features included:
- **Interactive In-Browser Tools (29a.ch Style)**:
  - Forensic Magnifier (2x–16x zoom with Histogram Equalization, Auto Contrast, Laplacian Edge filter, Invert, and live pixel RGB/Hex inspector).
  - Level Sweep (mouse-wheel scrubbing across histogram luminance slices).
  - Surface Normal Luminance Gradient Map.
  - Separable Median Noise Extractor.
  - Interactive Split Curtain Slider (comparing original against any forensic layer).
- **Backend Deep Analysis Pipeline**:
  - One-click execution of the 6 calibrated Python scripts.
  - Live progress tracking, summary verdict matrix, proof contact sheet, and downloadable Markdown/JSON reports.
  - Interactive OpenStreetMap GPS geotag pin for files with embedded coordinates.
  - Instant cryptographic digests (MD5, SHA1, SHA256) and ASCII strings extractor.

## CLI Quick start

```bash
# one technique, one image
python src/scripts/01_metadata_analysis.py photo.jpg

# everything, one image
python src/scripts/run_all.py photo.jpg

# everything, a folder
python src/scripts/run_all.py --dir ./evidence

# PRNU needs a reference set from the same camera
python src/scripts/05_prnu_detection.py suspect.jpg --reference ./refset/

# pairwise comparison and timezone
python src/scripts/run_all.py IMG6.jpg --compare IMG5.JPG --tz-offset 5.5
```

Every script accepts `--out DIR` (default `forensics_outputs`), `--json` (also
write `verdict.json`) and `--strict` (exit 2 on a positive finding, for use in
a pipeline).

## Output layout

```
forensics_outputs/
  <image stem>/
    metadata/      metadata.json, exiftool_dump.txt, thumbnail_vs_pixels.png
    ela/           ela_q95.png, ela_q90.png, ela_q75.png, ela_multiscale.png,
                   ela_anomaly_regions.png, ela_metrics.json
    statistical/   histogram_rgb.png, channel_scatter.png, block_activity_map.png,
                   fft_spectrum.png, radial_profile.png, statistics.json
    keypoint/      keypoints.png, copymove_matches.png, displacement_histogram.png,
                   pairwise_matches.png, pairwise_diffmap.png, keypoints.json
    prnu/          prnu_pattern_*.png, prnu_correlation_map.png,
                   prnu_region_marked.png, alignment_overlay.png, solar_position.json
    shadow/        shadow_vectors.png, shadow_rose_plot.png, solar_position.json
    verdict.json
```

A run via `run_all.py` additionally writes `report.json`, `summary.md` and
`proof_contact_sheet.png` in its own output root.

## Reading the verdicts

Every script prints the same block:

```
VERDICT    : COPY_MOVE_DETECTED
CONFIDENCE : high
FINDINGS   :
  + a coherent displacement of [308.4, -0.1] px links two regions spanning 48.35% ...
  - confirm the two regions are a duplication rather than a repeated pattern ...
EVIDENCE   :
  - forensics_outputs/img9/keypoint/copymove_matches.png
LIMITATIONS:
  ! ...
```

`+` marks a positive finding, `-` an observation, `!` a caveat. The limitations
are printed on every run and are not boilerplate: each one describes a case where
that specific technique was measured to give the wrong answer, or is known in the
literature to do so.

Verdicts are deliberately **not** averaged into a single authenticity score. The
techniques measure different things, so a combined number would hide which
technique saw what — and the disagreements are themselves the interesting part.
`run_all.py` therefore prints a matrix, one row per image.

## Calibration and honesty notes

Several techniques were validated against ground truth before their thresholds
were fixed, and the results are recorded in the source. Three cases where the
obvious approach was measured and rejected:

- **Single-image PRNU.** A median-filter noise map and a DCT-fingerprint tile
  consistency check were both implemented and tested. Both returned near-identical
  results for the clean `IMG5.JPG` and the spliced `IMG6.jpg` — false peaks in the
  same place, correlations around 0.02 for everything. PRNU is therefore
  reference-set only, and the script refuses to run without one rather than
  producing a number that looks like a result but is not.

- **ELA anomaly localisation.** Thresholding on error level alone flagged a palm
  tree against sky in `IMG5.JPG` (2.27x its surroundings) and sun glare on water
  in `img8.jpg` (1.59x), both genuine originals. Candidates are now confirmed by
  comparing a region's error against the ring around it, at a 2.4x threshold.
  That detects a controlled splice (2.68x) and the real duplication in `img9.jpg`
  (3.01x) while clearing every genuine original. The margin is narrow — 2.68
  against 2.27 — and the verdict is capped at low confidence wherever a texture
  guard trips.

  Worth stating plainly: ELA does **not** detect the real splice in `IMG6.jpg`
  (2.11x). That is not a bug. `IMG6` was edited and re-saved, so the whole frame
  shares one compression history and the error map is flat — the same limitation
  the source report records. SIFT and PRNU both find it; ELA cannot.

- **Resampling detection in the statistical script.** Three formulations were
  tried. An FFT peak search fired on three of the supplied originals while
  missing a known downscale; autocorrelation over all lags fired on flat graphic
  artwork (`img4.jpg` scored 0.51); autocorrelation over short lags missed a 2x
  downscale. The measurement is still reported, but it is excluded from the
  verdict because it cannot separate resampling from ordinary low-detail content.

Copy-move and pairwise thresholds were likewise set from measured separations
rather than chosen by feel: on the supplied set the only real duplication
(`img9.jpg`, 144 inliers over 48% of the frame) is well clear of the
texture-driven candidates (13–206 inliers but under 15% of the frame), and
same-scene pairs produced 658–26172 homography inliers against 3–6 for unrelated
images.

The solar position code in `06_shadow_analysis.py` is implemented directly from
the NOAA algorithm (no astronomy library is available here) and was checked
against seven reference cases — solstice and equinox noons at London, Sydney and
the equator, plus a near-sunset case — all within 1° of the published azimuth and
3° of the published elevation.

## Known limitations, in one place

- Metadata is trivially strippable. Absence is not evidence of authenticity.
- ELA is screening only. A clean re-save after an edit flattens the map completely.
- Statistical measures overlap heavily between authentic and edited files; none
  is a detector alone.
- Keypoint matching finds translations reliably and rotated/scaled/mirrored
  clones poorly. Legitimate repetition (tiling, crowds, foliage) looks the same,
  which is why the declaration thresholds favour precision over recall.
- PRNU requires multiple frames from the camera under test, and is destroyed by
  heavy recompression, resizing or denoising.
- Shadow analysis cannot establish agreement with the sun's absolute azimuth,
  because a photograph does not record the camera's heading. The script solves
  for the heading that would reconcile the two and labels it an assumption.
  Its image-side shadow measurement is noisy: the same measurement read 38° of
  spread on a known single-light indoor scene, so conflict detection is gated on
  two tight, well-separated populations and reports nothing when it cannot
  establish one.

## Requirements

- Python 3.9+
- `opencv-python`, `numpy`
- `exiftool` on `PATH` (metadata analysis only; scripts 03, 05, 06 fall back
  gracefully, and 05's camera-consistency check is skipped without it)
