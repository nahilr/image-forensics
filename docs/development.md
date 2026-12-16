# Development

## Requirements

- Node.js `^20.19.0` or `>=22.12.0` (required by Vite 8).
- npm 10 or newer.
- A modern browser with module workers, `OffscreenCanvas`, `createImageBitmap`, `IndexedDB`, `WebAssembly`, and service-worker support for manual testing.
- Cloudflare CLI (`cf`) authentication only when deploying.

## Commands

| Command | Effect |
| --- | --- |
| `npm ci` | Reproducible install from `package-lock.json`. |
| `npm run dev` | Vite dev server on `127.0.0.1`. |
| `npm test` | `node --test tests/*.test.js`. |
| `npm run build` | Vite production build, then generates `dist/sw.js`. |
| `npm run preview` | Serves the production build locally. |
| `npm run deploy` | Builds and runs `cf deploy ./dist`. |
| `npx cf deploy ./dist --dry-run` | Validates the Cloudflare static-assets deploy without publishing. |

## Repository layout

```text
.
├── README.md                  Product overview and quick start
├── docs/                      This documentation set
├── package.json               Scripts and dependencies
├── vite.config.js             Static build and Tailwind v4 configuration
├── cloudflare.config.ts       Cloudflare static-assets configuration
├── scripts/
│   └── write-service-worker.mjs   Post-build offline cache generator
├── src/
│   ├── public/                Icons and web app manifest (copied to dist)
│   └── static/
│       ├── index.html         Application shell and tool panels
│       ├── css/               Tailwind input, compiled styles, toasts
│       └── js/
│           ├── app.js         UI, intake, case, canvases, reports
│           ├── local-inspector.js        Inspector worker facade
│           ├── local-inspector.worker.js Byte/structure/metadata/hash engine
│           ├── local-analysis.worker.js  Pixel, statistical, matching engine
│           ├── local-keypoint.worker.js  OpenCV.js ORB engine
│           ├── local-mode.js             Analysis orchestration and reports
│           ├── local-store.js            IndexedDB case store
│           ├── forensic_canvas.js        Main-thread pixel filters
│           └── slider.js                 Comparison divider
└── tests/
    ├── fixtures/forensic-target.jpg       Single generated test image
    ├── inspector.test.js
    ├── analysis.test.js
    ├── forensic-canvas.test.js
    └── workflow.test.js
```

## Test strategy

Tests use the built-in `node:test` runner and run without a browser:

- **Inspector tests** construct JPEG/PNG byte streams for parser edge cases and inspect the generated fixture for metadata, orientation, GPS, and exact hashes.
- **Analysis tests** load worker source in a `node:vm` context, stripping ESM imports, and provide a minimal `OffscreenCanvas`/canvas stub. Functions are exercised directly on synthetic pixel arrays.
- **Canvas tests** call `ForensicCanvasEngine` methods on typed arrays, covering transparency, single-row/single-column boundaries, and encoder failure.
- **Workflow tests** stub `Worker` to verify abort, timeout, and error isolation; exercise reference selection and report sanitisation; and run the service-worker generator twice to prove the cache revision tracks content.

The fixtures are `tests/fixtures/forensic-target.jpg` (1200×900, baseline JPEG Q75, orientation 6, synthetic camera/software EXIF, XMP, IPTC, synthetic composite provenance tag, embedded sRGB ICC profile, JPEG comment, fake GPS, capture time offset, differing embedded thumbnail, signed C2PA manifest store, plus spatial/ORB copy-move, BAG phase variation, and shadow-vector regions), `tests/fixtures/c2pa-test-anchor.pem` (matching test CA trust anchor), and `tests/fixtures/srgb.icc` (a generated sRGB profile). All are generated content, so tests do not depend on personal photos or external downloads.

When changing an algorithm, update or add a test that fails on the old behaviour. Parser changes need a hand-built byte stream; pixel changes need a deterministic synthetic image.

### Browser inspection regression

After `npm run build`, use the optional [Playwright setup](browser-benchmark.md) and run:

```sh
node scripts/check-inspection.mjs /tmp/image-forensics-browser/node_modules/playwright/index.mjs chromium firefox webkit
```

The check uses a disposable profile per engine, the small JPEG fixture, desktop and phone viewport sizes, and the built app. It checks control placement, actual pixel size, comparison alignment, keyboard split adjustment, the lens, panning and zoom after reload. Supply only the engines installed locally.

### Suite scheduling regression

Run `node scripts/check-suite.mjs /tmp/image-forensics-browser/node_modules/playwright/index.mjs chromium firefox` after building. The check verifies automatic basic statistics and first-open analyses, including matching and JPEG ghost, independent shadow reruns, PCA preset restoration, and portable evidence.

## Extending the analysis engine

A new analysis tool touches four places.

