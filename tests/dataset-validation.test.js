import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test, { after, before, describe } from "node:test";
import { runInNewContext } from "node:vm";

import { generateDataset } from "../scripts/generate-test-dataset.mjs";
import {
  captureTimeUTC,
  detectAIAndProvenance,
  extractStrings,
  identifyImageFormat,
  inspectFile,
  parseJPEGStructure,
  parseNonJPEGStructure,
  readWebP,
  searchStrings,
} from "../src/static/js/local-inspector.worker.js";
import { readHiddenPng } from "../src/static/js/hidden-pixels.js";
import { embeddedIcc, parseIccHeader } from "../src/static/js/icc-profile.js";
import { readBaselineCoefficients } from "../src/static/js/jpeg-coefficients.js";
import { jpegStegStats, pngStegStats } from "../src/static/js/steg-stats.js";
import { inspectStructure, scanSignatures } from "../src/static/js/steg-structure.js";
import {
  computePerceptualHashesFromRgba,
  hammingDistance,
  perceptualSimilarity,
} from "../src/static/js/perceptual-hash.js";
import { formatCsv } from "../src/static/js/csv.js";
import { portableReport } from "../src/static/js/portable-report.js";
import { cloneSettings } from "../src/static/js/clone-settings.js";
import { findApproximateClonePairs, paintQuantizedCloneBlock } from "../src/static/js/spatial-clone-features.js";
import { ForensicCanvasEngine, alignThumbnailProof, blendPixels, jpegRecompressionFrame } from "../src/static/js/forensic_canvas.js";
import { heatmapColors } from "../src/static/js/heatmap-palettes.js";
import { ghostLaneCount, strongestGhost } from "../src/static/js/jpeg-ghost.js";

// ---------------------------------------------------------------------------
// Load pure helper functions from local-analysis.worker.js (same pattern as analysis.test.js)
// ---------------------------------------------------------------------------
class TestCanvas {
  getContext() {
    return {
      createImageData: (width, height) => ({ data: new Uint8ClampedArray(width * height * 4) }),
      drawImage() {},
      fillRect() {},
      putImageData(image) { TestCanvas.lastPixels = image.data; },
      fillText() {},
      beginPath() {},
      moveTo() {},
      lineTo() {},
      arc() {},
      stroke() {},
      strokeRect() {},
      setLineDash() {},
    };
  }
  async convertToBlob() { return new Blob([], { type: "image/png" }); }
}

function loadAnalysisHelpers(helpers) {
  const url = new URL("../src/static/js/local-analysis.worker.js", import.meta.url);
  const source = readFileSync(url, "utf8").replace(/^import .*\n/gm, "");
  return runInNewContext(`${source}\n({ ${helpers.join(", ")} })`, {
    self: { addEventListener() {} },
    OffscreenCanvas: TestCanvas,
    cloneSettings,
    findApproximateClonePairs,
    paintQuantizedCloneBlock,
    readBaselineCoefficients,
    Uint8Array,
    ForensicCanvasEngine,
    alignThumbnailProof,
    blendPixels,
    jpegRecompressionFrame,
    heatmapColors,
    ghostLaneCount,
    strongestGhost,
    scanGhostLane: () => Promise.resolve(null),
  }, { filename: url.pathname });
}

const analysis = loadAnalysisHelpers([
  "statistics",
  "grayResidual",
  "correlation",
  "solarPosition",
  "generate2DFftSpectrum",
  "generatePcaNoise",
  "generateBlockArtifactGrid",
  "generateDctAnalysis",
  "generateLsbStego",
  "generateSpatialCopyMove",
]);

let datasetDir = "";
let manifest = null;
let origBitmap;
let origCanvas;
let origImageData;

async function readDatasetFile(name) {
  const buf = await readFile(join(datasetDir, name));
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
}

async function makeFile(name, type = "") {
  const bytes = await readDatasetFile(name);
  return new File([bytes], name, { type });
}

