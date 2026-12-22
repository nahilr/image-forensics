// Shared structured output panels for analysis tools (matches inspection-details.js).

function el(tag, text, className) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function factsGrid(entries, className = "analysis-facts") {
  const visible = entries.filter(([, value]) => value !== null && value !== undefined && value !== "");
  if (!visible.length) return null;
  const grid = el("dl", null, className);
  for (const [label, value] of visible) {
    const item = el("div", null, "analysis-fact");
    item.append(el("dt", label), el("dd", String(value)));
    grid.append(item);
  }
  return grid;
}

function panelBlock(title, subtitle) {
  const section = el("section", null, "analysis-visual-block");
  const head = el("div", null, "analysis-visual-head");
  head.append(el("h4", title));
  if (subtitle) head.append(el("span", subtitle, "analysis-visual-sub"));
  section.append(head);
  return section;
}

function meterRow(label, valueText, pct, tone = "neutral") {
  const row = el("div", null, "analysis-meter-row");
  row.append(el("span", label, "analysis-meter-label"));
  const track = el("span", null, "analysis-meter-track");
  track.setAttribute("aria-hidden", "true");
  const fill = el("span", null, `analysis-meter-fill is-${tone}`);
  fill.style.width = `${Math.max(0, Math.min(100, pct)).toFixed(1)}%`;
  track.append(fill);
  row.append(track, el("span", valueText, "analysis-meter-val"));
  return row;
}

function formatRatio(value) {
  return Number.isFinite(value) ? `${value.toPrecision(3)}×` : null;
}

