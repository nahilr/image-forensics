import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import { sha256 } from "hash-wasm";
import { bmpCarrierLayout, extractSteghide } from "../src/static/js/steg-compat.js";
import { jpegStegStats } from "../src/static/js/steg-stats.js";
import { inspectStructure } from "../src/static/js/steg-structure.js";

// Native Steghide 0.5.1 fixtures on synthetic odd-width plasma images:
// steghide embed -cf cover -ef reference.txt -sf fixture -p evidence
// crc.bmp adds -Z -e none. raw.bmp uses -p '' -Z -K -N -e none.
// default.jpg has 4:2:0 chroma and partial MCUs at the right and bottom.
const fixture = async name => new Uint8Array(await readFile(new URL("./fixtures/steghide/" + name, import.meta.url)));
const expected = new TextEncoder().encode("browser reference payload\n".repeat(12));

for (const file of ["default.jpg", "default.bmp", "palette-steg.bmp", "small-steg.bmp", "mono-steg.bmp"]) {
  test("Steghide native encrypted and compressed extraction: " + file, async () => {
    const bytes = await fixture(file);
    const original = bytes.slice();
    const result = await extractSteghide(bytes, "evidence");
    assert.deepEqual(result.bytes, expected);
    assert.equal(result.filename, "reference.txt");
    assert.equal(result.compressed, true);
    assert.equal(result.checksumVerified, true);
    assert.equal(result.encryption, "Rijndael-128/CBC (AES-256)");
    assert.deepEqual(bytes, original);
  });
}

test("Steghide empty passphrase and no embedded filename or checksum", async () => {
  const result = await extractSteghide(await fixture("raw.bmp"), "");
  assert.deepEqual(result, { bytes: expected, filename: "", compressed: false, checksumVerified: false, encryption: "none" });
});

test("Steghide refuses mismatched passphrases, corrupt data and unsupported carriers", async () => {
  const bytes = await fixture("crc.bmp");
  assert.deepEqual((await extractSteghide(bytes, "evidence")).bytes, expected);
  await assert.rejects(extractSteghide(bytes, "incorrect"), /No Steghide header/);
  bytes[63] ^= 1;
  await assert.rejects(extractSteghide(bytes, "evidence"), /checksum mismatch/);
  await assert.rejects(extractSteghide(bytes.subarray(0, 256), "evidence"), /Windows BMP/);
  await assert.rejects(extractSteghide(new Uint8Array(32), ""), /baseline JPEG/);
});

test("Steghide BMP eligibility agrees with extraction requirements", async () => {
  const palette = await fixture("palette-steg.bmp");
  const { width, height, depth } = bmpCarrierLayout(palette);
  assert.ok(width > 0 && height > 0);
  assert.equal(depth, 8);
  const flipped = palette.slice();
  new DataView(flipped.buffer).setInt32(22, -height, true);
  assert.throws(() => bmpCarrierLayout(flipped), /bottom-up/);
  await assert.rejects(extractSteghide(flipped, "evidence"), /bottom-up/);
});

test("Steghide scanning closes the extraction form for unsupported JPEG coding", async () => {
  const source = await readFile(new URL("../src/static/js/steg.worker.js", import.meta.url), "utf8");
  const scan = runInNewContext(source.replace(/^import .*\n/gm, "") + "\nprocessRequest", {
    self: {}, sha256, jpegStegStats, inspectStructure, Uint8Array,
  });
  const baseline = Buffer.from(await fixture("default.jpg"));
  const result = await scan({ file: new Blob([baseline]), action: "scan" });
  assert.equal(result.carrier, true);

  const unsupported = Buffer.from(baseline);
  const frameMarker = unsupported.indexOf(Buffer.from([0xff, 0xc0]));
  assert.ok(frameMarker > 0);
  unsupported[frameMarker + 1] = 0xc2;
  const rejected = await scan({ file: new Blob([unsupported]), action: "scan" });
  assert.equal(rejected.carrier, false);
  assert.match(rejected.carrierReason, /baseline Huffman JPEG/);
});
