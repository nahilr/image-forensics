import assert from "node:assert/strict";
import test from "node:test";
import {
  renderAnalysisDetails,
  renderCopyMoveDetails,
  renderDctPeriodicityChart,
  renderElaDetails,
  renderGhostClusterSummary,
  renderGhostQualityHistogram,
  renderLsbGauge,
  renderPairwiseSummary,
  renderPcaDetails,
  renderReferenceCorrelations,
  renderSolarCompass,
  renderStatisticalDetails,
} from "../src/static/js/analysis-details.js";

function installFakeDom() {
  const prev = globalThis.document;
  class FakeEl {
    constructor(tag, ns = null) {
      this.tagName = tag.toUpperCase();
      this.namespaceURI = ns;
      this.className = "";
      this.textContent = "";
      this.attributes = new Map();
      this.children = [];
      this.style = {};
      this.classList = {
        add: (...names) => {
          const set = new Set(this.className.split(/\s+/).filter(Boolean));
          names.forEach(n => set.add(n));
          this.className = [...set].join(" ");
        },
        contains: (name) => this.className.split(/\s+/).includes(name),
      };
    }
    setAttribute(k, v) { this.attributes.set(k, String(v)); }
    getAttribute(k) { return this.attributes.get(k); }
    append(...nodes) { this.children.push(...nodes); }
    createTHead() { const t = new FakeEl("thead"); this.append(t); return t; }
    createTBody() { const t = new FakeEl("tbody"); this.append(t); return t; }
    insertRow() { const r = new FakeEl("tr"); this.append(r); return r; }
    insertCell() { const c = new FakeEl("td"); this.append(c); return c; }
    toText() { return [this.textContent, ...this.children.map(c => typeof c === "string" ? c : c.toText())].join(" "); }
    findAll(pred, out = []) {
      if (pred(this)) out.push(this);
      for (const c of this.children) if (c instanceof FakeEl) c.findAll(pred, out);
      return out;
    }
  }
  globalThis.document = {
    createElement: (tag) => new FakeEl(tag),
    createElementNS: (ns, tag) => new FakeEl(tag, ns),
  };
  return () => { globalThis.document = prev; };
}

test("JPEG DCT periodicity chart and Ghost histogram surface interactive bars and peak cues", () => {
  const restore = installFakeDom();
  try {
    const dct = renderDctPeriodicityChart({
      available: true,
      leading_period: 2,
      periodicity_ratio: 1.9,
      periodicity_scores: [
        { period: 2, ratio: 1.9, supporting_bands: 4 },
        { period: 3, ratio: 1.1, supporting_bands: 1 },
      ],
    });
    const peak = dct.findAll(n => n.classList.contains("is-peak"));
    assert.equal(peak.length, 1);
    assert.match(peak[0].title, /Period 2: 1\.900×/);

    const hist = renderGhostQualityHistogram({
      available: true,
      dominant_quality: 90,
      measured_blocks: 100,
      blocks_with_minima: 45,
      minimum_quality_histogram: { 75: 12, 85: 25, 90: 8 },
    });
    assert.equal(hist.findAll(n => n.classList.contains("is-peak")).length, 1);
    assert.equal(hist.findAll(n => n.classList.contains("is-source")).length, 1);
    assert.match(hist.toText(), /Peak Q85/);

    const ghost = renderGhostClusterSummary({
      tested_grid_offsets: [[0, 0]],
      measured_blocks: 64,
      dominant_quality: 92,
      largest_cluster: 10,
      foreign_quality: 75,
      candidate_grid_offset: [3, 4],
      mean_dip_depth: 0.22,
    });
    assert.match(ghost.toText(), /10 blocks at Q75/);
    assert.match(ghost.toText(), /22\.0%/);
  } finally {
    restore();
  }
});

test("copy-move details separate spatial clusters from ORB affine fit", () => {
  const restore = installFakeDom();
  try {
    const blocks = renderCopyMoveDetails({
      analyzed_width: 800,
      analyzed_height: 600,
      candidate_blocks: 1200,
      approximate_blocks: 5000,
      clusters_count: 1,
      candidate_clusters: 3,
      matched_pairs: 18,
      clusters: [{ displacement_px: [30, 40], candidate_matches: 18, spatial_coherence: 0.85, mean_luma_difference: 1.4, match_type: "exact" }],
      regions: { analyzed_width: 800, analyzed_height: 600, keypoints: 900, candidate_pairs: 40, overlapping_pairs: 4, affine_fit_scope: "Separate neighborhoods", geometric_inliers: 28, geometric_inlier_ratio: 0.7, footprint_ratio: 0.08, displacement_px: [30, 40], overlay_drawn_matches: 40 },
    });
    assert.equal(blocks.length, 2);
    assert.match(blocks[0].toText(), /50\.0 px/);
    assert.match(blocks[0].toText(), /exact/);
    assert.match(blocks[1].toText(), /Separate neighborhoods/);
    assert.match(blocks[1].toText(), /70\.0%/);
  } finally {
    restore();
  }
});

