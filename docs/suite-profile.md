# Suite performance profile

The measurements below describe the earlier automatic suite. The current profiler imports the image, lets the import checks finish, and clicks **Run analysis** to time the full suite.

## JPEG and OpenCV optimization comparison

The [paired runs](optimization-runs.csv) use a fresh baseline with the same working-tree changes on both sides, including concurrent changes to PCA and thumbnail outputs. The earlier profile below used a different snapshot. Compare the paired rows directly. The fixture, machine, browser and measurement method match the earlier profile. Each workload ran three times per version, in fresh browsers. The baseline batch ran first. Background load varied.

| Workload | Wall seconds before → after | CPU seconds before → after | Extra peak MiB before → after |
|---|---:|---:|---:|
| Import and automatic suite | 18.320 → 11.752 | 72.06 → 50.22 | 610.3 → 345.4 |
| Statistics | 15.481 → 10.473 | 53.16 → 38.90 | 406.3 → 184.2 |
| Copy-move including ORB | 3.404 → 1.549 | 3.38 → 1.90 | 107.2 → 69.4 |
| Pairwise ORB | 2.175 → 0.836 | 2.09 → 1.16 | 122.3 → 80.7 |

The JPEG sweep alone took 14.654 s before and 10.013 s after. The ORB region stage, including worker startup, took 2.986 s before and 1.286 s after. Total suite peak PSS fell from 786.3 to 521.8 MiB including browser baseline.

The JPEG path reuses a packed sRGB buffer while keeping the original canvas path as a fallback. The production OpenCV worker loads the same WebAssembly bytes from a separate asset. The worker still terminates after each job. The tests compare the extracted module to the package decoder and verify that all measured RGB samples match canvas readback.

All 72 paired SHA-256 checks matched across the 12 run pairs, covering serialized metrics and evidence files. These include repeated checks of the same outputs. These results establish equivalence on this fixture only. They do not measure detector accuracy across different images.

Run the [profiler](../scripts/profile-suite.mjs) in both source snapshots and compare each JSON record’s `verification` field by task and round. The [pixel check](../scripts/check-ghost-readback.mjs) runs separately from the timed measurements.

```sh
node scripts/profile-suite.mjs /tmp/image-forensics-browser/node_modules/playwright/index.mjs 3 tests/fixtures/forensic-target.jpg keypoint keypoint-pairwise statistical suite > runs.jsonl
node scripts/check-ghost-readback.mjs /tmp/image-forensics-browser/node_modules/playwright/index.mjs chromium firefox
```

## Earlier baseline

Measured on commit `0ce1d8c` in headless Chromium 145.0.7632.6 on Linux, Intel Core i5-9300H, 8 logical CPUs and 15.4 GiB of RAM. Chromium reported 8 GiB of device memory. The [test JPEG](../tests/fixtures/forensic-target.jpg) is 900 × 1200 after orientation, with estimated quality 75. The scheduler allowed three automatic tools and up to four JPEG sweep workers. All five automatic checks completed in each round.

## Results

Each column shows the median of three runs except the wall-time range, which shows the minimum and maximum. [Per-run CSV](suite-profile.csv) includes stage timestamps. The full suite starts at file import in an already loaded app and ends when the automatic queue drains. It includes storage and UI work. Isolated checks start after setup in fresh browsers and include worker startup. The suite overlaps work, so adding the isolated times will not reproduce it.

| Operation | Wall ms | Range ms | CPU s | Avg cores | Extra MiB | Peak MiB |
|---|---:|---:|---:|---:|---:|---:|
| Import and automatic suite | 21,090 | 21,021–25,508 | 78.87 | 3.66 | 594.7 | 770.5 |
| Statistics and JPEG sweep | 17,847 | 16,280–19,459 | 58.07 | 3.25 | 407.8 | 591.1 |
| Copy-move including ORB | 3,664 | 3,416–4,262 | 3.74 | 1.02 | 109.0 | 291.0 |
| Pairwise ORB | 3,315 | 2,209–3,627 | 3.00 | 0.90 | 122.0 | 311.1 |
| Interactive quality curve | 749 | 623–1,068 | 0.80 | 1.06 | 68.6 | 251.3 |
| Reference residuals | 334 | 217–334 | 0.39 | 1.20 | 33.2 | 222.7 |
| Shadow and solar | 234 | 213–272 | 0.32 | 1.37 | 32.6 | 215.8 |
| PCA preview | 174 | 173–206 | 0.23 | 1.26 | 19.7 | 202.0 |
| Error level analysis | 153 | 153–175 | 0.18 | 1.11 | 28.1 | 211.0 |
| File inspection and hashes | 74 | 44–102 | 0.13 | 1.47 | 8.4 | 185.2 |
| Steganography scan | 70 | 59–84 | 0.17 | 2.54 | 3.7 | 186.7 |
| Metadata review and thumbnail | 65 | 49–70 | 0.10 | 1.43 | 7.2 | 190.4 |

