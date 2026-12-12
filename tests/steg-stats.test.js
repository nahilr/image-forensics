import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { jpegStegStats, pngStegStats } from "../src/static/js/steg-stats.js";

test("sample pairs and RS match Aletheia on a control and three replacement levels", () => {
  // Reference values from daniellerch/aletheia 170d65eb, attacks.py:
  // spa_image(I), rs_image(np.pad(I, ((0,1),(0,1)))). Padding only the
  // reference compensates for it excluding the last window in each axis.
  const reference = [
    [0, "0.000513", "outside model"], // raw RS = -0.00023395
    [10, "0.124271", "0.108733"],
    [50, "0.500000", "0.476918"],
    [80, "0.736361", "0.817231"],
  ];
  for (const [level, spa, rs] of reference) {
    const data = new Uint8Array(256 * 256 * 4);
    for (let i = 0; i < 65536; i++) {
      const x = i % 256, y = i >> 8;
      const v = Math.floor((x + y) / 3) + (x * y) % 11 + 20;
      let r = i;
      for (let j = 0; j < 2; j++) r = Math.imul(r ^ (r >>> 16), 0x45d9f3b);
      r = (r ^ (r >>> 16)) >>> 0;
      data[4 * i + 2] = r % 100 < level ? (v & 254) | (r >>> 31) : v;
    }
    const original = data.slice();
    const results = Object.fromEntries(pngStegStats({ data, width: 256, height: 256 }));
    assert.equal(results["B · sample pairs"].split(" · ")[0], spa);
    assert.equal(results["B · RS"].split(" · ")[0], rs);
    assert.match(results["R · RS"], /^indeterminate/);
    assert.match(results["G · sample pairs"], /^indeterminate/);
    assert.deepEqual(data, original);
  }
});

test("RS includes the last window and allows negative flips beyond the byte range", () => {
  const data = new Uint8ClampedArray(36).fill(255);
  data[4 * 4] = 0;
  const result = Object.fromEntries(pngStegStats({ data, width: 3, height: 3 }));
  assert.match(result["R · RS"], /-1\/1, after LSB inversion 1\/-1$/);
  assert.match(result["Coverage per channel"], /^6 vertical pairs · 1 overlapping/);
  assert.throws(() => pngStegStats({ data, width: 4, height: 3 }), /RGBA/);
});

test("JPEG stored AC counts match independent libjpeg extraction", () => {
  // jpeglib 1.0.2 read_dct(...) with each of Y, Cb, Cr reshaped to (-1, 64)[:, 1:]
  const bytes = readFileSync(new URL("./fixtures/forensic-target.jpg", import.meta.url));
  const rows = Object.fromEntries(jpegStegStats(bytes));
  assert.equal(rows["Component 1 · 16950 blocks"], "1067850 AC values · −1: 15522 · 0: 1012608 · +1: 15462");
  assert.equal(rows["Component 1 · |AC| ≥ 2"], "Even: 15545 · odd: 8713");
  assert.equal(rows["Component 2 · 4275 blocks"], "269325 AC values · −1: 399 · 0: 267913 · +1: 495");
  assert.equal(rows["Component 2 · |AC| ≥ 2"], "Even: 341 · odd: 177");
  assert.equal(rows["Component 3 · 4275 blocks"], "269325 AC values · −1: 523 · 0: 266779 · +1: 1076");
  assert.equal(rows["Component 3 · |AC| ≥ 2"], "Even: 560 · odd: 387");
  assert.throws(() => jpegStegStats(bytes.subarray(0, 100)), /Malformed/);
});
