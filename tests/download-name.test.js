import assert from "node:assert/strict";
import test from "node:test";
import { imageDownloadName } from "../src/static/js/download-name.js";

test("derived images use the target stem and preserve output settings", () => {
  assert.equal(imageDownloadName("Case 5.scan.JPG", "browser_block_grid_map_8px_overlay.png"),
    "Case 5.scan_block_grid_map_8px_overlay.png");
  assert.equal(imageDownloadName("photo.png", "pca_pc2_projection.png"), "photo_pca_pc2_projection.png");
});

test("only the internal output prefix is removed", () => {
  assert.equal(imageDownloadName("browser_scan", "browser_2d_fft_spectrum.png"),
    "browser_scan_2d_fft_spectrum.png");
  assert.equal(imageDownloadName("Αθήνα.tiff", "noise_browser_test.png"), "Αθήνα_noise_browser_test.png");
});
