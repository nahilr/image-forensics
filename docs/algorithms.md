# Algorithms

This document describes what each tool computes, which constants it uses, and what it returns. Measurements and candidate maps are reported without a confidence gate. Review flags highlight selected patterns using heuristic criteria and leave weaker results available. Sampling budgets, model parameters, and input requirements still define how each result is computed.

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

For ISO-BMFF files the box length is validated (`≥16`, within the buffer, multiple of four) and the minor-version field is skipped before brands are read. TIFF files are decoded locally with `geotiff` (respecting EXIF orientation tags 1–8 and the 40 MP / block pixel limits) to build the PNG analysis preview when the browser cannot render raw TIFFs natively.

### 1.2 JPEG structure

`parseJPEGStructure` walks markers from offset 2:

- Fill bytes (`FF`) and entropy-coded scan data are skipped correctly; restart markers and `FF 00` stuffing are handled.
- The **primary EOI** (`FF D9`) ends the walk. Everything after it is counted as `trailing_bytes` and classified when it starts with a known signature: ZIP, RAR, 7-Zip, PDF, another JPEG, or all-zero padding.
- **Quantization tables** (`FF DB`) are read in zig-zag order. A table that is redefined with different values disables the quality estimate for that table id.
- Marker offsets, JPEG comments, and table values are visible in the metadata view. To bound storage, marker display retains at most 4096 entries; comments retain at most 100 entries and 4096 bytes each. Tables 0 and 1 are classified by exact match to the standard IJG luminance and chrominance tables. Exact pairs matching [Pillow's Photoshop-equivalent JPEG presets](https://pillow.readthedocs.io/en/stable/reference/JpegPresets.html) are separately identified; other software can use these tables, so a match does not identify the encoder. The limited reference set does not cover every Photoshop version or quality. Redefined tables remain indeterminate. Reference data and its license are credited in [pillow-license.txt](pillow-license.txt).
- **Quality** (`qualityFromTable`) compares the table against the IJG standard table scaled for every quality 1–100, using `floor(5000/Q)` below 50 and `200 − 2Q` at or above 50, clamped to 1…255 (8-bit) or 1…32767 (16-bit). A value is reported only when exactly one quality matches; custom tables return `null`.
- **Frame dimensions & stream info** come from the first SOF marker, capturing `coding_mode`, chroma `subsampling`, `component_count`, `scan_count` (`SOS`), `dht_count`, `restart_interval` (`DRI`), and `app_segments`.
- **Service and encoder indicators** (`inferServiceIndicators`) report matching quantization tables, software and encoder strings, and recognized container markers. JPEG dimensions, scan count, subsampling, and estimated quality are shown as measurements.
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

The **EXIF / XMP / IPTC** view groups tags by source, then by category. EXIF groups its directories, XMP groups its namespaces, and native IPTC groups related fields such as descriptions, credits, and location. ICC, JFIF, and PNG header tags have their own sections. Filtering searches sources, categories, full tag paths, and displayed values.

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

The raw bytes are decoded as Windows-1252 and scanned for printable ASCII runs of at least four characters, recording raw byte offsets and JPEG `SOI`/`EOI` marker occurrence counts (`jpeg_marker_counts`). The stored inspection retains up to 300 short samples for reports. The strings table searches the complete original file in a worker and displays results in pages of 100, including runs beyond those samples, with optional category filters (`contact`, `software`, `provenance`). Search includes the full contents of each run. Long runs display their first 4096 characters and provide a download of the full string. Recognized terms such as `photoshop`, `lightroom`, `c2pa`, and `synthid` are marked as leads, not evidence of manipulation.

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
2. Orientations are ranked by aspect-ratio agreement, then by luminance correlation.
3. The primary image is center-cropped to the thumbnail’s aspect ratio. Both are resized to at most 256 px on the long side.
4. The report gives luminance correlation and mean absolute difference. Correlation is undefined when either image has constant luminance.

The viewer offers a blend overlay, a horizontal split wipe, and raw or 6× RGB difference. Cropping, camera preview pipelines, and edited metadata can all affect the measurements.

## 3. Interactive pixel tools

These run on the main thread against the displayed canvas.

| Tool | Method |
| --- | --- |
| Magnifier | Nearest-pixel sampling with per-channel readout. Optional equalisation, per-channel or global auto-contrast, Laplacian edges, and inversion. Transparent pixels are skipped by filters. |
| Tone adjustments | Adjusts brightness (`−100…100`), contrast (`0.1…3.0`), and gamma (`0.1…3.0`) over RGB while preserving alpha. **Auto levels** estimates contrast from the 1st–99th luminance quantiles and matches brightness and gamma to the median. |
| Level sweep | Converts to luma (`0.2126R + 0.7152G + 0.0722B`), maps `[lower, lower+width]` to `[0,255]`, and preserves alpha. The histogram uses the same luma formula as the output. |
| Color channels | RGB previews retain only the selected component. Cb and Cr use the full-range BT.601 inverse transform with Y and the other chroma component fixed at 128. Display RGB is clipped to 0–255. Grayscale repeats the selected value across RGB. Y always uses grayscale. Histograms and measurements use the channel value before display mapping or blending. |
| Luminance gradient | Central differences of luma, either surface-normalised (`128 − 127·dx/n`, `128 − 127·dy/n`, `128 + 127/n`) or unnormalised (`128 − 127·dx`, `128 − 127·dy`, `128`). Edge pixels reuse the nearest neighbour so borders are not invented. |
| Noise residual | Separable 3×3, 5×5, or 7×7 median residual, blockwise residual standard deviation (`residual-variance` over 16–64 px windows with robust cutoff `median + 3 × 1.4826 × MAD`), 3×3 Laplacian high-pass, or 3×3 local variance, with optional equalisation and alpha preservation. |
| ELA preview | Canvas JPEG re-encode at the chosen quality, decode, per-channel absolute difference, rendered in standard ELA (`Difference`), a false-color `Difference heatmap` (`Viridis`, `Inferno`, `Magma`, `Jet`, `Grayscale`, or default intensity ramp) with top `32×32` mean-error blocks, or an interactive `Q15–100` (step 5) quality curve sweep. Fails explicitly if the browser does not return a JPEG. |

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
- Mean subtraction and a selectable separable window: Hann (default), Hamming, or rectangular (`none`).
- In-place radix-2 FFT: rows then columns, with precomputed bit-reversal, cosine, and sine tables.
- Magnitude is `log1p(hypot(re, im))`, shifted so the centre is zero frequency. Display range maps the 1st–99.9th percentile to 0–255 with the default blue→green→white ramp or a `Viridis`, `Inferno`, `Magma`, `Jet`, or `Grayscale` palette and adds centre lines and radii.
- **JPEG-grid harmonic strength:** when sampled extent is at least 32 px on an axis, compares axial power at `1/8`, `2/8`, and `3/8` cycles/pixel against nearby offset bins and reports horizontal and vertical ratios.
- **Local peaks:** counts maxima on one half-plane, excluding zero frequency. Reports the strongest peak’s excess over the mean at its radius.

- Radial power averages non-DC squared FFT magnitudes by radius up to 0.5 cycles/pixel. Directional power averages the same samples in 5° bins. Directions indicate intensity change, perpendicular to stripe orientation. Both plots use decibels relative to their strongest bin.
- Local spectra show up to 4 × 4 source-resolution tiles sampled across the image, with labeled tile origins and a common decibel scale. Each displayed spectrum cell retains the strongest bin it covers.

### 4.3 PCA color decomposition

- Builds the 3×3 RGB covariance matrix from mean-centred channels.
- Solves it with a cyclic Jacobi eigen-decomposition.
- The smallest-variance eigenvector is PC3, the "noise" colour direction.
- PC3 values are stretched between the 0.5th and 99.5th percentiles and rendered as greyscale.
- The interactive PCA preview can choose PC1–PC3, projection, component, residual difference, distance to the selected component, or regional `32×32` projection anomalies (`anomaly`, flagging blocks whose RMS projection is at least `2×` the global RMS); optionally it linearizes sRGB, chooses a heatmap palette, and inverts the display. Projection and distance can use percentile auto-contrast or no enhancement. Linearized values are displayed in linear space.
- Metrics report eigenvalues, variance percentages, eigenvectors, mean RGB, and anomaly region counts when active.

### 4.4 JPEG block-artifact grid (BAG) & 8×8 DCT periodicity

- Converts to luma.
- For each axis, sums absolute neighbour differences per phase `position mod P` (`P` selectable as 4, 8, or 16 px; default 8).
- Reports the strongest phase and its ratio to the other phases’ mean when measurable. Flat or tied phases may be indeterminate. The overlay compares local phases in 32 px tiles with the overall phase, and the `Local phase map` view color-codes each tile’s detected horizontal/vertical phase directly.
- For a JPEG, the block-grid map is available even if the phase cannot be measured. Red marks tiles with a different phase, green marks matching tiles, and white lines show the overall phase.
- **8×8 DCT analysis** reads baseline Huffman JPEG coefficients. The energy map uses dequantized AC values. The periodicity scan ranks periods 2–16 across all populated bands using a sample-weighted ratio, excluding padded blocks. It reports scores and sample support for interpretation.

### 4.5 JPEG ghost sweep

- Requires a JPEG with at least one complete 16×16 block. Tests each of the 64 grid origins that still has a complete block after the offset.
- Sweeps browser JPEG quality settings below the source quality estimate when available, or a custom `[min, max, step]` range. With no estimate, it scans the planned full range.
- Error is mean squared RGB difference per block. A local minimum is any measured dip below both adjacent quality settings.
- In cluster mode, highlights the largest group of connected blocks with the same minimum quality, including single blocks, and reports mean dip depth. In **Per-block quality map** mode (`view: "quality"`), evaluates offset `(0, 0)`, renders each block’s lowest-error quality index using the selected palette, and records `minimum_quality_histogram`. If there is no local minimum, the output shows the source and the report gives the measurements available.

### 4.6 LSB pairs-of-values

- Requires an 8-bit truecolour PNG. The pairs-of-values test reads stored RGB directly from PNG scanlines, including samples beneath transparency, before browser color conversion.
- Blue-channel statistics appear under Steganography → Statistical indicators. RGB bit-plane rendering is available under Stored bit planes.
- On the blue channel, for each pair `(2k, 2k+1)` with any samples:
  `χ² += (a − b)² / (a + b)`, `dof++`.
- Reports `χ²/dof`, one-bit ratio over blue values, and its distance from 0.5.
- Includes sparse populated pairs. The statistic describes the sample distribution.

## 5. Copy-move candidates

### 5.1 Spatial block matching (primary)

- Defaults to 16×16 blocks and a 1024 px image side. Block size and analysis resolution are adjustable.
- The exact pass verifies full blocks of equal quantized luminance after a rolling-hash lookup. The approximate pass compares quantized Haar descriptors and samples common buckets to bound the number of pairs.
- The scanner ranks connected displacement groups by their support, residual error, and descriptor ambiguity. A single candidate remains eligible for display.
- The overlay draws up to eight ranked groups or up to 24 with Show more. Gray indicates local repetition between overlapping blocks. The report gives the total number of candidate groups and scores for the groups shown.

### 5.2 ORB feature check

- Self-matches up to 5000 ORB features. Nearest-neighbor distance and its ratio to the runner-up rank candidates. Self-pairs and duplicate pairs are omitted.
- Fits affine models to nearby displacement groups using RANSAC with a 3 px residual tolerance. Matches between separate keypoint neighborhoods lead the report when they yield a fit. The report counts overlapping candidates and labels a fit based on them.
- Shows ranked descriptor candidates even if an affine model could not be fitted. Amber lines identify the leading fit’s inliers.

## 6. Pairwise ORB matching

- Both images are decoded to greyscale at source resolution. Up to 2500 ORB features are compared with Hamming distance.
- Retains the closest match per reference descriptor and ranks candidates by their nearest-neighbor ratio and distance.
- With at least four pairs it can fit a homography using RANSAC with a 4 px residual tolerance. The overlay shows descriptor candidates and marks fitted inliers in amber. The report gives each inlier bounding-box area when measurable.

Aligned view and Difference run on demand at decoded target resolution. The target-to-reference homography is used when at least 12 matches and 10% of candidates fit, each inlier bounding box covers at least 5% of its image and the projection stays finite across the target. These are heuristic display safeguards. If the fit fails these checks, equal-size images use the original grid and unequal-size comparisons stop.

The worker samples reference RGB by bilinear interpolation, rounds to 8-bit channels and excludes out-of-bounds or nonopaque samples. Overlap is measured against the full target area. Mean absolute error, root mean square error and maximum absolute error use the unamplified channel differences. The difference PNG multiplies each absolute difference by four and clips at 255. Interpolation, camera motion and compression can all create visible residuals.

## 7. Reference residuals

- Target and references decode at source resolution.
- References must decode to the **same source dimensions** as the target, be opaque, and not duplicate the target SHA-256. Up to six are used.
- Residual = luma minus the 3×3 mean (a high-pass filter).
- Each usable reference gets its own Pearson correlation with the target residual. The global score and tile map use the mean residual across usable references. The global score can differ from the average of individual correlations.
- Pearson correlation excludes the one-pixel border without a complete 3×3 neighborhood. The interior is measured globally and in tiles up to **128×128**, including partial edge tiles.
- The overlay tints tiles blue for positive and orange for negative correlation, with opacity proportional to magnitude.
- This is **not** PRNU estimation: there is no geometric alignment, no sensor calibration, and no source attribution.

## 8. Shadow and solar geometry

- Requires valid GPS and a `capture_time_utc` value produced by the offset-aware parser.
- Solar azimuth and elevation use the NOAA solar equations (Julian date, mean longitude/anomaly, equation of centre, apparent longitude, obliquity, declination, equation of time, hour angle). Results are degrees from north and degrees above the horizon.
- Shadow candidates compare each pixel to its local mean. The algorithm pairs the largest darker connected regions with their nearest lighter regions by mean luminance. It draws up to 80 vectors, ranked by length.
- Comparing image-space direction with world-space solar azimuth requires camera pose, which the app does not estimate.

## 9. Input, sampling, and display limits

| Constant | Value | Used by |
| --- | --- | --- |
| File limit | 50 MiB | Intake |
| Pixel limit | 40 MP | Intake |
| Worker timeout | 300 s of inactivity | Suite workers |
| Default spatial block and image size | 16 px and 1024 px long side | Copy-move |
| Spatial overlay | 8 groups, or 24 with Show more | Copy-move |
| ORB display budget | 160 pairs | Copy-move ORB and Pairwise |
| Geometric residual tolerance | 3 px affine, 4 px homography | ORB model fits |
| Residual tile | 128 px | Reference residuals |
| Shadow display budget | 80 vectors from the 160 largest regions per class | Shadow |

## 10. Evidence artifacts

Portable HTML additionally renders report-only PC3, baseline ELA, thumbnail RGB difference, and RGB bit-0 images when the corresponding measurements are available.

| File | Tool | Content |
| --- | --- | --- |
| `thumbnail_vs_primary.png` | Metadata | Embedded thumbnail beside the decoded primary image. |
| `browser_2d_fft_spectrum.png` | Frequency analysis | Shifted log-magnitude spectrum. |
| `browser_radial_power.png` | Frequency analysis | Mean power by spatial frequency. |
| `browser_directional_power.png` | Frequency analysis | Mean power by orientation of intensity change. |
| `browser_local_spectra.png` | Frequency analysis | Sampled tile spectra with labeled origins and a shared scale. |
| `browser_block_grid_map.png` | JPEG compression analysis | Per-tile phase agreement overlay. |
| `browser_dct_energy_map.png` | JPEG compression analysis | 8×8 DCT AC coefficient energy heatmap. |
| `browser_jpeg_ghost_map.png` | JPEG compression analysis | Largest lower-quality ghost cluster. |
| `browser_jpeg_ghost_quality_map.png` | JPEG compression analysis | Per-block minimum-error JPEG quality index map. |
| `spatial_copy_move_candidates.png` | Copy-move | Cluster overlay. |
| `repeated_region_feature_matches.png` | Copy-move ORB | ORB affine inliers. |
| `pairwise_orb_matches.png` | Pairwise | Side-by-side correspondences. |
| `pairwise_aligned.png` | Pairwise | Reference sampled on the target grid. |
| `pairwise_difference.png` | Pairwise | Absolute RGB differences at 4× display gain. |
| `reference_residual_map.png` | Residuals | Per-tile correlation tint. |
| `shadow_candidate_map.png` | Shadow | Candidate shadow vectors. |

## 11. Determinism and sampling

- Hashing is exact and reproducible for identical bytes.
- Structure parsing is deterministic.
- Pixel tools depend on the browser decoder and encoder; ELA and ghost results vary across browsers.
- Downscaling changes which frequencies and blocks are visible. The native-pixel tools report `comparable: false` when the sample was cropped or rotated, and the UI marks comparisons accordingly.
- Nothing in the pipeline is randomised; repeated runs on the same browser and file should match.
