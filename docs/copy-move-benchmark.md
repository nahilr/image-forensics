# Spatial copy-move benchmark

Run the controlled benchmark from the repository root with Node:

```sh
node scripts/benchmark-copy-move.mjs > copy-move-results.json
```

The script evaluates the worker’s spatial block matcher at its default settings. It generates three deterministic grayscale sources and five cases per seed. Each row records the pixel SHA-256, known mask SHA-256 for edits, flag, leading displacement, and any failure. The top-level worker hash identifies the implementation under evaluation. The hashes of image inputs cover raw RGBA bytes in row order.

The test records the exact source and destination rectangles drawn by the worker through a canvas adapter. It scores their union against the support of the known copy operation, using precision, recall, and intersection over union (IoU). A missing map gets zero recall and IoU and undefined precision. The image flag and the existence of a map are separate outcomes. Keep related seeds and derivatives together when extending the suite.

The current runner reports candidate counts and localization. The flag counts below describe the older thresholded implementation.

## Baseline

Measured locally against worker SHA-256 `2c4c68e3d12815ea9bcbb4bed9ac2c4b5c2a71e1f70d54f335bf7bbad7a1c336` with no failed cases.

| Case | Flagged | Union mask IoU |
| --- | ---: | ---: |
| Unique texture control | 0/3 | — |
| Repeated texture control | 3/3 | — |
| 56 px exact off-grid translation | 3/3 | 1.0 each |
| 24 px exact off-grid translation | 0/3 | 0 each |
| 56 px copy rotated 90° | 0/3 | 0 each |

The repeated control shows how structurally correct correspondences can lead to a false inference of manipulation. The small and rotated clones show concrete misses of the spatial pass under its current defaults.

These synthetic cases measure specific behaviors. They lack camera noise, natural texture, and codec effects. The harness exercises only the spatial pass, without the ORB pass, the browser decoder, or the rendered evidence UI. The sample is too small and artificial for a population error estimate. For broader validation, use held-out originals, benign re-encodes, and annotated edits as described in [Forensic validation priorities](forensic-validation.md).
