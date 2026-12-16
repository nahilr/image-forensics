import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  captureTimeUTC,
  detectAIAndProvenance,
  extractStrings,
  searchStrings,
  identifyImageFormat,
  inferServiceIndicators,
  inspectFile,
  handleStringsSearch,
  parseJPEGStructure,
  parseNonJPEGStructure,
} from "../src/static/js/local-inspector.worker.js";
import { decodeTiffPreview } from "../src/static/js/tiff-preview.js";

const soi = Buffer.from([0xff, 0xd8]);
const eoi = Buffer.from([0xff, 0xd9]);
const pngSignature = Buffer.from("89504e470d0a1a0a", "hex");
const pngEnd = Buffer.from("0000000049454e44ae426082", "hex");
const fixture = (name) => readFile(new URL(`./fixtures/${name}`, import.meta.url));

function uint32(value) {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32BE(value);
  return bytes;
}

function jpegSegment(marker, data) {
  const header = Buffer.alloc(4);
  header[0] = 0xff;
  header[1] = marker;
  header.writeUInt16BE(data.length + 2, 2);
  return Buffer.concat([header, data]);
}

function pngChunk(type, data) {
  const payload = Buffer.concat([Buffer.from(type), data]);
  let crc = 0xffffffff;
  for (const byte of payload) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return Buffer.concat([uint32(data.length), payload, uint32((crc ^ 0xffffffff) >>> 0)]);
}

function c2paManifest() {
  const description = Buffer.concat([
    uint32(30), Buffer.from("jumd"),
    Buffer.from("6332706100110010800000aa00389b71", "hex"), Buffer.from([3]), Buffer.from("c2pa\0"),
  ]);
  const child = Buffer.concat([uint32(12), Buffer.from("jumb"), Buffer.alloc(4)]);
  return Buffer.concat([uint32(8 + description.length + child.length), Buffer.from("jumb"), description, child]);
}

function app11(sequence, bytes) {
  return jpegSegment(0xeb, Buffer.concat([Buffer.from("JP"), Buffer.from([0, 1]), uint32(sequence), bytes]));
}

test("JPEG stops at the primary EOI and skips embedded JPEG markers", async () => {
  const jpeg = await fixture("forensic-target.jpg");
  const double = Buffer.concat([jpeg, jpeg]);
  const result = parseJPEGStructure(double);
  assert.equal(result.eoi_offset, jpeg.length - 2);
  assert.equal(result.trailing_bytes, jpeg.length);
  assert.equal(result.trailing_payload_type, "Additional JPEG signature");
  assert.equal(result.estimated_quality, 75);
  assert.equal(result.estimated_quality_chroma, 75);
  assert.equal(result.quantization_tables[0].classification, "standard IJG match");
  assert.equal(result.markers[0].marker, "D8");
  assert.equal(result.markers.at(-1).marker, "D9");

  const jpegWithThumbnail = Buffer.concat([soi, jpegSegment(0xe1, Buffer.concat([soi, eoi])), eoi]);
  assert.equal(parseJPEGStructure(jpegWithThumbnail).eoi_offset, jpegWithThumbnail.length - 2);
});

test("JPEG identifies only exact Photoshop-compatible table pairs", async () => {
  const jpeg = await fixture("photoshop-preset-web-high.jpg");
  assert.deepEqual(parseJPEGStructure(jpeg).photoshop_compatible_presets, ["web_high"]);
  const changed = Buffer.from(jpeg);
  const dqt = changed.indexOf(Buffer.from([0xff, 0xdb]));
  assert.ok(dqt > 0);
  changed[dqt + 5]++;
  assert.deepEqual(parseJPEGStructure(changed).photoshop_compatible_presets, []);
  assert.deepEqual(parseJPEGStructure(await fixture("forensic-target.jpg")).photoshop_compatible_presets, []);
});