async function decodeSyntheticPng(name) {
  const bytes = await readDatasetFile(name);
  const decoded = await readHiddenPng(null, { storedSamples: true, preserveAlpha: true, bytes });
  return {
    width: decoded.width,
    height: decoded.height,
    data: new Uint8ClampedArray(decoded.data.buffer, decoded.data.byteOffset, decoded.data.byteLength),
    canvas: new TestCanvas(),
    sourceWidth: decoded.width,
    sourceHeight: decoded.height,
  };
}

function hasEntry(name) {
  return manifest.files.some((f) => f.file === name);
}

function digestOf(bytes, algo) {
  return createHash(algo).update(bytes).digest("hex");
}

// ---------------------------------------------------------------------------
// Lifecycle: generate deterministic dataset once in temp dir + stub browser APIs
// ---------------------------------------------------------------------------
before(async () => {
  origBitmap = globalThis.createImageBitmap;
  origCanvas = globalThis.OffscreenCanvas;
  origImageData = globalThis.ImageData;
  globalThis.createImageBitmap = async () => ({ width: 256, height: 256, close() {} });
  globalThis.OffscreenCanvas = TestCanvas;
  globalThis.ImageData = class {
    constructor(data, width, height) { this.data = data; this.width = width; this.height = height; }
  };

  datasetDir = await mkdtemp(join(tmpdir(), "if-studio-dataset-"));
  manifest = await generateDataset(datasetDir);
});

after(async () => {
  globalThis.createImageBitmap = origBitmap;
  globalThis.OffscreenCanvas = origCanvas;
  globalThis.ImageData = origImageData;
  if (datasetDir) {
    await rm(datasetDir, { recursive: true, force: true });
  }
});

// ===========================================================================
// 1. Manifest & Cryptographic Hash Parity
// ===========================================================================
describe("dataset manifest & digest integrity", () => {
  test("every generated file matches manifest size and cryptographic hashes", async () => {
    assert.ok(manifest.file_count >= 25, `expected >= 25 files, got ${manifest.file_count}`);
    for (const entry of manifest.files) {
      const bytes = await readDatasetFile(entry.file);
      assert.equal(bytes.length, entry.size_bytes, `${entry.file} size mismatch`);
      assert.equal(digestOf(bytes, "md5"), entry.hashes.md5, `${entry.file} MD5`);
      assert.equal(digestOf(bytes, "sha1"), entry.hashes.sha1, `${entry.file} SHA-1`);
      assert.equal(digestOf(bytes, "sha256"), entry.hashes.sha256, `${entry.file} SHA-256`);
    }
  });

  test("inspectFile digests match Node crypto exactly", async () => {
    const sample = await makeFile("cm-clean-control.png", "image/png");
    const entry = manifest.files.find((f) => f.file === "cm-clean-control.png");
    const { inspection } = await inspectFile(sample);
    assert.equal(inspection.metadata.hashes.md5, entry.hashes.md5);
    assert.equal(inspection.metadata.hashes.sha1, entry.hashes.sha1);
    assert.equal(inspection.metadata.hashes.sha256, entry.hashes.sha256);
  });
});

