# Image Forensics Studio

A privacy-first, browser-only workspace for inspecting images and recording what the measurements do and do not show. Files are decoded on the device. The deployed site is a static PWA served from Cloudflare Workers Static Assets; there is no upload endpoint and no server-side image processing.

## What it does

| Area | Capability |
| --- | --- |
| Case workspace | Add a target, comparison images, and noise references; keep the case in IndexedDB; collect review flags; export Markdown, plain text, JSON, or a portable HTML report with the original image and available evidence. |
| File inspection | Signature-based format detection, JPEG/PNG/WebP structure parsing, JPEG stream parameters & service heuristics, EXIF/XMP/IPTC metadata, embedded thumbnail comparison (blend, split wipe, 6× diff), progressive JPEG & WebP hidden-pixel inspection, ICC profile header & LittleCMS comparison, searchable printable strings, MD5/SHA-1/SHA-256 digests, and local C2PA claim reading. |
| Pixel tools | Forensic magnifier with pixel readout, tone analysis (level sweep & tone adjustments), color analysis (luminance gradient & RGB/Y/Cb/Cr channels), multi-mode noise residual (selectable median kernel, residual variance map, Laplacian, local variance), and error level analysis with difference heatmap & Q15–100 quality curve. |
| Frequency analysis | 2D FFT spectrum with selectable Hann, Hamming, or rectangular windows, radial and directional power, and local tile spectra. |
| JPEG compression analysis | JPEG 8×8 block-artifact grid, 8×8 DCT AC energy and double-JPEG periodicity scan, and JPEG ghost sweep. |
| Interactive PCA | Color decomposition with adjustable components, enhancement, and comparison. |
| [Steganography](docs/steganography.md) | Original-byte inspection, entropy, signatures, PNG and BMP bit planes, RS and sample pair estimates, JPEG AC distributions, supplied-passphrase Steghide extraction and hashed downloads. |
| Copy-move search | Spatial copy-move candidates with sensitivity presets and displacement vectors, ORB feature matching and affine checks. |
| Image comparison | Pairwise ORB matching, RANSAC alignment, RGB differences, side-by-side file details and high-pass residual correlation against dimension-matched references. |
| Geometry | NOAA solar position from GPS and capture time plus heuristic shadow-vector candidates. |

Every result is descriptive. The application reports measurements and candidate regions for manual review; it does not assign an authenticity score or verdict.

Frequency analysis also includes a peak inspector and multiscale detail map. Region spectrum comparison and resampling periodicity start when their subtabs open. JPEG compression analysis includes quantization table comparison, stored coefficient histograms, regional Ghost curves, and shifted-grid periodicity. JPEG scans start when their subtabs open.

## Inspecting images

Choose a file, drop it into the workspace, or paste an image from the clipboard. TIFF analysis uses an 8-bit preview of the first page. Metadata, hashes, and the downloadable original in the portable report use the source file.

Run controls sit beside the tool title. Use the right side of the header for **− / +**, **Fit**, **1:1**, **Lens** and **Compare** where available. With **Lens** active, select **2×, 4×, 8× or 16×** relative to the displayed image. The default is 4×. The controls follow the focused or hovered preview. Each working image remembers its zoom across tools, evidence previews and reloads. Fit adapts to each viewport. Clearing the case removes its saved zoom settings.

Drag a zoomed image to pan, or hold Alt and scroll to zoom around the pointer. With the viewport focused, use **+ / −**, **0** for Fit, **1** for actual pixels and the arrow keys to pan. Compare shows the original on the left and the analysis on the right without changing the viewport. On compatible generated outputs, **Show overlay** in the sidebar blends the analysis with the original at the selected opacity. Drag the divider or focus it and use arrow keys to adjust the split. Fit and zoom affect display only.

Click the zoom percentage or a slider value to enter a number. Press **Enter** to apply or **Escape** to cancel. Double-click a slider to restore its default or the comparison divider to center it. Use the reset arrow in a settings panel to restore its defaults. With the lens active, scroll to change magnification. Click a Pixel magnifier readout to copy it.

On aligned previews, hold **Space** to see the original. Open **•••** to toggle the pixel grid or measure a rectangle. Region statistics show the mean, population variance and histogram of each decoded RGB channel, excluding fully transparent pixels. The pixel grid appears at 800% and above and can be disabled in the same menu.

Use **[** and **]** to cycle through targets. Aligned previews share the current pan position. **Copy** places the output image on the clipboard when the browser permits it. Viewer overlays such as the grid and measurement rectangle stay out of copied and downloaded images.

