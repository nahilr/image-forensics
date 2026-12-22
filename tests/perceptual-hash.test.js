import assert from "node:assert/strict";
import test from "node:test";
import {
  aHashFromGray,
  computePerceptualHashesFromRgba,
  dHashFromGray,
  hammingDistance,
  perceptualSimilarity,
} from "../src/static/js/perceptual-hash.js";

function syntheticRgba(width, height, pixelFn) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0, p = 0; y < height; y++) {
    for (let x = 0; x < width; x++, p += 4) {
      const [r, g, b, a = 255] = pixelFn(x, y, width, height);
      data[p] = r;
      data[p + 1] = g;
      data[p + 2] = b;
      data[p + 3] = a;
    }
  }
  return data;
}

test("hammingDistance counts differing bits accurately and rejects invalid inputs", () => {
  assert.equal(hammingDistance("0000000000000000", "0000000000000000"), 0);
  assert.equal(hammingDistance("0000000000000000", "ffffffffffffffff"), 64);
  assert.equal(hammingDistance("000000000000000f", "0000000000000000"), 4);
  assert.equal(hammingDistance("f000000000000001", "0000000000000000"), 5);
  assert.equal(hammingDistance("short", "0000000000000000"), null);
  assert.equal(hammingDistance(null, "0000000000000000"), null);
  assert.equal(perceptualSimilarity(0), 100);
  assert.equal(perceptualSimilarity(16), 75);
  assert.equal(perceptualSimilarity(64), 0);
  assert.equal(perceptualSimilarity(null), null);
});

test("aHash and dHash produce expected 64-bit hex strings", () => {
  const gray8 = new Float64Array(64);
  for (let i = 0; i < 64; i++) gray8[i] = i < 32 ? 200 : 10;
  assert.equal(aHashFromGray(gray8), "ffffffff00000000");

  const gray9 = new Float64Array(72);
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 9; x++) gray9[y * 9 + x] = 255 - x * 20;
  }
  assert.equal(dHashFromGray(gray9), "ffffffffffffffff");
});

test("perceptual hashes remain stable under resizing and brightness shift, and separate distinct images", () => {
  // Multi-frequency scene with asymmetric shapes so DCT AC coefficients carry real energy.
  const pattern = (x, y, w, h) => {
    const nx = x / w;
    const ny = y / h;
    let v = 50 + 60 * ny;
    if (nx > 0.15 && nx < 0.45 && ny > 0.2 && ny < 0.65) v += 110;
    if (Math.hypot(nx - 0.72, ny - 0.35) < 0.18) v += 95;
    if (nx > 0.5 && ny > 0.7 && nx < 0.92 && ny < 0.9) v -= 35;
    v += 22 * Math.sin(nx * 19 + ny * 7) * Math.cos(ny * 13 - nx * 5);
    const clamped = Math.max(0, Math.min(255, Math.round(v)));
    return [clamped, clamped, clamped];
  };
  const shifted = (x, y, w, h) => pattern(x, y, w, h).map(c => Math.min(255, c + 25));
  const inverted = (x, y, w, h) => pattern(x, y, w, h).map(c => 255 - c);

  const h64 = computePerceptualHashesFromRgba(syntheticRgba(64, 64, pattern), 64, 64);
  const h96 = computePerceptualHashesFromRgba(syntheticRgba(96, 96, pattern), 96, 96);
  const hBright = computePerceptualHashesFromRgba(syntheticRgba(64, 64, shifted), 64, 64);
  const hInv = computePerceptualHashesFromRgba(syntheticRgba(64, 64, inverted), 64, 64);

  for (const key of ["ahash", "dhash", "phash"]) {
    assert.match(h64[key], /^[0-9a-f]{16}$/);
    const dist = hammingDistance(h64[key], h96[key]);
    assert.ok(dist <= 4, `${key} should stay close after resizing (got ${dist})`);
  }
  assert.ok(hammingDistance(h64.dhash, hBright.dhash) <= 2, "dHash should tolerate uniform brightness shift");
  assert.ok(hammingDistance(h64.phash, hBright.phash) <= 2, "pHash should tolerate uniform brightness shift");
  assert.ok(hammingDistance(h64.ahash, hInv.ahash) >= 40, "aHash should separate inverted images");
  assert.ok(hammingDistance(h64.dhash, hInv.dhash) >= 40, "dHash should separate inverted images");
  assert.ok(hammingDistance(h64.phash, hInv.phash) >= 40, "pHash should separate inverted images");
});

test("computePerceptualHashesFromRgba ignores hidden RGB in transparent pixels and handles empty inputs", () => {
  assert.deepEqual(computePerceptualHashesFromRgba(new Uint8ClampedArray(0), 0, 0), {
    ahash: null, dhash: null, phash: null,
  });
  const hiddenRgb = syntheticRgba(16, 16, (x, y) => (x < 8 ? [255, 200, 150, 0] : [y * 10, y * 10, y * 10, 255]));
  const zeroRgb = syntheticRgba(16, 16, (x, y) => (x < 8 ? [0, 0, 0, 0] : [y * 10, y * 10, y * 10, 255]));
  assert.deepEqual(
    computePerceptualHashesFromRgba(hiddenRgb, 16, 16),
    computePerceptualHashesFromRgba(zeroRgb, 16, 16),
  );
});
