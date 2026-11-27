# Image Forensics Studio

A browser-only image inspection app. It analyzes selected files locally in the browser; the deployed site serves static assets and does not need a server-side image-processing service.

## Run locally

```sh
npm ci
npm run dev
```

Run the regression tests with `npm test`.

Build the static site with `npm run build`. Deploy to Cloudflare Workers Static Assets with:

```sh
npx wrangler login
npm run deploy
```

The Wrangler configuration is in [wrangler.jsonc](wrangler.jsonc). The deploy command builds `dist/` and publishes it as static assets.

## Local processing and storage

- A worker identifies the file format from its bytes, extracts metadata, scans printable strings, and calculates MD5, SHA-1 and SHA-256 digests. Supported files depend on the browser decoder. The limits are 50 MiB and 40 megapixels. Pixel analysis uses a single frame for animated images.
- Analysis workers generate recompression maps, descriptive pixel statistics, repeated-region candidates, experimental high-pass reference comparisons, and estimated solar positions and shadow vectors. OpenCV.js powers ORB feature matching.
- The case and active target persist in IndexedDB. Analysis results stay in the current page. Use **Export report** to save the findings and hashes, and download evidence images from their cards. **Clear case** removes locally stored evidence.
- Image bytes stay on the device. The OpenStreetMap link opens the displayed coordinates in an external service when selected.

## Forensic limitations

Review flags identify measurements worth investigating. They have no calibrated probability or authenticity verdict. File metadata records declarations, JPEG recompression depends on the browser encoder, and shadow vectors come from heuristic segmentation.

The production app works offline after the service worker finishes caching the app and its roughly 15.6 MB OpenCV.js bundle. Processing time and memory depend on the device and browser.