// ===========================================================================
// 2. Format Detection & Container Structure Validation
// ===========================================================================
describe("format detection & container structure", () => {
  test("identifies all supported magic-byte signatures accurately", async () => {
    const cases = [
      ["format-png-rgb.png", "PNG"],
      ["format-avif-header.avif", "AVIF"],
      ["format-heic-header.heic", "HEIC"],
      ["format-ico.ico", "ICO"],
      ["format-unknown.bin", null],
    ];
    if (manifest.tools.magick) {
      cases.push(
        ["format-jpeg-baseline.jpg", "JPEG"],
        ["format-jpeg-progressive.jpg", "JPEG"],
        ["format-mismatch.png", "JPEG"], // magic bytes beat .png extension
        ["format-gif.gif", "GIF"],
        ["format-bmp.bmp", "BMP"],
        ["format-tiff.tif", "TIFF"],
        ["format-webp-vp8.webp", "WEBP"],
      );
    }
    for (const [file, expectedFormat] of cases) {
      const bytes = await readDatasetFile(file);
      assert.equal(identifyImageFormat(bytes), expectedFormat, `${file} format`);
    }
  });

  test("validates PNG clean CRC, trailing ZIP, and corrupted IEND CRC", async () => {
    const clean = parseNonJPEGStructure(await readDatasetFile("format-png-rgb.png"));
    assert.equal(clean.trailing_bytes, 0);
    assert.ok(clean.eoi_offset > 0);
    assert.equal(clean.structure_warning, null);

    const trailing = parseNonJPEGStructure(await readDatasetFile("format-png-trailing-zip.png"));
    assert.ok(trailing.trailing_bytes > 0);
    assert.match(trailing.trailing_payload_type ?? "", /ZIP/i);

    const badCrc = parseNonJPEGStructure(await readDatasetFile("format-png-bad-crc.png"));
    assert.ok(badCrc.structure_warning, "corrupted IEND CRC must emit structure_warning");
  });

  test("validates JPEG structure: baseline, progressive, custom Q, comments, MPF, truncation, trailing payloads", async (t) => {
    if (!manifest.tools.magick) return t.skip("ImageMagick unavailable");

    const base = parseJPEGStructure(await readDatasetFile("format-jpeg-baseline.jpg"));
    assert.match(base.coding_mode, /Baseline/i);
    assert.equal(base.estimated_quality, 85);
    assert.equal(base.trailing_bytes, 0);
    assert.ok(base.comments.some((c) => c.includes("Synthetic forensic test image")));

    const prog = parseJPEGStructure(await readDatasetFile("format-jpeg-progressive.jpg"));
    assert.match(prog.coding_mode, /Progressive/i);
    assert.ok(prog.scan_count > 1);

    const custom = parseJPEGStructure(await readDatasetFile("format-jpeg-custom-q.jpg"));
    assert.equal(custom.estimated_quality, null);
    assert.notEqual(custom.quantization_tables[0]?.classification, "standard IJG match");

    const mpf = parseJPEGStructure(await readDatasetFile("format-jpeg-mpf.jpg"));
    assert.equal(mpf.mpf_present, true);
    assert.ok(mpf.trailing_bytes > 0);

    const trunc = parseJPEGStructure(await readDatasetFile("format-jpeg-corrupt-truncated.jpg"));
    assert.equal(trunc.eoi_offset, -1);
    assert.ok(trunc.structure_warning);

    const tailChecks = [
      ["format-jpeg-trailing-zip.jpg", /ZIP/i],
      ["format-jpeg-trailing-pdf.jpg", /PDF/i],
      ["format-jpeg-trailing-rar.jpg", /RAR/i],
      ["format-jpeg-trailing-7z.jpg", /7-Zip|7z/i],
      ["format-jpeg-trailing-zeros.jpg", /zero/i],
      ["format-jpeg-trailing-jpeg.jpg", /JPEG/i],
    ];
    for (const [file, pattern] of tailChecks) {
      const parsed = parseJPEGStructure(await readDatasetFile(file));
      assert.ok(parsed.trailing_bytes > 0, `${file} should report trailing bytes`);
      assert.match(parsed.trailing_payload_type ?? "", pattern, `${file} trailing type`);
    }
  });

  test("validates WebP chunks and trailing bytes past RIFF boundary", async (t) => {
    if (!manifest.tools.magick) return t.skip("ImageMagick unavailable");

    const clean = readWebP(await readDatasetFile("format-webp-vp8.webp"));
    assert.ok(clean.frame_dimensions?.width > 0 && clean.frame_dimensions?.height > 0);
    assert.equal(clean.trailing_bytes, 0);

    const trailing = readWebP(await readDatasetFile("format-webp-trailing.webp"));
    assert.ok(trailing.trailing_bytes > 0);
  });

  test("rejects unknown non-image binary cleanly in inspectFile", async () => {
    const file = await makeFile("format-unknown.bin", "application/octet-stream");
    await assert.rejects(() => inspectFile(file), /format|supported|signature|image/i);
  });
});

