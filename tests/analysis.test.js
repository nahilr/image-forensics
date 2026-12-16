import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import cvModule from "@techstark/opencv-js";
import { readBaselineCoefficients } from "../src/static/js/jpeg-coefficients.js";
import { ForensicCanvasEngine, alignThumbnailProof, blendPixels, compareThumbnailLuminance, jpegRecompressionFrame } from "../src/static/js/forensic_canvas.js";
import { findApproximateClonePairs, paintQuantizedCloneBlock } from "../src/static/js/spatial-clone-features.js";
import { cloneSettings } from "../src/static/js/clone-settings.js";
import { jpegWithoutExif, readHiddenPng } from "../src/static/js/hidden-pixels.js";
import { heatmapColors } from "../src/static/js/heatmap-palettes.js";
import { ghostLaneCount, strongestGhost } from "../src/static/js/jpeg-ghost.js";
import { jpegOutputs, statisticalOutputs } from "../src/static/js/statistical-outputs.js";

class TestCanvas {
  getContext() {
    return {
      createImageData: (width, height) => ({ data: new Uint8ClampedArray(width * height * 4) }),
      drawImage() {}, fillRect() {}, putImageData(image) { TestCanvas.lastPixels = image.data; }, fillText() {}, beginPath() {}, moveTo() {}, lineTo() {}, arc() {}, stroke() {},
    };
  }

  async convertToBlob() { return new Blob([], { type: "image/png" }); }
}

function loadWorker(name, helpers, globals = {}) {
  const url = new URL(`../src/static/js/${name}.worker.js`, import.meta.url);
  const source = readFileSync(url, "utf8").replace(/^import .*\n/gm, "");
  return runInNewContext(`${source}\n({ ${helpers.join(", ")} })`, {
    self: { addEventListener() {} }, OffscreenCanvas: TestCanvas, cloneSettings, findApproximateClonePairs, paintQuantizedCloneBlock, readBaselineCoefficients, Uint8Array, ForensicCanvasEngine, alignThumbnailProof, blendPixels, jpegRecompressionFrame, heatmapColors, ghostLaneCount, strongestGhost, scanGhostLane: globals.scanGhostLane ?? (() => Promise.resolve(null)),
    ...globals,
  }, { filename: url.pathname });
}

const {
  statistics, correlation, generate2DFftSpectrum, generatePcaNoise,
  generateBlockArtifactGrid, generateDctAnalysis, generateLsbStego, generateSpatialCopyMove,
  generateJpegGhost,
} = loadWorker("local-analysis", [
  "statistics", "correlation", "generate2DFftSpectrum", "generatePcaNoise",
  "generateBlockArtifactGrid", "generateDctAnalysis", "generateLsbStego", "generateSpatialCopyMove",
  "generateJpegGhost",
], {
  scanGhostLane: async ({ onQualityMap }, onProgress) => {
    onProgress?.();
    onQualityMap?.([50, 0, 70, 50], 2);
    return null;
  },
});

function image(width, height, color) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const pixel = color(x, y);
    data.set(typeof pixel === "number" ? [pixel, pixel, pixel, 255] : pixel, (y * width + x) * 4);
  }
  return { width, height, data, canvas: new TestCanvas(), sourceWidth: width, sourceHeight: height };
}

test("single-row RGB statistics preserve neighbor differences and mark undefined correlation", () => {
  const result = statistics(image(3, 1, (x) => [40, 40 + x * 10, 60, 255]));
  assert.equal(result.channel_correlations.red_green, null);
  assert.ok(Math.abs(result.mean_neighbor_difference - 7.152) < 1e-9);
  assert.equal(correlation([0, 0], [0, 1], 2, 1), null);
  assert.equal(correlation([1, 2], [2, 1], 2, 1), -1);
});

test("the FFT reports high-band peaks for a periodic image and none for a flat field", async () => {
  const flat = await generate2DFftSpectrum(image(2, 2, () => 100));
  assert.equal(flat.metrics.peak_count, 0);
  const wave = await generate2DFftSpectrum(image(256, 256, (x) => 128 + 100 * Math.cos(x * 2 * Math.PI * 47 / 256)));
  assert.ok(wave.metrics.peak_count > 0);
  assert.equal(wave.metrics.sample_width, 256);
  const grid = await generate2DFftSpectrum(image(128, 128, (x, y) =>
    128 + 70 * Math.cos(x * Math.PI / 4) + 12 * Math.cos(y * Math.PI / 16)));
  assert.ok(grid.metrics.jpeg_grid_strength_horizontal > 10);
  assert.ok(grid.metrics.jpeg_grid_strength_horizontal > grid.metrics.jpeg_grid_strength_vertical);
});

