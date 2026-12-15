# Methodology

This document defines how to use the workspace, how to read each signal, and how to state conclusions without overstating them. The application produces measurements; the investigator produces the finding.

## Principle

A forensic signal is evidence only when it is explained. Every tool here returns one of:

- a **measurement** (a number, map, or region that describes the file),
- an **observation** (the file contains a structural or declared condition the UI highlights), or
- an **unavailability** (a documented precondition was not met).

None of these is an authenticity verdict. Metadata can be forged, compression can mask edits, and genuine content can trip every heuristic. Report what was measured, what else could explain it, and what was not tested.

## Review workflow

```mermaid
flowchart TD
  A["Choose local files or fetch a URL"] --> B["Inspect bytes and decode in inspector worker"]
  B --> C["Check limits; detect format and structure"]
  C --> D["Read metadata, thumbnail, strings; hash original bytes"]
  D --> E["Save file and inspection in local IndexedDB"]
  E --> F["Run metadata, baseline ELA, shadow, and basic statistical checks"]
  F --> G["Review pixels and run the JPEG ghost sweep or copy-move as needed"]
  G --> H{"Need comparison inputs?"}
  H -->|"Yes"| I["Run pairwise ORB or reference residuals"]
  H -->|"No"| J["Review measurements, unavailable checks, and limits"]
  I --> J
  J --> K["Export Markdown, JSON, or portable HTML"]
```

1. **Work on a copy.** Keep the original untouched. The reported SHA-256 identifies the bytes that were analysed.
2. **Start with inspection.** Format, structure, metadata, strings, and hashes are cheap and often explain pixel-level oddities before they are investigated.
3. **Review pixels before statistics.** Magnifier, level sweep, luminance, noise, and ELA show *where* something looks unusual; statistics and matching help decide whether it is explainable.
4. **Treat flags as questions.** Each observation names a hypothesis, not a conclusion.
5. **Look for disconfirmation.** If copy-move flags a region, check whether the scene contains a genuinely repeated object. If metadata suggests an edit, check whether a normal workflow (crop, export, messaging app) explains it.
6. **Record unavailability.** A tool that could not run is part of the result. The report keeps those entries.
7. **Export and store.** Download Markdown and JSON together with the original file and any evidence images that matter.

### What the application runs

When a target is selected, the app automatically runs metadata review, ELA, frequency analysis, initial JPEG compression checks, spatial copy-move, and shadow/solar checks. Independent workers run concurrently when CPU and memory estimates allow. With one slot, JPEG compression runs after the other queued checks. The progress indicator counts finished tools and adds the completed fraction of the JPEG sweep while it runs. It does not estimate remaining time. A failed or unavailable check does not cancel the others. Changing the active target aborts the outstanding run. Each suite worker has a five-minute inactivity timeout.

Pairwise ORB matching and reference residual comparison require separately imported comparison/noise images. Importing an eligible reference triggers the matching tool automatically. Pixel-level canvas tools (magnifier, levels, luminance gradient, noise residual, and fast ELA) are interactive previews, not entries in the automatic report. Thumbnail comparison is part of metadata review. Opening **ICC profile** automatically runs color comparison once for the selected target. Switching targets releases the previous preview. Hidden-pixel inspection, detailed C2PA reading and printable-string search are on-demand inspection views.

The report contains the results currently held for that target. It records findings, observations, limitations, references, and evidence output descriptions; the portable HTML also embeds the original file and available evidence images. Evidence can be downloaded individually from the results view. Reports do not upload or publish themselves.

## Interpreting each signal

| Signal | What it establishes | What it does not establish | Common benign explanations |
| --- | --- | --- | --- |
| Digest | Identity of the inspected bytes. | That the bytes are original or unedited. | Re-saving, copying, or stripping metadata changes the digest. |
| Format vs declared type | The actual container signature. | Intent. | Renamed or exported files. |
| Structure warnings | The parser found malformed or unexpected markers. | Tampering. | Damaged downloads, partial writes, unusual encoders. |
| Trailing bytes | Data follows the primary image terminator. | Hidden payload. | MPF auxiliary images, vendor previews, appended edits, container padding. |
| JPEG quality estimate | Quantization tables match one IJG quality exactly. | The encoder or edit history. | Custom tables, re-encoding, camera-specific tables. |
| C2PA container present | A structurally complete C2PA manifest store exists. | That the signature is valid or the claim is true. | Unverified provenance, stripped manifests elsewhere. |
| Metadata | Tags declare values. | That the declarations are accurate. | Rewritten EXIF, social-platform processing, template defaults. |
| AI provenance declarations | IPTC or tool text declares generative use. | That the image is synthetic, or that the declaration is correct. | Missing declarations are common; declarations can be added or removed. |
| Thumbnail correlation | Embedded preview and primary image are similar or not. | Which one was edited. | Cropping, camera previews, colour pipelines, edited metadata. |
| Level / luminance / noise | Local pixel structure is visible. | That a region was edited. | Lighting, texture, resampling, denoising. |
| ELA | Re-encoding changes pixels differently. | Edit boundaries. | Detail, texture, prior compression, browser codec, scaling. |
| FFT peaks | Periodic energy is present. | That the periodicity is artificial. | Fabric weave, screens, grids, halftones, repeated texture. |
| PCA PC3 | The least-variance colour direction. | Noise or tampering by itself. | Strongly correlated colour content, flat scenes. |
| Block grid | An 8×8 phase is present and varies spatially. | Editing. | Recompression, resizing, mixed-source composites. |
| Ghost cluster | A block group minimises at a lower quality. | Pasted content. | Prior compression, re-saving, encoder differences. |
| LSB statistic | Distribution shape of blue-channel pairs. | Hidden data. | Quantisation, tone curves, lossy processing. |
| [Steganography](steganography.md) | Model estimates, byte ranges and recovered data where supported. | Authenticity, authorship or absence of hidden content. | Compression, texture, ordinary embedded previews and model mismatch. |
| Copy-move candidates | Similar blocks share a displacement. | Intentional duplication. | Repeated objects, textures, windows, foliage, watermarks. |
| Pairwise inliers | A geometric model relates the images. | Which image is derived. | Common source material, crops, panoramas, stock assets. |
| Residual correlation | High-pass patterns co-vary. | Common camera. | Shared scene content, alignment, repeated processing. |
| Solar position | Estimated sun position from declared GPS and time. | That the declaration is true. | Incorrect time zone, edited GPS, travel. |
| Shadow vectors | Dark regions lie in consistent image-space directions. | That shadows are physically consistent. | Dark objects mistaken for shadows, camera pose unknown. |