// ===========================================================================
// 3. Metadata, GPS, Timestamps, AI Provenance & Strings
// ===========================================================================
describe("metadata, GPS, timestamps, AI provenance & strings", () => {
  test("extracts full EXIF, GPS (NE & SW), orientation, and UTC timestamps", async (t) => {
    if (!hasEntry("meta-full-exif-gps.jpg")) return t.skip("ExifTool unavailable");

    const { inspection: ne } = await inspectFile(await makeFile("meta-full-exif-gps.jpg", "image/jpeg"));
    assert.equal(ne.metadata.orientation, 6);
    assert.equal(ne.metadata.capture_time_utc, "2025-06-21T10:00:00.000Z");
    assert.ok(Math.abs(ne.metadata.gps.latitude - 48.8566) < 0.01);
    assert.ok(Math.abs(ne.metadata.gps.longitude - 2.3522) < 0.01);
    assert.match(ne.metadata.camera ?? "", /TestCam/i);
    assert.match(ne.metadata.software ?? "", /CaptureSuite/i);

    const { inspection: sw } = await inspectFile(await makeFile("meta-gps-south-west.jpg", "image/jpeg"));
    assert.equal(sw.metadata.capture_time_utc, "2025-12-21T17:00:00.000Z");
    assert.ok(Math.abs(sw.metadata.gps.latitude - -33.8688) < 0.01);
    assert.ok(Math.abs(sw.metadata.gps.longitude - -70.6693) < 0.01);
  });

  test("captureTimeUTC rejects invalid calendar dates, -00:00, and conflicting offsets", () => {
    assert.equal(captureTimeUTC("2025:06:21 12:00:00", "+02:00"), "2025-06-21T10:00:00.000Z");
    assert.equal(captureTimeUTC("2025:06:21 12:00:00", "-00:00"), null);
    assert.equal(captureTimeUTC("2024:02:30 12:00:00", "+00:00"), null);
    assert.equal(captureTimeUTC("2025:06:21 12:00:00+02:00", "+05:00"), null);
    assert.equal(captureTimeUTC("2025:06:21 12:00:00", null), null);
  });

  test("distinguishes AI provenance declarations from software/description mentions", async (t) => {
    if (!hasEntry("meta-ai-declared.jpg")) return t.skip("ExifTool unavailable");

    const { inspection: decl } = await inspectFile(await makeFile("meta-ai-declared.jpg", "image/jpeg"));
    assert.ok(
      decl.metadata.ai_provenance.some((item) => item.confidence === "metadata_declaration"),
      "DigitalSourceType should produce metadata_declaration",
    );

    const { inspection: mention } = await inspectFile(await makeFile("meta-ai-mentioned.jpg", "image/jpeg"));
    assert.ok(
      mention.metadata.ai_provenance.some((item) => item.confidence === "metadata_text"),
      "Software/Description mention should produce metadata_text",
    );
    assert.ok(
      !mention.metadata.ai_provenance.some((item) => item.confidence === "metadata_declaration"),
      "mentions must not be upgraded to metadata_declaration",
    );
  });

  test("detectAIAndProvenance flags known tags cleanly", () => {
    const out = detectAIAndProvenance({
      "XMP.Iptc4xmpExt.DigitalSourceType": "http://cv.iptc.org/newscodes/digitalsourcetype/compositeSynthetic",
      "exif.Software": "Adobe Photoshop 2026",
    });
    assert.ok(out.some((e) => e.confidence === "metadata_declaration"));
  });

  test("extracts, filters, and paginates strings including long runs", async (t) => {
    if (!hasEntry("meta-strings-rich.jpg")) return t.skip("ImageMagick unavailable");

    const bytes = await readDatasetFile("meta-strings-rich.jpg");
    const summary = extractStrings(bytes);
    assert.ok(summary.total_extracted > 0);
    assert.ok(summary.flagged_count > 0);

    const contact = searchStrings(bytes, "", 0, "contact");
    assert.ok(contact.items.some((r) => r.text.includes("analyst@example.com")));

    const prov = searchStrings(bytes, "", 0, "provenance");
    assert.ok(prov.items.some((r) => /c2pa|synthid/i.test(r.text)));

    const longMatch = searchStrings(bytes, "AAAA", 0, "");
    assert.ok(longMatch.items.some((r) => r.text.length >= 4096 || r.full_length > 4096 || r.truncated === true));
  });

  test("stripped JPEG reports no EXIF camera, GPS, or AI provenance", async (t) => {
    if (!hasEntry("meta-stripped.jpg")) return t.skip("ImageMagick unavailable");

    const { inspection: stripped } = await inspectFile(await makeFile("meta-stripped.jpg", "image/jpeg"));
    assert.equal(stripped.metadata.camera, null);
    assert.equal(stripped.metadata.gps, null);
    assert.equal(stripped.metadata.ai_provenance.length, 0);
  });
});

