import assert from "node:assert/strict";
import test from "node:test";
import { magnifierLayout } from "../src/static/js/inspection-view.js";

test("the loupe follows below and right of the pointer and flips each axis independently", () => {
  const start = magnifierLayout(800, 600, 200, 200);
  const moved = magnifierLayout(800, 600, 240, 220);
  const r = start.size / 2;
  assert.equal(Math.round(Math.hypot(start.left+r-200, start.top+r-200) - r), 20);
  assert.equal(moved.left - start.left, 40);
  assert.equal(moved.top - start.top, 20);
  assert.ok(start.left+r > 200 && start.top+r > 200);
  const edge = magnifierLayout(800, 600, 780, 220);
  assert.ok(edge.left + r < 780 && edge.top+r > 220);
  const bottom = magnifierLayout(800, 600, 240, 590);
  assert.ok(bottom.left+r > 240 && bottom.top + r < 590);
  const corner = magnifierLayout(800, 600, 790, 590);
  assert.ok(corner.left + r < 790 && corner.top + r < 590);
});

test("the loupe clears the sample ring and fits inside wide, tall and small viewports", () => {
  for (const [width, height] of [[800, 600], [320, 220], [320, 420], [220, 220]]) {
    for (const x of [0, width/2, width]) {
      for (const y of [0, height/2, height]) {
        const { left, top, size } = magnifierLayout(width, height, x, y);
        assert.ok(left >= 0 && top >= 0 && left + size <= width && top + size <= height);
        assert.ok(Math.hypot(x-left-size/2, y-top-size/2) >= size/2 + 19.99);
      }
    }
  }
});