function analysisWorkerMessages(globals) {
  const messages = [];
  let handleMessage;
  loadWorker("local-analysis", [], {
    self: {
      addEventListener(_event, handler) { handleMessage = handler; },
      postMessage(message) { messages.push(structuredClone(message)); },
    },
    ...globals,
  });
  return async data => {
    await handleMessage({ data: { id: "analysis", ...data } });
    return messages.at(-1);
  };
}

function runStatistics(file, format, { key = "statistical", failFft = false, failNative = false } = {}) {
  const { data } = image(32, 32, () => 100);
  class DecodeCanvas extends TestCanvas {
    constructor(width, height) {
      super();
      if (failFft && width === 512 && height === 512) throw new Error("FFT canvas unavailable");
    }
    getContext() {
      return {
        ...super.getContext(),
        getImageData: () => ({ data }),
      };
    }
  }
  const send = analysisWorkerMessages({
    OffscreenCanvas: DecodeCanvas, Error,
    async createImageBitmap(_file, options) {
      if (failNative && options) throw new Error("Native JPEG decode unavailable");
      return { width: 32, height: 32, close() {} };
    },
    jpegWithoutExif, readHiddenPng, jpegOutputs, statisticalOutputs,
  });
  return send({ key, file, metadata: { format } });
}

test("statistics keeps FFT evidence when the stored PNG parser fails", async () => {
  const pngHeader = new Uint8Array(26);
  pngHeader.set([137, 80, 78, 71, 13, 10, 26, 10]);
  pngHeader.set([8, 2], 24);
  const result = await runStatistics(new Blob([pngHeader]), "PNG");
  assert.equal(result.type, "result");
  assert.equal(result.evidence_files[0].blob.type, "image/png");
  assert.equal(result.metrics.fft.peak_count, 0);
  assert.deepEqual(result.metrics.lsb, { available: false, reason: "Invalid PNG header." });
});

test("JPEG compression checks read coefficients even when frequency analysis and native JPEG decoding fail", async () => {
  const jpeg = new Blob([readFileSync(new URL("./fixtures/forensic-target.jpg", import.meta.url))]);
  const frequency = await runStatistics(jpeg, "JPEG", { failFft: true });
  assert.equal(frequency.metrics.fft.reason, "FFT canvas unavailable");
  assert.equal(frequency.metrics.dct, undefined);
  const result = await runStatistics(jpeg, "JPEG", { key: "jpeg-compression", failNative: true });
  assert.equal(result.type, "result");
  assert.equal(result.metrics.dct.blocks_analyzed, 150 * 113);
  assert.equal(result.metrics.fft, undefined);
  assert.equal(result.metrics.bag.reason, "Native JPEG decode unavailable");
  assert.equal(result.metrics.ghost.reason, result.metrics.bag.reason);
});

test("frequency views locate the scale and direction of a known grating", async () => {
  const grating = image(1024, 512, x => 128 + 90 * Math.cos(2 * Math.PI * x / 8));
  const { views } = await generate2DFftSpectrum(grating, true);
  assert.equal(views.radial.metrics.peak_frequency_cycles_per_pixel, 0.125);
  assert.ok(views.directional.metrics.peak_direction_degrees < 5 ||
    views.directional.metrics.peak_direction_degrees > 175);
  assert.equal(views.local.metrics.tiles_shown, 2);
  assert.ok(Object.values(views).every(view => view.blob.type === "image/png"));
});

test("PCA explains common grayscale variation in the first color component", async () => {
  const { metrics } = await generatePcaNoise(image(8, 8, (x, y) => x * 7 + y * 9));
  assert.deepEqual(Array.from(metrics.variance_pct), [100, 0, 0]);
  assert.ok(metrics.eigenvalues[0] > 0);
});

