# Steganography inspection

Open **File & structure → Steganography → Inspect original**. The scan is intentionally on demand. It runs on the target file in a separate, cancellable worker, independent of the statistical module's blue-channel pairs-of-values test. Changing targets cancels the worker and releases download URLs. Processing requires no remote service.

```mermaid
flowchart TD
  F[Original file] --> S[Container, signatures, entropy, SHA-256]
  F --> R[Stored PNG or BMP samples]
  F --> J[Quantized baseline JPEG coefficients]
  R --> M[RS and sample pairs]
  R --> P[Selected bit plane and packed bytes]
  J --> C[Per-component AC counts]
  F --> X[Steghide reader with supplied passphrase]
  S --> B[Selected byte range]
  B --> H[SHA-256 and binary download]
  P --> H
  X --> H
  H --> D[Report measurements]
```

## Workspace navigation

The six sections share one scan per target. Switching sections keeps the current download available. Arrow keys, Home and End navigate the section tabs.

| Section | What to inspect |
| --- | --- |
| Overview | Original SHA-256, format, supported measurements, file boundaries and warnings |
| Bit planes | Stored PNG/BMP samples and independent hidden-pixel inspection for PNG, WebP and JPEG |
| Statistical | RS, sample pairs and quantized JPEG AC counts |
| Embedded data | Searchable original-file strings, trailing bytes, ancillary chunks and signatures. Choose **View bytes** to open the corresponding hex range. |
| Steghide | Supplied-passphrase extraction and integrity checks |
| Hex viewer | Entropy, original bytes and range extraction |

Hidden pixels and string search can run before the steganography scan. **Metadata & structure → Summary & GPS** retains original file digests. **ICC profile** retains color comparison.

## Inspecting original bytes

Offsets are zero-based. The hex viewer uses hexadecimal addresses, while the offset and length fields use decimal. Select a range, review its length, then choose **Extract range**. A signature supplies only a starting offset. Its proposed length is a preview of up to 256 bytes. The tool cannot infer the full length of an arbitrary nested file from its magic bytes. Trailing data and PNG ancillary payload selections use their measured lengths.

- JPEG scanning skips length-delimited segments, entropy byte stuffing and restart markers to locate the outer EOI. PNG scanning checks chunk CRCs and requires a valid empty IEND for a boundary. WebP uses the declared RIFF end and aligned chunk lengths. Uncompressed Windows BMP uses the declared file size after checking room for aligned rows. These checks do not establish full format validity.
- A signature can be an EXIF thumbnail, an ordinary profile or a chance match. The signature scan excludes offset zero of the original and includes it for extracted bytes. The first 256 matches and first 256 PNG ancillary ranges are shown per list. Warnings flag overflow.
- The entropy graph uses empirical Shannon entropy on consecutive windows of max(1024, ceil(file size / 512)) bytes, including any partial last window. High entropy also occurs naturally in compressed streams. JSON retains every window value.
- Other formats accepted by intake can still use the byte viewer, entropy and signature scan. An unavailable boundary leaves trailing length unknown.

## Stored samples and statistics

The plane explorer reads 8-bit truecolor PNG including Adam7, or uncompressed Windows 24/32-bit BI_RGB BMP. The 40 MP limit is explicit. PNG uses the default IDAT image only. Alpha is available for stored RGBA, never synthesized from a transparency key or a BMP reserved byte. The worker unfilters samples before color conversion or premultiplication. BMP rows are oriented top down and BGR is reordered to RGB. No rescaling, recompression or canvas readback supplies analytical inputs.

Select bit 0–7, channels, row or column traversal, and where the first bit belongs in each output byte. Combined previews show RGB in spatial order. The packed stream follows the selected channel order and includes alpha if selected. The final incomplete byte is omitted and its bit count reported. Binary SHA-256 covers packed bytes, excluding any preview. The optional PNG preview can fail independently at browser canvas limits. This is a manual subset of the inspection patterns in [zsteg](https://github.com/zed-0xff/zsteg), without automatic exhaustive permutation searches.

[RS analysis](https://doi.org/10.1109/93.959097) uses all overlapping 3×3 windows and a central flip. [Sample pair analysis](https://doi.org/10.1109/TSP.2003.812753) uses all vertical neighbors. Both estimate the fraction of samples affected under a random LSB replacement model, separately for R, G and B. Estimates are model outputs, never probabilities of tampering. Flat channels, non-real roots and out-of-range fits can be indeterminate or outside the model. Small images, graphics, dithering, resampling, correlated channels, and prior compression can bias results. These tests cannot reliably detect arbitrary encryption or adaptive embedding.

For supported single-scan baseline JPEG, the worker reports each component's quantized AC counts for −1, 0, +1 and even/odd magnitudes of at least two. It excludes DC and extra MCU padding blocks. JPEG quantization and texture affect these counts. Progressive JPEG still permits container inspection.

## Steghide compatibility

The independent browser reader targets [Steghide 0.5.1](https://manpages.debian.org/trixie/steghide/steghide.1.en.html). Supply one UTF-8 passphrase, possibly empty. It supports single-scan baseline 8-bit JPEG with one or three components and uncompressed bottom-up Windows BMP with a 40-byte DIB header and 1/4/8/24-bit pixels. Both are limited to 40 MP. It handles default Rijndael-128/CBC with a 256-bit key, or no encryption, optional deflate compression and optional mhash CRC32. Decompressed output is limited to 32 MiB. Encrypted extraction requires Web Crypto on HTTPS or localhost. Audio, alternate ciphers and other text encodings are outside this compatibility set.

A mismatch is inconclusive. CRC failure prevents download. An absent checksum leaves integrity unverified. CRC detects accidental corruption and cannot authenticate the sender. Treat all output as untrusted. The browser offers a generic binary download using a generated name and never opens the embedded filename. The application clears the passphrase field on submission and excludes the passphrase, recovered contents and embedded filename from reports. The original carrier remains in the normal case store and may be included in portable HTML.

The current session retains scan results and the latest successful measurement for each extraction method per target. A failed retry removes the visible download but leaves the previous successful measurement in the report. Export before reloading. Save binary evidence separately. Markdown summarizes measurements and JSON includes the full recorded structure, settings, warnings and hashes.

## Validation and limits

- Native 0.5.1 fixtures in [the compatibility tests](../tests/steg-compat.test.js) check byte equality on JPEG and multiple BMP depths, compressed/encrypted and plain payloads, empty passphrase, corruption and wrong-passphrase behavior.
- [Statistical tests](../tests/steg-stats.test.js) compare controlled 0%, 10%, 50% and 80% replacement examples to [Aletheia](https://github.com/daniellerch/aletheia/blob/170d65eb35b23e592c4d929c466d96de472de43e/aletheialib/attacks.py), compensating for its omitted final window edges. For example, at 80% replacement the sample-pair estimate is 0.736361 and RS is 0.817231. The reference JPEG test compares all three components to libjpeg counts.
- T3 production checks recovered the same 312 bytes from the default JPEG and BMP, including a BMP retry with the server stopped. A 137 × 76 PNG control preserved preview dimensions and returned the expected 11-byte suffix.
- These checks verify specific calculations and interoperability. Population false-positive and false-negative rates remain unmeasured. No finding can certify absence of hidden data.

Container references include the [PNG specification](https://www.w3.org/TR/png-3/), [JPEG T.81](https://www.w3.org/Graphics/JPEG/itu-t81.pdf) and [WebP RIFF specification](https://developers.google.com/speed/webp/docs/riff_container).
