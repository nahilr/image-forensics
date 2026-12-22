import assert from "node:assert/strict";
import test from "node:test";
import { applyPracticeEditsToRgba, PRACTICE_EDITS } from "../src/static/js/practice-pair.js";

test("applyPracticeEditsToRgba clones the exact patch, inserts the marker, and leaves other pixels untouched", () => {
  const width = 800;
  const height = 600;
  const original = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const p = (y * width + x) * 4;
      original[p] = x & 255;
      original[p + 1] = y & 255;
      original[p + 2] = (x + y) & 255;
      original[p + 3] = 255;
    }
  }
  const edited = new Uint8ClampedArray(original);
  applyPracticeEditsToRgba(edited, width, height);

  const { cloneSource: src, cloneDest: dst, spliceObject: obj } = PRACTICE_EDITS;
  // Verify top-left pixel of cloned destination matches source pixel exactly.
  const srcIdx = (src.y * width + src.x) * 4;
  const dstIdx = (dst.y * width + dst.x) * 4;
  assert.deepEqual([...edited.subarray(dstIdx, dstIdx + 4)], [...original.subarray(srcIdx, srcIdx + 4)]);

  // Verify center of inserted bright marker is strongly brightened.
  const objIdx = (obj.cy * width + obj.cx) * 4;
  assert.deepEqual([...edited.subarray(objIdx, objIdx + 4)], [235, 244, 255, 255]);

  // Verify far untouched corner is unchanged.
  assert.deepEqual([...edited.subarray(0, 4)], [...original.subarray(0, 4)]);
});
