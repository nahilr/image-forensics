import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { coefficientHistogram, regionBounds, residualPeriodicity, shiftedGridPeriodicity } from "../src/static/js/advanced-forensics.js";

function image(width, height, sample) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const tone = sample(x, y);
    data.set([tone, tone, tone, 255], (y * width + x) * 4);
  }
  return { width, height, data };
}

test("equal-sized selections remain inside the source at opposite corners", () => {
  assert.deepEqual(regionBounds(500, 70, [0, 0], 128), { x: 0, y: 0, width: 128, height: 70 });
  assert.deepEqual(regionBounds(500, 70, [1, 1], 128), { x: 372, y: 0, width: 128, height: 70 });
});

test("stored coefficient chart preserves signed bins and normalizes each population", () => {
  const bytes = readFileSync(new URL("./fixtures/forensic-target.jpg", import.meta.url));
  const { charts: [chart], summary } = coefficientHistogram(bytes, 1, [0.5, 0.5], 128);
  assert.match(summary, /Region: 256 blocks/);
  assert.ok(chart.x[0] < 0 && chart.x.at(-1) > 0 && chart.x.includes(0));
  for (const series of chart.series) assert.ok(Math.abs(series.values.reduce((sum, value) => sum + value, 0) - 100) < 1e-9);
});

test("prediction residuals locate a five-pixel horizontal period and give flat fields zero score", () => {
  const flat = image(82, 82, () => 128);
  const periodic = image(82, 82, x => x % 5 === 0 ? 160 : 80);
  assert.equal(residualPeriodicity(flat, 0, 0, 82, 82).score, 0);
  const strongest = residualPeriodicity(periodic, 0, 0, 82, 82);
  assert.equal(strongest.axis, "horizontal");
  assert.equal(strongest.period, 5);
});

test("shifted-grid scan recovers a known low-frequency coefficient lattice", () => {
  const cos = x => Math.cos(Math.PI * (2 * x + 1) / 16) / Math.sqrt(32);
  const shifted = image(128, 128, (x, y) => {
    const bx = Math.floor((x - 3) / 8), by = Math.floor((y - 5) / 8);
    const horizontal = 12 * (2 + Math.abs(bx * 7 + by * 11) % 9);
    const vertical = 16 * (2 + Math.abs(bx * 11 - by * 5) % 8);
    return 128 + horizontal * cos((x + 5) % 8) + vertical * cos((y + 3) % 8);
  });
  const result = shiftedGridPeriodicity(shifted, 0, 0, 128, 128);
  assert.deepEqual(result.offset, [3, 5]);
  assert.deepEqual(result.steps, [12, 16]);
  assert.equal(shiftedGridPeriodicity(image(96, 96, () => 128), 0, 0, 96, 96).score, 0);
});