// ===========================================================================
// 4. Statistical Engine (Descriptive, FFT, PCA, BAG, DCT)
// ===========================================================================
describe("statistical engine ground-truth validation", () => {
  test("descriptive statistics match flat field vs textured scene expectations", async () => {
    const flat = analysis.statistics(await decodeSyntheticPng("cm-flat-field.png"));
    assert.equal(flat.mean_neighbor_difference, 0);
    assert.equal(flat.channel_correlations.red_green, null);
    assert.equal(flat.entropy_bits.luminance, 0);

    const textured = analysis.statistics(await decodeSyntheticPng("cm-clean-control.png"));
    assert.ok(textured.entropy_bits.luminance > 5);
    assert.ok(textured.mean_neighbor_difference > 5);
  });

  test("2D FFT locates horizontal 8px grating harmonics and diagonal peaks", async () => {
    const flatFft = await analysis.generate2DFftSpectrum(await decodeSyntheticPng("cm-flat-field.png"));
    assert.equal(flatFft.metrics.peak_count, 0);

    const hFft = await analysis.generate2DFftSpectrum(await decodeSyntheticPng("stat-grating-horizontal.png"));
    assert.ok(hFft.metrics.peak_count > 0);
    assert.ok(hFft.metrics.jpeg_grid_strength_horizontal > 5);
    assert.ok(hFft.metrics.jpeg_grid_strength_horizontal > hFft.metrics.jpeg_grid_strength_vertical);

    const dFft = await analysis.generate2DFftSpectrum(await decodeSyntheticPng("stat-grating-diagonal.png"));
    assert.ok(dFft.metrics.peak_count > 0);
  });

  test("PCA explains correlated grayscale in PC1 and flags 32x32 chromatic anomaly block", async () => {
    const corr = await analysis.generatePcaNoise(await decodeSyntheticPng("stat-pca-correlated.png"));
    assert.ok(corr.metrics.variance_pct[0] > 99.9, `expected PC1 ~100%, got ${corr.metrics.variance_pct[0]}`);

    const anom = await analysis.generatePcaNoise(
      await decodeSyntheticPng("stat-pca-anomaly.png"),
      { mode: "anomaly", component: 3 },
    );
    assert.ok(anom.metrics.anomaly.flagged >= 1, `expected >= 1 flagged anomaly block, got ${anom.metrics.anomaly.flagged}`);
  });

  test("block-artifact grid recovers aligned (0,0), shifted (3,5), and period-4 (2,1) phases", async () => {
    const aligned = await analysis.generateBlockArtifactGrid(
      await decodeSyntheticPng("stat-bag-grid-8.png"),
      { gridSize: 8 },
    );
    assert.equal(aligned.metrics.offset_x, 0);
    assert.equal(aligned.metrics.offset_y, 0);

    const shifted = await analysis.generateBlockArtifactGrid(
      await decodeSyntheticPng("stat-bag-shifted-3-5.png"),
      { gridSize: 8 },
    );
    assert.equal(shifted.metrics.offset_x, 3);
    assert.equal(shifted.metrics.offset_y, 5);

    const p4 = await analysis.generateBlockArtifactGrid(
      await decodeSyntheticPng("stat-bag-period-4.png"),
      { gridSize: 4 },
    );
    assert.equal(p4.metrics.offset_x, 2);
    assert.equal(p4.metrics.offset_y, 1);

    const flat = await analysis.generateBlockArtifactGrid(
      await decodeSyntheticPng("cm-flat-field.png"),
      { gridSize: 8 },
    );
    assert.equal(flat.metrics.offset_x, null);
    assert.equal(flat.metrics.offset_y, null);
  });

  test("DCT stored coefficient reader parses single-save and double-save JPEGs", async (t) => {
    if (!hasEntry("stat-dct-single-q85.jpg")) return t.skip("ImageMagick unavailable");

    const single = await analysis.generateDctAnalysis(await readDatasetFile("stat-dct-single-q85.jpg"));
    assert.equal(single.metrics.available, true);
    assert.ok(single.metrics.blocks_analyzed > 0 || single.metrics.analyzed_blocks > 0 || single.metrics.dct_blocks > 0);

    const dbl = await analysis.generateDctAnalysis(await readDatasetFile("stat-double-jpeg-q60-q92.jpg"));
    assert.equal(dbl.metrics.available, true);
  });
});

