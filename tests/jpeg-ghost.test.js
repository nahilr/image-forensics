import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { ghostLaneCount, strongestGhost } from "../src/static/js/jpeg-ghost.js";

const source = readFileSync(new URL("../src/static/js/local-analysis.worker.js", import.meta.url), "utf8").replace(/^import .*\n/gm, "");
const helper = readFileSync(new URL("../src/static/js/jpeg-ghost.js", import.meta.url), "utf8").replace(/^export /gm, "");

test("ghost concurrency respects image size, CPU and memory limits", () => {
  const desktop = { hardwareConcurrency: 8, deviceMemory: 8 };
  assert.equal(ghostLaneCount(64 * 64, desktop), 1);
  assert.equal(ghostLaneCount(1200 * 900, desktop), 4);
  assert.equal(ghostLaneCount(4000 * 3000, desktop), 1);
  assert.equal(ghostLaneCount(1200 * 900, { ...desktop, deviceMemory: 2 }), 1);
  assert.equal(ghostLaneCount(1200 * 900, { ...desktop, hardwareConcurrency: 2 }), 1);
  assert.equal(ghostLaneCount(1200 * 900), 1);
});

test("parallel reduction retains the first row-major offset on ties", () => {
  const early = { index: 3, region: [0, 1] };
  const late = { index: 8, region: [2, 3] };
  const smaller = { index: 0, region: [4] };
  assert.equal([late, null, early, smaller].reduce(strongestGhost, null), early);
  assert.equal([smaller, early, late].reduce(strongestGhost, null), early);
});

test("failed nested workers are terminated and the whole sweep retries serially", async () => {
  const terminated = [];
  class Worker {
    postMessage({ lane }) {
      this.lane = lane;
      this.onmessage({ data: lane ? { error: "unavailable" } : { largest: { index: 1 } } });
    }
    terminate() { terminated.push(this.lane); }
  }
  const scan = runInNewContext(`${source}\nrunGhostScan`, {
    self: { addEventListener() {} }, Worker, GhostWorker: Worker, strongestGhost,
    scanGhostLane: ({ lane, count }) => [lane, count],
  });
  assert.deepEqual(await scan({}, {}, 2, () => {}), [0, 1]);
  assert.deepEqual(terminated, [0, 1]);
});

test("JPEG ghost scans all 64 offsets and maps a shifted candidate to source coordinates", async () => {
  const encodes = [];
  const boxes = [];
  class Canvas {
    constructor(width, height) {
      Object.assign(this, { width, height });
    }
    getContext() {
      return {
        drawImage: (image, x, y) => {
          if (image instanceof Canvas) this.offset = [-x, -y];
          else this.delta = image.delta;
        },
        getImageData: (_x, _y, width, height) => ({
          data: new Uint8ClampedArray(width * height * 4).fill(100 + this.delta),
        }),
        fillRect: (...box) => boxes.push(box),
      };
    }
    async convertToBlob({ type, quality }) {
      if (type === "image/png") return { type };
      const [x, y] = this.offset;
      encodes.push([x, y, this.width, this.height, quality]);
      if (this.width === 16 && this.height === 16) return { type, delta: quality === 0.15 ? 19 : 20 };
      return { type, delta: x === 3 && y === 5 && quality === 0.15 ? 1 : 10 };
    }
  }
  const { generateJpegGhost, scanGhostLane } = runInNewContext(`${helper}\n${source}\n({ generateJpegGhost, scanGhostLane })`, {
    OffscreenCanvas: Canvas,
    createImageBitmap: async (blob) => ({ delta: blob.delta, close() {} }),
    self: { addEventListener() {} },
  });
  const width = 64, height = 64;
  let progress = 0;
  const image = {
    canvas: new Canvas(width, height), width, height,
    data: new Uint8ClampedArray(width * height * 4).fill(100),
  };
  const { metrics } = await generateJpegGhost(image, 25, () => progress++);
  assert.equal(metrics.tested_grid_offsets.length, 64);
  assert.equal(new Set(encodes.map(([x, y]) => `${x},${y}`)).size, 64);
  assert.ok(encodes.every(([x, y, w, h]) => w === width - x && h === height - y));
  assert.equal(encodes.length, 64 * 4);
  assert.equal(progress, encodes.length);
  assert.deepEqual([...metrics.candidate_grid_offset], [3, 5]);
  assert.equal(metrics.foreign_quality, 15);
  assert.equal(metrics.largest_cluster, 9);
  assert.deepEqual(boxes[0], [3, 5, 16, 16]);
  assert.ok(boxes.some(([x, y]) => x === 35 && y === 37));

  // Three lanes deliberately do not divide the 64 offsets evenly.
  const serialEncodes = encodes.splice(0);
  const lanes = await Promise.all([0, 1, 2].map(lane => scanGhostLane({
    ...image, lane, count: 3, levels: metrics.browser_quality_levels, size: 16, sourceQuality: 25,
  }, () => {})));
  assert.deepEqual(encodes.sort(), serialEncodes.sort());
  const winner = lanes.reduce(strongestGhost, null);
  assert.deepEqual([winner.x, winner.y], [...metrics.candidate_grid_offset]);
  assert.equal(winner.quality, metrics.foreign_quality);
  assert.equal(winner.region.length, metrics.largest_cluster);

  const single = { canvas: new Canvas(16, 16), width: 16, height: 16, data: image.data.slice(0, 16 * 16 * 4) };
  const weak = await generateJpegGhost(single, null);
  assert.equal(weak.metrics.tested_grid_offsets.length, 1);
  assert.equal(weak.metrics.largest_cluster, 1);
  assert.equal(weak.metrics.foreign_quality, 15);
  assert.ok(weak.metrics.mean_dip_depth > 0 && weak.metrics.mean_dip_depth < 0.18);
  assert.ok(weak.blob);

});

test("direct JPEG readback reuses storage, maps BGR, and falls back permanently on unsupported frames", async () => {
  let closed = 0;
  class Frame {
    constructor(bitmap) {
      this.format = bitmap.format;
      this.visibleRect = { x:0, y:0, width:2, height:1 };
      this.colorSpace = { fullRange:true, matrix:"rgb", primaries:"bt709", transfer:"iec61966-2-1" };
    }
    async copyTo(buffer) {
      buffer.set([11, 20, 31, 255, 40, 50, 60, 255]);
      return [{offset:0, stride:8}];
    }
    close() { closed++; }
  }
  class Canvas {
    getContext() {
      return {drawImage() {}, getImageData: () => ({data:new Uint8ClampedArray([31,20,11,255,60,50,40,255])})};
    }
  }
  const read = runInNewContext(helper + "\ncreateReadback(2,1)", { VideoFrame:Frame, OffscreenCanvas:Canvas });
  const sample = format => read({width:2,height:1,format},2,1);
  const a = await sample("BGRX");
  const b = await sample("BGRA");
  assert.equal(a.pixels, b.pixels);
  assert.equal(a.red, 2);
  const fallback = await sample("I420");
  assert.equal(fallback.red, 0);
  assert.equal(fallback.pixels[0], a.pixels[a.red]);
  assert.equal((await sample("BGRX")).red, 0);
  assert.equal(closed, 3);
});
