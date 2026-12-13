# Image Forensics Studio — documentation

This directory is the reference for how the application is built, what its measurements mean, and how to work on it. It describes the current code and tracks the evidence behind its measurements.

## Index

| Document | Read it for |
| --- | --- |
| [../README.md](../README.md) | Product summary, quick start, privacy model, limits. |
| [architecture.md](architecture.md) | Runtime topology, worker boundaries, case storage, build and deploy. |
| [algorithms.md](algorithms.md) | Exact inspection and analysis behaviour, constants, thresholds, evidence files. |
| [steganography.md](steganography.md) | Stored bit planes, statistical models, Steghide compatibility, evidence export and validation. |
| [methodology.md](methodology.md) | How to run a review, interpret each signal, and state limits honestly. |
| [forensic-validation.md](forensic-validation.md) | Research comparison and validation priorities. |
| [copy-move-benchmark.md](copy-move-benchmark.md) | Reproducible synthetic controls and measured spatial matcher results. |
| [real-copy-move-benchmark.md](real-copy-move-benchmark.md) | Held-out photographs with controlled edits and benign exports. |
| [browser-benchmark.md](browser-benchmark.md) | Browser versions, reproducible JPEG worker checks, and observed encoder differences. |
| [suite-profile.md](suite-profile.md) | Processing time, CPU use, memory peaks and bottlenecks across the suite. |
| [development.md](development.md) | Local setup, test strategy, extension points, conventions, release checklist. |

## Reading paths

- **Using the tool:** [../README.md](../README.md) → [methodology.md](methodology.md).
- **Understanding a finding:** [algorithms.md](algorithms.md) → the matching section in [methodology.md](methodology.md).
- **Changing the code:** [architecture.md](architecture.md) → [development.md](development.md) → the relevant algorithm section.
- **Deploying:** [architecture.md § Build and deploy](architecture.md#build-and-deploy).

## Terms used consistently

| Term | Meaning |
| --- | --- |
| **Inspection** | Reading the original bytes: format, structure, metadata, strings, digests. Runs in the inspector worker. |
| **Analysis** | Producing derived pixels, metrics, and evidence images. Runs in the analysis or keypoint worker. |
| **Observation / review flag** | A specific measurement that met a heuristic threshold and is surfaced for a human to check. Never a conclusion. |
| **Evidence file** | A derived PNG (map, overlay, comparison) attached to a tool result. |
| **Target** | The image under review. |
| **Reference** | A comparison image (pairwise matching) or noise reference (residual comparison). |
| **Q** | JPEG quality inferred from quantization tables, not embedded metadata. |

## Documentation conventions

- Constants are quoted as they appear in source, including pixel limits and thresholds.
- "Available" means the tool could run on the input; "unavailable" means a documented precondition was not met; "failed" means an exception occurred.
- Thresholds are heuristics chosen for browser-scale review. They have not been calibrated against a labelled corpus; see [methodology.md § Validation](methodology.md#validation).