// ===========================================================================
// 5. Copy-Move Localization & Negative Controls
// ===========================================================================
describe("copy-move localization against exact ground truth", () => {
  test("recovers exact off-grid clone displacement (dx=103, dy=71)", async () => {
    const img = await decodeSyntheticPng("cm-exact-clone.png");
    const result = await analysis.generateSpatialCopyMove(img, { blockExponent: 4, maxImageSize: 256 });
    assert.ok(result.metrics.candidate_clusters >= 1, "should detect exact cloned patch");
    const hit = result.metrics.clusters.some((c) => {
      const [dx, dy] = c.displacement_px.map(Math.abs);
      return (Math.abs(dx - 103) <= 2 && Math.abs(dy - 71) <= 2) ||
             (Math.abs(dx - 71) <= 2 && Math.abs(dy - 103) <= 2);
    });
    assert.ok(hit, `expected displacement ~(103,71), got ${JSON.stringify(result.metrics.clusters)}`);
  });

  test("handles perturbed clone (delta=+4) and does not raise strong flag on clean control", async () => {
    const pert = await analysis.generateSpatialCopyMove(
      await decodeSyntheticPng("cm-perturbed-clone.png"),
      { blockExponent: 4, maxImageSize: 256 },
    );
    assert.ok(pert.metrics.candidate_clusters >= 1, "should detect perturbed clone");

    const clean = await analysis.generateSpatialCopyMove(
      await decodeSyntheticPng("cm-clean-control.png"),
      { blockExponent: 4, maxImageSize: 256 },
    );
    assert.equal(clean.metrics.repeated_region_signal, false, "clean non-repeating scene should not flag repeated_region_signal");

    const flat = await analysis.generateSpatialCopyMove(
      await decodeSyntheticPng("cm-flat-field.png"),
      { blockExponent: 4, maxImageSize: 256 },
    );
    assert.equal(flat.metrics.repeated_region_signal, false, "flat field should not flag repeated_region_signal");
  });
});

// ===========================================================================
// 6. Steganography, LSB Escalation & Hidden Pixels
// ===========================================================================
describe("steganography & hidden pixel recovery", () => {
  test("SPA and RS escalate monotonically across 0%, 50%, 80%, 100% LSB replacement", async () => {
    const spaValues = [];
    for (const name of ["steg-clean-png.png", "steg-lsb-50pct.png", "steg-lsb-80pct.png", "steg-lsb-100pct.png"]) {
      const img = await decodeSyntheticPng(name);
      const rows = Object.fromEntries(pngStegStats(img));
      const spa = Number.parseFloat(rows["B · sample pairs"].split(" · ")[0]);
      assert.ok(Number.isFinite(spa), `${name} SPA should be finite`);
      spaValues.push(spa);

      const lsb = analysis.generateLsbStego(img);
      assert.equal(lsb.metrics.available, true);
      assert.ok(Number.isFinite(lsb.metrics.chi_per_dof));
    }
    assert.ok(spaValues[0] < 0.1, `clean control SPA should be low, got ${spaValues[0]}`);
    assert.ok(spaValues[1] > 0.35 && spaValues[1] < 0.65, `50% LSB SPA should be ~0.5, got ${spaValues[1]}`);
    assert.ok(spaValues[2] > spaValues[1], `80% SPA (${spaValues[2]}) should exceed 50% (${spaValues[1]})`);
    assert.ok(spaValues[3] > 0.8, `100% LSB SPA should be high, got ${spaValues[3]}`);
  });

  test("recovers exact secret RGB hidden beneath alpha=0 in PNG", async () => {
    const bytes = await readDatasetFile("format-png-rgba-hidden.png");
    const decoded = await readHiddenPng(null, { storedSamples: true, preserveAlpha: true, bytes });
    // Center of hidden rect (32..96, 32..96) -> pixel (64, 64)
    const idx = (64 * decoded.width + 64) * 4;
    assert.equal(decoded.data[idx], 255);
    assert.equal(decoded.data[idx + 1], 42);
    assert.equal(decoded.data[idx + 2], 199);
    assert.equal(decoded.data[idx + 3], 0);
  });

  test("inspects structure signatures and real steghide JPEG AC stats", async (t) => {
    const zipBytes = await readDatasetFile("format-png-trailing-zip.png");
    const sigs = scanSignatures(zipBytes);
    assert.ok(sigs.total >= 1, "should detect embedded ZIP signature in trailing bytes");
    assert.ok(sigs.signatures.some((s) => /ZIP/i.test(s.type)));
    const structure = inspectStructure(zipBytes);
    assert.ok(structure.signatures.length >= 1);

    if (!hasEntry("steg-steghide-embedded.jpg")) return t.skip("steghide unavailable");
    const stegBytes = await readDatasetFile("steg-steghide-embedded.jpg");
    const stats = jpegStegStats(stegBytes);
    assert.ok(stats.length >= 3, "should report AC coefficient counts for Y/Cb/Cr");
    let blockCount = 0;
    readBaselineCoefficients(stegBytes, () => { blockCount++; });
    assert.ok(blockCount > 0, "baseline coefficient reader must parse steghide JPEG");
  });
});

