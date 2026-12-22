import test from "node:test";
import assert from "node:assert/strict";
import {
  comparePixels,
  directMatrix,
  filterMetadataComparisonRows,
  invertHomography,
  isDirectPairwiseMode,
  metadataComparisonRows,
  pairwiseTabs,
  perceptualHashRows,
  registration,
} from "../src/static/js/pairwise.js";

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
  assert.equal(metrics.psnr_db, Infinity);
  assert.equal(metrics.changed_pixels, 0);
});

test("direct difference supports threshold, gain, PSNR and visualization modes without skewing raw error", () => {
  const rgb = frame([100, 102, 120]);
  const ref = frame([100, 100, 100]);
  const m = comparePixels(rgb, ref, translate(0), true, { gain: 2, threshold: 5, visualization: "rgb" });
  assert.equal(m.changed_pixels, 1);
  assert.ok(Math.abs(m.changed_pixels_percent - 100 / 3) < 1e-9);
  assert.equal(m.ignore_threshold, 5);
  assert.equal(m.maximum_channel_error, 20);
  assert.ok(Math.abs(m.mean_absolute_rgb_error - 22 / 3) < 1e-9);
  assert.ok(Math.abs(m.psnr_db - 20 * Math.log10(255 / m.rgb_rmse)) < 1e-9);
  // Thresholded pixels zeroed; changed pixel scaled by gain=2 (20 * 2 = 40).
  assert.deepEqual([...rgb.data], [0, 0, 0, 255, 0, 0, 0, 255, 40, 40, 40, 255]);

  const mask = frame([100, 120]);
  comparePixels(mask, frame([100, 100]), translate(0), true, { threshold: 5, visualization: "mask" });
  assert.deepEqual([...mask.data], [25, 25, 25, 255, 255, 64, 160, 255]);

  const signed = frame([120, 80, 100]);
  comparePixels(signed, frame([100, 100, 100]), translate(0), true, { gain: 2, threshold: 0, visualization: "signed" });
  assert.ok(signed.data[0] > signed.data[2], "brighter target should be red-dominant");
  assert.ok(signed.data[6] > signed.data[4], "brighter reference should be cyan-dominant");

  const heat = frame([100, 140]);
  comparePixels(heat, frame([100, 100]), translate(0), true, { gain: 4, threshold: 5, visualization: "heatmap" });
  assert.deepEqual([...heat.data.subarray(0, 4)], [0, 0, 0, 255]);
  assert.ok(heat.data[4] > 100 || heat.data[5] > 50, "changed pixel should use heatmap palette");
});

test("directMatrix and invertHomography handle resizing, 1×1 grids, scaled and singular matrices", () => {
  assert.equal(isDirectPairwiseMode("direct-grid"), true);
  assert.equal(isDirectPairwiseMode("direct-resize"), true);
  assert.equal(isDirectPairwiseMode("aligned"), false);
  assert.deepEqual(directMatrix(10, 20, 5, 10, "direct-grid").matrix, [1, 0, 0, 0, 1, 0, 0, 0, 1]);
  assert.deepEqual(directMatrix(5, 3, 9, 7, "direct-resize").matrix, [2, 0, 0, 0, 3, 0, 0, 0, 1]);
  assert.deepEqual(directMatrix(1, 1, 5, 9, "direct-resize").matrix, [0, 0, 2, 0, 0, 4, 0, 0, 1]);

  const inv = invertHomography([1, 0, 4, 0, 1, -2, 0, 0, 1]);
  assert.deepEqual(inv, [1, 0, -4, 0, 1, 2, 0, 0, 1]);
  const scaledInv = invertHomography([1e-5, 0, 4e-5, 0, 1e-5, -2e-5, 0, 0, 1e-5]);
  assert.ok(scaledInv, "scaled non-singular homography must invert");
  assert.ok(Math.abs(scaledInv[2] - (-4)) < 1e-9);
  assert.equal(invertHomography([1, 2, 3, 2, 4, 6, 0, 0, 0]), null);
});

test("perceptualHashRows and metadataComparisonRows classify matches, filter rows, and preserve perceptual_hashes", () => {
  const target = {
    inspection: {
      metadata: {
        perceptual_hashes: { ahash: "0000000000000000", dhash: "000000000000000f", phash: null },
        raw_tags: { "ifd0.Make": "Canon", "ifd0.Model": "R5", "exif.ISO": "100" },
      },
    },
  };
  const reference = {
    inspection: {
      metadata: {
        perceptual_hashes: { ahash: "0000000000000000", dhash: "0000000000000000", phash: "0000000000000000" },
        raw_tags: { "ifd0.Make": "Canon", "ifd0.Model": "R6", "xmp.Creator": "Alice" },
      },
    },
  };
  const hashes = perceptualHashRows(target, reference);
  assert.equal(hashes[0].distance, 0);
  assert.equal(hashes[0].similarity, 100);
  assert.equal(hashes[1].distance, 4);
  assert.equal(hashes[2].distance, null);

  const { rows, counts } = metadataComparisonRows(target, reference);
  assert.deepEqual(counts, { total: 4, changed: 1, targetOnly: 1, referenceOnly: 1, same: 1 });
  assert.equal(rows.find(r => r.path === "ifd0.Make").status, "same");
  assert.equal(rows.find(r => r.path === "ifd0.Model").status, "changed");
  assert.equal(rows.find(r => r.path === "exif.ISO").status, "target-only");
  assert.equal(rows.find(r => r.path === "xmp.Creator").status, "reference-only");
  assert.equal(filterMetadataComparisonRows(rows, true, "").length, 3);
  assert.equal(filterMetadataComparisonRows(rows, true, "canon").length, 0);
  assert.equal(filterMetadataComparisonRows(rows, false, "alice").length, 1);
  assert.equal(filterMetadataComparisonRows(rows, false, "", "XMP").length, 1);
  assert.equal(filterMetadataComparisonRows(rows, false, "", "EXIF").length, 3);
});

test("pairwiseTabs follows the comparison workflow order with merged Details", () => {
  assert.deepEqual(pairwiseTabs.map(tab => tab.id), [
    "side-by-side", "difference", "aligned", "matches", "details",
  ]);
});