test("PCA preview changes component and can invert its projection", async () => {
  const input = image(8, 8, (x, y) => [x * 25, y * 20, (x + y) * 8, 255]);
  await generatePcaNoise(input, { component: 1, mode: "projection", enhancement: "none" });
  const first = Array.from(TestCanvas.lastPixels);
  await generatePcaNoise(input, { component: 1, mode: "projection", enhancement: "none", invert: true });
  assert.ok(first.every((value, i) => i % 4 === 3 || Math.abs(value + TestCanvas.lastPixels[i] - 255) <= 1));
  await generatePcaNoise(input, { component: 2, mode: "projection", enhancement: "none" });
  assert.notDeepEqual(Array.from(TestCanvas.lastPixels), first);
  const normal = await generatePcaNoise(input);
  const linear = await generatePcaNoise(input, { linearize: true });
  assert.notDeepEqual(Array.from(linear.metrics.mean_rgb), Array.from(normal.metrics.mean_rgb));
});

test("PCA previews keep files with identical file metadata distinct", async () => {
  class PreviewCanvas extends TestCanvas {
    getContext() {
      return {
        ...super.getContext(),
        drawImage: bitmap => { this.data = bitmap.data; },
        getImageData: () => ({ data: this.data }),
        putImageData: pixels => { this.data = pixels.data; },
      };
    }
    async convertToBlob() { return new Blob([this.data]); }
  }
  let decodes = 0;
  const send = analysisWorkerMessages({
    OffscreenCanvas: PreviewCanvas,
    async createImageBitmap(file) {
      decodes++;
      const [level] = new Uint8Array(await file.arrayBuffer());
      return { width: 1, height: 1, data: new Uint8ClampedArray([level, level, level, 255]), close() {} };
    },
  });
  async function preview(file, imageId) {
    const result = await send({ key: "pca-preview", file, imageId, options: { mode: "component" } });
    assert.equal(result.type, "result");
    return new Uint8Array(await result.evidence.arrayBuffer())[0];
  }
  const first = new File([new Uint8Array([40])], "same.png", { lastModified: 1 });
  const second = new File([new Uint8Array([90])], "same.png", { lastModified: 1 });
  assert.equal(await preview(first, "first"), 40);
  assert.equal(await preview(second, "second"), 90);
  assert.equal(await preview(second, "second"), 90);
  assert.equal(decodes, 2);
});

test("thumbnail correlation measures low-contrast samples and leaves constant samples undefined", () => {
  const pixels = (...values) => Uint8ClampedArray.from(values.flatMap(value => [value, value, value, 255]));
  const weak = compareThumbnailLuminance(pixels(50, 51, 50, 51), pixels(70, 72, 70, 72));
  assert.ok(Math.abs(weak.correlation - 1) < 1e-9);
  assert.equal(weak.above_threshold_pct, 100);
  assert.equal(weak.difference_threshold, 16);
  assert.equal(compareThumbnailLuminance(pixels(30, 30, 30, 30), pixels(70, 72, 70, 72)).correlation, null);
});

test("JPEG grid phases identify both axes and avoid fabricating results for a flat field", async () => {
  const makeBlocks = (x, y) => Math.floor(x / 8) % 2 * 100 + Math.floor((y - 3) / 8) % 2 * 40 + 60;
  const { metrics } = await generateBlockArtifactGrid(image(96, 80, makeBlocks));
  assert.equal(metrics.offset_x, 0);
  assert.equal(metrics.offset_y, 3);
  assert.equal(metrics.mismatched_blocks_pct, 0);
  const flat = await generateBlockArtifactGrid(image(64, 64, () => 95));
  assert.equal(flat.metrics.phase_measured, false);
  assert.equal(flat.metrics.mismatched_blocks_pct, null);
  assert.ok(flat.blob);
});

test("blue-channel LSB statistics use both counts, including sparse populated pairs", async () => {
  const input = image(20, 1, (x) => [0, 0, x < 15 ? 100 : 101, 255]);
  const { metrics } = await generateLsbStego(input);
  assert.equal(metrics.chi_per_dof, 5);
  assert.equal(metrics.dof, 1);
  assert.equal(metrics.lsb_one_ratio, 0.25);
  assert.equal((await generateLsbStego(image(1, 1, () => 100))).metrics.chi_per_dof, 1);
  assert.equal((await generateLsbStego(image(20, 1, () => [0, 0, 100, 128]))).metrics.available, false);
});