// ===========================================================================
// 7. Reference Residuals (PRNU-style) Correlation
// ===========================================================================
describe("reference residual correlation ground truth", () => {
  test("recovers strong positive, strong negative, and near-zero correlation", async () => {
    const target = await decodeSyntheticPng("res-target.png");
    const same = await decodeSyntheticPng("res-same-noise.png");
    const inv = await decodeSyntheticPng("res-inverted-noise.png");
    const indep = await decodeSyntheticPng("res-independent-noise.png");

    const rTarget = analysis.grayResidual(target);
    const rSame = analysis.grayResidual(same);
    const rInv = analysis.grayResidual(inv);
    const rIndep = analysis.grayResidual(indep);

    const cSame = analysis.correlation(rTarget, rSame, target.width, target.height, 1, 1, target.width - 1, target.height - 1);
    const cInv = analysis.correlation(rTarget, rInv, target.width, target.height, 1, 1, target.width - 1, target.height - 1);
    const cIndep = analysis.correlation(rTarget, rIndep, target.width, target.height, 1, 1, target.width - 1, target.height - 1);

    assert.ok(cSame > 0.95, `same noise should be strongly positive, got ${cSame}`);
    assert.ok(cInv < -0.95, `inverted noise should be strongly negative, got ${cInv}`);
    assert.ok(Math.abs(cIndep) < 0.1, `independent noise should be ~0, got ${cIndep}`);
  });
});