test("JPEG handles progressive scan markers and does not parse missing or malformed quantization bytes", () => {
  const scan = jpegSegment(0xda, Buffer.from([1, 1, 0, 0, 63, 0]));
  const jpeg = Buffer.concat([soi, scan, Buffer.from([4, 0xff, 0, 0xd9, 0xff, 0xd1, 5]), scan, eoi]);
  assert.equal(parseJPEGStructure(jpeg).eoi_offset, jpeg.length - 2);
  const lengthless = Buffer.concat([soi, Buffer.from([0xff, 0xdb, 0, 0]), eoi]);
  assert.match(parseJPEGStructure(lengthless).structure_warning, /Invalid or incomplete/);
  assert.equal(parseJPEGStructure(lengthless).eoi_offset, -1);
  const invalidQuantization = Buffer.concat([soi, jpegSegment(0xdb, Buffer.from([0, 9])), eoi]);
  const invalid = parseJPEGStructure(invalidQuantization);
  assert.deepEqual(invalid.quantization_tables, []);
  assert.equal(invalid.eoi_offset, invalidQuantization.length - 2);
  assert.equal(invalid.estimated_quality, null);

  const customQuantization = Buffer.concat([soi, jpegSegment(0xdb, Buffer.from([0, ...Array(64).fill(7)])), eoi]);
  const custom = parseJPEGStructure(customQuantization);
  assert.equal(custom.estimated_quality, null);
  assert.equal(custom.quantization_tables[0].classification, "no exact standard match");
  const withComment = parseJPEGStructure(Buffer.concat([soi, jpegSegment(0xfe, Buffer.from("editor note")), eoi]));
  assert.deepEqual(withComment.comments, ["editor note"]);
  assert.deepEqual(withComment.markers.map(item => item.marker), ["D8", "FE", "D9"]);
  const redefined = parseJPEGStructure(Buffer.concat([soi, jpegSegment(0xdb, Buffer.from([0, ...Array(64).fill(7)])), jpegSegment(0xdb, Buffer.from([0, ...Array(64).fill(8)])), eoi]));
  assert.equal(redefined.quantization_tables[0].classification, "redefined");
  assert.equal(redefined.estimated_quality, null);
});

test("JPEG reports a complete single C2PA store with an ordered continuation", () => {
  const store = c2paManifest();
  const first = app11(1, store.subarray(0, 40));
  const second = app11(2, Buffer.concat([store.subarray(0, 8), store.subarray(40)]));
  const read = (...segments) => parseJPEGStructure(Buffer.concat([soi, ...segments, eoi]));
  assert.equal(read(app11(1, Buffer.from("ordinary JPEG JUMBF"))).c2pa_present, false);
  assert.equal(read(first).c2pa_present, false);
  assert.equal(read(first, jpegSegment(0xe2, Buffer.alloc(8)), second).c2pa_present, false);
  assert.equal(read(app11(1, store), app11(1, store)).c2pa_present, false);
  const found = read(first, second);
  assert.equal(found.c2pa_present, true);
  assert.equal(found.c2pa_segments, 2);
  assert.equal(found.c2pa_bytes, store.length);
});

test("PNG requires a complete signature, bounded chunk lengths and a complete IEND", () => {
  const ihdr = pngChunk("IHDR", Buffer.concat([uint32(7), uint32(9), Buffer.alloc(5)]));
  const initial = Buffer.concat([pngSignature, ihdr]);
  assert.equal(identifyImageFormat(pngSignature.subarray(0, 4)), null);
  assert.equal(parseNonJPEGStructure(Buffer.concat([initial, uint32(0xfffffff4), Buffer.alloc(8)])).eoi_offset, -1);
  assert.equal(parseNonJPEGStructure(Buffer.concat([initial, pngEnd.subarray(0, 8)])).eoi_offset, -1);
  assert.equal(parseNonJPEGStructure(Buffer.concat([initial, Buffer.from("0000000049454e4400000000", "hex")])).eoi_offset, -1);

  const store = c2paManifest();
  const png = Buffer.concat([initial, pngChunk("caBX", store), pngEnd, Buffer.from("%PDF-file data")]);
  const result = parseNonJPEGStructure(png);
  assert.equal(result.trailing_bytes, 14);
  assert.equal(result.trailing_payload_type, "PDF signature");
  assert.deepEqual(result.frame_dimensions, { width: 7, height: 9 });
  assert.equal(result.c2pa_present, true);
  assert.equal(result.c2pa_bytes, store.length);
});

