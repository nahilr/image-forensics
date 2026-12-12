# Algorithms

This document describes what each tool computes, which constants it uses, and what it returns. Thresholds are heuristics for visual triage; none of them is a calibrated probability.

## 1. File inspection

### 1.1 Format detection

Detection uses magic bytes, never the filename or declared MIME type.

| Format | Signature |
| --- | --- |
| JPEG | `FF D8 FF` |
| PNG | `89 50 4E 47 0D 0A 1A 0A` |
| WebP | `RIFF` at 0 and `WEBP` at 8 |
| GIF | `GIF87a` / `GIF89a` |
| BMP | `BM` |
| ICO | `00 00 01 00` |
| TIFF | `II*\0` / `MM\0*` |
| AVIF | ISO-BMFF `ftyp` with an `avif`/`avis` brand |
| HEIC | `ftyp` with a HEIC-family brand |

For ISO-BMFF files the box length is validated (`≥16`, within the buffer, multiple of four) and the minor-version field is skipped before brands are read.

### 1.2 JPEG structure

`parseJPEGStructure` walks markers from offset 2:

- Fill bytes (`FF`) and entropy-coded scan data are skipped correctly; restart markers and `FF 00` stuffing are handled.
- The **primary EOI** (`FF D9`) ends the walk. Everything after it is counted as `trailing_bytes` and classified when it starts with a known signature: ZIP, RAR, 7-Zip, PDF, another JPEG, or all-zero padding.
- **Quantization tables** (`FF DB`) are read in zig-zag order. A table that is redefined with different values disables the quality estimate for that table id.
- Marker offsets, JPEG comments, and table values are visible in the metadata view. To bound storage, marker display retains at most 4096 entries; comments retain at most 100 entries and 4096 bytes each. Tables 0 and 1 are classified by exact match to the standard IJG luminance and chrominance tables. Exact pairs matching [Pillow's Photoshop-equivalent JPEG presets](https://pillow.readthedocs.io/en/stable/reference/JpegPresets.html) are separately identified; other software can use these tables, so a match does not identify the encoder. The limited reference set does not cover every Photoshop version or quality. Redefined tables remain indeterminate. Reference data and its license are credited in [pillow-license.txt](pillow-license.txt).
- **Quality** (`qualityFromTable`) compares the table against the IJG standard table scaled for every quality 1–100, using `floor(5000/Q)` below 50 and `200 − 2Q` at or above 50, clamped to 1…255 (8-bit) or 1…32767 (16-bit). A value is reported only when exactly one quality matches; custom tables return `null`.
- **Frame dimensions & stream info** come from the first SOF marker, capturing `coding_mode`, chroma `subsampling`, `component_count`, `scan_count` (`SOS`), `dht_count`, `restart_interval` (`DRI`), and `app_segments`.
- **Service & encoder compatibility heuristics** (`inferServiceIndicators`) inspect stripped EXIF/XMP/thumbnail flags, quantization tables, progressive multi-scan 4:2:0 streams, and software/APP markers to surface common platform/pipeline patterns (e.g., Meta/Instagram/Facebook, Apple iOS, Photoshop presets, X/Twitter, WebP/PNG encoders, progressive CDNs). These are structural patterns, not attribution.
- **MPF** is noted when an `FF E2` segment starts with `MPF\0`, because multi-picture JPEG legitimately carries auxiliary images after the first EOI.
- **C2PA** is detected from `FF EB` APP11 JUMBF segments: a `jumb`/`jumd` description with the C2PA UUID and `c2pa` label, followed by strictly ordered continuations of the same instance and declared length. `c2pa_present` is true only when exactly one complete store is assembled. Signatures and claims are **not** verified.

The separate on-demand C2PA reader displays embedded claims using the Content Authenticity Initiative SDK. Remote manifests and OCSP are disabled. Signer trust is checked only if the user supplies a local PEM trust-anchor file, and then only against that policy; revocation is not checked. Signature validation does not establish that a claim is true.
- Malformed lengths, unexpected markers, and a missing EOI produce `structure_warning` instead of a partial guess.

### 1.3 PNG structure

`parseNonJPEGStructure` validates the signature, requires the first chunk to be `IHDR` of length 13, bounds every chunk, validates the `IEND` CRC (`AE 42 60 82`), and records the offset of `IEND` for trailing-byte accounting. A `caBX` chunk counts as a C2PA store only when its length matches a valid JUMBF description and its CRC is correct. Trailing bytes are classified the same way as for JPEG.

### 1.4 WebP

`readWebP` walks RIFF chunks for VP8/VP8L/VP8X dimensions, embedded EXIF and XMP payloads, a C2PA chunk, and the declared RIFF boundary; bytes after that boundary are classified as trailing data.

### 1.5 Metadata

`exifr` is called with `ifd1`, `interop`, `icc`, `iptc`, `jfif`, and `ihdr` enabled, no value translation, and no merged output, so tags remain separated by group (`EXIF.*`, `XMP.*`, `IPTC.*`, `ICC.*`, `IFD1.*`). For JPEG and PNG only the bytes up to the primary terminator are handed to the parser, so appended payloads are not misread as metadata.

The **EXIF / XMP / IPTC** view groups fields by the outermost source in their parsed path. Primary image, thumbnail, EXIF, GPS and interoperability directories have separate sections. All XMP namespaces stay under XMP, including properties named after other standards. Each section has a source explanation and a matching tag count. Filtering searches source titles, full paths and displayed values without changing the original records.

Derived fields:

| Field | Source / rule |
| --- | --- |
| `orientation` | IFD0 Orientation, accepted only for integers 1–8. |
| `thumbnail_orientation` | IFD1 Orientation, kept separate from the primary orientation. |
| `date_original` | EXIF `DateTimeOriginal` string, unchanged. |
| `capture_time_utc` | `captureTimeUTC(date_original, offset)`; see below. |
| `gps` | Latitude/longitude/altitude plus formatted decimal pair, only when the tags are complete and in range. |
| `camera`, `software` | Human-readable Make/Model and Software tags when present. |
| `raw_tags` | Every parsed tag, serialised without circular structures. |

`captureTimeUTC` requires a parseable `YYYY:MM:DD HH:MM:SS` timestamp, a real calendar date, and an explicit zone — either embedded in the string or supplied through `OffsetTimeOriginal`. `-00:00` is rejected, conflicting embedded/tag offsets are rejected, and the result is normalised to ISO 8601 UTC.

### 1.6 Strings

The raw bytes are decoded as Windows-1252 and scanned for printable ASCII runs of at least four characters. The stored inspection retains up to 300 short samples for reports. The strings table searches the complete original file in a worker and displays results in pages of 100, including runs beyond those samples. Search includes the full contents of each run. Long runs display their first 4096 characters and provide a download of the full string. Recognized terms such as `photoshop`, `lightroom`, `c2pa`, and `synthid` are marked as leads, not evidence of manipulation.

### 1.7 Digests

`hash-wasm` computes MD5, SHA-1, and SHA-256 over the **original file bytes** in 1 MiB chunks. Progress is reported per chunk. SHA-256 is the case-level identity used in reports and reference de-duplication.

### 1.8 AI provenance

Two kinds of evidence are reported separately:

- **Declarations** — IPTC `DigitalSourceType` values under `XMP.Iptc4xmpExt` mapped to `trainedAlgorithmicMedia`, `compositeWithTrainedAlgorithmicMedia`, `compositeSynthetic`, or `compositeIncludingSyntheticElements`, tagged `metadata_declaration`.
- **Mentions** — generation-tool names found in `Software`, `ProcessingSoftware`, `CreatorTool`, `Description`, `ImageDescription`, `Credit`, or `Source`, tagged `metadata_text`.

A mention is not a declaration, and any metadata can be edited.

## 2. Embedded thumbnail comparison

When IFD1 contains a thumbnail, it is compared with the decoded primary image:

1. Rotations of 0°, 90°, 180°, and 270° are considered, plus horizontal mirroring.
2. Pairs whose aspect ratio differs by more than 8% are skipped.
3. Both images are drawn to the same canvas no larger than 256 px on the long side.
4. Luminance correlation and mean absolute difference are computed over all pixels. Correlation is `null` when either variance is below 4 (low-contrast content).

The viewer blends the aligned thumbnail over the primary image with adjustable opacity (`Blend overlay`), horizontal `Split wipe`, and 6× amplified `Diff ×6 overlay` modes, and also presents a separate `thumbnail_difference.png` RGB difference output. Alignment tests only rotations and mirroring; it does not compensate for cropping. A correlation below **0.75** raises the `thumbnail_difference` observation. Cropping, camera preview pipelines, and edited metadata can all lower it.

## 3. Interactive pixel tools

These run on the main thread against the displayed canvas.

| Tool | Method |
| --- | --- |
| Magnifier | Nearest-pixel sampling with per-channel readout. Optional equalisation, per-channel or global auto-contrast, Laplacian edges, and inversion. Transparent pixels are skipped by filters. |
| Level sweep | Converts to luma (`0.2126R + 0.7152G + 0.0722B`), maps `[lower, lower+width]` to `[0,255]`, and preserves alpha. The histogram uses the same luma formula as the output. |
| Luminance gradient | Central differences of luma, encoded as a surface normal (`128 − 127·dx/n`, `128 − 127·dy/n`, `128 + 127/n`). Edge pixels reuse the nearest neighbour so borders are not invented. |
| Noise residual | Separable 3×3 median residual, 3×3 Laplacian high-pass, 3×3 local variance, or Y/Cb/Cr/R/G/B channel isolation, with optional equalisation and alpha preservation. |
| ELA preview | Canvas JPEG re-encode at the chosen quality, decode, per-channel absolute difference, rendered either in standard ELA (`Difference`), a `Ghost heatmap` highlighting low-error regions, or synced with an interactive `Q15–100` quality curve sweep (`ghost-curve`). Fails explicitly if the browser does not return a JPEG. |

Level sweep, luminance gradient, noise, and ELA previews provide an opacity control that blends the displayed analysis with the decoded source. Captured ELA evidence includes the visible blend.

The on-demand hidden-pixel view decodes PNG scanlines in a worker, including Adam7 interlacing, palette and grayscale transparency, and 16-bit color; stored RGB beneath partly or fully transparent pixels is shown at 8-bit display precision. For WebP images, `readHiddenWebp` preserves hidden RGB stored under alpha-transparent areas (`alpha === 0` set opaque, opaque pixels black). For JPEGs (baseline `SOF0`, extended `SOF1`, and progressive `SOF2`, interleaved and non-interleaved scans), the worker expands the frame to whole MCU boundaries before browser decoding and shows pixels beyond the original frame. JPEG edge values are decoder-dependent and may simply reflect encoder padding.

The ICC comparison extracts JPEG APP2, PNG iCCP or WebP ICCP profiles up to 4 MiB, parses header metadata (`parseIccHeader`: version, color space, PCS, rendering intent, platform, creator, `desc`/`mluc` description), and uses LittleCMS to convert RGB samples from the embedded profile to sRGB using relative colorimetric intent. It displays browser-decoded unconverted RGB, converted RGB, and an eightfold amplified difference, at source resolution. Non-RGB profiles are rejected because browser-decoded RGB cannot represent their original channel values. Browser decoding and alpha premultiplication can alter the samples; this is not an exact simulation of any particular application, monitor or color-management settings.

## 4. Statistical engine

The engine uses the full decoded dimensions. For JPEG and 8-bit truecolour PNG it also makes an orientation-neutral decode for checks that need the stored pixel grid.

### 4.1 Descriptive statistics

- Per-channel histograms plus a luma histogram (`0.2126R + 0.7152G + 0.0722B`).
- Shannon entropy per channel and for luma.
- Means, standard deviations, and pairwise channel correlations; a correlation is `null` when either variance is zero.
- Luminance 95th percentile.
- Mean absolute difference across all horizontally and vertically adjacent pixel pairs.
- Transparency is reported because RGB values under alpha are browser-decoded, not original sensor values.

### 4.2 2D FFT

- 512×512 luma tiles at source resolution. The final tiles align with the image edges and can overlap their neighbors. Smaller inputs are zero-padded. The display combines the tiles using the square root of mean power per frequency.
- Mean subtraction and a separable Hann window.
- In-place radix-2 FFT: rows then columns, with precomputed bit-reversal, cosine, and sine tables.
- Magnitude is `log1p(hypot(re, im))`, shifted so the centre is zero frequency. Display range maps the 1st–99.9th percentile to 0–255 with a blue→green→white ramp and adds centre lines and radii.
- **Spike detection:** radial-mean baseline per radius. A bin counts as a spike when, on one half-plane and for `N/6 ≤ r < N/2 − 5`, its magnitude exceeds `1.55 × baseline + 1.2` and is a local maximum in x and y. Mirrored bins are not double-counted.

### 4.3 PCA color decomposition

- Builds the 3×3 RGB covariance matrix from mean-centred channels.
- Solves it with a cyclic Jacobi eigen-decomposition.
- The smallest-variance eigenvector is PC3, the "noise" colour direction.
- PC3 values are stretched between the 0.5th and 99.5th percentiles and rendered as greyscale.
- The interactive PCA preview can choose PC1–PC3, projection, component, residual difference, or distance to the selected component; optionally it linearizes sRGB and inverts the display. Projection and distance can use percentile auto-contrast or no enhancement. Linearized values are displayed in linear space.
- Metrics report eigenvalues, variance percentages, eigenvectors, and mean RGB.

### 4.4 JPEG 8×8 block-artifact grid (BAG) & 8×8 DCT periodicity

- Converts to luma.
- For each axis, sums absolute neighbour differences per phase `position mod 8`.
- Phase strength is `peak / max(mean of the other seven, 0.5)`.
- A global phase is accepted at strength **≥1.25**. The image is then tiled in 32 px squares (15 px margin), each local phase is tested at **≥1.55**, and a tile is "mismatched" when a measured axis uses a different phase from the global one.
- More than **15%** mismatched tiles raises `grid_variation`; the overlay draws red for mismatched, green for matching, and white grid lines where a global phase was found.
- Requires at least 32×32 px and a JPEG source.
- **8×8 DCT analysis** reads quantized AC coefficients from the first full-resolution component of a baseline Huffman JPEG with one scan. Progressive and other unsupported streams report why the check is unavailable.
- The energy map uses dequantized AC coefficients. The periodicity check excludes padded edge blocks and evaluates five low-frequency AC bands over nonzero coefficients from −48 to 48. A band needs at least 300 eligible samples. A candidate period between 2 and 16 needs at least three bands to meet the comb criterion. This is an uncalibrated compression-history signal.

### 4.5 JPEG ghost sweep

- Requires a JPEG source with an estimated quality ≥25. The sweep tests all 64 JPEG grid origins by cropping zero to seven source pixels from the left and top before encoding. It records the offsets, browser quality settings, and total complete block measurements across phases. The total counts overlapping samples more than once.
- Re-encodes at every quality 10…95 in steps of 5 below the estimated source quality, plus the source quality itself.
- Error per 16×16 block is the mean squared RGB difference divided by `3 × 16 × 16`.
- A block is a "dip" when its error is lower than both neighbours in the sweep by more than **18%**, ignoring levels within 10 of the source quality and skipping flat blocks (neighbour error <0.5).
- Dips are grouped into 4-connected regions of equal quality. A region of **at least 8 blocks** raises `recompression_cluster`. The largest region over all offsets is highlighted in source coordinates. Testing more offsets creates more chances for an incidental cluster. The threshold has not been calibrated for the larger search.

### 4.6 LSB pairs-of-values

- Requires an 8-bit truecolour PNG. The bit-plane test reads stored RGB directly from PNG scanlines, including samples beneath transparency, before browser color conversion or alpha premultiplication.
- Renders the RGB least-significant bit planes (black/white).
- On the blue channel, for each pair `(2k, 2k+1)` with at least 10 samples:
  `χ² += (a − b)² / (a + b)`, `dof++`.
- Reports `χ²/dof`, one-bit ratio over blue values, and its distance from 0.5.
- Sparse data yields `null`; the test describes distribution shape and does not detect a specific payload.

## 5. Copy-move candidates

### 5.1 Spatial block matching (primary)

- Source resolution.
- 16×16 blocks sampled every 4 px.
- Each block gets a 4×4 cell signature normalised around the block mean and rounded; blocks with variance below the adjustable minimum (default 45) are skipped, and blocks with cell variance ≥20 are also queued for approximate matching.
- **Exact matches** are found with a double rolling hash (8×8 window, row base 257, column base 263) over every pixel, so translations off the 4 px grid are still found. Anchor lists longer than 12 are treated as texture and skipped.
- **Approximate matches** compare the next eight signatures in sorted order; total signature difference must be ≤4.
- Minimum displacement is **28 px**. Accepted mean absolute difference is **≤0.5** for exact and **≤7** by default after removing a constant brightness bias for approximate matches; the maximum is adjustable.
- Matches are grouped by displacement vector. A group needs **≥16** matches by default; the minimum is adjustable and its largest connected region is retained.
- Settings affect the spatial pass only; the signature prefilter, exact matching and ORB check retain their own fixed thresholds. Up to six clusters are reported; `coherent_candidate` is true when the leading cluster has **≥30** pairs. The overlay colours each cluster and covers both source and target blocks.

### 5.2 ORB feature check

When the spatial pass completes, the independent keypoint check runs at source resolution:

- ORB with 5000 features, self-matched with `knnMatch(k=3)`.
- Lowe ratio **0.75**, minimum separation `max(28 px, 2% of the short side)`, duplicate pairs removed.
- Candidates are clustered by displacement within 15 px; groups need **≥12** pairs.
- Each group is fitted with `estimateAffine2D` (RANSAC, 3 px, 2000 iterations, 0.995 confidence).
- A region is useful when it has **≥26 inliers**, an inlier ratio **≥0.6**, and a matched footprint **≥3%** of the analysis image.

This is reported as `repeated_features`; the code does not claim which copy, if either, was edited.

## 6. Pairwise ORB matching

- Both images are decoded to greyscale at source resolution.
- ORB with 2500 features; brute-force Hamming `knnMatch(k=2)`.
- Lowe ratio **0.75**; one best match per reference descriptor.
- With at least 5 pairs, `findHomography` (RANSAC, 4 px, 2000 iterations, 0.995) marks inliers. Fewer than 5 pairs cannot be tested and return `null`.
- Evidence is a side-by-side canvas labeled with the type of lines drawn: homography inliers or descriptor candidates without a supported fit. The report gives the inlier bounding-box area fraction in each image when a fit has inliers.

## 7. Reference residuals

- Target and references decode at source resolution.
- References must decode to the **same source dimensions** as the target, be opaque, and not duplicate the target SHA-256. Up to six are used.
- Residual = luma minus the 3×3 mean (a high-pass filter).
- The reference pattern is the mean residual across usable references.
- Pearson correlation excludes the one-pixel border without a complete 3×3 neighborhood. The interior is measured globally and in tiles up to **128×128**, including partial edge tiles.
- The overlay tints tiles blue for positive and orange for negative correlation, with opacity proportional to magnitude.
- This is **not** PRNU estimation: there is no geometric alignment, no sensor calibration, and no source attribution.

## 8. Shadow and solar geometry

- Requires valid GPS and a `capture_time_utc` value produced by the offset-aware parser.
- Solar azimuth and elevation use the NOAA solar equations (Julian date, mean longitude/anomaly, equation of centre, apparent longitude, obliquity, declination, equation of time, hour angle). Results are degrees from north and degrees above the horizon.
- Shadow candidates use an integral image:
  - Darker-than-neighbourhood pixels: mean over radius 30 minus pixel, thresholded at the 88th percentile of darkness.
  - Bright pixels: above the local radius-15 mean by 25.
  - Connected components need area ≥`max(150, 0.15% of pixels)`; dark regions must be elongated at least 1.4:1.
  - Each dark region is paired with the nearest bright region within half the image diagonal and at least 3% of the diagonal away.
  - Vectors are sorted by length; the top 80 are drawn. Angle 0° points up, 90° right.
- Comparing image-space direction with world-space sun azimuth requires camera pose, which the app does not estimate.

## 9. Thresholds at a glance

| Constant | Value | Used by |
| --- | --- | --- |
| File limit | 50 MiB | Intake |
| Pixel limit | 40 MP | Intake |
| Analysis long side | Source dimensions | Pixel analysis |
| Worker timeout | 300 s of inactivity | Suite workers |
| Thumbnail flag | correlation < 0.75 | Metadata |
| FFT spike | > 1.55 × radial baseline + 1.2 | Statistics |
| BAG global / local phase | 1.25 / 1.55 | Statistics |
| BAG mismatch flag | > 15% of tiles | Statistics |
| Ghost dip depth | > 18% below both neighbours | Statistics |
| Ghost cluster flag | ≥ 8 blocks | Statistics |
| LSB pair minimum | 10 samples per pair | Statistics |
| Copy-move block / step | 16 px / 4 px | Copy-move |
| Copy-move min displacement | 28 px | Copy-move |
| Copy-move group / flag | ≥ 16 by default / ≥ 30 pairs | Copy-move |
| ORB self-match ratio | 0.75 | Copy-move ORB |
| Affine useful | ≥ 26 inliers, ≥ 0.6 ratio, ≥ 3% footprint | Copy-move ORB |
| Pairwise ratio / homography | 0.75 / 4 px RANSAC | Pairwise |
| Residual tile | 128 px | Reference residuals |
| Shadow component | ≥ max(150 px, 0.15%) | Shadow |

## 10. Evidence artifacts

| File | Tool | Content |
| --- | --- | --- |
| `thumbnail_vs_primary.png` | Metadata | Embedded thumbnail beside the decoded primary image. |
| `thumbnail_difference.png` | Metadata | Absolute RGB difference between thumbnail and primary image. |
| `jpeg_recompression_difference.png` | ELA | Scaled absolute difference after re-encoding. |
| `browser_2d_fft_spectrum.png` | Statistics | Shifted log-magnitude spectrum. |
| `browser_pca_pc3.png` | Statistics | PC3 greyscale rendering. |
| `browser_block_grid_map.png` | Statistics | Per-tile phase agreement overlay. |
| `browser_dct_energy_map.png` | Statistics | 8×8 DCT AC coefficient energy heatmap. |
| `browser_jpeg_ghost_map.png` | Statistics | Largest lower-quality ghost cluster. |
| `browser_lsb_bitplane0.png` | Statistics | RGB LSB planes. |
| `spatial_copy_move_candidates.png` | Copy-move | Cluster overlay. |
| `repeated_region_feature_matches.png` | Copy-move ORB | ORB affine inliers. |
| `pairwise_orb_matches.png` | Pairwise | Side-by-side correspondences. |
| `reference_residual_map.png` | Residuals | Per-tile correlation tint. |
| `shadow_candidate_map.png` | Shadow | Candidate shadow vectors. |

## 11. Determinism and sampling

- Hashing is exact and reproducible for identical bytes.
- Structure parsing is deterministic.
- Pixel tools depend on the browser decoder and encoder; ELA and ghost results vary across browsers.
- Downscaling changes which frequencies and blocks are visible. The native-pixel tools report `comparable: false` when the sample was cropped or rotated, and the UI marks comparisons accordingly.
- Nothing in the pipeline is randomised; repeated runs on the same browser and file should match.