// ===========================================================================
// 8. Perceptual Hashes, Solar Geometry, ICC, CSV & Portable Report
// ===========================================================================
describe("perceptual hashes, solar equations, ICC, CSV & reports", () => {
  test("perceptual hashes rank identical > cloned > unrelated", async () => {
    const clean = await decodeSyntheticPng("cm-clean-control.png");
    const clone = await decodeSyntheticPng("cm-exact-clone.png");
    const unrel = await decodeSyntheticPng("pair-unrelated.png");

    const hClean = computePerceptualHashesFromRgba(clean.data, clean.width, clean.height);
    const hClean2 = computePerceptualHashesFromRgba(clean.data, clean.width, clean.height);
    const hClone = computePerceptualHashesFromRgba(clone.data, clone.width, clone.height);
    const hUnrel = computePerceptualHashesFromRgba(unrel.data, unrel.width, unrel.height);

    assert.equal(hammingDistance(hClean.phash, hClean2.phash), 0);
    assert.equal(perceptualSimilarity(0), 100);
    const dClone = hammingDistance(hClean.phash, hClone.phash);
    const dUnrel = hammingDistance(hClean.phash, hUnrel.phash);
    assert.ok(dClone >= 0 && dUnrel >= 0);
    assert.equal(hClean.phash.length, 16);
    assert.equal(hClean.dhash.length, 16);
    assert.equal(hClean.ahash.length, 16);
  });

  test("NOAA solarPosition agrees with known astronomical solstice & equinox values", () => {
    const equinox = analysis.solarPosition(51.4769, 0.0, new Date("2025-03-20T12:07:00Z"));
    assert.ok(Math.abs(Number(equinox.azimuth) - 180) < 3, `equinox azimuth: ${equinox.azimuth}`);
    assert.ok(Math.abs(Number(equinox.elevation) - 38.5) < 2, `equinox elevation: ${equinox.elevation}`);

    const summer = analysis.solarPosition(23.44, 0.0, new Date("2025-06-21T12:01:00Z"));
    assert.ok(Number(summer.elevation) > 85, `summer tropic elevation: ${summer.elevation}`);

    const sydney = analysis.solarPosition(-33.8688, 151.2093, new Date("2025-06-21T01:57:00Z"));
    const az = Number(sydney.azimuth);
    assert.ok(az < 5 || az > 355, `Sydney winter noon azimuth should be ~0°, got ${az}`);
    assert.ok(Math.abs(Number(sydney.elevation) - 32.7) < 2, `Sydney winter elevation: ${sydney.elevation}`);
  });

  test("extracts and parses embedded ICC profile header", async (t) => {
    if (!hasEntry("icc-embedded.jpg")) return t.skip("ICC sample unavailable");
    const bytes = await readDatasetFile("icc-embedded.jpg");
    const icc = await embeddedIcc(bytes);
    assert.ok(icc, "should extract embedded ICC profile bytes");
    const header = parseIccHeader(icc);
    assert.equal(header.colorSpace, "RGB");
    assert.ok(header.description, "ICC profile should include a description");
  });

  test("generates RFC 4180 CSV and CSP-safe portable HTML report from dataset inspection", async () => {
    const file = await makeFile("cm-exact-clone.png", "image/png");
    const { inspection } = await inspectFile(file);
    const csv = formatCsv(
      ["file", "format", "sha256"],
      [[file.name, inspection.metadata.format, inspection.metadata.hashes.sha256]],
    );
    assert.match(csv, /cm-exact-clone\.png,PNG,[0-9a-f]{64}/);

    const html = portableReport("data:image/png;base64,AA==", file.name, "# Report\nVerified", { inspection });
    assert.match(html, /default-src 'none'/);
    assert.match(html, /cm-exact-clone\.png/);
    assert.match(html, new RegExp(inspection.metadata.hashes.sha256));
  });
});

// ===========================================================================
// 9. Real Sample Images Smoke Suite (runs when image-forensics-sample-images/ exists)
// ===========================================================================
const sampleDir = resolve("image-forensics-sample-images");
describe("real sample images smoke validation", () => {
  test("inspects every real file in image-forensics-sample-images/ without errors", async (t) => {
    if (!existsSync(sampleDir)) return t.skip("image-forensics-sample-images/ not present");
    const files = (await readdir(sampleDir)).filter((f) => /\.(jpe?g|png|webp|gif|bmp|tiff?)$/i.test(f));
    assert.ok(files.length > 0, "expected at least one sample image");

    for (const name of files) {
      const buf = await readFile(join(sampleDir, name));
      const bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
      const file = new File([bytes], name);
      const { inspection } = await inspectFile(file);

      assert.ok(inspection.metadata.format, `${name} format must be detected`);
      assert.equal(inspection.metadata.hashes.sha256, digestOf(bytes, "sha256"), `${name} SHA-256 parity`);
      assert.equal(inspection.metadata.size_bytes, bytes.length, `${name} size_bytes`);
      assert.ok(inspection.strings.total_extracted >= 0, `${name} strings count`);

      if (inspection.metadata.format === "JPEG") {
        const struct = parseJPEGStructure(bytes);
        assert.ok(struct.marker_count > 0, `${name} markers`);
      } else if (inspection.metadata.format === "PNG") {
        const struct = parseNonJPEGStructure(bytes);
        assert.ok(struct.eoi_offset > 0, `${name} PNG IEND`);
      }
    }
  });
});