test("AI provenance separates exact metadata declarations from tool mentions", () => {
  const findings = detectAIAndProvenance({
    "ifd0.ImageDescription": "Photographs of a firefly at a creek, with magnetic flux.",
    "ifd0.Software": "Midjourney",
    "XMP.dc.description": "This article describes Midjourney.",
    "XMP.Iptc4xmpExt.DigitalSourceType": "http://cv.iptc.org/newscodes/digitalsourcetype/compositeWithTrainedAlgorithmicMedia",
    "wrong.DigitalSourceType": "prefixtrainedAlgorithmicMedia",
  });

  assert.equal(findings.length, 2);
  assert.equal(findings[0].confidence, "metadata_declaration");
  assert.match(findings[0].label, /editing/);
  assert.deepEqual(findings[1], {
    source: "ifd0.Software", evidence: "Midjourney", label: "Midjourney", confidence: "metadata_text",
  });
  assert.deepEqual(detectAIAndProvenance({ Description: "Mention of the SynthID label" }), []);
});

test("capture times require the original timestamp, a valid calendar date and an explicit time zone", () => {
  assert.equal(captureTimeUTC("2024:02:10 18:02:46", "+05:30"), "2024-02-10T12:32:46.000Z");
  assert.equal(captureTimeUTC("2024-02-29T22:02:46.501-04:30"), "2024-03-01T02:32:46.501Z");
  assert.equal(captureTimeUTC("2023:02:29 18:02:46", "+05:30"), null);
  assert.equal(captureTimeUTC("2024:02:10 18:02:46"), null);
  assert.equal(captureTimeUTC("2024:02:10 18:02:46", "-00:00"), null);
  assert.equal(captureTimeUTC("2024:02:10 18:02:46", "+14:01"), null);
  assert.equal(captureTimeUTC("2024-02-10T18:02:46+03:30", "+05:30"), null);
});

test("printable string counts and samples stay bounded", () => {
  const raw = Buffer.from(`${"adobe\0".repeat(500)}${"plain\0".repeat(500)}xmp ${"a".repeat(600)}`);
  const result = extractStrings(raw);
  assert.equal(result.total_extracted, 1001);
  assert.equal(result.flagged_count, 501);
  assert.equal(result.sample_strings.length, 300);
  assert.equal(result.sample_strings.filter(({ marker }) => marker).length, 100);
  assert.equal(extractStrings(Buffer.from("abc\0" + "a".repeat(1200))).sample_strings[0].text.length, 513);
});

test("string search reaches beyond stored samples and searches full strings", () => {
  const raw = Buffer.from(`${"plain\0".repeat(350)}${"a".repeat(600)}needle\0last`);
  assert.equal(searchStrings(raw, "plain", 3).items.length, 50);
  const result = searchStrings(raw, "needle");
  assert.equal(result.total, 1);
  assert.ok(result.items[0].text.endsWith("needle"));
  assert.equal(searchStrings(raw, "last").items[0].text, "last");
});

test("file inspection hashes the original bytes and uses content type rather than the extension", async (t) => {
  const originalBitmap = globalThis.createImageBitmap;
  let passedType;
  globalThis.createImageBitmap = async (blob) => {
    passedType = blob.type;
    return { width: 400, height: 300, close() {} };
  };
  t.after(() => { globalThis.createImageBitmap = originalBitmap; });

  const input = new File([await fixture("forensic-target.jpg")], "mislabeled.png", { type: "image/png" });
  const progress = [];
  const { inspection } = await inspectFile(input, (percent) => progress.push(percent));
  assert.equal(passedType, "image/jpeg");
  assert.equal(inspection.metadata.format, "JPEG");
  assert.equal(inspection.metadata.mime_type, "image/jpeg");
  assert.equal(inspection.metadata.declared_mime_type, "image/png");
  assert.equal(inspection.metadata.hashes.sha256, "28f207ed977ef06c05c4aa17d57100493e14be36924159fe6f9126a2cb8706b2");
  assert.deepEqual(inspection.metadata.dimensions, { width: 400, height: 300 });
  assert.deepEqual(progress, [100]);
  await assert.rejects(inspectFile(new File(["<svg/>"], "fake.jpg")), /supported raster image signature/);
  await assert.rejects(inspectFile(new File([], "empty.jpg")), /empty/);
});

