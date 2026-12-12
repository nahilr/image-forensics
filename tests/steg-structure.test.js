import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { inspectStructure, scanSignatures } from "../src/static/js/steg-structure.js";

const pngHeader = Buffer.from("89504e470d0a1a0a0000000d4948445200000001000000010802000000907753de", "hex");
const text = Buffer.from("0000000b7445587448656c6c6f00255044462da7c789c9", "hex");
const pngEnd = Buffer.from("0000000c49444154789c63606060000000040001f61738550000000049454e44ae426082", "hex");
const png = Buffer.concat([pngHeader, text, pngEnd]);

test("PNG ranges address original payloads relative to the supplied view, including an appended archive signature", () => {
  const file = Buffer.concat([Buffer.alloc(77), png, Buffer.from("PK\x03\x04")]);
  const original = file.toString("hex");
  const bytes = file.subarray(77);
  const report = inspectStructure(bytes);
  assert.equal(report.format, "PNG");
  assert.equal(report.end, png.length);
  assert.equal(report.trailing, 4);
  assert.deepEqual(report.warnings, []);
  assert.deepEqual(report.ancillary, [{ type: "tEXt", offset: 41, length: 11 }]);
  assert.deepEqual(report.signatures, [{ type: "PDF", offset: 47 }, { type: "ZIP local header", offset: png.length }]);
  assert.equal(file.toString("hex"), original);
});

test("PNG CRC damage is visible and corrupt IEND or invalid sizes do not establish a boundary", () => {
  const damaged = Buffer.from(png);
  damaged[41] ^= 1;
  assert.match(inspectStructure(damaged).warnings[0], /CRC mismatch in tEXt/);
  damaged[damaged.length - 1] ^= 1;
  assert.equal(inspectStructure(damaged).trailing, null);
  damaged.writeUInt32BE(0xffffffff, 33);
  assert.equal(inspectStructure(damaged).end, null);
});

test("JPEG skips thumbnail EOI, stuffing, restart markers and multiple scans", () => {
  const bytes = Buffer.from("ffd8 ffe10008 ffd8ffe0ffd9 ffda0008 010100003f00 22ff00d9ffd123 ffda0008 010100003f00 33ffffd9 1234".replaceAll(" ", ""), "hex");
  const result = inspectStructure(bytes);
  assert.equal(result.trailing, 2);
  assert.deepEqual(result.signatures, [{ type: "JPEG", offset: 6 }]);
  assert.equal(inspectStructure(bytes.subarray(0, -3)).end, null);
  assert.equal(inspectStructure(Buffer.from("ffd8ffe1ffff00ffd9", "hex")).end, null);
  const photograph = readFileSync(new URL("fixtures/forensic-target.jpg", import.meta.url));
  assert.equal(inspectStructure(photograph).end, photograph.length);
});

test("WebP boundaries account for odd-length chunk padding and reject partial chunk ranges", () => {
  const bytes = Buffer.from("RIFF\x0e\0\0\0WEBPVP8L\x01\0\0\0/\0%PDF-");
  assert.equal(inspectStructure(bytes).trailing, 5);
  bytes[21] = 1;
  assert.match(inspectStructure(bytes).warnings[0], /padding/);
  bytes[4]--;
  assert.equal(inspectStructure(bytes).trailing, null);
  bytes[4] = 255;
  assert.equal(inspectStructure(bytes).end, null);
});

test("entropy includes final partial block, covers every byte, and never infers a boundary for unknown files", () => {
  const bytes = Uint8Array.from({ length: 2048 + 2 }, (_, i) => i < 1024 ? 0 : i % 256);
  const result = inspectStructure(bytes);
  assert.equal(result.blockSize, 1024);
  assert.deepEqual(result.entropy, [0, 8, 1]);
  assert.equal(result.end, null);
  assert.equal(result.trailing, null);
  const larger = new Uint8Array(1024 * 512 + 1);
  const profile = inspectStructure(larger);
  assert.ok(profile.entropy.length <= 512);
  assert.equal(profile.entropy.length, Math.ceil(larger.length / profile.blockSize));
});

test("signature scanning includes zero for extracted streams and distinguishes RIFF subtypes", () => {
  assert.deepEqual(scanSignatures(Buffer.from("%PDF-")).signatures, [{ type: "PDF", offset: 0 }]);
  assert.equal(scanSignatures(Buffer.from("RIFF....WAVE")).total, 0);
  assert.equal(scanSignatures(Buffer.from("RIFF....WEBP")).total, 1);
  assert.equal(scanSignatures(Buffer.from("ffd8ff", "hex")).total, 0);
  const many = Buffer.from("!" + "%PDF-".repeat(300));
  assert.equal(scanSignatures(many).total, 300);
  assert.equal(inspectStructure(many).signatures.length, 256);
  assert.match(inspectStructure(many).warnings.at(-1), /256 of 300/);
});

test("ancillary limits do not stop boundary detection and truncated containers never overread", () => {
  const many = Buffer.concat([pngHeader, ...Array(300).fill(text), pngEnd]);
  const report = inspectStructure(many);
  assert.equal(report.end, many.length);
  assert.equal(report.ancillary.length, 256);
  assert.match(report.warnings[0], /256 of 300/);
  for (let length = 0; length < png.length; length++) {
    assert.equal(inspectStructure(png.subarray(0, length)).end, null);
  }
});

test("BMP declared end must contain the complete aligned raster", () => {
  const file = readFileSync(new URL("./fixtures/steghide/default.bmp", import.meta.url));
  const bytes = Buffer.concat([file, Buffer.from("extra")]);
  assert.equal(inspectStructure(bytes).trailing, 5);
  bytes.writeUInt32LE(54, 2);
  assert.equal(inspectStructure(bytes).end, null);
});
