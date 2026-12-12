import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";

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
      return { type, delta: x === 3 && y === 5 && quality === 0.15 ? 1 : 10 };
    }
  }
  const source = readFileSync(new URL("../src/static/js/local-analysis.worker.js", import.meta.url), "utf8").replace(/^import .*\n/gm, "");
  const generateJpegGhost = runInNewContext(`${source}\ngenerateJpegGhost`, {
    OffscreenCanvas: Canvas,
    createImageBitmap: async (blob) => ({ delta: blob.delta, close() {} }),
    self: { addEventListener() {} },
  });
  const width = 64, height = 64;
  let progress = 0;
  const { metrics } = await generateJpegGhost({
    canvas: new Canvas(width, height), width, height,
    data: new Uint8ClampedArray(width * height * 4).fill(100),
  }, 25, () => progress++);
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
});