test("source EXIF dimensions, orientation, time offset and GPS are kept distinct", async (t) => {
  const originalBitmap = globalThis.createImageBitmap;
  globalThis.createImageBitmap = async () => ({ width: 3024, height: 4032, close() {} });
  t.after(() => { globalThis.createImageBitmap = originalBitmap; });
  const url = new URL("./fixtures/forensic-target.jpg", import.meta.url);
  const { inspection: { metadata }, thumbnailBlob } = await inspectFile(new File([await readFile(url)], "forensic-target.jpg"));
  assert.equal(metadata.orientation, 6);
  assert.equal(metadata.thumbnail_orientation, null);
  assert.equal(metadata.camera, "Synthetic ForensicCam M1");
  assert.equal(metadata.software, "Synthetic Studio 2.0");
  assert.equal(metadata.date_original, "2024:02:10 18:02:46");
  assert.equal(metadata.capture_time_utc, "2024-02-10T12:32:46.000Z");
  assert.equal(metadata.gps.formatted, "48.858400, 2.294500");
  assert.equal(metadata.thumbnail_present, true);
  assert.equal(thumbnailBlob.size, 3969);
  assert.equal(metadata.c2pa_present, true);
  assert.equal(metadata.ai_provenance.length, 1);
  assert.equal(metadata.jpeg_structure.comments.length, 1);
  assert.equal(metadata.jpeg_structure.coding_mode, "Baseline sequential (SOF0)");
  assert.equal(metadata.jpeg_structure.subsampling, "4:2:0");
  assert.ok(metadata.jpeg_structure.scan_count >= 1);
});

test("service heuristics identify Meta, Photoshop presets, and progressive CDN indicators", () => {
  const meta = inferServiceIndicators({
    format: "JPEG",
    raw_tags: { "iptc.SpecialInstructions": "FBMD01000ac30300008d160000" },
    jpeg_structure: {
      coding_mode: "Progressive (SOF2)",
      subsampling: "4:2:0",
      scan_count: 4,
      app_segments: ["APP0 (JFIF)"],
      photoshop_compatible_presets: ["web_high"],
      comments: [],
    },
  });
  assert.ok(meta.candidates.some((c) => /Meta/i.test(c)));
  assert.ok(meta.candidates.some((c) => /Photoshop/i.test(c)));
});

function buildGrayscaleTiff({ width, height, pixels, bitsPerSample = 8, sampleFormat = 1 }) {
  // Classic little-endian TIFF with 8 IFD tags at offset 8, followed by pixel data.
  const ifdOffset = 8;
  const tagCount = 9;
  const pixelOffset = ifdOffset + 2 + tagCount * 12 + 4;
  const buf = Buffer.alloc(pixelOffset + pixels.length);
  buf.write("II", 0, "ascii");
  buf.writeUInt16LE(42, 2);
  buf.writeUInt32LE(ifdOffset, 4);
  buf.writeUInt16LE(tagCount, ifdOffset);

  const tags = [
    [256, 4, 1, width],           // ImageWidth
    [257, 4, 1, height],          // ImageLength
    [258, 3, 1, bitsPerSample],   // BitsPerSample
    [259, 3, 1, 1],               // Compression = Uncompressed
    [262, 3, 1, 1],               // PhotometricInterpretation = BlackIsZero
    [273, 4, 1, pixelOffset],     // StripOffsets
    [278, 4, 1, height],          // RowsPerStrip
    [279, 4, 1, pixels.length],   // StripByteCounts
    [339, 3, 1, sampleFormat],    // SampleFormat
  ];
  tags.forEach(([tag, type, count, value], idx) => {
    const pos = ifdOffset + 2 + idx * 12;
    buf.writeUInt16LE(tag, pos);
    buf.writeUInt16LE(type, pos + 2);
    buf.writeUInt32LE(count, pos + 4);
    if (type === 3) buf.writeUInt16LE(value, pos + 8);
    else buf.writeUInt32LE(value, pos + 8);
  });
  buf.writeUInt32LE(0, ifdOffset + 2 + tagCount * 12);
  Buffer.from(pixels).copy(buf, pixelOffset);
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
}

