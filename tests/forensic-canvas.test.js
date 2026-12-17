import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ForensicCanvasEngine,
  adjustTones,
  autoToneLevels,
  blendPixels,
  channelPalette,
  compareThumbnailLuminance,
  hasTransparency,
  initialElaGain,
  initialSweepPosition,
  renderThumbnailProofOverlay,
} from "../src/static/js/forensic_canvas.js";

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

test("the initial sweep centers on bright tones present in a dark image and can keep color", () => {
  const source = image(2, 1, [30, 10, 10, 255, 40, 20, 20, 255]);
  const result = image(2, 1);
  const { bins } = engine.computeLumaHistogram(source);
  const position = initialSweepPosition(bins, 32);
  assert.equal(position, 8 / 223);
  engine.processLevelSweep(source, result, position, 32, "rgb");
  assert.deepEqual([...result.data.slice(0, 4)], [175, 16, 16, 255]);
});

test("automatic ELA gain varies with the residual and handles an unchanged frame", () => {
  const differences = new Uint8ClampedArray(400);
  assert.equal(initialElaGain(differences), 20);
  for (let i = 0; i < differences.length; i += 4) differences[i] = 4;
  differences[0] = 255;
  assert.equal(initialElaGain(differences), 40);
  for (let i = 0; i < differences.length; i += 4) differences[i] = 32;
  assert.equal(initialElaGain(differences), 5);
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

test("noise analysis supports Laplacian, local variance, and channel isolation modes", () => {
  const source = image(3, 1, [10, 20, 30, 255, 100, 20, 30, 255, 10, 20, 30, 255]);
  const result = image(3, 1);
  engine.processNoiseAnalysis(source, result, 2, false, "laplacian");
  assert.ok(result.data[4] > result.data[0]);
  engine.processNoiseAnalysis(source, result, 2, false, "red");
  assert.deepEqual([...result.data.slice(0, 8)], [10, 10, 10, 255, 100, 100, 100, 255]);
  engine.processNoiseAnalysis(source, result, 2, false, "variance");
  assert.ok(result.data[0] > 0);
});

test("renderThumbnailProofOverlay handles blend, split, diff, and incomplete images", () => {
  const calls = [];
  let savedAlpha = 1;
  const ctx = {
    globalAlpha: 1,
    globalCompositeOperation: "source-over",
    clearRect: (...args) => calls.push(["clear", ...args]),
    drawImage: (...args) => calls.push(["draw", ctx.globalAlpha, ...args]),
    save: () => calls.push(["save"]),
    beginPath: () => {},
    rect: (...args) => calls.push(["rect", ...args]),
    clip: () => calls.push(["clip"]),
    restore: () => calls.push(["restore"]),
    moveTo: () => {},
    lineTo: () => {},
    stroke: () => calls.push(["stroke"]),
    getImageData: (_x, _y, w, h) => {
      const lastDraw = calls.filter((c) => c[0] === "draw").at(-1);
      const sx = lastDraw[3];
      const val = sx === 0 ? 120 : 100;
      const data = new Uint8ClampedArray(w * h * 4);
      for (let i = 0; i < data.length; i += 4) {
        data[i] = val; data[i + 1] = val; data[i + 2] = val; data[i + 3] = 255;
      }
      return { width: w, height: h, data };
    },
    putImageData: (imgData) => {
      savedAlpha = imgData.data[0];
    },
  };
  const canvas = { width: 0, height: 0, getContext: () => ctx };
  assert.equal(renderThumbnailProofOverlay(canvas, { complete: true, naturalWidth: 0, naturalHeight: 0 }, 50), false);

  const proofImg = { complete: true, naturalWidth: 208, naturalHeight: 50 };
  assert.equal(renderThumbnailProofOverlay(canvas, proofImg, 40, "blend"), true);
  assert.equal(canvas.width, 100);
  assert.equal(canvas.height, 50);
  const drawCalls = calls.filter((c) => c[0] === "draw");
  assert.equal(drawCalls.length, 2);
  assert.equal(drawCalls[0][1], 1);
  assert.equal(drawCalls[0][3], 108);
  assert.equal(drawCalls[1][1], 0.4);
  assert.equal(drawCalls[1][3], 0);

  calls.length = 0;
  assert.equal(renderThumbnailProofOverlay(canvas, proofImg, 25, "split"), true);
  assert.deepEqual(calls.find((c) => c[0] === "rect"), ["rect", 0, 0, 25, 50]);
  assert.ok(calls.some((c) => c[0] === "stroke"));

  calls.length = 0;
  assert.equal(renderThumbnailProofOverlay(canvas, proofImg, 50, "diff"), true);
  // primary=100, diff=|120-100|*6=120 -> 50% blend = 110
  assert.equal(savedAlpha, 110);
  assert.equal(renderThumbnailProofOverlay(canvas, proofImg, 100, "diff-raw"), true);
  assert.equal(savedAlpha, 20);
  assert.equal(renderThumbnailProofOverlay(canvas, proofImg, 100, "diff"), true);
  assert.equal(savedAlpha, 120);

  calls.length = 0;
  assert.equal(renderThumbnailProofOverlay(canvas, proofImg, 100, "side-by-side"), true);
  assert.equal(canvas.width, 208);
  assert.equal(canvas.height, 50);
  assert.deepEqual(calls.find((c) => c[0] === "draw"), ["draw", 1, proofImg, 0, 0, 208, 50]);

  const origImg = { complete: true, naturalWidth: 400, naturalHeight: 100 };
  calls.length = 0;
  assert.equal(renderThumbnailProofOverlay(canvas, proofImg, 0, "primary", origImg), true);
  assert.equal(canvas.width, 400);
  assert.equal(canvas.height, 100);
  assert.deepEqual(calls.find((c) => c[0] === "draw"), ["draw", 1, origImg, 0, 0, 400, 100, 0, 0, 400, 100]);

  calls.length = 0;
  assert.equal(renderThumbnailProofOverlay(canvas, proofImg, 100, "side-by-side", origImg), true);
  assert.equal(canvas.width, 308);
  assert.equal(canvas.height, 50);
  assert.deepEqual(calls.filter((c) => c[0] === "draw"), [
    ["draw", 1, proofImg, 0, 0, 100, 50, 0, 0, 100, 50],
    ["draw", 1, origImg, 0, 0, 400, 100, 108, 0, 200, 50],
  ]);

  calls.length = 0;
  assert.equal(renderThumbnailProofOverlay(canvas, proofImg, 40, "blend", origImg), true);
  assert.equal(canvas.width, 100);
  assert.equal(canvas.height, 50);
  assert.deepEqual(calls.filter((c) => c[0] === "draw"), [
    ["draw", 1, origImg, 0, 0, 400, 100, 0, 12.5, 100, 25],
    ["draw", 0.4, proofImg, 0, 0, 100, 50, 0, 0, 100, 50],
  ]);
});

test("autoToneLevels and adjustTones stretch dim ranges and preserve transparency", () => {
  const flatBins = new Uint32Array(256);
  flatBins[64] = 10;
  assert.deepEqual(autoToneLevels(flatBins), { brightness: 0, contrast: 1, gamma: 1 });

  const bins = new Uint32Array(256);
  bins[25] = 40;
  bins[51] = 40;
  bins[76] = 20;
  const levels = autoToneLevels(bins);
  assert.equal(levels.contrast, 3);
  assert.ok(levels.brightness > 50);
  assert.ok(levels.gamma >= 0.1 && levels.gamma <= 3);

  const source = image(2, 1, [30, 60, 90, 200, 128, 128, 128, 0]);
  const output = image(2, 1);
  adjustTones(source, output, 20, 1.5, 1.2);
  assert.ok(output.data[0] > 30 && output.data[1] > 60 && output.data[2] > 90);
  assert.equal(output.data[3], 200);
  assert.equal(output.data[7], 0);
});

test("noise residual-variance highlights locally noisy windows over flat regions and passes alpha through", () => {
  const source = image(8, 8);
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
    const o = (y * 8 + x) * 4;
    const v = x >= 4 && y >= 4 ? ((x + y) % 2 ? 220 : 20) : 80;
    source.data[o] = v;
    source.data[o + 1] = v;
    source.data[o + 2] = v;
    source.data[o + 3] = x === 0 && y === 0 ? 128 : 255;
  }
  const result = image(8, 8);
  const flagged = [];
  engine.processNoiseAnalysis(source, result, 1, false, "residual-variance", {
    kernel: 5,
    window: 4,
    onRegion: (region) => flagged.push(region),
  });
  assert.equal(result.data[0], 0);
  assert.equal(result.data[3], 128);
  assert.equal(flagged.length, 4);
  const noisy = flagged.filter((region) => region.value > 0);
  assert.equal(noisy.length, 1);
  assert.deepEqual({ x: noisy[0].x, y: noisy[0].y, width: noisy[0].width, height: noisy[0].height }, { x: 4, y: 4, width: 4, height: 4 });
  assert.ok(result.data[(4 * 8 + 4) * 4] > 0);
});

test("compareThumbnailLuminance reports null correlation on constant images and counts large luminance shifts", () => {
  const flatA = image(2, 1, [100, 100, 100, 255, 100, 100, 100, 255]);
  const flatB = image(2, 1, [100, 100, 100, 255, 100, 100, 100, 255]);
  assert.deepEqual(compareThumbnailLuminance(flatA.data, flatB.data), {
    correlation: null,
    mean_difference: 0,
    max_difference: 0,
    difference_threshold: 16,
    above_threshold_pct: 0,
  });

  const left = image(2, 1, [20, 20, 20, 255, 120, 120, 120, 255]);
  const right = image(2, 1, [20, 20, 20, 255, 160, 160, 160, 255]);
  const diff = compareThumbnailLuminance(left.data, right.data);
  assert.equal(diff.correlation, 1);
  assert.equal(diff.mean_difference, 20);
  assert.equal(diff.max_difference, 40);
  assert.equal(diff.above_threshold_pct, 50);
});

test("channel palettes isolate RGB and keep neutral chroma gray", () => {
  const rgb = (channel, v) => [...channelPalette(channel).slice(3 * v, 3 * v + 3)];
  assert.deepEqual(rgb("red", 112), [112, 0, 0]);
  assert.deepEqual(rgb("green", 74), [0, 74, 0]);
  assert.deepEqual(rgb("blue", 221), [0, 0, 221]);
  assert.deepEqual(rgb("luma", 91), [91, 91, 91]);
  for (const channel of ["cb", "cr"]) assert.deepEqual(rgb(channel, 128), [128, 128, 128]);
  assert.deepEqual(rgb("cb", 0), [128, 172, 0]);
  assert.deepEqual(rgb("cb", 255), [128, 84, 255]);
  assert.deepEqual(rgb("cr", 0), [0, 219, 128]);
  assert.deepEqual(rgb("cr", 255), [255, 37, 128]);
});