In **Tone Analysis**, the **Level Sweep** tab isolates a brightness range. The **Tone adjustments** tab applies brightness, contrast, and gamma to the full preview. **Auto Levels** estimates settings from the visible luminance histogram. Tone adjustments reset when you switch targets by default. Use **Show overlay** and its opacity slider to compare live analysis with the original.

Outside form fields, **1–9** open Metadata, ELA, Noise, Copy-move, Color analysis, Interactive PCA, Frequency, JPEG Blocks, and Embedded Thumbnail. **F** fits the image, **M** opens the lens, **C** toggles split compare, **O** toggles the overlay, and **E** downloads the visible output or opens the report workspace.

In **Noise**, open **Median residual** for a kernel setting or **Residual variance** for the kernel and window settings. The map displays the standard deviation of luminance residuals. In **Frequency Analysis**, choose a window and rerun the analysis. In **JPEG Compression Analysis**, an optional Ghost sweep range controls which recompression qualities are sampled. Open **JPEG ghost sweep** for the largest minima cluster or **Per-block quality map** for local minima on the native JPEG grid. Each subtab has its own result. Open **Raw metrics** below a result to inspect or download its JSON.

Noise residual variance and live ELA list their strongest measured regions in the tool controls. In **Copy-move search**, the approximate match error limit filters candidate pairs. The display cap limits how many pairs are drawn. In **Steganography**, printable strings can be filtered by category, and their byte offsets open the original bytes. **Export dossier** can download the full report or JSON for one analysis.

Select a region's coordinates to highlight it in the preview. ELA reports maximum error and standard deviation, and Noise marks regions above a robust threshold based on the median and median absolute deviation. The FFT reports power at JPEG-grid harmonics relative to nearby frequencies. The string inspector counts raw JPEG start and end marker sequences, including occurrences inside embedded data. Choose a palette and rerun the FFT, DCT energy map, or JPEG Ghost quality map to recolor it.

## Quick start

Requires Node.js `^20.19.0` or `>=22.12.0` (the Vite 8 requirement).

```sh
npm ci
npm run dev        # local development server
npm test           # regression suite
npm run build      # static build + generated service worker
npm run preview    # serve the production build locally
```

Deploy to Cloudflare Workers Static Assets:

```sh
npx cf auth login
npm run deploy     # runs the build, then cf deploy ./dist
```

Configuration lives in [`cloudflare.config.ts`](cloudflare.config.ts); the deploy publishes `dist/` with single-page-application fallback.

## Privacy model

- Image bytes, derived pixels, and results stay in the browser tab and in the local IndexedDB case store.
- Analysis workers are loaded from the same origin and receive only the files you select.
- Optional URL import contacts the image host directly; the host must permit cross-origin access. When embedded GPS coordinates are present, the metadata view renders an OpenStreetMap preview (`openstreetmap.org`) and an external map link.
- C2PA reading disables remote manifest and certificate-status fetching. Optional local PEM trust anchors enable signer trust checks against the investigator's chosen policy.
- Portable HTML reports include the original image (including metadata), available derived evidence images and report. Unavailable outputs are labeled. Anyone with a copy can read or alter it; large images produce large reports.
- There are no accounts or cookies, and the app has no backend. Hosted builds include cookie-free Cloudflare Web Analytics (`static.cloudflareinsights.com`) for aggregate pageview and Web Vitals metrics; when requested, the browser fetches a URL image from its host and can open OpenStreetMap for GPS coordinates.

## Bounded processing

- 50 MiB maximum file size and 40 megapixels maximum decoded image.
- Pixel tools use source dimensions. The FFT combines native-resolution tiles, and thumbnail matching uses the embedded preview’s scale. Hashes cover the complete original file.
- Each suite worker has a five-minute inactivity timeout and is aborted when the active target changes.
- The OpenCV.js worker is about 15.6 MB and the C2PA WebAssembly module about 9 MB uncompressed, so the first offline install needs bandwidth and storage.

## Documentation

| Document | Contents |
| --- | --- |
| [docs/README.md](docs/README.md) | Documentation index and reading paths. |
| [docs/architecture.md](docs/architecture.md) | Runtime components, data flow, storage, build, and deployment. |
| [docs/algorithms.md](docs/algorithms.md) | Inspection and analysis algorithms, sampling limits, and evidence artifacts. |
| [docs/methodology.md](docs/methodology.md) | Investigation workflow, interpretation, validation, and limits. |
| [docs/development.md](docs/development.md) | Repository layout, tests, extension points, and release checks. |

## Licence

MIT © 2026 nahilr. See [LICENSE](LICENSE).
