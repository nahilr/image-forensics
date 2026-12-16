import test from "node:test";
import assert from "node:assert/strict";
import { comparePixels, registration } from "../src/static/js/pairwise.js";

const frame = values => ({
  width: values.length, height: 1,
  data: new Uint8ClampedArray(values.flatMap(v => [v, v, v, v === null ? 0 : 255])),
});
const translate = x => [1, 0, x, 0, 1, 0, 0, 0, 1];

test("registration maps target centers to reference and excludes missing or transparent samples", () => {
  const target = frame([30, 50, 20, 80]);
  const metrics = comparePixels(target, frame([0, 30, 40, null]), translate(1), false);
  assert.deepEqual(target.data, frame([30, 40, null, null]).data);
  assert.equal(metrics.target_overlap_percent, 50);
  assert.equal(metrics.mean_absolute_rgb_error, 5);
  assert.equal(metrics.rgb_rmse, Math.sqrt(50));
});

test("differences use interpolated pixels and measure before gain or clipping", () => {
  const target = frame([20, 255, null]);
  const metrics = comparePixels(target, frame([0, 50, 50, 50]), translate(0.5), true);
  assert.deepEqual(target.data, frame([20, 255, null]).data);
  assert.equal(metrics.overlap_pixels, 2);
  assert.equal(metrics.maximum_channel_error, 205);
  assert.equal(metrics.mean_absolute_rgb_error, 105);
  assert.throws(() => comparePixels(frame([2]), frame([3]), translate(1), true), /No opaque/);
});

test("registration avoids weak fits and projections crossing infinity", () => {
  const fit = { homography: translate(2), geometric_inliers: 120, geometric_inlier_ratio: 0.5,
    target_inlier_bbox_fraction: 0.5, reference_inlier_bbox_fraction: 0.7,
    analyzed_width: 100, analyzed_height: 80, reference_width: 90, reference_height: 80 };
  assert.deepEqual(registration(fit).matrix, translate(2));
  assert.equal(registration({ ...fit, geometric_inliers: 5 }), null);
  assert.equal(registration({ ...fit, homography: [1,0,0,0,1,0,-0.02,0,1] }), null);
  assert.deepEqual(registration({ ...fit, reference_width: 100, geometric_inliers: 5 }).matrix, translate(0));
});

test("floating point noise in an identity fit preserves the complete border", () => {
  const fit = [1 + 1e-12, 0, -1e-12, 0, 1, -1e-13, 0, 0, 1];
  const target = frame([10, 20, 30]);
  const metrics = comparePixels(target, frame([10, 20, 30]), fit, true);
  assert.equal(metrics.target_overlap_percent, 100);
  assert.equal(metrics.maximum_channel_error, 0);
});