test("decodeTiffPreview decodes uncompressed 8-bit grayscale TIFFs and validates bounds and formats", async (t) => {
  const originalCanvas = globalThis.OffscreenCanvas;
  const originalImageData = globalThis.ImageData;
  let capturedRgba = null;
  globalThis.ImageData = class {
    constructor(data, width, height) { this.data = data; this.width = width; this.height = height; }
  };
  globalThis.OffscreenCanvas = class {
    constructor(width, height) { this.width = width; this.height = height; }
    getContext() {
      return {
        putImageData(img) { capturedRgba = img.data; },
        setTransform() {},
        drawImage() {},
      };
    }
    async convertToBlob({ type }) { return new Blob([capturedRgba], { type }); }
  };
  t.after(() => {
    globalThis.OffscreenCanvas = originalCanvas;
    globalThis.ImageData = originalImageData;
  });

  const tiffBuffer = buildGrayscaleTiff({ width: 2, height: 1, pixels: [40, 200] });
  const decoded = await decodeTiffPreview(tiffBuffer, 100);
  assert.equal(decoded.width, 2);
  assert.equal(decoded.height, 1);
  assert.equal(decoded.previewBlob.type, "image/png");
  assert.deepEqual([...capturedRgba], [40, 40, 40, 255, 200, 200, 200, 255]);

  await assert.rejects(() => decodeTiffPreview(tiffBuffer, 1), /local processing limit/);
  const floatTiff = buildGrayscaleTiff({ width: 2, height: 1, pixels: [0, 0, 0, 0, 0, 0, 0, 0], bitsPerSample: 32, sampleFormat: 3 });
  await assert.rejects(() => decodeTiffPreview(floatTiff, 100), /unsupported sample format/);
});

test("strings search extracts marker counts, offsets, category filters, and isolates caches by fileId", async (t) => {
  const originalBitmap = globalThis.createImageBitmap;
  globalThis.createImageBitmap = async () => ({ width: 8, height: 8, close() {} });
  t.after(() => { globalThis.createImageBitmap = originalBitmap; });

  const comAlpha = jpegSegment(0xfe, Buffer.from("Edited with Adobe Photoshop https://alpha.example c2pa"));
  const comBeta = jpegSegment(0xfe, Buffer.from("Captured on PixelCamera mailto:beta@example.org"));
  const jpegAlpha = Buffer.concat([soi, comAlpha, soi, eoi, eoi]);
  const jpegBeta = Buffer.concat([soi, comBeta, eoi]);

  const { inspection } = await inspectFile(new File([jpegAlpha], "sample.jpg"));
  assert.deepEqual(inspection.strings.jpeg_marker_counts, { soi: 2, eoi: 2 });

  const softwareMatches = searchStrings(jpegAlpha, "", 0, "software");
  assert.ok(softwareMatches.total >= 1);
  assert.ok(softwareMatches.items.some((item) => item.text.includes("Photoshop") && item.offset > 0));
  assert.equal(searchStrings(jpegBeta, "", 0, "contact").items[0].text.includes("beta@example.org"), true);

  const sharedTime = 1700000000000;
  // Pad to identical byte size, name, and lastModified to test fileId cache isolation.
  const paddedBeta = Buffer.concat([jpegBeta, Buffer.alloc(jpegAlpha.length - jpegBeta.length)]);
  const fileA = new File([jpegAlpha], "identical.jpg", { lastModified: sharedTime });
  const fileB = new File([paddedBeta], "identical.jpg", { lastModified: sharedTime });
  assert.equal(fileA.size, fileB.size);

  const resA = await handleStringsSearch({ file: fileA, fileId: "img-a", query: "Photoshop", page: 0, kind: "" });
  const resB = await handleStringsSearch({ file: fileB, fileId: "img-b", query: "Photoshop", page: 0, kind: "" });
  assert.equal(resA.total, 1);
  assert.equal(resB.total, 0);
});