export function clampUnit(value) {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

// ---------------------------------------------------------------------------
// 1. JPEG compression & ghost
// ---------------------------------------------------------------------------

export function renderDctPeriodicityChart(dct) {
  const scores = Array.isArray(dct?.periodicity_scores) ? dct.periodicity_scores : [];
  if (!dct?.available || !scores.length) return null;
  const block = panelBlock(
    "DCT coefficient periodicity",
    dct.leading_period != null ? `Peak period ${dct.leading_period} (${dct.periodicity_ratio}×)` : "No dominant period",
  );
  const maxRatio = Math.max(...scores.map(s => Number(s.ratio) || 0), 1.5);
  const chart = el("div", null, "analysis-bars");
  chart.setAttribute("role", "img");
  chart.setAttribute("aria-label", "DCT AC coefficient periodicity score by period");
  const caption = el("p", "Hover or focus a period to inspect its ratio and supporting AC bands. Scene detail and recompression can both produce peaks.", "analysis-caption");

  for (const item of scores) {
    const ratio = Number(item.ratio) || 0;
    const isPeak = dct.leading_period != null && item.period === dct.leading_period;
    const col = el("button", null, `analysis-bar-col${isPeak ? " is-peak" : ""}`);
    col.type = "button";
    const barWrap = el("span", null, "analysis-bar-wrap");
    const bar = el("span", null, "analysis-bar-fill");
    bar.style.height = `${ratio > 0 ? Math.max(6, Math.round((ratio / maxRatio) * 100)) : 2}%`;
    barWrap.append(bar);
    const label = el("span", String(item.period), "analysis-bar-label");
    const bands = item.supporting_bands ?? 0;
    const text = `Period ${item.period}: ${ratio.toFixed(3)}× ratio · ${bands} supporting AC band${bands === 1 ? "" : "s"}`;
    col.title = text;
    col.setAttribute("aria-label", text);
    col.onmouseenter = col.onfocus = () => { caption.textContent = text; };
    col.append(barWrap, label);
    chart.append(col);
  }
  block.append(chart, caption);
  return block;
}

export function renderGhostQualityHistogram(ghostQuality) {
  const hist = ghostQuality?.minimum_quality_histogram;
  if (!ghostQuality?.available || !hist || typeof hist !== "object") return null;
  const entries = Object.entries(hist)
    .map(([q, count]) => [Number(q), Number(count) || 0])
    .filter(([q, count]) => Number.isFinite(q) && count >= 0)
    .sort((a, b) => a[0] - b[0]);
  if (!entries.length) return null;
  const maxCount = Math.max(...entries.map(([, c]) => c), 1);
  const peakEntry = entries.reduce((best, cur) => (cur[1] > best[1] ? cur : best), entries[0]);
  const block = panelBlock(
    "Ghost quality-minimum histogram",
    `${ghostQuality.blocks_with_minima ?? 0} / ${ghostQuality.measured_blocks ?? 0} blocks · Peak Q${peakEntry[0]}`,
  );
  const chart = el("div", null, "analysis-bars");
  chart.setAttribute("role", "img");
  chart.setAttribute("aria-label", "Distribution of per-block JPEG ghost minimum qualities");
  const caption = el("p", "Each bar counts complete 16×16 blocks whose lowest-error recompression dip occurred at that quality.", "analysis-caption");

  for (const [quality, count] of entries) {
    const isPeak = quality === peakEntry[0];
    const isSource = ghostQuality.dominant_quality != null && quality === ghostQuality.dominant_quality;
    const col = el("button", null, `analysis-bar-col${isPeak ? " is-peak" : ""}${isSource ? " is-source" : ""}`);
    col.type = "button";
    const barWrap = el("span", null, "analysis-bar-wrap");
    const bar = el("span", null, "analysis-bar-fill");
    bar.style.height = `${count > 0 ? Math.max(6, Math.round((count / maxCount) * 100)) : 2}%`;
    barWrap.append(bar);
    const label = el("span", `Q${quality}`, "analysis-bar-label");
    const text = `Q${quality}: ${count.toLocaleString()} block${count === 1 ? "" : "s"}${isSource ? " (source estimate)" : ""}`;
    col.title = text;
    col.setAttribute("aria-label", text);
    col.onmouseenter = col.onfocus = () => { caption.textContent = text; };
    col.append(barWrap, label);
    chart.append(col);
  }
  block.append(chart, caption);
  return block;
}

export function renderGhostClusterSummary(ghost) {
  if (!ghost) return null;
  if (ghost.status === "not_run") {
    const block = panelBlock("JPEG ghost sweep", "Not run");
    block.append(el("p", ghost.reason || "Run JPEG compression from the dropdown or panel button to test all 64 grid offsets.", "analysis-caption"));
    return block;
  }
  if (!ghost.tested_grid_offsets) return null;
  const hasCluster = Number(ghost.largest_cluster) > 0;
  const block = panelBlock(
    "JPEG ghost sweep",
    hasCluster ? `${ghost.largest_cluster} block${ghost.largest_cluster === 1 ? "" : "s"} at Q${ghost.foreign_quality}` : "No local minimum cluster",
  );
  const facts = factsGrid([
    ["Source quality est.", ghost.dominant_quality != null ? `Q${ghost.dominant_quality}` : "Indeterminate"],
    ["Offsets tested", ghost.tested_grid_offsets.length],
    ["Measured 16×16 blocks", ghost.measured_blocks?.toLocaleString()],
    ["Largest cluster", hasCluster ? `${ghost.largest_cluster.toLocaleString()} block${ghost.largest_cluster === 1 ? "" : "s"}` : "None"],
    ["Cluster min quality", hasCluster && ghost.foreign_quality != null ? `Q${ghost.foreign_quality}` : null],
    ["Grid offset", ghost.candidate_grid_offset ? `(${ghost.candidate_grid_offset.join(", ")})` : null],
  ]);
  if (facts) block.append(facts);
  if (hasCluster && Number.isFinite(ghost.mean_dip_depth)) {
    const depthPct = ghost.mean_dip_depth * 100;
    block.append(meterRow("Mean dip depth", `${depthPct.toFixed(1)}%`, Math.min(100, depthPct * 2), depthPct >= 18 ? "warn" : "neutral"));
  }
  return block;
}

export function renderBagSummary(bag) {
  if (!bag?.available) return null;
  const block = panelBlock(
    "Block-artifact grid",
    `${bag.grid_spacing ?? 8} px phase spacing`,
  );
  const facts = factsGrid([
    ["Grid spacing", `${bag.grid_spacing ?? 8} px`],
    ["Phase strength", formatRatio(bag.strength)],
    ["Mismatched regions", Number.isFinite(bag.mismatched_blocks_pct) ? `${bag.mismatched_blocks_pct.toFixed(1)}%` : null],
    ["Overall phase", [bag.phase_x, bag.phase_y].every(v => v != null) ? `(${bag.phase_x}, ${bag.phase_y})` : null],
  ]);
  if (facts) block.append(facts);
  if (Number.isFinite(bag.mismatched_blocks_pct)) {
    block.append(meterRow("Region mismatch", `${bag.mismatched_blocks_pct.toFixed(1)}%`, bag.mismatched_blocks_pct, bag.mismatched_blocks_pct > 15 && (bag.strength ?? 0) >= 1.25 ? "warn" : "neutral"));
  }
  return block;
}

// ---------------------------------------------------------------------------
// 2. Copy-move (spatial clusters + ORB feature check)
// ---------------------------------------------------------------------------

export function renderCopyMoveDetails(metrics) {
  if (!metrics || metrics.quantized_preview) return [];
  const blocks = [];
  const hasSpatial = metrics.candidate_blocks != null || Array.isArray(metrics.clusters) || metrics.analyzed_width != null;
  if (hasSpatial) {
    const blockSize = metrics.clone_settings ? 2 ** (metrics.clone_settings.blockExponent ?? 4) : null;
    const spatial = panelBlock(
      "Spatial block matching",
      blockSize ? `${blockSize} × ${blockSize} px blocks` : null,
    );
    const facts = factsGrid([
      ["Analyzed size", metrics.analyzed_width && metrics.analyzed_height ? `${metrics.analyzed_width} × ${metrics.analyzed_height} px` : null],
      ["Exact blocks", metrics.candidate_blocks?.toLocaleString()],
      ["Approximate blocks", metrics.approximate_blocks?.toLocaleString()],
      ["Displacement groups", Number.isFinite(metrics.clusters_count) ? `${metrics.clusters_count.toLocaleString()} / ${(metrics.candidate_clusters ?? metrics.clusters_count).toLocaleString()}` : null],
      ["Matched pairs shown", metrics.matched_pairs?.toLocaleString()],
      ["Overlapping groups", metrics.overlapping_clusters ? String(metrics.overlapping_clusters) : null],
    ]);
    if (facts) spatial.append(facts);

    const clusters = Array.isArray(metrics.clusters) ? metrics.clusters : [];
    if (clusters.length) {
      const wrap = el("div", null, "table-scroll-box");
      const table = el("table", null, "data-table is-compact");
      const head = table.createTHead().insertRow();
      for (const col of ["Displacement (px)", "Distance", "Type", "Matches", "Coherence", "Mean diff"]) {
        head.append(el("th", col));
      }
      const body = table.createTBody();
      for (const c of clusters) {
        const [dx, dy] = c.displacement_px || [0, 0];
        const dist = Math.hypot(dx, dy);
        const tr = body.insertRow();
        tr.insertCell().textContent = `(${dx}, ${dy})`;
        tr.insertCell().textContent = `${dist.toFixed(1)} px`;
        const typeCell = tr.insertCell();
        const pill = el("span", c.match_type || "candidate", `analysis-pill is-${c.match_type === "exact" ? "strong" : c.match_type === "overlapping" ? "muted" : "neutral"}`);
        typeCell.append(pill);
        tr.insertCell().textContent = String(c.candidate_matches ?? "—");
        tr.insertCell().textContent = Number.isFinite(c.spatial_coherence) ? c.spatial_coherence.toFixed(2) : "—";
        tr.insertCell().textContent = Number.isFinite(c.mean_luma_difference) ? c.mean_luma_difference.toFixed(2) : "—";
      }
      wrap.append(table);
      spatial.append(wrap);
    }
    blocks.push(spatial);
  }

  const regions = metrics.regions;
  if (regions) {
    const orb = panelBlock("ORB feature check", regions.available === false ? "Unavailable" : (regions.affine_fit_scope || "No affine fit"));
    if (regions.available === false) {
      orb.append(el("p", regions.reason || "ORB feature check could not run.", "analysis-caption"));
    } else {
      const orbFacts = factsGrid([
        ["Analyzed size", regions.analyzed_width && regions.analyzed_height ? `${regions.analyzed_width} × ${regions.analyzed_height} px` : null],
        ["Keypoints", regions.keypoints?.toLocaleString()],
        ["Candidate pairs", regions.candidate_pairs?.toLocaleString()],
        ["Overlapping pairs", regions.overlapping_pairs?.toLocaleString()],
        ["Affine inliers", regions.geometric_inliers ?? "None"],
        ["Footprint", Number.isFinite(regions.footprint_ratio) ? `${(regions.footprint_ratio * 100).toFixed(1)}%` : null],
        ["Displacement", Array.isArray(regions.displacement_px) ? `(${regions.displacement_px.join(", ")}) px` : null],
        ["Drawn matches", regions.overlay_drawn_matches?.toLocaleString()],
      ]);
      if (orbFacts) orb.append(orbFacts);
      if (Number.isFinite(regions.geometric_inlier_ratio)) {
        orb.append(meterRow("Inlier ratio", `${(regions.geometric_inlier_ratio * 100).toFixed(1)}%`, regions.geometric_inlier_ratio * 100, regions.geometric_inlier_ratio >= 0.6 ? "warn" : "neutral"));
      }
    }
    blocks.push(orb);
  }
  return blocks;
}

// ---------------------------------------------------------------------------
// 3. Frequency analysis & PCA
// ---------------------------------------------------------------------------

function correlationCellColor(value) {
  if (!Number.isFinite(value)) return "transparent";
  const mag = Math.min(1, Math.abs(value));
  // Matches the app's signed residual palette: blue positive, orange negative.
  return value >= 0
    ? `rgba(65, 165, 255, ${(0.08 + mag * 0.34).toFixed(3)})`
    : `rgba(230, 135, 50, ${(0.08 + mag * 0.34).toFixed(3)})`;
}

export function renderStatisticalDetails(metrics) {
  if (!metrics) return [];
  const blocks = [];

  if (metrics.entropy_bits || metrics.channel_means || metrics.channel_stddev) {
    const block = panelBlock(
      "Channel statistics",
      metrics.analyzed_width && metrics.analyzed_height ? `${metrics.analyzed_width} × ${metrics.analyzed_height} px` : null,
    );
    const wrap = el("div", null, "table-scroll-box");
    const table = el("table", null, "data-table is-compact");
    const head = table.createTHead().insertRow();
    for (const col of ["Channel", "Mean", "Std dev", "Entropy (bits)"]) head.append(el("th", col));
    const body = table.createTBody();
    const channels = [
      ["Red", "red"],
      ["Green", "green"],
      ["Blue", "blue"],
      ["Luminance", "luminance"],
    ];
    for (const [label, key] of channels) {
      const tr = body.insertRow();
      tr.append(el("th", label));
      tr.insertCell().textContent = Number.isFinite(metrics.channel_means?.[key]) ? metrics.channel_means[key].toFixed(2) : "—";
      tr.insertCell().textContent = Number.isFinite(metrics.channel_stddev?.[key]) ? metrics.channel_stddev[key].toFixed(2) : "—";
      tr.insertCell().textContent = Number.isFinite(metrics.entropy_bits?.[key]) ? metrics.entropy_bits[key].toFixed(3) : "—";
    }
    wrap.append(table);
    block.append(wrap);
    const extraFacts = factsGrid([
      ["Mean neighbor diff", Number.isFinite(metrics.mean_neighbor_difference) ? metrics.mean_neighbor_difference.toFixed(3) : null],
      ["Luminance P95", Number.isFinite(metrics.luminance_p95) ? String(metrics.luminance_p95) : null],
      ["Transparent pixels", metrics.includes_transparent_pixels ? "Included (browser-decoded)" : null],
    ]);
    if (extraFacts) block.append(extraFacts);
    blocks.push(block);
  }

  const corr = metrics.channel_correlations;
  if (corr) {
    const block = panelBlock("RGB channel correlation", "Pearson (−1 to +1)");
    const matrix = el("table", null, "corr-matrix");
    const head = matrix.createTHead().insertRow();
    head.append(el("th", ""));
    for (const ch of ["R", "G", "B"]) head.append(el("th", ch));
    const values = [
      [1, corr.red_green, corr.red_blue],
      [corr.red_green, 1, corr.green_blue],
      [corr.red_blue, corr.green_blue, 1],
    ];
    const body = matrix.createTBody();
    ["R", "G", "B"].forEach((rowLabel, r) => {
      const tr = body.insertRow();
      tr.append(el("th", rowLabel));
      values[r].forEach((val, c) => {
        const td = tr.insertCell();
        td.textContent = val === null ? "n/a" : Number.isFinite(val) ? val.toFixed(3) : "—";
        if (r === c) td.classList.add("is-diag");
        else if (Number.isFinite(val)) td.style.backgroundColor = correlationCellColor(val);
      });
    });
    block.append(matrix);
    blocks.push(block);
  }

  if (metrics.fft && metrics.fft.available !== false) {
    const fft = metrics.fft;
    const block = panelBlock("2D FFT grid harmonics", Number.isFinite(fft.peak_count ?? fft.spike_count) ? `${(fft.peak_count ?? fft.spike_count).toLocaleString()} local peaks` : null);
    const h = fft.jpeg_grid_strength_horizontal;
    const v = fft.jpeg_grid_strength_vertical;
    const scaleMax = Math.max(2.5, Number(h) || 0, Number(v) || 0);
    if (Number.isFinite(h)) block.append(meterRow("Horizontal 8 px grid", formatRatio(h), (h / scaleMax) * 100, h >= 1.5 ? "warn" : "neutral"));
    if (Number.isFinite(v)) block.append(meterRow("Vertical 8 px grid", formatRatio(v), (v / scaleMax) * 100, v >= 1.5 ? "warn" : "neutral"));
    if (Number.isFinite(fft.strongest_peak_ratio)) {
      block.append(factsGrid([["Strongest peak ratio", formatRatio(fft.strongest_peak_ratio)]]));
    }
    blocks.push(block);
  }

  const pcaBlock = renderPcaDetails(metrics.pca);
  if (pcaBlock) blocks.push(pcaBlock);
  return blocks;
}

export function renderPcaDetails(pca) {
  if (!pca || !Array.isArray(pca.variance_pct) || !pca.variance_pct.length) return null;
  const block = panelBlock("PCA color decomposition", "Variance & eigenvectors");
  const tones = ["strong", "neutral", "muted"];
  pca.variance_pct.forEach((pct, index) => {
    const lambda = Array.isArray(pca.eigenvalues) && Number.isFinite(pca.eigenvalues[index])
      ? ` · λ ${pca.eigenvalues[index]}` : "";
    block.append(meterRow(`PC${index + 1}`, `${Number(pct).toFixed(2)}%${lambda}`, Number(pct) || 0, tones[index] || "muted"));
  });
  if (Array.isArray(pca.eigenvectors) && pca.eigenvectors.length === 3) {
    const wrap = el("div", null, "table-scroll-box");
    const table = el("table", null, "corr-matrix");
    const head = table.createTHead().insertRow();
    head.append(el("th", "Axis"));
    for (const ch of ["R", "G", "B"]) head.append(el("th", ch));
    const body = table.createTBody();
    pca.eigenvectors.forEach((vec, r) => {
      if (!Array.isArray(vec)) return;
      const tr = body.insertRow();
      tr.append(el("th", `PC${r + 1}`));
      vec.slice(0, 3).forEach((val) => {
        const td = tr.insertCell();
        td.textContent = Number.isFinite(val) ? val.toFixed(4) : "—";
        if (Number.isFinite(val)) td.style.backgroundColor = correlationCellColor(val);
      });
    });
    wrap.append(table);
    block.append(wrap);
  }
  return block;
}

// ---------------------------------------------------------------------------
// 4. Error level analysis (ELA)
// ---------------------------------------------------------------------------

export function renderElaDetails(metrics) {
  if (!metrics || metrics.available === false) return [];
  const block = panelBlock(
    "Recompression difference summary",
    Number.isFinite(metrics.jpeg_quality) ? `Q${Math.round(metrics.jpeg_quality * 100)}` : null,
  );
  const facts = factsGrid([
    ["Source format", metrics.source_format || null],
    ["Analyzed size", metrics.analyzed_width && metrics.analyzed_height ? `${metrics.analyzed_width} × ${metrics.analyzed_height} px` : null],
    ["Resampling", metrics.resampled ? "Downscaled" : "Decoded size"],
    ["Std deviation", Number.isFinite(metrics.stddev_difference) ? metrics.stddev_difference.toFixed(3) : null],
  ]);
  if (facts) block.append(facts);
  const maxVal = Number(metrics.max_difference) || 0;
  const scale = Math.max(10, maxVal);
  if (Number.isFinite(metrics.mean_difference)) {
    block.append(meterRow("Mean RGB diff", metrics.mean_difference.toFixed(3), (metrics.mean_difference / scale) * 100, "neutral"));
  }
  if (Number.isFinite(metrics.p95_difference)) {
    block.append(meterRow("95th percentile", metrics.p95_difference.toFixed(3), (metrics.p95_difference / scale) * 100, "strong"));
  }
  if (Number.isFinite(metrics.max_difference)) {
    block.append(meterRow("Maximum diff", metrics.max_difference.toFixed(3), (metrics.max_difference / scale) * 100, "muted"));
  }
  if (metrics.source_format && metrics.source_format !== "JPEG") {
    block.append(el("p", `Non-JPEG source (${metrics.source_format}) measured after browser conversion to JPEG.`, "analysis-caption"));
  }
  return [block];
}

// ---------------------------------------------------------------------------
// 5. Blue-channel LSB bias gauge
// ---------------------------------------------------------------------------

export function renderLsbGauge(lsb) {
  if (!lsb?.available) return null;
  const ratio = Number.isFinite(lsb.lsb_one_ratio) ? lsb.lsb_one_ratio : null;
  const block = el("div", null, "analysis-lsb-gauge");
  if (ratio !== null) {
    const label = el("div", null, "analysis-lsb-head");
    label.append(
      el("span", "One-bit ratio (balanced = 0.5000)"),
      el("code", ratio.toFixed(4)),
    );
    const track = el("div", null, "analysis-bias-track");
    track.setAttribute("role", "img");
    track.setAttribute("aria-label", `Blue-channel LSB one-bit ratio ${ratio.toFixed(4)} relative to 0.5`);
    const marker = el("span", null, "analysis-bias-marker");
    marker.style.left = `${Math.max(0, Math.min(100, ratio * 100)).toFixed(2)}%`;
    track.append(el("span", null, "analysis-bias-center"), marker);
    const scale = el("div", null, "analysis-bias-scale");
    scale.append(el("span", "0.0"), el("span", "0.5"), el("span", "1.0"));
    block.append(label, track, scale);
  }
  return block;
}

// ---------------------------------------------------------------------------
// 6. Shadow & solar compass
// ---------------------------------------------------------------------------

export function renderSolarCompass(sun) {
  const az = Number(sun?.azimuth);
  const elv = Number(sun?.elevation);
  if (!Number.isFinite(az) || !Number.isFinite(elv)) return null;
  const block = panelBlock("World-space solar position", `Azimuth ${az.toFixed(1)}° · Elevation ${elv.toFixed(1)}°`);
  const wrap = el("div", null, "solar-compass-wrap");
  const svgNS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(svgNS, "svg");
  svg.setAttribute("viewBox", "0 0 120 120");
  svg.setAttribute("class", "solar-compass");
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", `Solar azimuth ${az.toFixed(1)} degrees from north, elevation ${elv.toFixed(1)} degrees`);

  const add = (tag, attrs, text) => {
    const node = document.createElementNS(svgNS, tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
    if (text != null) node.textContent = text;
    svg.append(node);
  };
  add("circle", { cx: 60, cy: 60, r: 44, fill: "none", stroke: "currentColor", "stroke-opacity": "0.22", "stroke-width": "1.2" });
  add("circle", { cx: 60, cy: 60, r: 22, fill: "none", stroke: "currentColor", "stroke-opacity": "0.10", "stroke-dasharray": "2 3" });
  add("line", { x1: 60, y1: 16, x2: 60, y2: 104, stroke: "currentColor", "stroke-opacity": "0.10" });
  add("line", { x1: 16, y1: 60, x2: 104, y2: 60, stroke: "currentColor", "stroke-opacity": "0.10" });
  for (const [txt, x, y] of [["N", 60, 11], ["E", 112, 63], ["S", 60, 115], ["W", 8, 63]]) {
    add("text", { x, y, "text-anchor": "middle", fill: "currentColor", "fill-opacity": "0.6", "font-size": "9", "font-family": "var(--font-mono)" }, txt);
  }
  const rad = ((az - 90) * Math.PI) / 180;
  // Higher elevation moves the sun closer to the zenith (center); low sun sits near the horizon ring.
  const radius = Math.max(4, Math.min(42, 42 * (1 - Math.max(0, elv) / 90)));
  const sx = 60 + Math.cos(rad) * radius;
  const sy = 60 + Math.sin(rad) * radius;
  add("line", { x1: 60, y1: 60, x2: sx.toFixed(1), y2: sy.toFixed(1), stroke: "#fbbf24", "stroke-width": "1.8", "stroke-linecap": "round" });
  add("circle", { cx: sx.toFixed(1), cy: sy.toFixed(1), r: 5, fill: elv >= 0 ? "#fbbf24" : "#8b8b97" });
  add("circle", { cx: 60, cy: 60, r: 2.2, fill: "currentColor" });

  const info = el("div", null, "solar-compass-info");
  const facts = factsGrid([
    ["Azimuth", `${az.toFixed(1)}° from north`],
    ["Elevation", `${elv.toFixed(1)}° (${elv >= 0 ? "above horizon" : "below horizon"})`],
  ]);
  if (facts) info.append(facts);
  info.append(el("p", "Comparing world-space solar angle with image-space shadow vectors requires camera pose, which is not estimated.", "analysis-caption"));
  wrap.append(svg, info);
  block.append(wrap);
  return block;
}

// ---------------------------------------------------------------------------
// 7. Reference residuals (PRNU)
// ---------------------------------------------------------------------------

export function renderReferenceCorrelations(metrics, references = []) {
  const scores = Array.isArray(metrics?.reference_correlations) ? metrics.reference_correlations : [];
  const block = panelBlock(
    "Reference residual correlations",
    Number.isFinite(metrics?.references_used) ? `${metrics.references_used} reference${metrics.references_used === 1 ? "" : "s"} used` : null,
  );
  const summaryFacts = factsGrid([
    ["Global correlation", metrics?.global_correlation === null ? "Undefined" : Number.isFinite(metrics?.global_correlation) ? metrics.global_correlation.toFixed(4) : null],
    ["Median tile corr.", metrics?.tile_correlation_median === null ? "Undefined" : Number.isFinite(metrics?.tile_correlation_median) ? metrics.tile_correlation_median.toFixed(4) : null],
  ]);
  if (summaryFacts) block.append(summaryFacts);
  if (scores.length) {
    const list = el("div", null, "ref-corr-list");
    scores.forEach((score, idx) => {
      const row = el("div", null, "ref-corr-row");
      const name = references[idx]?.filename || `Reference ${idx + 1}`;
      row.append(el("span", name, "ref-corr-name"));
      if (score.skipped) {
        row.append(el("span", score.skipped, "analysis-pill is-muted"));
      } else {
        const val = score.correlation;
        const track = el("span", null, "signed-bar-track");
        track.setAttribute("aria-hidden", "true");
        track.append(el("span", null, "signed-bar-zero"));
        if (Number.isFinite(val)) {
          const fill = el("span", null, `signed-bar-fill ${val >= 0 ? "is-pos" : "is-neg"}`);
          const half = Math.min(50, Math.abs(val) * 50);
          fill.style.width = `${half.toFixed(1)}%`;
          fill.style.left = val >= 0 ? "50%" : `${(50 - half).toFixed(1)}%`;
          track.append(fill);
        }
        row.append(track, el("code", Number.isFinite(val) ? val.toFixed(4) : "n/a", "ref-corr-val"));
      }
      list.append(row);
    });
    block.append(list);
  }
  return [block];
}

// ---------------------------------------------------------------------------
// 8. Pairwise ORB correspondence summary
// ---------------------------------------------------------------------------

export function renderPairwiseSummary(metrics) {
  if (!metrics || metrics.comparison) return [];
  const block = panelBlock("Pairwise correspondence", metrics.geometry_status || "ORB matching");
  const facts = factsGrid([
    ["Target keypoints", metrics.target_keypoints?.toLocaleString()],
    ["Reference keypoints", metrics.reference_keypoints?.toLocaleString()],
    ["Descriptor matches", metrics.matched_descriptors?.toLocaleString()],
    ["Homography inliers", metrics.geometric_inliers ?? "None"],
    ["Drawn matches", metrics.overlay_drawn_matches?.toLocaleString()],
    ["Model", metrics.geometry_model || null],
  ]);
  if (facts) block.append(facts);

  const inliers = Number(metrics.geometric_inliers) || 0;
  const ratio = Number(metrics.geometric_inlier_ratio);
  const targetSpread = Number(metrics.target_inlier_bbox_fraction);
  const refSpread = Number(metrics.reference_inlier_bbox_fraction);

  if (Number.isFinite(ratio)) block.append(meterRow("Inlier ratio", `${(ratio * 100).toFixed(1)}%`, ratio * 100, ratio >= 0.1 ? "strong" : "neutral"));
  if (Number.isFinite(targetSpread)) block.append(meterRow("Target inlier spread", `${(targetSpread * 100).toFixed(1)}%`, targetSpread * 100, targetSpread >= 0.05 ? "strong" : "neutral"));
  if (Number.isFinite(refSpread)) block.append(meterRow("Ref inlier spread", `${(refSpread * 100).toFixed(1)}%`, refSpread * 100, refSpread >= 0.05 ? "strong" : "neutral"));

  if (metrics.geometry_status === "fitted" || metrics.geometry_status === "supported") {
    const checks = [
      [inliers >= 12, `≥ 12 inliers (${inliers})`],
      [Number.isFinite(ratio) && ratio >= 0.1, `≥ 10% ratio (${Number.isFinite(ratio) ? `${(ratio * 100).toFixed(1)}%` : "n/a"})`],
      [Number.isFinite(targetSpread) && targetSpread >= 0.05, `≥ 5% target spread`],
      [Number.isFinite(refSpread) && refSpread >= 0.05, `≥ 5% ref spread`],
    ];
    const row = el("div", null, "safeguard-row");
    for (const [ok, text] of checks) {
      row.append(el("span", `${ok ? "✓" : "○"} ${text}`, `analysis-pill ${ok ? "is-strong" : "is-muted"}`));
    }
    block.append(row);
  }
  return [block];
}

// ---------------------------------------------------------------------------
// Dispatcher for renderResultSummary
// ---------------------------------------------------------------------------

export function renderAnalysisDetails(entry, options = {}) {
  const key = entry?.key;
  const metrics = entry?.metrics;
  if (!key || !metrics || entry.status === "unavailable" || entry.status === "error") return [];

  if (key === "jpeg-compression") {
    return [
      renderGhostClusterSummary(metrics.ghost),
      renderGhostQualityHistogram(metrics.ghostQuality),
      renderDctPeriodicityChart(metrics.dct),
      renderBagSummary(metrics.bag),
    ].filter(Boolean);
  }
  if (key === "keypoint") return renderCopyMoveDetails(metrics);
  if (key === "statistical") return renderStatisticalDetails(metrics);
  if (key === "ela") return renderElaDetails(metrics);
  if (key === "shadow") {
    const compass = renderSolarCompass(metrics.solar_position);
    const extra = Number.isFinite(metrics.candidate_vectors)
      ? factsGrid([["Candidate shadow vectors", String(metrics.candidate_vectors)]])
      : null;
    return [compass, extra].filter(Boolean);
  }
  if (key === "prnu") return renderReferenceCorrelations(metrics, entry.references);
  if (key === "keypoint-pairwise" && !metrics.comparison) return renderPairwiseSummary(metrics);
  return [];
}