test("copy-move matching locates a contiguous exact copy with an off-grid translation", async () => {
  let seed = 0x5bc48177;
  const next = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed >>> 24;
  };
  const input = image(192, 144, next);
  const clean = await generateSpatialCopyMove(input);
  assert.ok(clean.blob);
  assert.ok(clean.metrics.clusters.every(cluster => cluster.match_type !== "exact"));

  const dx = 73, dy = 53;
  const small = { ...input, data: input.data.slice() };
  for (let y = 16; y < 32; y++) {
    const source = (y * input.width + 12) * 4;
    small.data.copyWithin(source + (dy * input.width + dx) * 4, source, source + 16 * 4);
  }
  const one = await generateSpatialCopyMove(small);
  assert.ok(one.metrics.clusters.some(cluster => cluster.match_type === "exact"
    && cluster.candidate_matches === 1 && cluster.displacement_px[0] === dx && cluster.displacement_px[1] === dy));

  for (let y = 16; y < 72; y++) {
    const source = (y * input.width + 12) * 4;
    input.data.copyWithin(source + (dy * input.width + dx) * 4, source, source + 56 * 4);
  }
  const result = await generateSpatialCopyMove(input);
  assert.ok(result.blob);
  assert.deepEqual(Array.from(result.metrics.clusters[0].displacement_px), [dx, dy]);
  const limited = await generateSpatialCopyMove(input, { maxDisplayedPairs: 1 });
  assert.equal(limited.metrics.matched_pairs, 1);
  assert.equal(limited.metrics.display_truncated, true);
  assert.equal(limited.metrics.repeated_region_signal, result.metrics.repeated_region_signal);
});

test("copy-move finds a perturbed patch at a displacement off both sampling axes", async () => {
  let seed = 123456789;
  const input = image(144, 128, () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return 12 + (seed >>> 24) % 220;
  });
  const dx = 61, dy = 43;
  for (let y = 11; y < 53; y++) {
    for (let x = 13; x < 55; x++) {
      const source = (y * input.width + x) * 4;
      const target = source + (dy * input.width + dx) * 4;
      const changed = input.data[source] + 4 + ((x + 3 * y) % 7 - 3);
      input.data.set([changed, changed, changed, 255], target);
    }
  }
  const result = await generateSpatialCopyMove(input);
  assert.ok(result.blob);
  const detected = result.metrics.clusters.find(cluster =>
    cluster.match_type === "approximate"
    && cluster.displacement_px[0] === dx
    && cluster.displacement_px[1] === dy);
  assert.ok(detected, JSON.stringify(result.metrics.clusters));
  assert.ok(detected.candidate_matches >= 8);
  const strict = await generateSpatialCopyMove(input, { maxMatchError: 0 });
  assert.ok(strict.metrics.clusters.every(cluster => cluster.mean_luma_difference === 0));
});

test("the quantized preview draws blocks on a constant image", async () => {
  const input = image(16, 16, () => 42);
  const preview = await generateSpatialCopyMove(input, { showQuantized: true });
  assert.equal(preview.metrics.quantized_preview, true);
  assert.equal(preview.metrics.candidate_blocks, 1);
  assert.deepEqual([...TestCanvas.lastPixels.slice(0, 4)], [42, 42, 42, 255]);
});

test("pairwise RANSAC preserves correct projective correspondence and rejects outliers", async () => {
  const cv = await cvModule;
  const { homographyInliers } = loadWorker("local-keypoint", ["homographyInliers"]);
  const translated = [[0, 0], [70, 2], [12, 101], [81, 80], [28, 15], [26, 68], [70, 39], [45, 56]]
    .map(([x, y]) => ({ target: { x, y }, reference: { x: x + 15, y: y - 29 } }));
  const outliers = [{ target: { x: 100, y: 100 }, reference: { x: 0, y: 0 } }];
  const result = homographyInliers(cv, [...translated, ...outliers]);
  assert.deepEqual(Array.from(result), translated);
  assert.deepEqual(Array.from(homographyInliers(cv, translated.slice(0, 4))), translated.slice(0, 4));
  assert.equal(homographyInliers(cv, translated.slice(0, 3)), null);
});

