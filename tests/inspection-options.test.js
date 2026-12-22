import assert from "node:assert/strict";
import test from "node:test";
import { getSharedRegion, onSharedRegionChange, resetInspectionOptions, setSharedRegion } from "../src/static/js/inspection-options.js";

test("shared region notifies listeners, returns defensive copies, and clears on reset", () => {
  const seen = [];
  const off = onSharedRegionChange((region) => seen.push(region));
  try {
    assert.equal(getSharedRegion(), null);
    setSharedRegion({ x: 10, y: 20, width: 30, height: 40 });
    const copy = getSharedRegion();
    assert.deepEqual(copy, { x: 10, y: 20, width: 30, height: 40 });
    copy.x = 999;
    assert.equal(getSharedRegion().x, 10, "mutating returned copy must not alter shared state");

    resetInspectionOptions();
    assert.equal(getSharedRegion(), null);
    assert.deepEqual(seen, [{ x: 10, y: 20, width: 30, height: 40 }, null]);
  } finally {
    off();
  }
});