## Where the two slowest automatic tools spend time

| Stage | Wall ms | Share of parent | Approx. CPU s | Extra MiB during stage |
|---|---:|---:|---:|---:|
| Decode and basic statistics | 136 | 0.8% | 0.17 | 12.8 |
| FFT | 384 | 2.1% | 0.49 | 22.0 |
| PCA | 105 | 0.6% | 0.16 | 29.8 |
| Native decode and block grid | 188 | 1.0% | 0.20 | 48.6 |
| DCT | 94 | 0.6% | 0.14 | 49.6 |
| JPEG ghost sweep | 16,914 | 94.7% | 56.95 | 407.8 |
| Spatial copy-move | 380 | 10.4% | 0.47 | 65.5 |
| OpenCV startup and ORB matching | 3,284 | 89.6% | 3.30 | 109.0 |

## Automatic completion times

- File import took 0.20 s from the start of import.
- Metadata review took 0.46 s from the start of import.
- ELA took 0.80 s from the start of import.
- Shadow analysis took 1.54 s from the start of import.
- Copy-move took 9.18 s from the start of import.
- Statistics took 21.09 s from the start of import.

## What to optimize first

1. **JPEG ghost sweep.** The [inner loop](../src/static/js/jpeg-ghost.js) encodes, decodes and reads back an image for each of 64 offsets and 14 quality levels. The 896 RGBA readbacks alone total about 3.52 GiB across the run, calculated from the complete 16 × 16 blocks. This is cumulative traffic, distinct from peak resident memory. Compare two and four workers on the same hardware before raising concurrency. Validate all offsets, numerical outputs and evidence hashes after any changes.
2. **OpenCV and ORB.** The second copy-move stage includes module initialization, feature extraction, matching and any overlay encoding. The current measurements cannot separate these costs. Measure cold and warm workers before deciding whether retaining a worker is worth its memory cost.
3. **Scheduling.** The browser used substantially more memory than the input canvas alone. Include codec, OpenCV, garbage collection and concurrent tool overhead when calibrating worker limits. The scheduling estimates are not hard memory caps.

## Measurement limits

- CPU seconds sum process CPU time from Chromium's DevTools process list. Average cores equal CPU seconds divided by elapsed seconds. Browser support processes contribute, and processes that exit between samples can be missed.
- Memory is summed Linux proportional set size (PSS) across the same Chromium processes. Peak includes the loaded app. Extra is peak minus the pre-operation baseline in each run. Shared pages count proportionally. GPU device memory outside these processes is excluded.
- Each sample follows a 40 ms pause plus collection overhead. Short peaks may fall between samples. Stage CPU estimates use the nearest samples at the start and end of each stage. Stage memory includes retained data from earlier stages. Small differences on short tasks are noisy.
- The profiler runs one browser at a time. Background system load and the profiler itself affect timings. Performance on other images, codecs, browsers and devices may differ. The JPEG fixture does not exercise PNG bit-plane processing. The optional steganography row measures a scan only.
- Pairwise matching and reference residuals use one same-size JPEG re-encoded at browser quality 0.90 before timing. That reference measures workload only and provides no accuracy evidence.

## Reproduce

Use the [optional Playwright setup](browser-benchmark.md) on Linux with Chromium installed and readable `/proc/<pid>/smaps_rollup`. Run from the repository root.

```sh
node scripts/profile-suite.mjs /tmp/image-forensics-browser/node_modules/playwright/index.mjs 3 > profile.jsonl
```

The [profiler](../scripts/profile-suite.mjs) uses a temporary Vite production build and leaves the application bundle unchanged. The first JSON line identifies the hardware and fixture hash. Subsequent lines contain one run each. Trace tuples contain elapsed milliseconds, cumulative CPU seconds and PSS in MiB. Optional arguments after the round count are a JPEG path and task keys, for example `tests/fixtures/forensic-target.jpg statistical keypoint`.
