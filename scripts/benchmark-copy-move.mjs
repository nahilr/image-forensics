import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { findApproximateClonePairs } from "../src/static/js/spatial-clone-features.js";
import { cloneSettings } from "../src/static/js/clone-settings.js";

const width = 192, height = 144;
const source = { x: 12, y: 16 };
const target = { x: 85, y: 69 };
const settings = { ...cloneSettings(), showLines: false };

class MaskCanvas {
  constructor(width, height) {
    this.mask = new Uint8Array(width * height);
    this.context = {
      drawImage: (other) => {
        if (!other.mask) return;
        for (let i = 0; i < this.mask.length; i++) this.mask[i] |= other.mask[i];
      },
      clearRect: () => this.mask.fill(0),
      fillRect: (x, y, w, h) => {
        for (let row = y; row < y + h; row++) this.mask.fill(1, row * width + x, row * width + x + w);
      },
    };
  }

  getContext() { return this.context; }
  async convertToBlob() { return this.mask; }
}

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const workerSource = readFileSync(new URL("../src/static/js/local-analysis.worker.js", import.meta.url), "utf8");
const run = runInNewContext(workerSource.replace(/^import .*\n/gm, "") + "\ngenerateSpatialCopyMove", {
  self: { addEventListener() {} }, OffscreenCanvas: MaskCanvas, cloneSettings, findApproximateClonePairs,
});

function scene(seed, repeated = false) {
  const input = new Uint8ClampedArray(width * height * 4);
  const tile = new Uint8Array(47 * 43);
  function next() {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed >>> 24;
  }
  for (let index = 0; index < tile.length; index++) tile[index] = next();
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const value = repeated ? tile[(y % 43) * 47 + (x % 47)] : next();
      const offset = (y * width + x) * 4;
      input.set([value, value, value, 255], offset);
    }
  }
  return input;
}

function copyRegion(input, size, rotation) {
  const edited = input.slice();
  const mask = new Uint8Array(width * height);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const from = (source.y + y) * width + source.x + x;
      const to = rotation
        ? (target.y + x) * width + target.x + size - 1 - y
        : (target.y + y) * width + target.x + x;
      edited.set(input.subarray(from * 4, from * 4 + 4), to * 4);
      mask[from] = mask[to] = 1;
    }
  }
  assert.equal(mask.reduce((sum, pixel) => sum + pixel, 0), 2 * size ** 2);
  return { data: edited, mask };
}

function scoreMask(truth, prediction) {
  let expected = 0, actual = 0, overlap = 0;
  for (let i = 0; i < truth.length; i++) {
    expected += truth[i];
    actual += prediction?.[i] ?? 0;
    overlap += truth[i] && prediction?.[i] ? 1 : 0;
  }
  return {
    precision: actual ? overlap / actual : null,
    recall: overlap / expected,
    iou: overlap / (expected + actual - overlap),
  };
}

function* syntheticSamples() {
  for (const seed of [0x2a50ab8c, 0xc350f93b, 0xdc305457]) {
    const original = scene(seed);
    const cases = [
      { name: "unique texture", data: original },
      { name: "repeated texture", data: scene(seed, true) },
      { name: "translated 56px clone", ...copyRegion(original, 56, false) },
      { name: "translated 24px clone", ...copyRegion(original, 24, false) },
      { name: "rotated 56px clone", ...copyRegion(original, 56, true) },
    ];
    for (const sample of cases) yield { ...sample, width, height, identity: { seed } };
  }
}

function* externalSamples(manifest) {
  for (const { source, source_sha256, name, width, height, rgba, truth, operation } of manifest.samples) {
    const data = new Uint8ClampedArray(Buffer.from(rgba, "base64"));
    const mask = truth ? Buffer.from(truth, "base64") : null;
    assert.equal(data.length, width * height * 4);
    if (mask) {
      assert.equal(mask.length, width * height);
      assert.ok(mask.some(Boolean));
    }
    yield { name, width, height, data, mask, identity: { source, source_sha256, operation } };
  }
}

const external = process.argv[2] === "--manifest";
const manifest = external ? JSON.parse(readFileSync(process.argv[3], "utf8")) : null;
const results = [];
for (const sample of external ? externalSamples(manifest) : syntheticSamples()) {
  const { width, height } = sample;
  const result = {
    ...sample.identity, case: sample.name, pixel_sha256: sha256(sample.data),
    expected_flag: Boolean(sample.mask),
    ...(external ? { dimensions: [width, height] } : {}),
  };
  try {
    const output = await run({ width, height, sourceWidth: width, sourceHeight: height, canvas: {}, data: sample.data }, settings);
    result.candidate_clusters = output.metrics.candidate_clusters;
    result.displacement_px = output.metrics.clusters[0]?.displacement_px ?? null;
    if (sample.mask) {
      result.truth_sha256 = sha256(sample.mask);
      result.localization = scoreMask(sample.mask, output.blob);
    }
  } catch (error) {
    result.error = error.message;
  }
  results.push(result);
}
const summarize = (expected) => {
  const rows = results.filter((row) => row.expected_flag === expected);
  return {
    total: rows.length,
    with_candidates: rows.filter((row) => row.candidate_clusters > 0).length,
    failed: rows.filter((row) => row.error).length,
  };
};
console.log(JSON.stringify({
  worker_sha256: sha256(workerSource), settings,
  ...(external ? { preparation: manifest.preparation } : { dimensions: [width, height] }),
  negative_controls: summarize(false), edited_cases: summarize(true), results,
}, null, 2));
if (results.some((row) => row.error)) process.exitCode = 1;
