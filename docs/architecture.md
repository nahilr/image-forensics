# Architecture

Image Forensics Studio is a client-side application. The server publishes static assets; every computation happens in the browser that holds the file.

## System context

```mermaid
flowchart LR
  subgraph Device["User's browser"]
    UI["Main thread UI<br/>app.js + canvases"]
    IW["Inspector worker<br/>bytes, metadata, hashes"]
    AW["Analysis worker<br/>pixels, statistics, maps"]
    GW["JPEG ghost workers<br/>independent grid offsets"]
    KW["Keypoint worker<br/>OpenCV.js ORB"]
    DB[("IndexedDB<br/>case + images")]
    SW["Service worker<br/>offline cache"]
    UI --> IW
    UI --> AW
    AW -. optional .-> GW
    UI --> KW
    UI <--> DB
    SW -. precaches .-> UI
  end

  CDN["Cloudflare Workers Static Assets<br/>dist/"] --> UI
  UI -. optional user click .-> OSM["OpenStreetMap"]
```

There is no API, database, queue, or account service. Cloudflare only serves the build output.

## Components

| Component | File | Responsibility | Runs where |
| --- | --- | --- | --- |
| Shell and workspace | `src/static/js/app.js`, `src/static/index.html` | Navigation, intake, case rendering, canvas tools, findings, report download, lightbox. | Main thread |
| Inspector facade | `src/static/js/local-inspector.js` | Starts the inspector worker and forwards progress. | Main thread |
| Inspector worker | `src/static/js/local-inspector.worker.js` | Format detection, JPEG/PNG/WebP structure, metadata extraction, strings, digests. | Dedicated worker |
| Analysis worker | `src/static/js/local-analysis.worker.js` | ELA, statistics, FFT, PCA, block grid, JPEG ghost, LSB, copy-move, residuals, shadow and solar. | Dedicated worker |
| JPEG ghost sweep | `src/static/js/jpeg-ghost.js`, `jpeg-ghost.worker.js` | Tests all 64 grid offsets at native resolution. | Analysis worker or up to four nested workers |
| [Steganography](steganography.md) | `src/static/js/steg.worker.js` | On-demand original-byte scan, native sample analysis, extraction and SHA-256. | Dedicated worker per action |
| Keypoint worker | `src/static/js/local-keypoint.worker.js` | ORB detection, pairwise descriptor matching, affine/homography models. | Dedicated worker |
| Analysis orchestration | `src/static/js/local-mode.js` | Maps tools to workers, turns metrics into findings and review flags, builds reports. | Main thread |
| Case store | `src/static/js/local-store.js` | IndexedDB records, inspection-version refresh, active target. | Main thread |
| Canvas engine | `src/static/js/forensic_canvas.js` | Magnifier filters, level sweep, luminance, noise, fast ELA. | Main thread |
| Image viewport | `src/static/js/inspection-view.js`, `inspection-options.js`, `workbench-controls.js` | Shared controls, zoom and pan, lens, comparison and decoded region statistics. | Main thread |
| Slider | `src/static/js/slider.js` | Clips the original and live output within the same frame. No canvas re-encoding on slider updates. | Main thread |
| Service worker generator | `scripts/write-service-worker.mjs` | Builds `dist/sw.js` with a content-derived cache revision. | Build step |

The JPEG ghost sweep assigns whole grid offsets to workers. Each worker receives the same opaque RGBA samples from one native JPEG decode. It processes its quality levels in order and retains its largest cluster. Equal-sized clusters are resolved by the earliest row-major grid offset, regardless of completion order. If a nested worker fails, the analysis worker discards partial results and repeats the entire sweep locally.

For each JPEG recompression, the worker copies packed, full-range sRGB samples from the decoded bitmap into a reusable buffer when WebCodecs supports it. RGB and BGR layouts use their own channel offsets. Unsupported layouts, color spaces or copy failures return the lane to canvas readback. The browser encoder, decoder, measured blocks and error arithmetic are identical across paths.

The worker count leaves one logical CPU free and caps concurrency at four. The estimate allows 32 bytes per pixel per worker and a combined budget of 32 MiB on devices reporting up to 2 GiB of memory, 160 MiB at 8 GiB or more, and 96 MiB otherwise. These estimates guide scheduling, not total browser memory usage. Images below 65,536 pixels, large images that cannot fit two workers in the budget, and devices without available concurrency use the serial path.

Workers are created per run and terminated when the run completes, fails, or is aborted. Only the keypoint worker loads OpenCV.js. The [production build plugin](../scripts/opencv-asset.mjs) extracts the pinned package’s embedded WebAssembly bytes into a hashed sibling asset. Workers instantiate it from the same origin, using streaming when available. The service worker caches both files. Development uses the package loader. When upgrading OpenCV, run the byte-equivalence test and a production build because the extraction depends on the package wrapper.

## Data flow

```mermaid
sequenceDiagram
  participant U as User
  participant UI as Main thread
  participant I as Inspector worker
  participant A as Analysis worker
  participant R as Report

  U->>UI: select local file or request URL import
  UI->>UI: URL import fetches directly from image host (if CORS permits)
  UI->>I: File
  I->>I: signature, structure, metadata, strings
  I->>I: MD5 / SHA-1 / SHA-256
  I-->>UI: inspection + thumbnail
  UI->>UI: persist to IndexedDB, render summary
  U->>UI: run suite / single tool
  UI->>A: File + metadata (+ references)
  A-->>UI: metrics + evidence PNGs
  UI->>UI: findings, observations, badges
  UI->>R: buildReport()
  R-->>U: Markdown + JSON downloads
  U->>UI: optional portable HTML export
  UI->>UI: embed original image + available evidence locally
```