## Evidence discipline

- Check whether observations have independent causes. ELA, JPEG ghosts, block-grid shifts and DCT periodicity can all reflect the same ordinary export. Record plausible shared causes before interpreting several flags as corroboration.
- State the **analysis scale**. Check the source dimensions and the tool’s sampling rules before drawing conclusions about fine details.
- State the **browser and encoder** when relying on ELA or ghost results; they are codec-dependent.
- Keep the **original hash** in every note. A finding without byte identity is hard to reproduce.
- Do not write "authentic", "fake", "manipulated", or a percentage confidence. Write what was observed and what remains unresolved.
- If a tool was unavailable, say why: wrong format, transparency, low contrast, insufficient pixels, missing reference, or missing GPS/time.

## Reporting

The export contains:

- **Markdown** (`<image>_forensics_report.md`) — a human-readable summary with observations, findings, limits, and reference hashes.
- **JSON** (`<image>_forensics_report.json`) — the same analysis records plus the image hash, tool status counts, and triage observations.

Both deliberately omit object URLs and never include an authenticity score. Evidence images stay in the workspace and are downloaded separately.

## Validation

### What the automated suite covers

The `npm test` suite asserts behaviour on controlled inputs:

- JPEG primary-EOI handling, embedded JPEG in APP1, progressive scan markers, invalid quantization data, C2PA segment ordering, PNG chunk/CRC/IEND rules.
- Metadata separation: source dimensions, orientation, thumbnail orientation, offset-aware UTC conversion, and GPS parsing on a generated fixture.
- Exact MD5/SHA-1/SHA-256 of fixture bytes and content-type detection independent of the extension.
- Bounded string extraction and separate AI declaration/mention handling.
- Statistics on single-row inputs, FFT peaks on periodic vs flat fields, PCA variance ordering, block-grid phase recovery, LSB chi-square behaviour on sparse data, copy-move on an off-grid translation, RANSAC outlier rejection, and footprint geometry.
- Canvas filters on constant/transparent/single-column images, ELA encoder failure, worker abort and error isolation, reference selection rules, report sanitisation, and service-worker cache revisioning.

### What is not validated

- The ranked candidate maps have no calibrated false-positive or false-negative rates.
- No labelled corpus of originals and edits is used. Real repeated textures, camera-native images, crops, and ordinary re-encodes are underrepresented.
- ELA and ghost behaviour is not calibrated across browsers or codecs.
- Shadow geometry has not been tested against ground-truth camera poses.

Treat every flagged result as a lead. If the outcome matters, corroborate with an independent tool or examiner and, where appropriate, with original-file acquisition.

## Privacy and ethics

- Use the tool on files you are authorised to examine.
- Image metadata can contain precise location, device identifiers, and personal information. Handle exported reports accordingly.
- Because processing is local, the application does not create a server-side copy. Local IndexedDB still holds the case until it is cleared; browser profiles and device backups may retain it.
- Reports may be disclosable. Write them for the audience that will read them.

## References

- ITU-T T.81, *Digital compression and coding of continuous-tone still images* — <https://www.w3.org/Graphics/JPEG/itu-t81.pdf>
- libjpeg-turbo quantization tables — <https://github.com/libjpeg-turbo/libjpeg-turbo/blob/main/src/jcparam.c>
- C2PA reference implementation — <https://github.com/contentauth/c2pa-rs>
- H. Farid, *Exposing digital forgeries from JPEG ghosts* — <https://farid.berkeley.edu/downloads/publications/tifs09.pdf>
- A. Westfeld and A. Pfitzmann, *Attacks on steganographic systems* — <https://users.ece.cmu.edu/~adrian/487-s06/westfeld-pfitzmann-ihw99.pdf>
- V. Christlein et al., *An evaluation of popular copy-move forgery detection approaches* — <https://arxiv.org/abs/1208.3665>
- J. Lukáš et al., *Digital camera identification from sensor pattern noise* — <https://perso.telecom-paristech.fr/gousseau/IMA201bakbak/Projets2016/article_projet3_said.pdf>
- NOAA solar position equations — <https://gml.noaa.gov/grad/solcalc/solareqns.PDF>
- Forensically, browser-based image forensics — <https://29a.ch/photo-forensics/>
- Sherloq, desktop image-forensics workbench — <https://github.com/GuidoBartoli/sherloq>
