# Copy-move benchmark on real photographs

This follow-up uses three public photographs whose pixels were absent from the synthetic benchmark and were never used to tune the detector. The input files are the scikit-image 0.25.2 examples *Astronaut* (NASA), *Coffee* (Rachel Michetti), and *Rocket* (SpaceX). Published versions serve as controls. Their earlier editing or export histories are unknown. [Source documentation](https://scikit-image.org/docs/0.25.x/api/skimage.data.html)

## Reproduce

Use Node and Python with Pillow. The recorded run used Node 24.22.1, Pillow 12.3.0, and libjpeg-turbo 3.1.4.1. The preparation script downloads the three sources to a cache and verifies each SHA-256 before decoding. It records source URLs and hashes, derivative settings, actual pixel hashes, and truth-mask hashes in the benchmark output. The generated manifest contains lossless RGBA samples at each derivative's full dimensions.

```sh
python scripts/prepare-real-copy-move.py /tmp/forensics-photo-cache /tmp/forensics-photo-manifest.json
node scripts/benchmark-copy-move.mjs --manifest /tmp/forensics-photo-manifest.json > /tmp/forensics-photo-results.json
```

Each source has three negative controls (published file, crop, and ordinary JPEG re-export) and four known edits. The patch locations and sizes are fixed across sources and were chosen before evaluating the matcher. The historical run used the same thresholds for every case. The current runner reports candidate counts and localization without those thresholds.

The benchmark calls the spatial worker's matcher directly. It records the source and destination rectangles the worker would draw and scores their union against the known patch locations. A missing map counts as zero recall and intersection over union (IoU). The flag and the existence of a map are separate measurements.

## Observed results

All 21 cases completed with worker SHA-256 `852c56dfe0e40d848b2a299c4fe6bbe252ddbf2e9a4577373eacf3ea17b7131e`.

| Input | Flagged | Map IoU |
| --- | ---: | --- |
| Published photo, ordinary crop, or ordinary JPEG export | 0/9 | — |
| 80 px exact translated copy | 2/3 | 0.360, 0.505, 0 |
| 80 px translated copy, then JPEG export at quality 80 | 0/3 | 0 for all |
| 24 px exact translated copy | 0/3 | 0 for all |
| 80 px copy rotated 90 degrees | 0/3 | 0 for all |

The two detections recovered the planted displacements exactly. Both drawn maps stayed inside the known regions but covered only 36.0% and 50.5% of the union. The spatial pass missed ten of the twelve known edits in this run. All three ordinary control types completed without a flag, but the nine controls share just three source photographs. These results describe the selected cases and cannot estimate real-world error rates.

This benchmark covers realistic pixel content with controlled edits. It excludes ORB, browser decoding differences, rendered UI, and contemporary manipulated images with independently annotated ground truth. Related derivatives form one group per photograph when expanding the evaluation. Compare with the [synthetic benchmark](copy-move-benchmark.md) to see how perfect localization on exact synthetic copies did not carry over to photographs.