test("copy-move keypoint footprint counts matched regions without counting the gap between them", () => {
  const { matchedFootprint, nearbyDisplacements } = loadWorker("local-keypoint", ["matchedFootprint", "nearbyDisplacements"]);
  const matches = Array.from({ length: 12 }, (_, i) => ({
    target: { x: i % 2 ? 10 : 20, y: i % 3 ? 10 : 20 },
    reference: { x: i % 2 ? 40 : 50, y: i % 3 ? 70 : 80 },
    dx: 30, dy: 60,
  }));
  assert.equal(matchedFootprint(matches, 100, 100), 0.02);
  assert.equal(nearbyDisplacements([...matches, { dx: 250, dy: 250 }])[0].pairs.length, matches.length);
});

test("DCT analysis reads stored coefficients from a baseline JPEG", async () => {
  const fixture = new URL("./fixtures/forensic-target.jpg", import.meta.url);
  const result = await generateDctAnalysis(readFileSync(fixture));
  assert.equal(result.metrics.blocks_analyzed, 150 * 113);
  assert.equal(result.metrics.coefficient_source, "stored_quantized_ac");
});

test("coefficient reader preserves signed AC values and handles restart markers", () => {
  const segment = (marker, payload) => [255, marker, 0, payload.length + 2, ...payload];
  const jpeg = Uint8Array.from([
    255, 216,
    ...segment(219, [0, ...Array(64).fill(3)]),
    ...segment(192, [8, 0, 8, 0, 16, 1, 1, 0x11, 0]),
    ...segment(196, [0, 1, ...Array(15).fill(0), 0, 16, 1, 1, ...Array(14).fill(0), 1, 0]),
    ...segment(221, [0, 1]),
    ...segment(218, [1, 1, 0, 0, 63, 0]),
    // DC category zero (0), AC size one (0), sign bit, EOB (10), padding.
    0x37, 255, 208, 0x17, 255, 217,
  ]);
  const values = [];
  readBaselineCoefficients(jpeg, (block, quant, x, y) => values.push([block[1], quant[1], x, y]));
  assert.deepEqual(values, [[1, 3, 0, 0], [-1, 3, 1, 0]]);
  const progressive = jpeg.slice();
  progressive[progressive.indexOf(192)] = 194;
  assert.throws(() => readBaselineCoefficients(progressive, () => {}), /baseline Huffman/);
  assert.throws(() => readBaselineCoefficients(jpeg.subarray(0, -2), () => {}), /Malformed/);
});

test("BAG supports 4 px phase mapping and JPEG Ghost supports per-block quality map output", async () => {
  const fourGrid = image(32, 32, (x, y) => (x % 4 === 0 || y % 4 === 0 ? 220 : 20));
  const bagPhase = await generateBlockArtifactGrid(fourGrid, { gridSize: 4, gridView: "phase" });
  assert.equal(bagPhase.metrics.grid_spacing, 4);
  assert.equal(bagPhase.metrics.view, "Local phase map");

  const target = image(32, 32, () => 128);
  const ghostMap = await generateJpegGhost(target, 90, () => {}, {
    view: "quality",
    palette: "viridis",
    min: 50,
    max: 90,
    step: 20,
  });
  assert.equal(ghostMap.metrics.view, "Per-block quality map");
  assert.equal(ghostMap.metrics.palette, "viridis");
  assert.equal(ghostMap.metrics.measured_blocks, 4);
  assert.equal(ghostMap.metrics.blocks_with_minima, 3);
  assert.deepEqual({ ...ghostMap.metrics.minimum_quality_histogram }, { 50: 2, 70: 1 });
});

test("PCA anomaly mode flags 32x32 regions exceeding the 2x RMS projection threshold", async () => {
  const anomalyImage = image(96, 96, (x, y) => (
    x >= 32 && x < 64 && y < 32
      ? [(x + y) % 2 ? 255 : 0, (x + y) % 2 ? 255 : 0, (x + y) % 2 ? 255 : 0, 255]
      : [40, 40, 40, 255]
  ));
  const result = await generatePcaNoise(anomalyImage, { mode: "anomaly", component: 1, palette: "viridis" });
  assert.equal(result.metrics.anomaly.threshold, 2);
  assert.equal(result.metrics.anomaly.measured, 9);
  assert.equal(result.metrics.anomaly.flagged, 1);
  assert.equal(result.metrics.anomaly.regions[0].x, 32);
  assert.equal(result.metrics.anomaly.regions[0].y, 0);
  assert.ok(result.metrics.anomaly.regions[0].ratio >= 2);
});
