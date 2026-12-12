import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { extractSteghide } from "../src/static/js/steg-compat.js";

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