1. **Intake.** `importImages` de-duplicates by filename and role within the case and rejects files that fail inspection. Files over 50 MiB or 40 megapixels are refused.
2. **Inspection.** The inspector reads the whole file into memory, identifies the format from bytes (not the extension), parses structure, extracts metadata from the primary image region, then hashes the original bytes in 1 MiB chunks with progress events.
3. **Persistence.** Records keep the `File`, inspection result, role, order, and timestamps. If the stored inspection version differs from `INSPECTION_VERSION`, the file is re-inspected on restore.
4. **Analysis.** Import runs metadata, baseline ELA, shadow, copy-move, and basic frequency and JPEG checks. Additional analyses start when their subtabs first open. Pairwise matching starts once a comparison image is selected. The ribbon runs the full single-image suite. The [analysis queue](../src/static/js/analysis-queue.js) starts independent tools as slots open. It reserves a logical core when possible and estimates 64 bytes per source pixel per active tool against a 128, 320 or 640 MiB scheduling budget depending on device memory. This estimate limits overlap, not the memory needed by any single tool. With only one slot, JPEG compression runs last so its sweep cannot delay the other queued checks. Each tool runs in isolation. The orchestrator converts raw metrics into `findings`, `limitations`, `observations`, and `evidence_files`. Every evidence output carries an `id`, `name`, `label`, `category`, `kind`, `description`, and `comparable` flag; unavailable checks stay in the list with an `unavailableReason` so the UI can explain what was skipped.
5. **Presentation.** `groupEvidenceFiles` orders outputs into canonical categories. The workspace renders one summary strip and one labelled gallery per category, the findings sidebar reuses the same grouping in compact form, and `state.outputFilters` drives the statistical output switcher.
6. **Reporting.** `buildReport` strips object URLs, groups outputs by category and description, summarises completed/unavailable/failed tools, and emits Markdown and JSON. The optional portable HTML export embeds the original image, available evidence, and those reports into one local file.

## Case model

| Role | Used by | Rules |
| --- | --- | --- |
| `suspect` | All tools | Exactly one active target per case at a time; selecting another switches the workspace. |
| `compare` | Pairwise ORB matching | Choose one reference for the pairwise run. |
| `prnu` | Reference residuals | Must decode to the same pixel dimensions as the target; up to six references are used, excluding identical SHA-256. |

Each comparison or noise reference belongs to one target through `targetId`. To use the same file with another target, select that target and upload the file separately.

The case is local to one browser profile on one device. It is not synchronised and is not encrypted at rest beyond the browser's own storage protections.

## Storage schema

- Database: `image-forensics-studio`, version `2`.
- Object store `images`, key path `id`; value fields: `id`, `name`, `role`, `targetId`, `file`, `inspection`, `createdAt`, `order`, `lastModified`.
- Object store `case`, key `active-target`; value: the active image id.
- Analysis results and evidence `blob:` URLs are held in page memory, not IndexedDB. After reload, saved images and inspection metadata return, but analysis must be run again and reports regenerated.
- `clearLocalImages` removes every record. Case overview removes individual references. Removing a target from the ribbon also removes its attached files in one transaction after confirmation.

IndexedDB can be blocked by another tab holding an older schema version; the store rejects with a message asking the user to close other tabs.

## Build and deploy

```mermaid
flowchart LR
  SRC["src/static + src/public"] --> VITE["vite build<br/>target es2022, base ./"]
  VITE --> DIST["dist/"]
  DIST --> SW["write-service-worker.mjs<br/>content hash revision"]
  SW --> DIST
  DIST --> WR["cf deploy ./dist"]
  WR --> CF["Cloudflare edge"]
```

- `vite.config.js` uses `src/static` as the root, `./` as the base, `dist/` as output, no inlined assets, and no legacy transforms.
- `scripts/write-service-worker.mjs` walks `dist/`, hashes every URL and file, and writes `sw.js`. The cache name changes whenever any deployed file changes; old caches are deleted on activation.
- The service worker serves navigations from the cached `index.html`, and only serves other requests from the cache when the URL is part of the build. Unlisted requests are left to the network.
- `cloudflare.config.ts` serves `./dist` via `cf deploy ./dist` with `assets.notFoundHandling: "single-page-application"`. No Worker script, binding, secret, or storage product is required.

## Runtime limits and failure handling

| Concern | Behaviour |
| --- | --- |
| File size | Rejected above 50 MiB (`MAX_FILE_BYTES`). |
| Pixel count | Rejected above 40 MP, checked from stored dimensions when available and again after decode. |
| Analysis scale | Source dimensions. FFT combines 512×512 transforms across the image. Thumbnail matching uses a shared preview scale. |
| Native-pixel tools | Block grid, JPEG ghost, and LSB use an unscaled, orientation-neutral decode and report `comparable: false` when display orientation differs. |
| Time | Up to three tools run concurrently. Each worker has its own five-minute inactivity timeout. The JPEG sweep reports completed recompressions twice per second during active processing. |
| Target switch | The running analysis is aborted; the unfinished result is discarded. |
| Worker error | Recorded as a failed result for that tool; other tools are unaffected. |
| Missing codec | Inspection fails with a browser-decoding message; no partial record is kept. |
| Offline | After first install the app and workers are cached; large-image work still needs the tab to stay alive. |

## Security and privacy boundaries

- Local files are processed on-device. A user-initiated URL import fetches the image directly from its host without credentials or a referrer; the host must allow cross-origin access.
- Evidence images are `blob:` URLs owned by the page and revoked when a case result is released.
- Reports deliberately omit object URLs; they contain names, labels, metrics, findings, and hashes only.
- Metadata can be forged. The application reports declarations and structure and never treats either as proof.
- External navigation to OpenStreetMap is user-initiated. C2PA reading does not fetch remote manifests or certificate status.