test("frequency, PCA, ELA, and LSB visuals format real worker keys cleanly", () => {
  const restore = installFakeDom();
  try {
    const stats = renderStatisticalDetails({
      analyzed_width: 400,
      analyzed_height: 300,
      entropy_bits: { red: 7.1, green: 7.2, blue: 7.3, luminance: 7.25 },
      channel_means: { red: 120, green: 121, blue: 122 },
      channel_stddev: { red: 40, green: 41, blue: 42 },
      channel_correlations: { red_green: 0.95, red_blue: -0.25, green_blue: 0.5 },
      fft: { peak_count: 1234, jpeg_grid_strength_horizontal: 2.1, jpeg_grid_strength_vertical: 1.1 },
      pca: { variance_pct: [85, 10, 5], eigenvalues: [100, 12, 6], eigenvectors: [[1, 0, 0], [0, 1, 0], [0, 0, 1]] },
    });
    assert.equal(stats.length, 4);
    assert.match(stats[0].toText(), /7\.100/);
    assert.match(stats[1].toText(), /-0\.250/);
    assert.match(stats[2].toText(), /1,234 local peaks/);
    assert.ok(renderPcaDetails({ variance_pct: [85, 10, 5], eigenvalues: [100, 12, 6], eigenvectors: [[1, 0, 0], [0, 1, 0], [0, 0, 1]] }));

    const ela = renderElaDetails({ available: true, source_format: "PNG", jpeg_quality: 0.9, analyzed_width: 400, analyzed_height: 300, resampled: false, mean_difference: 2.1, p95_difference: 6.4, max_difference: 30, stddev_difference: 1.8 });
    assert.match(ela[0].toText(), /Non-JPEG source \(PNG\)/);

    const lsb = renderLsbGauge({ available: true, lsb_one_ratio: 0.5123 });
    assert.match(lsb.toText(), /0\.5123/);
    assert.equal(lsb.findAll(n => n.classList.contains("analysis-bias-marker"))[0].style.left, "51.23%");
  } finally {
    restore();
  }
});

test("shadow compass, PRNU signed bars, pairwise safeguards, and dispatcher behave safely", () => {
  const restore = installFakeDom();
  try {
    const compass = renderSolarCompass({ azimuth: "135.5", elevation: "42.0" });
    assert.match(compass.toText(), /135\.5°/);
    assert.match(compass.toText(), /above horizon/);
    assert.equal(compass.findAll(n => n.tagName === "SVG").length, 1);

    const prnu = renderReferenceCorrelations(
      { references_used: 1, global_correlation: 0.1234, tile_correlation_median: 0.05, reference_correlations: [{ correlation: -0.2 }, { skipped: "Decoded dimensions differ" }] },
      [{ filename: "ref-a.jpg" }, { filename: "ref-b.jpg" }],
    );
    assert.match(prnu[0].toText(), /ref-a\.jpg/);
    assert.match(prnu[0].toText(), /Decoded dimensions differ/);
    assert.equal(prnu[0].findAll(n => n.classList.contains("is-neg")).length, 1);

    const pairwise = renderPairwiseSummary({
      target_keypoints: 1000, reference_keypoints: 950, matched_descriptors: 100,
      geometry_status: "fitted", geometric_inliers: 24, geometric_inlier_ratio: 0.24,
      target_inlier_bbox_fraction: 0.12, reference_inlier_bbox_fraction: 0.14, overlay_drawn_matches: 100,
    });
    assert.match(pairwise[0].toText(), /✓ ≥ 12 inliers \(24\)/);
    assert.match(pairwise[0].toText(), /✓ ≥ 5% target spread/);

    assert.deepEqual(renderAnalysisDetails({ key: "jpeg-compression", status: "unavailable", metrics: {} }), []);
  } finally {
    restore();
  }
});