1. **Worker** — add a function to `local-analysis.worker.js` (or the keypoint worker for OpenCV work) and a branch in its `message` handler. Return `{ metrics, blob }`, `{ metrics, evidence }`, `{ metrics, evidence_files }`, or `{ metrics: { available: false, reason } }`. Never throw for an expected precondition; return `unavailable(reason)`.
2. **Orchestration** — add the key to `moduleLabels` in `local-mode.js`, handle it in `analyzeModule`, and describe it in `describeWorkerResult` or a dedicated `describe*` function. Push human-readable `findings`, honest `limitations`, and `observations` only for thresholds that deserve review.
3. **Evidence outputs** — create files through the `evidence()` helper so each one carries a `category`, `kind`, `description`, and optional `unavailableReason`. Use a category from `evidenceCategoryOrder` so grouped galleries, the sidebar and the report stay in the same order. Add multi-output workers to `evidence_files` instead of a single `blob`.
4. **UI** — add a tab/panel in `index.html`, a renderer in `app.js`, and add the key to `suiteKeys` if it belongs in the full single-image suite, and to `automaticKeys` if it should also run on import. Evidence galleries are keyed by tool name and rendered by `renderEvidenceGroups`; do not hand-build gallery markup.
5. **Tests** — add a deterministic case in `tests/analysis.test.js`, including the unavailable path; add report/grouping assertions in `tests/workflow.test.js` when outputs gain new metadata.

Checklist for a new tool:

- [ ] Bounded input dimensions and an explicit timeout path.
- [ ] `available: false` with a reason when preconditions fail.
- [ ] No fabricated score, probability, or verdict.
- [ ] Evidence blob named and labelled consistently with the table in [algorithms.md § Evidence artifacts](algorithms.md#10-evidence-artifacts).
- [ ] Reviewed against [methodology.md](methodology.md) for overclaiming.

## Conventions

- Workers must not touch the DOM. Use `OffscreenCanvas`, `createImageBitmap`, and typed arrays.
- Load OpenCV.js only in the keypoint worker; delete every `Mat`, `KeyPointVector`, `DMatchVectorVector`, and `BFMatcher` in a `finally` block.
- Prefer `null` over `0` for undefined measurements, and return reasons instead of silently skipping.
- Keep the main thread responsive: worker calls are asynchronous and abortable through `AbortSignal`.
- Pass files through `imageBytes()` so the declared MIME matches the detected content type.
- Keep image processing local. Any network access must be user-initiated and disclosed; never silently upload files.
- Keep thresholds as named literals near their algorithm, and document any change in [algorithms.md](algorithms.md).

## Service worker generation

`npm run build` runs `scripts/write-service-worker.mjs` after Vite. The script:

1. Walks `dist/` (excluding `sw.js`).
2. Hashes each path and file into one revision string.
3. Writes a cache name such as `forensic-studio-<16 hex chars>`.
4. Emits install/activate/fetch handlers that precache the build, delete older caches, serve navigations from the cached `index.html`, and answer only known app URLs from cache.

If you add a build artifact, no change is needed; it is picked up automatically. If you add a runtime URL outside the build, it will not be cached.

## Deployment

```sh
npm ci
npm test
npm run build
npx cf deploy ./dist --dry-run
npm run deploy
```

`cloudflare.config.ts` sets the Worker name (`image-forensics-studio`), compatibility date, and `assets.notFoundHandling: "single-page-application"`, and `cf deploy ./dist` publishes `./dist` with no Worker script, binding, secret, or database to provision. After deploy, verify:

- First load works and the service worker installs.
- Reload while offline still opens the app.
- A small JPEG completes inspection and the suite.
- A second load picks up the new cache revision after a deploy.

## Troubleshooting

| Symptom | Likely cause | Action |
| --- | --- | --- |
| `Image exceeds the 50 MiB` / `40 megapixel` | Intake guard | Downscale or crop a working copy; keep the original for hashing. |
| `This browser could not decode …` | Unsupported codec or damaged file | Try a current Chromium-based browser; confirm the file opens elsewhere. |
| `The analysis timed out` | Large image or slow device | Close other tabs, retry the tool, or use a smaller working copy. |
| `Close other tabs running this app` | IndexedDB upgrade blocked | Close older tabs and reload. |
| OpenCV tool fails | WebAssembly or worker failure | Reload; check the console for worker errors; confirm the browser allows WASM. |
| Stale UI after deploy | Old service worker cache | Reload; the new worker activates and removes old caches. |
| `cf` authentication error | Not logged in | `npx cf auth login`. |

## Release checklist

- [ ] `npm ci && npm test && npm run build`
- [ ] Manual pass in a clean browser profile: intake, suite, one pairwise run, report download, offline reload.
- [ ] No credentials, `.env`, local sample folders, or agent artefacts staged.
- [ ] `docs/` reflects any changed thresholds or tools.
- [ ] Licence chosen and referenced from `README.md`.
- [ ] `npx cf deploy ./dist --dry-run` succeeds.
