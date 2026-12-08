import assert from "node:assert/strict";
import { test } from "node:test";
import { ForensicCanvasEngine, hasTransparency, blendPixels } from "../src/static/js/forensic_canvas.js";

const engine = new ForensicCanvasEngine();
const image = (width, height, data = []) => ({
  width,
  height,
  data: data.length ? Uint8ClampedArray.from(data) : new Uint8ClampedArray(width * height * 4),
});

test("magnifier contrast filters leave constant channels intact and ignore fully transparent pixels", () => {
  const flat = image(2, 1, [20, 80, 160, 255, 0, 0, 0, 0]);
  assert.equal(hasTransparency(flat), true);
  const before = flat.data.slice();
  engine.equalizeRGB(flat);
  assert.deepEqual(flat.data, before);
  engine.autoContrast(flat, true);
  assert.deepEqual(flat.data, before);
  engine.laplacianEdges(flat);
  assert.deepEqual([...flat.data], [0, 0, 0, 255, 0, 0, 0, 0]);
});

test("level sweep uses the same luma measure as its histogram and preserves alpha", () => {
  const source = image(3, 1, [100, 0, 0, 255, 0, 30, 0, 128, 255, 255, 255, 0]);
  const result = image(3, 1);
  const { bins, peak } = engine.computeLumaHistogram(source);
  assert.equal(bins[21], 2);
  assert.equal(bins[255], 0);
  assert.equal(peak, 2);
  engine.processLevelSweep(source, result, 0, 128);
  assert.deepEqual([...result.data.slice(0, 8)], [42, 42, 42, 255, 43, 43, 43, 128]);
  assert.equal(result.data[11], 0);
});

test("luminance gradients work on single-column images without fake borders", () => {
  const source = image(1, 3, [10, 10, 10, 255, 30, 30, 30, 255, 50, 50, 50, 200]);
  const result = image(1, 3);
  engine.processLuminanceGradient(source, result, 2);
  assert.equal(result.data[0], 128);
  assert.ok(result.data[1] < 128);
  assert.ok(result.data[5] < result.data[1]);
  assert.equal(result.data[9], result.data[1]);
  assert.equal(result.data[11], 200);
});

test("median residual finds an impulse on a single-row image", () => {
  const source = image(5, 1, [10, 10, 10, 255, 10, 10, 10, 255, 100, 100, 100, 255, 10, 10, 10, 255, 10, 10, 10, 255]);
  const result = image(5, 1);
  engine.processNoiseAnalysis(source, result, 2, false);
  assert.deepEqual([...result.data].filter((_, index) => index % 4 === 0), [0, 0, 180, 0, 0]);
  assert.equal(hasTransparency(result), false);
});

test("ELA fails explicitly if the browser does not honor the JPEG encode request", async () => {
  const source = { width: 1, height: 1, toBlob: (done) => done(new Blob([], { type: "image/png" })) };
  await assert.rejects(engine.processFastELA(source, image(1, 1), 90), /could not encode a JPEG/);
});

test("layer opacity blends original and analysis while retaining transparency", () => {
  const original = image(1, 1, [20, 40, 60, 128]);
  const output = image(1, 1, [100, 120, 140, 128]);
  blendPixels(output, original, 0.25);
  assert.deepEqual([...output.data], [40, 60, 80, 128]);
});
