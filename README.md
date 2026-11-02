# Image Forensics Studio

A browser-only image inspection app. It analyzes selected files locally in the browser; the deployed site serves static assets and does not need a server-side image-processing service.

## Run locally

```sh
npm ci
npm run dev
```

Build the static site with `npm run build`. Deploy to Cloudflare Workers Static Assets with:

```sh
npx wrangler login
npm run deploy
```

The Wrangler configuration is in [wrangler.jsonc](wrangler.jsonc). The deploy command builds `dist/` and publishes it as static assets.

## Local processing and storage

- A dedicated worker extracts metadata, scans file strings, validates dimensions, and computes MD5/SHA-1/SHA-256 hashes.
- Browser analysis workers produce an exploratory JPEG recompression map, descriptive pixel statistics, ORB copy-move candidates, an experimental high-pass reference comparison, and heuristic shadow-vector/solar-position views.
- OpenCV.js/WebAssembly powers ORB keypoint extraction. Its worker bundle is about 15.5 MB and is cached for offline use, so the first installation needs network access and local storage.
- Images and inspection data persist in IndexedDB on this browser. Use **Clear case** to remove them. Analysis results are currently held in page memory; export reports before reloading if you need to keep them.
- Images are not uploaded. GPS coordinates remain local unless you choose the external OpenStreetMap link.

## Forensic limitations

Browser calculations are exploratory and do not establish authenticity. ORB matches are candidates, statistics are descriptive, ELA depends on the browser encoder, the high-pass reference comparison is not PRNU, and the shadow segmentation is heuristic. The detailed review is in [docs/methodology-review.md](docs/methodology-review.md); deployment and module architecture are in [docs/cloudflare-workers-architecture.md](docs/cloudflare-workers-architecture.md).

The browser app can run offline after its service worker has cached all app assets. Processing speed and memory depend on the device and browser. Supported file-size and decoded-pixel limits are enforced locally.
