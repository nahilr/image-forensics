import { composition, sharedTags } from "./inspection-details.js";
import { metadataGroups } from "./metadata-sources.js";

const escapeHtml = (value) => String(value ?? "").replace(/[&<>"']/g, (character) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
})[character]);

const isImageDataUrl = (value) => /^data:image\/(?:jpeg|png|webp|gif|bmp|x-icon|avif|heic|tiff);base64,[A-Za-z0-9+/]*={0,2}$/.test(value);

const safeDownloadName = (name, fallback = "evidence.png") => {
  const cleaned = String(name ?? "").replace(/[\u0000-\u001f\u007f/\\:*?"<>|]/g, "_").trim();
  return cleaned || fallback;
};

const safeSlug = (value) => String(value ?? "item")
  .toLowerCase()
  .replace(/[^a-z0-9]+/g, "-")
  .replace(/^-+|-+$/g, "") || "item";

const EVIDENCE_CATEGORY_ORDER = [
  "Frequency Analysis",
  "Color Decomposition",
  "Compression Grid",
  "Recompression Analysis",
  "Bit-Plane Analysis",
  "Metadata comparison",
  "Recompression",
  "Copy-move",
  "Feature matching",
  "Reference residuals",
  "Shadow geometry",
  "Evidence",
];

const EVIDENCE_CATEGORY_RANK = new Map(EVIDENCE_CATEGORY_ORDER.map((name, index) => [name, index]));

const STATUS_LABELS = {
  complete: "Complete",
  unavailable: "Unavailable",
  error: "Failed",
};

const CHUNK_DESCRIPTIONS = new Map(Object.entries({
  IHDR: "Image header", PLTE: "Palette", IDAT: "Image data", IEND: "Image end",
  iCCP: "ICC profile", ICCP: "ICC profile", sRGB: "Standard RGB", gAMA: "Gamma",
  cHRM: "Chromaticities", tRNS: "Transparency", pHYs: "Pixel density", tIME: "Modification time",
  iTXt: "International text", tEXt: "Text", zTXt: "Compressed text", eXIf: "EXIF metadata",
  caBX: "JUMBF container", C2PA: "Content credentials", EXIF: "EXIF metadata", XMP: "XMP metadata",
  VP8: "Lossy image", VP8L: "Lossless image", VP8X: "Extended header", ALPH: "Alpha channel",
  ANIM: "Animation control", ANMF: "Animation frame", acTL: "Animation control", fcTL: "Frame control", fdAT: "Frame data",
}));

const ORIENTATION_LABELS = {
  1: "Horizontal (normal)", 2: "Mirror horizontal", 3: "Rotate 180°",
  4: "Mirror vertical", 5: "Mirror horizontal and rotate 270° CW",
  6: "Rotate 90° CW", 7: "Mirror horizontal and rotate 90° CW", 8: "Rotate 270° CW",
};

const MAX_CHUNK_ROWS = 200;
const MAX_STRING_ROWS = 120;
const MAX_TAG_ROWS_PER_CATEGORY = 300;

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return "—";
  if (bytes < 1024) return `${bytes.toLocaleString()} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB (${bytes.toLocaleString()} B)`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB (${bytes.toLocaleString()} B)`;
}

function formatNumber(value, digits = 3) {
  return Number.isFinite(value) ? value.toFixed(digits) : null;
}

function formatRatio(value) {
  return Number.isFinite(value) ? `${value.toPrecision(3)}×` : null;
}

function formatAspect(width, height) {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null;
  const gcd = (a, b) => (b ? gcd(b, a % b) : a);
  const g = gcd(Math.round(width), Math.round(height));
  const rw = Math.round(width) / g;
  const rh = Math.round(height) / g;
  return rw <= 64 && rh <= 64 ? `${rw}:${rh} (${(width / height).toFixed(2)})` : (width / height).toFixed(3);
}

function groupEvidence(items = []) {
  const groups = new Map();
  for (const item of items) {
    const category = item.category || "Evidence";
    if (!groups.has(category)) groups.set(category, []);
    groups.get(category).push(item);
  }
  return [...groups.entries()]
    .map(([category, files]) => ({
      category,
      files: files.slice().sort((a, b) =>
        Number(Boolean(a.unavailableReason && !isImageDataUrl(a.dataUrl || ""))) -
        Number(Boolean(b.unavailableReason && !isImageDataUrl(b.dataUrl || ""))) ||
        String(a.label || a.name || "").localeCompare(String(b.label || b.name || ""))
      ),
    }))
    .sort((a, b) =>
      (EVIDENCE_CATEGORY_RANK.get(a.category) ?? EVIDENCE_CATEGORY_ORDER.length) -
      (EVIDENCE_CATEGORY_RANK.get(b.category) ?? EVIDENCE_CATEGORY_ORDER.length) ||
      a.category.localeCompare(b.category)
    );
}

function renderFactsList(rows, className = "facts-list") {
  const visible = rows.filter(([, value]) => value !== null && value !== undefined && value !== "");
  if (!visible.length) return "";
  return `<dl class="${className}">${visible.map(([label, value, opts]) => {
    const mono = opts?.mono ? " mono" : "";
    const wide = opts?.wide ? " wide" : "";
    return `<div class="fact${wide}"><dt>${escapeHtml(label)}</dt><dd class="${mono.trim()}">${escapeHtml(value)}</dd></div>`;
  }).join("")}</dl>`;
}

function renderMetricGrid(rows) {
  const visible = rows.filter(([, value]) => value !== null && value !== undefined && value !== "");
  if (!visible.length) return "";
  return `<dl class="metric-grid">${visible.map(([label, value, opts]) =>
    `<div><dt>${escapeHtml(label)}</dt><dd class="${opts?.mono === false ? "" : "mono"}">${escapeHtml(value)}</dd></div>`
  ).join("")}</dl>`;
}

function renderPcaBars(pca) {
  if (!Array.isArray(pca?.variance_pct) || !pca.variance_pct.length) return "";
  const shades = ["var(--ink)", "var(--ink-2)", "var(--ink-3)"];
  const rows = pca.variance_pct.map((pct, i) => {
    const clamped = Number.isFinite(pct) ? Math.max(0, Math.min(100, pct)) : 0;
    const shade = shades[i] || "var(--ink-3)";
    return `<div class="bar-row"><span class="bar-label mono">PC${i + 1}</span><span class="bar-track" aria-hidden="true"><span class="bar-fill" style="width:${clamped.toFixed(2)}%;background:${shade}"></span></span><span class="bar-value mono">${clamped.toFixed(2)}%</span></div>`;
  }).join("");
  return `<div class="pca-bars" role="group" aria-label="RGB principal component variance">${rows}</div>`;
}

function renderToolMetrics(key, metrics = {}) {
  if (!metrics || typeof metrics !== "object") return "";
  const blocks = [];

  if (key === "metadata" && metrics.thumbnail) {
    const t = metrics.thumbnail;
    blocks.push(renderMetricGrid([
      ["Thumbnail correlation", t.correlation === null ? "Undefined" : formatNumber(t.correlation, 3)],
      ["Mean absolute difference", formatNumber(t.mean_absolute_difference, 3)],
      ["Aligned thumbnail", t.thumbnail_width && t.thumbnail_height ? `${t.thumbnail_width} × ${t.thumbnail_height} px` : null],
      ["Primary crop", t.primary_width && t.primary_height ? `${t.primary_width} × ${t.primary_height} px` : null],
    ]));
  }

  if (key === "ela" && metrics.available !== false && Number.isFinite(metrics.mean_difference)) {
    blocks.push(renderMetricGrid([
      ["JPEG quality", Number.isFinite(metrics.jpeg_quality) ? `Q${Math.round(metrics.jpeg_quality * 100)}` : null],
      ["Mean RGB difference", formatNumber(metrics.mean_difference, 3)],
      ["95th percentile", formatNumber(metrics.p95_difference, 3)],
      ["Maximum difference", formatNumber(metrics.max_difference, 3)],
      ["Standard deviation", formatNumber(metrics.stddev_difference, 3)],
      ["Analyzed size", metrics.analyzed_width && metrics.analyzed_height ? `${metrics.analyzed_width} × ${metrics.analyzed_height} px` : null],
    ]));
  }

  if (key === "statistical") {
    const rows = [];
    if (metrics.analyzed_width && metrics.analyzed_height) {
      rows.push(["Analyzed size", `${metrics.analyzed_width} × ${metrics.analyzed_height} px`]);
    }
    if (metrics.entropy_bits) {
      rows.push(["Luminance entropy", Number.isFinite(metrics.entropy_bits.luminance) ? `${metrics.entropy_bits.luminance.toFixed(3)} bits` : null]);
      for (const [label, prop] of [["Red entropy", "red"], ["Green entropy", "green"], ["Blue entropy", "blue"]]) {
        if (Number.isFinite(metrics.entropy_bits[prop])) rows.push([label, `${metrics.entropy_bits[prop].toFixed(3)} bits`]);
      }
    }
    if (Number.isFinite(metrics.mean_neighbor_difference)) rows.push(["Mean neighbor diff", metrics.mean_neighbor_difference.toFixed(3)]);
    if (metrics.fft && metrics.fft.available !== false) {
      const peaks = metrics.fft.peak_count ?? metrics.fft.spike_count;
      if (Number.isFinite(peaks)) rows.push(["FFT local peaks", peaks.toLocaleString()]);
      if (Number.isFinite(metrics.fft.jpeg_grid_strength_horizontal)) rows.push(["FFT 8 px grid (H)", formatRatio(metrics.fft.jpeg_grid_strength_horizontal)]);
      if (Number.isFinite(metrics.fft.jpeg_grid_strength_vertical)) rows.push(["FFT 8 px grid (V)", formatRatio(metrics.fft.jpeg_grid_strength_vertical)]);
    }
    blocks.push(renderMetricGrid(rows));
    if (metrics.pca) blocks.push(renderPcaBars(metrics.pca));
  }

  if (key === "jpeg-compression") {
    const rows = [];
    if (metrics.bag?.available) {
      rows.push(["Grid spacing", `${metrics.bag.grid_spacing ?? 8} px`]);
      if (Number.isFinite(metrics.bag.strength)) rows.push(["Grid phase strength", formatRatio(metrics.bag.strength)]);
      if (Number.isFinite(metrics.bag.mismatched_blocks_pct)) rows.push(["Mismatched regions", `${metrics.bag.mismatched_blocks_pct.toFixed(1)}%`]);
    }
    if (metrics.dct?.available) {
      const period = metrics.dct.leading_period ?? metrics.dct.detected_period;
      if (period != null) rows.push(["Leading DCT period", String(period)]);
      if (Number.isFinite(metrics.dct.periodicity_ratio)) rows.push(["DCT periodicity ratio", `${metrics.dct.periodicity_ratio}×`]);
      if (Number.isFinite(metrics.dct.periodicity_bands_eligible)) rows.push(["Eligible AC bands", String(metrics.dct.periodicity_bands_eligible)]);
    }
    if (metrics.ghost?.tested_grid_offsets) {
      rows.push(["Ghost grid offsets", String(metrics.ghost.tested_grid_offsets.length)]);
      rows.push(["Measured 16 px blocks", String(metrics.ghost.measured_blocks ?? 0)]);
      if (metrics.ghost.dominant_quality != null) rows.push(["Source quality est.", `Q${metrics.ghost.dominant_quality}`]);
      if (metrics.ghost.largest_cluster) {
        rows.push(["Largest cluster", `${metrics.ghost.largest_cluster} blocks`]);
        if (metrics.ghost.foreign_quality != null) rows.push(["Cluster min quality", `Q${metrics.ghost.foreign_quality}`]);
        if (Number.isFinite(metrics.ghost.mean_dip_depth)) rows.push(["Mean dip depth", `${(100 * metrics.ghost.mean_dip_depth).toFixed(1)}%`]);
      }
    }
    if (metrics.ghostQuality?.available) {
      rows.push(["Quality map minima", `${metrics.ghostQuality.blocks_with_minima} / ${metrics.ghostQuality.measured_blocks}`]);
    }
    if (metrics.lsb?.available) {
      if (Number.isFinite(metrics.lsb.chi_per_dof)) rows.push(["Blue LSB χ²/dof", metrics.lsb.chi_per_dof.toFixed(2)]);
      if (Number.isFinite(metrics.lsb.one_bit_ratio)) rows.push(["One-bit ratio", metrics.lsb.one_bit_ratio.toFixed(4)]);
    }
    blocks.push(renderMetricGrid(rows));
  }

  if (key === "keypoint" && !metrics.quantized_preview) {
    const top = metrics.clusters?.[0];
    const blockSize = metrics.clone_settings ? 2 ** (metrics.clone_settings.blockExponent ?? 4) : null;
    const rows = [
      ["Block size", blockSize ? `${blockSize} × ${blockSize} px` : null],
      ["Exact search blocks", Number.isFinite(metrics.candidate_blocks) ? metrics.candidate_blocks.toLocaleString() : null],
      ["Approx search blocks", Number.isFinite(metrics.approximate_blocks) ? metrics.approximate_blocks.toLocaleString() : null],
      ["Displayed groups", Number.isFinite(metrics.clusters_count) ? `${metrics.clusters_count.toLocaleString()} / ${(metrics.candidate_clusters ?? metrics.clusters_count).toLocaleString()}` : null],
      ["Leading displacement", top?.displacement_px ? `(${top.displacement_px.join(", ")}) px` : null],
      ["Leading support", top?.candidate_matches ? `${top.candidate_matches} ${top.match_type || "candidate"}` : null],
    ];
    if (metrics.regions && metrics.regions.available !== false) {
      rows.push(["ORB keypoints", Number.isFinite(metrics.regions.keypoints) ? metrics.regions.keypoints.toLocaleString() : null]);
      rows.push(["ORB candidate pairs", Number.isFinite(metrics.regions.candidate_pairs) ? metrics.regions.candidate_pairs.toLocaleString() : null]);
      rows.push(["Affine inliers", Number.isFinite(metrics.regions.geometric_inliers) ? String(metrics.regions.geometric_inliers) : null]);
    }
    blocks.push(renderMetricGrid(rows));
  }

  if (key === "keypoint-pairwise") {
    const rows = [
      ["Target keypoints", Number.isFinite(metrics.target_keypoints) ? metrics.target_keypoints.toLocaleString() : null],
      ["Reference keypoints", Number.isFinite(metrics.reference_keypoints) ? metrics.reference_keypoints.toLocaleString() : null],
      ["Descriptor matches", Number.isFinite(metrics.matched_descriptors) ? metrics.matched_descriptors.toLocaleString() : null],
      ["Geometry status", metrics.geometry_status || null, { mono: false }],
      ["Homography inliers", Number.isFinite(metrics.geometric_inliers) ? String(metrics.geometric_inliers) : null],
      ["Target inlier spread", Number.isFinite(metrics.target_inlier_bbox_fraction) ? `${(100 * metrics.target_inlier_bbox_fraction).toFixed(1)}%` : null],
      ["Ref inlier spread", Number.isFinite(metrics.reference_inlier_bbox_fraction) ? `${(100 * metrics.reference_inlier_bbox_fraction).toFixed(1)}%` : null],
    ];
    if (metrics.comparison) {
      const c = metrics.comparison;
      if (c.registration) rows.push(["Alignment", c.registration, { mono: false }]);
      if (Number.isFinite(c.overlap_pct)) rows.push(["Overlap", `${c.overlap_pct.toFixed(1)}%`]);
      if (Number.isFinite(c.mae)) rows.push(["MAE", c.mae.toFixed(3)]);
      if (Number.isFinite(c.rmse)) rows.push(["RMSE", c.rmse.toFixed(3)]);
      if (Number.isFinite(c.psnr)) rows.push(["PSNR", `${c.psnr.toFixed(2)} dB`]);
    }
    blocks.push(renderMetricGrid(rows));
  }

  if (key === "prnu") {
    blocks.push(renderMetricGrid([
      ["References used", Number.isFinite(metrics.references_used) ? String(metrics.references_used) : null],
      ["Global correlation", metrics.global_correlation === null ? "Undefined" : formatNumber(metrics.global_correlation, 4)],
      ["Median tile corr.", metrics.tile_correlation_median === null ? "Undefined" : formatNumber(metrics.tile_correlation_median, 4)],
    ]));
  }

  if (key === "shadow") {
    blocks.push(renderMetricGrid([
      ["Solar azimuth", metrics.solar_position?.azimuth != null ? `${metrics.solar_position.azimuth}°` : null],
      ["Solar elevation", metrics.solar_position?.elevation != null ? `${metrics.solar_position.elevation}°` : null],
      ["Candidate vectors", Number.isFinite(metrics.candidate_vectors) ? String(metrics.candidate_vectors) : null],
    ]));
  }

  return blocks.filter(Boolean).join("");
}

function renderCompositionBar(meta) {
  const parts = composition(meta);
  if (!parts.length || !meta.size_bytes) return "";
  const shades = ["var(--ink)", "var(--ink-2)", "var(--ink-3)", "var(--line-strong)"];
  const segments = parts.map(([label, size], index) => {
    const pct = (size / meta.size_bytes) * 100;
    const title = `${label}: ${size.toLocaleString()} B (${pct.toFixed(1)}%)`;
    return `<span style="width:${pct.toFixed(2)}%;background:${shades[index % shades.length]}" title="${escapeHtml(title)}"></span>`;
  }).join("");
  const legend = parts.map(([label, size], index) => {
    const pct = (size / meta.size_bytes) * 100;
    return `<li><span class="swatch" style="background:${shades[index % shades.length]}" aria-hidden="true"></span><span>${escapeHtml(label)}</span><span class="mono muted">${escapeHtml(size.toLocaleString())} B (${pct.toFixed(1)}%)</span></li>`;
  }).join("");
  return `<div class="composition">
    <p class="subsection-label">Byte composition</p>
    <div class="byte-bar" role="img" aria-label="Container byte composition">${segments}</div>
    <ul class="byte-legend">${legend}</ul>
  </div>`;
}

function renderMetadataSection(meta, strings) {
  const hasRichMeta = Boolean(meta && Object.keys(meta).length);
  const hasStrings = Boolean(strings && strings.total_extracted > 0);
  if (!hasRichMeta && !hasStrings) return "";

  const parts = [];

  if (hasRichMeta) {
    const datesAndCapture = renderFactsList([
      ["Camera", meta.camera],
      ["Software", meta.software],
      ["Original date", meta.date_original, { mono: true }],
      ["Created date", meta.date_created, { mono: true }],
      ["Modified date", meta.date_modified, { mono: true }],
      ["Capture time (UTC)", meta.capture_time_utc, { mono: true }],
      ["GPS coordinates", meta.gps?.formatted, { mono: true }],
      ["Orientation", ORIENTATION_LABELS[meta.orientation] ? `${ORIENTATION_LABELS[meta.orientation]} (${meta.orientation})` : meta.orientation],
      ["Thumbnail", meta.thumbnail_present ? `Present (${formatBytes(meta.thumbnail_bytes)})` : (meta.thumbnail_present === false ? "Absent" : null)],
      ["C2PA store", meta.c2pa_present ? `Found (${meta.c2pa_details?.segments ?? 1} segment${(meta.c2pa_details?.segments ?? 1) === 1 ? "" : "s"}, unverified)` : (meta.c2pa_present === false ? "Not detected" : null)],
      ["Trailing bytes", meta.trailing_bytes > 0 ? `${meta.trailing_bytes.toLocaleString()} B${meta.trailing_payload_type ? ` (${meta.trailing_payload_type})` : ""}` : (meta.image_end_found === true ? "None after primary terminator" : null)],
    ]);
    if (datesAndCapture) parts.push(`<div class="panel"><h3>Capture, dates, and provenance</h3>${datesAndCapture}</div>`);

    const warnings = [meta.parser_warning, meta.structure_warning || meta.jpeg_structure?.structure_warning].filter(Boolean);
    if (warnings.length) {
      parts.push(`<div class="callout">${warnings.map((w) => `<p>${escapeHtml(w)}</p>`).join("")}</div>`);
    }

    const jpeg = meta.jpeg_structure;
    if (jpeg) {
      const jpegFacts = renderFactsList([
        ["Coding mode", jpeg.coding_mode],
        ["Subsampling", jpeg.subsampling],
        ["Components", jpeg.component_count],
        ["Scans (SOS)", jpeg.scan_count],
        ["Huffman tables (DHT)", jpeg.dht_count],
        ["Restart interval (DRI)", jpeg.restart_interval],
        ["Estimated quality (luma)", jpeg.estimated_quality != null ? `~Q${jpeg.estimated_quality}` : "Custom / indeterminate", { mono: true }],
        ["Estimated quality (chroma)", jpeg.estimated_quality_chroma != null ? `~Q${jpeg.estimated_quality_chroma}` : null, { mono: true }],
        ["MPF auxiliary index", jpeg.mpf_present ? "Present" : "Not present"],
        ["APP segments", jpeg.app_segments?.length ? jpeg.app_segments.join(", ") : null, { wide: true }],
        ["Quantization presets", jpeg.photoshop_compatible_presets?.length ? jpeg.photoshop_compatible_presets.join(", ") : null, { wide: true }],
        ["Markers retained", Number.isFinite(jpeg.marker_count) ? `${jpeg.markers?.length ?? 0} of ${jpeg.marker_count.toLocaleString()}` : null],
      ]);
      const heuristics = meta.service_info?.candidates?.length || meta.service_info?.signals?.length
        ? `<div class="sub-block"><h4>Encoder and service indicators</h4><p class="note">Heuristic matches reflect common tables or tags and do not identify the origin.</p><ul>${[
            ...(meta.service_info.candidates || []).map((c) => `<li><strong>Match:</strong> ${escapeHtml(c)}</li>`),
            ...(meta.service_info.signals || []).map((s) => `<li>${escapeHtml(s)}</li>`),
          ].join("")}</ul></div>`
        : "";
      const comments = jpeg.comments?.length
        ? `<div class="sub-block"><h4>JPEG comments (${jpeg.comments.length}${jpeg.comments_truncated ? ", truncated" : ""})</h4><ul>${jpeg.comments.slice(0, 20).map((c) => `<li class="mono">${escapeHtml(c)}</li>`).join("")}</ul></div>`
        : "";
      parts.push(`<div class="panel"><h3>JPEG stream structure</h3>${jpegFacts}${heuristics}${comments}</div>`);
    }

    if (meta.ai_provenance?.length) {
      const items = meta.ai_provenance.map((entry) => {
        const kind = entry.confidence === "metadata_declaration" ? "Declaration" : "Text mention";
        return `<tr><td><span class="tag-pill">${escapeHtml(kind)}</span></td><td>${escapeHtml(entry.label)}</td><td class="mono">${escapeHtml(entry.source)}</td><td class="wrap-anywhere">${escapeHtml(entry.evidence)}</td></tr>`;
      }).join("");
      parts.push(`<div class="panel"><h3>Generation-related metadata</h3><p class="note">Declarations come from IPTC DigitalSourceType. Text mentions reflect matched tool names. Any metadata can be edited.</p><div class="table-wrapper" tabindex="0" role="region" aria-label="Generation-related metadata"><table class="data-table"><thead><tr><th scope="col">Type</th><th scope="col">Label</th><th scope="col">Source tag</th><th scope="col">Value</th></tr></thead><tbody>${items}</tbody></table></div></div>`);
    }

    const rawTags = meta.raw_tags || {};
    const compared = sharedTags(rawTags);
    if (compared.length) {
      const blocks = compared.map(([name, items]) => {
        const differs = new Set(items.map((item) => item.value.trim())).size > 1;
        const rows = items.map((item) =>
          `<tr><th>${escapeHtml(item.title)}</th><td class="mono">${escapeHtml(item.path)}</td><td class="wrap-anywhere">${escapeHtml(item.value || "(empty)")}</td></tr>`
        ).join("");
        return `<div class="compare-block"><div class="compare-head"><h4>${escapeHtml(name)}</h4><span class="status-pill ${differs ? "status-attention" : "status-neutral"}">${differs ? "Different text" : "Same text"}</span></div><div class="table-wrapper" tabindex="0" role="region" aria-label="${escapeHtml(name)} comparison"><table class="data-table"><thead><tr><th scope="col">Source</th><th scope="col">Tag</th><th scope="col">Value</th></tr></thead><tbody>${rows}</tbody></table></div></div>`;
      }).join("");
      parts.push(`<div class="panel"><h3>Cross-source metadata comparison</h3><p class="note">Fields present in more than one metadata standard. Apps can update them independently or format them differently.</p>${blocks}</div>`);
    }

    const groups = metadataGroups(rawTags, { raw: false });
    if (groups.length) {
      const totalTags = Object.keys(rawTags).length;
      const accordions = groups.map((group, gi) => {
        const count = group.categories.reduce((sum, cat) => sum + cat.entries.length, 0);
        const sections = group.categories.map((cat) => {
          const shown = cat.entries.slice(0, MAX_TAG_ROWS_PER_CATEGORY);
          const rows = shown.map(([path, value]) =>
            `<tr><th class="mono" scope="row">${escapeHtml(path)}</th><td class="wrap-anywhere">${escapeHtml(value)}</td></tr>`
          ).join("");
          const truncatedNote = cat.entries.length > shown.length
            ? `<p class="note">Showing first ${shown.length.toLocaleString()} of ${cat.entries.length.toLocaleString()} fields. Full tags are preserved in the JSON section below.</p>`
            : "";
          return `<div class="tag-category"><h4>${escapeHtml(cat.title)} <span class="muted">(${cat.entries.length})</span></h4><div class="table-wrapper" tabindex="0" role="region" aria-label="${escapeHtml(group.title)} ${escapeHtml(cat.title)}"><table class="data-table kv-table"><thead><tr><th scope="col">Tag</th><th scope="col">Value</th></tr></thead><tbody>${rows}</tbody></table></div>${truncatedNote}</div>`;
        }).join("");
        return `<details class="disclosure"${gi === 0 && totalTags <= 60 ? " open" : ""}><summary><span>${escapeHtml(group.title)}</span><span class="disclosure-meta">${count.toLocaleString()} tag${count === 1 ? "" : "s"}</span></summary><div class="disclosure-body"><p class="note">${escapeHtml(group.info)}</p>${sections}</div></details>`;
      }).join("");
      parts.push(`<div class="panel"><h3>Parsed metadata tags <span class="muted">(${totalTags.toLocaleString()})</span></h3><div class="accordion">${accordions}</div></div>`);
    }

    const chunks = meta.container_layout?.chunks;
    if (Array.isArray(chunks) && chunks.length) {
      const shown = chunks.slice(0, MAX_CHUNK_ROWS);
      const rows = shown.map((chunk) => {
        const desc = CHUNK_DESCRIPTIONS.get(String(chunk.type || "").trim()) || "Other chunk";
        return `<tr><th class="mono" scope="row">${escapeHtml(chunk.type)}</th><td>${escapeHtml(desc)}</td><td class="mono">${escapeHtml(chunk.offset)}</td><td class="mono">${escapeHtml(Number.isFinite(chunk.length) ? chunk.length.toLocaleString() : chunk.length)}</td></tr>`;
      }).join("");
      const total = meta.container_layout.count ?? chunks.length;
      const truncated = total > shown.length ? `Showing first ${shown.length.toLocaleString()} of ${total.toLocaleString()} top-level chunks.` : `${total.toLocaleString()} top-level chunk${total === 1 ? "" : "s"}.`;
      parts.push(`<details class="disclosure"><summary><span>Container chunks</span><span class="disclosure-meta">${total.toLocaleString()} total</span></summary><div class="disclosure-body"><p class="note">${escapeHtml(truncated)} Offsets include the chunk header.</p><div class="table-wrapper" tabindex="0" role="region" aria-label="Container chunks"><table class="data-table"><thead><tr><th scope="col">Type</th><th scope="col">Description</th><th scope="col">Offset (B)</th><th scope="col">Payload (B)</th></tr></thead><tbody>${rows}</tbody></table></div></div></details>`);
    }
  }

  if (hasStrings) {
    const dist = Array.isArray(strings.distribution) && strings.distribution.length ? strings.distribution : null;
    const peak = dist ? Math.max(...dist, 1) : 1;
    const chart = dist
      ? `<div class="string-chart" role="img" aria-label="Distribution of printable string starts across file bytes">${dist.map((rawCount, i) => {
          const count = Number(rawCount) || 0;
          const height = count ? Math.max(4, Math.round((count / peak) * 100)) : 0;
          return `<span style="height:${height}%" title="Bin ${i + 1}: ${escapeHtml(count)} strings"></span>`;
        }).join("")}</div><p class="note">Printable ASCII runs (≥4 chars) by byte position from start (left) to end (right).</p>`
      : "";
    const samples = Array.isArray(strings.sample_strings) ? strings.sample_strings : [];
    const shown = samples.slice(0, MAX_STRING_ROWS);
    const rows = shown.map((entry) =>
      `<tr><td>${entry.marker ? `<span class="tag-pill">${escapeHtml(entry.marker)}</span>` : `<span class="muted">—</span>`}</td><td class="mono wrap-anywhere">${escapeHtml(entry.text)}</td></tr>`
    ).join("");
    const markerCounts = strings.jpeg_marker_counts
      ? `JPEG markers in raw scan: ${strings.jpeg_marker_counts.soi} SOI, ${strings.jpeg_marker_counts.eoi} EOI. `
      : "";
    parts.push(`<details class="disclosure"><summary><span>Embedded strings</span><span class="disclosure-meta">${strings.total_extracted.toLocaleString()} extracted · ${(strings.flagged_count || 0).toLocaleString()} matched terms</span></summary><div class="disclosure-body"><p class="note">${escapeHtml(markerCounts)}Recognized terms such as software or provenance names are leads for review, not evidence of editing. Showing ${shown.length.toLocaleString()} of ${samples.length.toLocaleString()} retained samples.</p>${chart}${rows ? `<div class="table-wrapper" tabindex="0" role="region" aria-label="Sample embedded strings"><table class="data-table"><thead><tr><th scope="col">Matched term</th><th scope="col">String sample</th></tr></thead><tbody>${rows}</tbody></table></div>` : ""}</div></details>`);
  }

  return `<section id="metadata" class="report-section" aria-labelledby="heading-metadata">
    <h2 id="heading-metadata">Metadata and file structure</h2>
    <div class="stack">${parts.join("")}</div>
  </section>`;
}

function renderStegoSection(stego) {
  if (!stego || typeof stego !== "object") return "";
  const warnings = Array.isArray(stego.structure?.warnings) ? stego.structure.warnings : [];
  const stats = Array.isArray(stego.stats) ? stego.stats : [];
  const extractions = stego.extractions && typeof stego.extractions === "object" ? Object.values(stego.extractions) : [];
  const warningHtml = warnings.length ? `<div class="callout">${warnings.map((w) => `<p>${escapeHtml(w)}</p>`).join("")}</div>` : "";
  const statsHtml = stats.length
    ? `<div class="table-wrapper" tabindex="0" role="region" aria-label="Steganography indicators"><table class="data-table kv-table"><thead><tr><th scope="col">Indicator</th><th scope="col">Value</th></tr></thead><tbody>${stats.map(([k, v]) => `<tr><th scope="row">${escapeHtml(k)}</th><td class="mono wrap-anywhere">${escapeHtml(v)}</td></tr>`).join("")}</tbody></table></div>`
    : "";
  const extHtml = extractions.length
    ? `<div class="sub-block"><h4>Latest extractions</h4><ul>${extractions.map((record) => {
        const s = record.settings || {};
        const method = record.action === "range"
          ? `Original range at offset ${record.offset}`
          : record.action === "plane"
            ? `${s.channels} bit ${s.bit}, ${s.order} traversal, ${s.packing} first, ${record.discardedBits} final bits omitted`
            : `Steghide, ${record.encryption}${record.compressed ? ", compressed" : ", uncompressed"}${record.checksumVerified ? ", CRC verified" : ", no checksum supplied"}`;
        return `<li>${escapeHtml(method)} — <span class="mono">${escapeHtml(record.size)} B</span>, SHA-256 <code class="mono">${escapeHtml(record.sha256)}</code></li>`;
      }).join("")}</ul></div>`
    : "";
  return `<section id="steganography" class="report-section" aria-labelledby="heading-stego">
    <h2 id="heading-stego">Steganography inspection</h2>
    <div class="panel">
      <p class="note">Signature matches and statistical indicators are inconclusive. Container trailing bytes: <strong class="mono">${escapeHtml(stego.structure?.trailing ?? "unknown")}</strong>.</p>
      ${warningHtml}${statsHtml}${extHtml}
    </div>
  </section>`;
}

function renderAnalysesSection(reportAnalyses, liveAnalyses, evidenceAnchorByName) {
  const source = reportAnalyses && typeof reportAnalyses === "object" && Object.keys(reportAnalyses).length
    ? reportAnalyses
    : (liveAnalyses && typeof liveAnalyses === "object" ? liveAnalyses : {});
  const entries = Object.values(source);
  if (!entries.length) return "";

  const cards = entries.map((entry) => {
    const key = entry.key || "";
    const status = entry.status || "complete";
    const statusLabel = STATUS_LABELS[status] || status;
    const statusClass = status === "error" ? "status-error" : status === "unavailable" ? "status-neutral" : "status-ok";
    const live = liveAnalyses?.[key];
    const metrics = live?.metrics ?? entry.metrics;
    const runtime = Number.isFinite(entry.seconds) ? `${entry.seconds.toFixed(2)} s` : "";
    const refs = Array.isArray(entry.references) && entry.references.length
      ? `<div class="ref-list">${entry.references.map((ref) =>
          `<div class="ref-item"><span>Reference: <strong>${escapeHtml(ref.filename)}</strong></span><span class="mono muted wrap-anywhere">${escapeHtml(ref.sha256 || "SHA-256 unavailable")}</span></div>`
        ).join("")}</div>`
      : "";
    const metricsHtml = status === "complete" ? renderToolMetrics(key, metrics) : "";
    const findings = Array.isArray(entry.findings) && entry.findings.length
      ? `<ul class="findings-list">${entry.findings.map((text) => `<li>${escapeHtml(text)}</li>`).join("")}</ul>`
      : "";
    const limitations = Array.isArray(entry.limitations) && entry.limitations.length
      ? `<div class="limitations"><strong>Limitations:</strong> ${entry.limitations.map(escapeHtml).join(" ")}</div>`
      : "";
    const linkedEvidence = (entry.evidence_files || [])
      .map((file) => {
        const anchor = file.name && evidenceAnchorByName.get(file.name);
        if (!anchor) return null;
        return `<a class="inline-chip" href="#${escapeHtml(anchor)}">${escapeHtml(file.label || file.name)}</a>`;
      })
      .filter(Boolean)
      .join("");

    return `<article class="tool-card">
      <header class="tool-header">
        <div>
          <h3>${escapeHtml(entry.label || key || "Analysis")}</h3>
          ${runtime ? `<span class="muted mono runtime">${escapeHtml(runtime)}</span>` : ""}
        </div>
        <span class="status-pill ${statusClass}">${escapeHtml(statusLabel)}</span>
      </header>
      ${refs}
      ${metricsHtml}
      ${findings}
      ${linkedEvidence ? `<div class="chip-row"><span class="chip-label">Outputs</span>${linkedEvidence}</div>` : ""}
      ${limitations}
    </article>`;
  }).join("");

  return `<section id="analyses" class="report-section" aria-labelledby="heading-analyses">
    <h2 id="heading-analyses">Analysis results</h2>
    <div class="tool-grid">${cards}</div>
  </section>`;
}

function renderEvidenceSection(groups) {
  if (!groups.length) {
    return `<section id="evidence" class="report-section" aria-labelledby="heading-evidence">
      <h2 id="heading-evidence">Evidence gallery</h2>
      <p class="empty-note">No evidence outputs were available for this export.</p>
    </section>`;
  }

  const jumpLinks = groups.map(({ category, files }) =>
    `<a class="inline-chip" href="#cat-${escapeHtml(safeSlug(category))}">${escapeHtml(category)} <span class="muted">(${files.length})</span></a>`
  ).join("");

  const sections = groups.map(({ category, files }) => {
    const figures = files.map((item, idx) => {
      const label = escapeHtml(item.label || item.name || "Evidence");
      const hasImage = isImageDataUrl(item.dataUrl || "");
      const anchorId = item.anchorId || `ev-${safeSlug(category)}-${idx}`;
      const isWide = item.kind === "comparison" || /thumbnail_vs_primary|pairwise_orb|local_spectra/i.test(item.name || "");
      const metaBits = [
        item.tool ? `<span class="tag-pill">${escapeHtml(item.tool)}</span>` : "",
        item.comparable === false ? `<span class="tag-pill">Orientation-neutral native grid</span>` : "",
      ].filter(Boolean).join("");
      const body = hasImage
        ? `<div class="figure-mat"><img src="${item.dataUrl}" alt="${label}" loading="lazy"></div>`
        : `<div class="figure-unavailable"><strong>Unavailable</strong><span>${escapeHtml(item.unavailableReason || "No image available.")}</span></div>`;
      const desc = item.description ? `<p class="figure-desc">${escapeHtml(item.description)}</p>` : "";
      const fileNote = item.name ? `<span class="figure-file mono muted">${escapeHtml(item.name)}</span>` : "";
      return `<figure id="${escapeHtml(anchorId)}" class="evidence-figure${isWide ? " wide" : ""}${hasImage ? "" : " unavailable"}">
        <div class="figure-head">
          <div class="figure-title-group">
            <h4>${label}</h4>
            ${metaBits ? `<div class="meta-pills">${metaBits}</div>` : ""}
          </div>
          ${fileNote}
        </div>
        ${body}
        ${desc ? `<figcaption>${desc}</figcaption>` : ""}
      </figure>`;
    }).join("");

    return `<div id="cat-${escapeHtml(safeSlug(category))}" class="evidence-group">
      <div class="group-heading">
        <h3>${escapeHtml(category)}</h3>
        <span class="muted mono">${files.length} output${files.length === 1 ? "" : "s"}</span>
      </div>
      <div class="figure-grid">${figures}</div>
    </div>`;
  }).join("");

  return `<section id="evidence" class="report-section" aria-labelledby="heading-evidence">
    <h2 id="heading-evidence">Evidence gallery</h2>
    ${groups.length > 1 ? `<nav class="chip-row" aria-label="Evidence categories"><span class="chip-label">Categories</span>${jumpLinks}</nav>` : ""}
    <div class="stack">${sections}</div>
  </section>`;
}

const REPORT_CSS = `
:root {
  color-scheme: light dark;
  --bg-light: #f6f6f7;
  --surface-light: #ffffff;
  --surface-2-light: #efeff2;
  --mat-light: #e7e7ec;
  --ink-light: #18181b;
  --ink-2-light: #52525b;
  --ink-3-light: #6b6b76;
  --line-light: rgba(24, 24, 27, 0.12);
  --line-strong-light: rgba(24, 24, 27, 0.28);
  --checker-a-light: #e4e4e7;
  --checker-b-light: #f4f4f5;

  --bg-dark: #09090b;
  --surface-dark: #121216;
  --surface-2-dark: #19191f;
  --mat-dark: #0c0c0f;
  --ink-dark: #f4f4f5;
  --ink-2-dark: #a1a1aa;
  --ink-3-dark: #8b8b97;
  --line-dark: rgba(255, 255, 255, 0.10);
  --line-strong-dark: rgba(255, 255, 255, 0.26);
  --checker-a-dark: #17171b;
  --checker-b-dark: #23232a;

  --bg: var(--bg-light);
  --surface: var(--surface-light);
  --surface-2: var(--surface-2-light);
  --mat: var(--mat-light);
  --ink: var(--ink-light);
  --ink-2: var(--ink-2-light);
  --ink-3: var(--ink-3-light);
  --line: var(--line-light);
  --line-strong: var(--line-strong-light);
  --checker-a: var(--checker-a-light);
  --checker-b: var(--checker-b-light);

  --sans: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  --mono: ui-monospace, "SFMono-Regular", Menlo, Monaco, Consolas, monospace;
  --radius: 8px;
  --radius-sm: 5px;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: var(--bg-dark);
    --surface: var(--surface-dark);
    --surface-2: var(--surface-2-dark);
    --mat: var(--mat-dark);
    --ink: var(--ink-dark);
    --ink-2: var(--ink-2-dark);
    --ink-3: var(--ink-3-dark);
    --line: var(--line-dark);
    --line-strong: var(--line-strong-dark);
    --checker-a: var(--checker-a-dark);
    --checker-b: var(--checker-b-dark);
  }
}
@supports (color: light-dark(white, black)) {
  :root {
    --bg: light-dark(var(--bg-light), var(--bg-dark));
    --surface: light-dark(var(--surface-light), var(--surface-dark));
    --surface-2: light-dark(var(--surface-2-light), var(--surface-2-dark));
    --mat: light-dark(var(--mat-light), var(--mat-dark));
    --ink: light-dark(var(--ink-light), var(--ink-dark));
    --ink-2: light-dark(var(--ink-2-light), var(--ink-2-dark));
    --ink-3: light-dark(var(--ink-3-light), var(--ink-3-dark));
    --line: light-dark(var(--line-light), var(--line-dark));
    --line-strong: light-dark(var(--line-strong-light), var(--line-strong-dark));
    --checker-a: light-dark(var(--checker-a-light), var(--checker-a-dark));
    --checker-b: light-dark(var(--checker-b-light), var(--checker-b-dark));
  }
}

*, *::before, *::after { box-sizing: border-box; }
html { scroll-behavior: smooth; }
body {
  margin: 0;
  font: 15px/1.55 var(--sans);
  background: var(--bg);
  color: var(--ink);
  -webkit-font-smoothing: antialiased;
}
h1, h2, h3, h4 {
  margin: 0;
  text-wrap: balance;
  letter-spacing: -0.015em;
}
p, li, figcaption, .note { text-wrap: pretty; }
a { color: inherit; }
:focus-visible { outline: 2px solid var(--ink); outline-offset: 2px; }
.mono { font-family: var(--mono); font-variant-numeric: tabular-nums; }
.muted { color: var(--ink-3); }
.wrap-anywhere { overflow-wrap: anywhere; }

.page {
  max-width: 82rem;
  margin: 0 auto;
  padding: 0 1.25rem 4rem;
}

.doc-header {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: flex-start;
  gap: 1rem;
  padding: 1.75rem 0 1.25rem;
  border-bottom: 1px solid var(--line);
}
.doc-title-group { min-width: 0; flex: 1 1 22rem; }
.doc-kicker {
  font-size: 0.8125rem;
  color: var(--ink-3);
  margin: 0 0 0.25rem;
}
.doc-header h1 {
  font-size: clamp(1.375rem, 2.6vw, 1.875rem);
  font-weight: 650;
  line-height: 1.2;
  overflow-wrap: anywhere;
}
.doc-meta-line {
  display: flex;
  flex-wrap: wrap;
  gap: 0.4rem 1rem;
  margin: 0.55rem 0 0;
  font-size: 0.8125rem;
  color: var(--ink-2);
}
.header-actions { display: flex; flex-wrap: wrap; gap: 0.5rem; align-items: center; }

.btn-primary, .btn-secondary {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  text-decoration: none;
  font-size: 0.8125rem;
  font-weight: 550;
  border-radius: var(--radius-sm);
  padding: 0.5rem 0.85rem;
  white-space: nowrap;
  border: 1px solid var(--line-strong);
  transition: background-color 0.15s ease, border-color 0.15s ease;
}
.btn-primary {
  background: var(--ink);
  color: var(--bg);
  border-color: var(--ink);
}
.btn-primary:hover { opacity: 0.9; }
.btn-secondary {
  background: var(--surface);
  color: var(--ink);
}
.btn-secondary:hover { background: var(--surface-2); }

.section-nav {
  position: sticky;
  top: 0;
  z-index: 20;
  display: flex;
  flex-wrap: nowrap;
  overflow-x: auto;
  gap: 0.15rem;
  padding: 0.5rem 0;
  background: var(--bg);
  border-bottom: 1px solid var(--line);
}
.section-nav a {
  text-decoration: none;
  font-size: 0.8125rem;
  font-weight: 500;
  color: var(--ink-2);
  padding: 0.35rem 0.6rem;
  border-radius: var(--radius-sm);
  white-space: nowrap;
}
@media (max-width: 560px) {
  .section-nav a { font-size: 0.78rem; padding: 0.3rem 0.5rem; }
}
.section-nav a:hover { background: var(--surface-2); color: var(--ink); }

.report-section {
  scroll-margin-top: 3.5rem;
  padding-top: 2rem;
}
.report-section > h2 {
  font-size: 1.25rem;
  font-weight: 650;
  margin-bottom: 1rem;
  padding-bottom: 0.45rem;
  border-bottom: 1px solid var(--line);
}

.stack { display: flex; flex-direction: column; gap: 1rem; }

.hero-grid {
  display: grid;
  grid-template-columns: minmax(0, 1.35fr) minmax(0, 1fr);
  gap: 1.25rem;
  align-items: start;
}
@media (max-width: 860px) {
  .hero-grid { grid-template-columns: 1fr; }
}

.specimen-card {
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: var(--radius);
  overflow: hidden;
}
.specimen-mat, .figure-mat {
  display: flex;
  align-items: center;
  justify-content: center;
  background:
    conic-gradient(var(--checker-a) 25%, var(--checker-b) 0 50%, var(--checker-a) 0 75%, var(--checker-b) 0) 0 0 / 16px 16px;
  padding: 0.75rem;
}
.specimen-mat img {
  display: block;
  max-width: 100%;
  max-height: 70vh;
  width: auto;
  height: auto;
  object-fit: contain;
}
.specimen-caption {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 0.5rem 1rem;
  padding: 0.7rem 0.9rem;
  border-top: 1px solid var(--line);
  font-size: 0.8125rem;
  color: var(--ink-2);
}

.panel {
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: var(--radius);
  padding: 1rem 1.15rem;
}
.panel h3 {
  font-size: 0.95rem;
  font-weight: 600;
  margin-bottom: 0.65rem;
}
.sub-block { margin-top: 1rem; padding-top: 0.85rem; border-top: 1px solid var(--line); }
.sub-block h4, .tag-category h4, .subsection-label {
  font-size: 0.8125rem;
  font-weight: 600;
  color: var(--ink-2);
  margin: 0 0 0.45rem;
}
.sub-block ul { margin: 0.35rem 0 0; padding-left: 1.2rem; font-size: 0.875rem; }
.sub-block li + li { margin-top: 0.25rem; }
.note {
  margin: 0 0 0.65rem;
  font-size: 0.8125rem;
  color: var(--ink-2);
  max-width: 72ch;
}
.empty-note {
  margin: 0;
  padding: 0.9rem 1rem;
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: var(--radius);
  color: var(--ink-2);
  font-size: 0.875rem;
}
.callout {
  padding: 0.75rem 1rem;
  background: var(--surface-2);
  border: 1px solid var(--line-strong);
  border-inline-start: 3px solid var(--ink);
  border-radius: var(--radius-sm);
  font-size: 0.875rem;
}
.callout p { margin: 0; }
.callout p + p { margin-top: 0.35rem; }

.facts-list {
  margin: 0;
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(13.75rem, 1fr));
  gap: 0.65rem 1.1rem;
}
.fact {
  padding-bottom: 0.55rem;
  border-bottom: 1px solid var(--line);
  min-width: 0;
}
.fact.wide { grid-column: 1 / -1; }
.fact dt { font-size: 0.75rem; color: var(--ink-3); margin-bottom: 0.15rem; }
.fact dd { margin: 0; font-size: 0.85rem; overflow-wrap: anywhere; }

.hash-list {
  margin: 0;
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
}
.hash-row {
  display: grid;
  grid-template-columns: 4.75rem minmax(0, 1fr);
  gap: 0.5rem;
  align-items: baseline;
  font-size: 0.8125rem;
  padding-bottom: 0.45rem;
  border-bottom: 1px solid var(--line);
}
.hash-row:last-child { border-bottom: 0; padding-bottom: 0; }
.hash-row dt { color: var(--ink-3); font-weight: 500; }
.hash-row dd { margin: 0; font-family: var(--mono); font-size: 0.78rem; overflow-wrap: anywhere; }

.composition { margin-top: 1rem; padding-top: 0.85rem; border-top: 1px solid var(--line); }
.byte-bar {
  display: flex;
  height: 10px;
  border-radius: 999px;
  overflow: hidden;
  background: var(--surface-2);
  border: 1px solid var(--line);
  gap: 1px;
}
.byte-bar span { display: block; height: 100%; }
.byte-legend {
  list-style: none;
  margin: 0.6rem 0 0;
  padding: 0;
  display: grid;
  grid-template-columns: 1fr;
  gap: 0.32rem;
  font-size: 0.79rem;
}
.byte-legend li { display: flex; align-items: center; gap: 0.45rem; min-width: 0; }
.byte-legend .swatch { width: 8px; height: 8px; border-radius: 2px; flex-shrink: 0; }
.byte-legend .muted { margin-left: auto; white-space: nowrap; }

.triage-strip {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 1px;
  background: var(--line);
  border: 1px solid var(--line);
  border-radius: var(--radius);
  overflow: hidden;
  margin-bottom: 1rem;
}
.triage-cell {
  padding: 0.75rem 0.95rem;
  background: var(--surface);
}
@media (max-width: 640px) {
  .triage-strip { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .triage-cell:last-child:nth-child(odd) { grid-column: 1 / -1; }
}
.triage-cell dt { font-size: 0.75rem; color: var(--ink-3); }
.triage-cell dd { margin: 0.15rem 0 0; font-size: 1.25rem; font-weight: 650; font-family: var(--mono); font-variant-numeric: tabular-nums; }

.obs-list { display: grid; grid-template-columns: repeat(auto-fit, minmax(18rem, 1fr)); gap: 0.75rem; }
.obs-card {
  background: var(--surface);
  border: 1px solid var(--line-strong);
  border-inline-start: 3px solid var(--ink);
  border-radius: var(--radius-sm);
  padding: 0.85rem 1rem;
}
.obs-head { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: baseline; gap: 0.4rem; margin-bottom: 0.3rem; }
.obs-head h3 { font-size: 0.9rem; font-weight: 600; }
.obs-card p { margin: 0; font-size: 0.85rem; color: var(--ink-2); }

.status-pill, .tag-pill {
  display: inline-flex;
  align-items: center;
  padding: 0.15rem 0.5rem;
  border-radius: 999px;
  font-size: 0.72rem;
  font-weight: 550;
  border: 1px solid var(--line);
  background: var(--surface-2);
  color: var(--ink-2);
  white-space: nowrap;
}
.status-ok { color: var(--ink); border-color: var(--line-strong); }
.status-attention { color: var(--ink); border-color: var(--ink); background: var(--surface-2); }
.status-error { color: var(--bg); background: var(--ink); border-color: var(--ink); }

.tool-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 1rem;
}
@media (max-width: 780px) {
  .tool-grid { grid-template-columns: 1fr; }
}
.tool-card {
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: var(--radius);
  padding: 1rem 1.15rem;
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
  break-inside: avoid;
}
.tool-header {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 0.75rem;
  padding-bottom: 0.55rem;
  border-bottom: 1px solid var(--line);
}
.tool-header h3 { font-size: 0.975rem; font-weight: 600; }
.runtime { font-size: 0.75rem; }

.ref-list { display: flex; flex-direction: column; gap: 0.35rem; font-size: 0.8rem; }
.ref-item {
  display: flex;
  flex-direction: column;
  gap: 0.1rem;
  padding: 0.45rem 0.6rem;
  background: var(--surface-2);
  border-radius: var(--radius-sm);
}

.metric-grid {
  margin: 0;
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(9rem, 1fr));
  gap: 0.5rem 0.75rem;
  padding: 0.65rem 0.75rem;
  background: var(--surface-2);
  border-radius: var(--radius-sm);
}
.metric-grid dt { font-size: 0.72rem; color: var(--ink-3); }
.metric-grid dd { margin: 0.1rem 0 0; font-size: 0.825rem; font-weight: 600; }

.pca-bars { display: flex; flex-direction: column; gap: 0.35rem; }
.bar-row { display: grid; grid-template-columns: 2.5rem minmax(0, 1fr) 4.25rem; gap: 0.5rem; align-items: center; font-size: 0.78rem; }
.bar-track { height: 7px; border-radius: 999px; background: var(--surface-2); border: 1px solid var(--line); overflow: hidden; }
.bar-fill { display: block; height: 100%; }
.bar-value { text-align: right; color: var(--ink-2); }

.findings-list {
  margin: 0;
  padding-left: 1.15rem;
  font-size: 0.85rem;
  color: var(--ink);
}
.findings-list li + li { margin-top: 0.3rem; }
.limitations {
  margin-top: auto;
  padding-top: 0.55rem;
  border-top: 1px solid var(--line);
  font-size: 0.78rem;
  color: var(--ink-3);
}

.chip-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.4rem;
  margin-bottom: 0.85rem;
}
.chip-label { font-size: 0.75rem; color: var(--ink-3); margin-right: 0.2rem; }
.inline-chip {
  display: inline-flex;
  align-items: center;
  gap: 0.25rem;
  padding: 0.22rem 0.55rem;
  border-radius: var(--radius-sm);
  border: 1px solid var(--line);
  background: var(--surface);
  font-size: 0.78rem;
  text-decoration: none;
}
.inline-chip:hover { border-color: var(--line-strong); background: var(--surface-2); }

.evidence-group { scroll-margin-top: 3.5rem; }
.group-heading {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 0.75rem;
  margin-bottom: 0.65rem;
}
.group-heading h3 { font-size: 1.02rem; font-weight: 600; }
.figure-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(26rem, 1fr));
  gap: 1rem;
}
@media (max-width: 560px) {
  .figure-grid { grid-template-columns: 1fr; }
}
.evidence-figure {
  margin: 0;
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: var(--radius);
  overflow: hidden;
  display: flex;
  flex-direction: column;
  scroll-margin-top: 3.75rem;
  break-inside: avoid;
}
.evidence-figure.wide { grid-column: 1 / -1; }
.figure-head {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: flex-start;
  gap: 0.5rem 0.75rem;
  padding: 0.75rem 0.9rem;
  border-bottom: 1px solid var(--line);
}
.figure-title-group { min-width: 0; flex: 1 1 14rem; }
.figure-head h4 { font-size: 0.9rem; font-weight: 600; }
.figure-file { font-size: 0.72rem; overflow-wrap: anywhere; }
.meta-pills { display: flex; flex-wrap: wrap; gap: 0.35rem; margin-top: 0.3rem; }
.figure-mat { padding: 0.5rem; flex: 1; }
.figure-mat img {
  display: block;
  max-width: 100%;
  height: auto;
  object-fit: contain;
}
.evidence-figure figcaption {
  padding: 0.65rem 0.9rem;
  border-top: 1px solid var(--line);
  background: var(--surface);
}
.figure-desc { margin: 0; font-size: 0.8125rem; color: var(--ink-2); max-width: 78ch; }
.figure-unavailable {
  padding: 1.15rem 0.9rem;
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
  font-size: 0.85rem;
  color: var(--ink-2);
  background: var(--surface-2);
}

.compare-block + .compare-block { margin-top: 1rem; padding-top: 0.85rem; border-top: 1px solid var(--line); }
.compare-head { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 0.4rem; margin-bottom: 0.45rem; }
.compare-head h4 { font-size: 0.875rem; font-weight: 600; }

.table-wrapper {
  overflow: auto;
  max-inline-size: 100%;
  max-block-size: min(460px, 75vh);
  border: 1px solid var(--line);
  border-radius: var(--radius-sm);
  container-type: inline-size;
}
.data-table {
  width: 100%;
  border-collapse: separate;
  border-spacing: 0;
  font-size: 0.8125rem;
}
.data-table th, .data-table td {
  padding: 0.45rem 0.65rem;
  text-align: left;
  vertical-align: top;
  border-bottom: 1px solid var(--line);
}
.data-table thead th {
  position: sticky;
  inset-block-start: 0;
  z-index: 1;
  background: var(--surface-2);
  font-weight: 600;
  color: var(--ink-2);
  border-bottom: 1px solid var(--line-strong);
}
.data-table tbody tr:last-child th,
.data-table tbody tr:last-child td { border-bottom: 0; }
.kv-table tbody th { width: 38%; font-weight: 500; color: var(--ink-2); }
@container (width < 480px) {
  .data-table, .data-table thead, .data-table tbody, .data-table tr, .data-table th, .data-table td {
    display: block;
    width: auto;
  }
  .data-table thead { display: none; }
  .data-table tbody tr { padding: 0.5rem 0; border-bottom: 1px solid var(--line-strong); }
  .data-table tbody th, .data-table tbody td { border-bottom: 0; padding: 0.15rem 0.65rem; }
  .kv-table tbody th { width: auto; font-size: 0.75rem; color: var(--ink-3); }
}

.string-chart {
  display: flex;
  align-items: flex-end;
  gap: 2px;
  height: 76px;
  padding: 0.5rem;
  margin-bottom: 0.45rem;
  background: var(--surface-2);
  border: 1px solid var(--line);
  border-radius: var(--radius-sm);
}
.string-chart span {
  flex: 1;
  min-width: 2px;
  background: var(--ink-2);
  border-radius: 1px 1px 0 0;
}

.accordion { display: flex; flex-direction: column; gap: 0.5rem; }
.disclosure {
  border: 1px solid var(--line);
  border-radius: var(--radius);
  background: var(--surface);
  overflow: hidden;
}
.disclosure summary {
  list-style: none;
  display: flex;
  align-items: center;
  gap: 0.5rem;
  padding: 0.7rem 0.95rem;
  cursor: pointer;
  font-size: 0.875rem;
  font-weight: 600;
  background: var(--surface);
}
.disclosure summary::-webkit-details-marker { display: none; }
.disclosure summary::before {
  content: "";
  width: 0.45rem;
  height: 0.45rem;
  border-inline-end: 1.75px solid currentColor;
  border-block-end: 1.75px solid currentColor;
  transform: rotate(-45deg);
  flex-shrink: 0;
  margin-inline-end: 0.15rem;
}
.disclosure[open] > summary::before { transform: rotate(45deg); }
.disclosure[open] > summary { border-bottom: 1px solid var(--line); }
.disclosure-meta { margin-left: auto; font-size: 0.78rem; font-weight: 500; color: var(--ink-3); font-family: var(--mono); }
.disclosure-body { padding: 0.85rem 0.95rem; }
.disclosure::details-content {
  interpolate-size: allow-keywords;
  overflow: clip;
  contain: layout;
}
.disclosure:not([open])::details-content { block-size: 0; }
@media (prefers-reduced-motion: no-preference) {
  .disclosure summary::before { transition: transform 0.18s ease; }
  .disclosure::details-content {
    transition: block-size, content-visibility, display;
    transition-duration: 0.22s;
    transition-timing-function: ease-in-out;
    transition-behavior: allow-discrete;
  }
}

.tag-category + .tag-category { margin-top: 1rem; }

pre {
  margin: 0;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font: 12.5px/1.5 var(--mono);
  background: var(--surface-2);
  border: 1px solid var(--line);
  border-radius: var(--radius-sm);
  padding: 0.85rem 1rem;
  max-height: 36rem;
  overflow: auto;
}

.doc-footer {
  margin-top: 3rem;
  padding-top: 1.15rem;
  border-top: 1px solid var(--line);
  font-size: 0.8125rem;
  color: var(--ink-3);
}
.doc-footer p { margin: 0.25rem 0; max-width: 78ch; }

@media print {
  :root {
    color-scheme: light;
    --bg: #ffffff;
    --surface: #ffffff;
    --surface-2: #f4f4f5;
    --mat: #f4f4f5;
    --ink: #111111;
    --ink-2: #3f3f46;
    --ink-3: #52525b;
    --line: rgba(0, 0, 0, 0.18);
    --line-strong: rgba(0, 0, 0, 0.35);
    --checker-a: #f0f0f2;
    --checker-b: #ffffff;
  }
  .section-nav, .header-actions, .btn-secondary { display: none !important; }
  .page { max-width: none; padding: 0; }
  .report-section { padding-top: 1.25rem; }
  .specimen-mat img { max-height: 45vh; }
  pre { max-height: none; overflow: visible; }
  .table-wrapper { max-block-size: none; overflow: visible; }
  .evidence-figure, .tool-card, .obs-card, .panel { break-inside: avoid; }
}
`;

export async function collectPortableEvidence(analyses, fetchBlob = fetch, readBlob = imageDataUrl) {
  const files = Object.values(analyses || {}).flatMap((entry) =>
    (entry.evidence_files || []).map((file) => ({ ...file, tool: entry.label }))
  );
  return Promise.all(files.map(async (file) => {
    const { label, name, category, tool, description, unavailableReason, url, comparable, kind } = file;
    const item = { label: label || name || "Evidence", name, category, tool, description, comparable, kind };
    if (unavailableReason || !url) return { ...item, unavailableReason: unavailableReason || "No output was produced." };
    try {
      if (!url.startsWith("blob:")) throw new Error("Not a local evidence URL");
      const response = await fetchBlob(url);
      if (!response.ok) throw new Error("Evidence could not be read");
      const dataUrl = await readBlob(await response.blob());
      if (!isImageDataUrl(dataUrl)) throw new Error("Unsupported evidence format");
      return { ...item, dataUrl };
    } catch {
      return { ...item, unavailableReason: "Evidence could not be included in this export." };
    }
  }));
}

export function portableReport(imageDataUrl, filename, markdown, report, evidence = [], previewDataUrl = imageDataUrl, details = {}) {
  if (!isImageDataUrl(imageDataUrl)) {
    throw new Error("The original image cannot be embedded in this report.");
  }

  const safeReport = report && typeof report === "object" ? report : {};
  const meta = details.inspection?.metadata || {};
  const strings = details.inspection?.strings || null;
  const hashes = meta.hashes || safeReport.hashes || {};
  const perceptual = meta.perceptual_hashes || {};
  const dims = meta.dimensions || null;
  const format = meta.format || safeReport.format || null;
  const mime = meta.mime_type || null;
  const generatedAt = details.generatedAt || safeReport.generated_at || null;
  const name = escapeHtml(filename);
  const downloadFilename = escapeHtml(safeDownloadName(filename, "original_image"));
  const previewSrc = isImageDataUrl(previewDataUrl) ? previewDataUrl : imageDataUrl;

  const groupedEvidence = groupEvidence(evidence);
  const evidenceAnchorByName = new Map();
  let availableCount = 0;
  for (const group of groupedEvidence) {
    group.files.forEach((item, idx) => {
      const anchorId = `ev-${safeSlug(group.category)}-${idx}`;
      item.anchorId = anchorId;
      if (item.name && !evidenceAnchorByName.has(item.name)) evidenceAnchorByName.set(item.name, anchorId);
      if (isImageDataUrl(item.dataUrl || "")) availableCount++;
    });
  }

  const triage = safeReport.triage || {};
  const observations = Array.isArray(triage.observations) ? triage.observations : [];
  const fallbackEntries = Object.values(safeReport.analyses || details.analyses || {});
  const completedCount = Number.isFinite(triage.completed) ? triage.completed : fallbackEntries.filter((e) => e.status === "complete").length;
  const unavailableCount = Number.isFinite(triage.unavailable) ? triage.unavailable : fallbackEntries.filter((e) => e.status === "unavailable").length;
  const failedCount = Number.isFinite(triage.failed) ? triage.failed : fallbackEntries.filter((e) => e.status === "error").length;
  const hasTriage = Boolean(safeReport.triage || fallbackEntries.length);

  const hashRows = [
    ["SHA-256", hashes.sha256],
    ["SHA-1", hashes.sha1],
    ["MD5", hashes.md5],
    ["pHash", perceptual.phash],
    ["dHash", perceptual.dhash],
    ["aHash", perceptual.ahash],
  ].filter(([, value]) => Boolean(value));

  const identityPanel = `<div class="panel">
    <h3>Cryptographic and perceptual identity</h3>
    ${hashRows.length
      ? `<dl class="hash-list">${hashRows.map(([label, value]) => `<div class="hash-row"><dt>${escapeHtml(label)}</dt><dd>${escapeHtml(value)}</dd></div>`).join("")}</dl>`
      : `<p class="note">File hashes were not included in this export.</p>`}
    ${renderCompositionBar(meta)}
  </div>`;

  const metaLineBits = [
    format ? `<span>${escapeHtml(format)}</span>` : "",
    dims?.width && dims?.height ? `<span class="mono">${escapeHtml(dims.width)} × ${escapeHtml(dims.height)} px</span>` : "",
    Number.isFinite(meta.size_bytes) ? `<span class="mono">${escapeHtml(formatBytes(meta.size_bytes))}</span>` : "",
    generatedAt ? `<span>Generated <span class="mono">${escapeHtml(generatedAt)}</span></span>` : "",
  ].filter(Boolean).join("");

  const specimenCaption = [
    dims?.width && dims?.height ? `<span class="mono">${escapeHtml(dims.width)} × ${escapeHtml(dims.height)} px${formatAspect(dims.width, dims.height) ? ` · ${escapeHtml(formatAspect(dims.width, dims.height))}` : ""}</span>` : "",
    mime ? `<span class="mono">${escapeHtml(mime)}</span>` : "",
  ].filter(Boolean).join("");

  const overviewHtml = `<section id="overview" class="report-section" aria-labelledby="heading-overview">
    <h2 id="heading-overview">Overview</h2>
    <div class="hero-grid">
      <div class="specimen-card">
        <div class="specimen-mat">
          <img src="${previewSrc}" alt="Image preview: ${name}">
        </div>
        ${specimenCaption ? `<div class="specimen-caption">${specimenCaption}</div>` : ""}
      </div>
      <div class="stack">
        ${identityPanel}
        <div class="panel">
          <h3>Scope and handling</h3>
          <p class="note" style="margin-bottom:0">This offline file bundles the original image bytes, available evidence outputs, and recorded measurements. Anyone with this file can read or alter its contents. Observations support manual review and do not establish authenticity.</p>
        </div>
      </div>
    </div>
  </section>`;

  const observationsHtml = `<section id="observations" class="report-section" aria-labelledby="heading-observations">
    <h2 id="heading-observations">Review observations</h2>
    ${hasTriage || evidence.length ? `<dl class="triage-strip">
      <div class="triage-cell"><dt>Completed tools</dt><dd>${completedCount}</dd></div>
      <div class="triage-cell"><dt>Unavailable</dt><dd>${unavailableCount}</dd></div>
      <div class="triage-cell"><dt>Failed</dt><dd>${failedCount}</dd></div>
      <div class="triage-cell"><dt>Observations</dt><dd>${observations.length}</dd></div>
      <div class="triage-cell"><dt>Evidence images</dt><dd>${availableCount}</dd></div>
    </dl>` : ""}
    ${observations.length
      ? `<div class="obs-list">${observations.map((obs) => `<article class="obs-card"><div class="obs-head"><h3>${escapeHtml(obs.label || "Observation")}</h3>${obs.tool ? `<span class="tag-pill">${escapeHtml(obs.tool)}</span>` : ""}</div><p>${escapeHtml(obs.description || "")}</p></article>`).join("")}</div>`
      : `<p class="empty-note">Completed tools reported no review flags. Edits can leave no signal these checks detect.</p>`}
  </section>`;

  const metadataHtml = renderMetadataSection(meta, strings);
  const stegoHtml = renderStegoSection(safeReport.steganography);
  const analysesHtml = renderAnalysesSection(safeReport.analyses, details.analyses, evidenceAnchorByName);
  const evidenceHtml = renderEvidenceSection(groupedEvidence);

  const navItems = [
    ["#overview", "Overview"],
    ["#observations", "Observations"],
    metadataHtml ? ["#metadata", "Metadata"] : null,
    stegoHtml ? ["#steganography", "Steganography"] : null,
    analysesHtml ? ["#analyses", "Analyses"] : null,
    ["#evidence", "Evidence"],
    ["#raw-data", "Raw data"],
  ].filter(Boolean);

  const rawDataHtml = `<section id="raw-data" class="report-section" aria-labelledby="heading-raw">
    <h2 id="heading-raw">Archival reports</h2>
    <div class="accordion">
      <details class="disclosure">
        <summary><span>Markdown summary</span><span class="disclosure-meta">.md</span></summary>
        <div class="disclosure-body"><pre>${escapeHtml(markdown)}</pre></div>
      </details>
      <details class="disclosure">
        <summary><span>Complete structured report</span><span class="disclosure-meta">JSON</span></summary>
        <div class="disclosure-body"><pre>${escapeHtml(JSON.stringify(safeReport, null, 2))}</pre></div>
      </details>
    </div>
  </section>`;

  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light dark"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"><title>Image inspection: ${name}</title><style>${REPORT_CSS}</style></head><body><div class="page">
  <header class="doc-header">
    <div class="doc-title-group">
      <p class="doc-kicker">Image Forensics Studio offline report</p>
      <h1>${name}</h1>
      ${metaLineBits ? `<div class="doc-meta-line">${metaLineBits}</div>` : ""}
    </div>
    <div class="header-actions">
      <a class="btn-primary" href="${imageDataUrl}" download="${downloadFilename}">Download original image</a>
    </div>
  </header>
  <nav class="section-nav" aria-label="Report sections">${navItems.map(([href, label]) => `<a href="${href}">${escapeHtml(label)}</a>`).join("")}</nav>
  <main>
    ${overviewHtml}
    ${observationsHtml}
    ${metadataHtml}
    ${stegoHtml}
    ${analysesHtml}
    ${evidenceHtml}
    ${rawDataHtml}
  </main>
  <footer class="doc-footer">
    <p>Generated locally in your browser without sending file data to external services. Every embedded image and report field is static HTML with scripts and network requests blocked by Content Security Policy.</p>
    <p>Verify the original file's SHA-256 hash independently if chain of custody matters.</p>
  </footer>
</div></body></html>`;
}

export function imageDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error || new Error("Could not read the original image."));
    reader.onabort = () => reject(new Error("Reading the original image was cancelled."));
    reader.readAsDataURL(file);
  });
}

export function createPortableReportControl(button, status, download, readOriginal = imageDataUrl, renderPreviews = async () => []) {
  let current = { image: null, busy: false, message: "" };

  return (image, results) => {
    if (current.image !== image) {
      current.controller?.abort();
      current = { image, busy: false, message: "" };
    }
    const context = current;
    const hasReport = Boolean(image && results?.summary_md);
    button.disabled = !hasReport || context.busy;
    status.textContent = context.message;
    button.onclick = hasReport ? async () => {
      if (context.busy || current !== context) return;
      context.busy = true;
      context.controller = new AbortController();
      button.disabled = true;
      context.message = "Preparing portable report…";
      status.textContent = context.message;
      const snapshot = {
        filename: image.filename,
        inspection: image.inspection,
        summary_md: results.summary_md,
        report: results.report,
        analyses: results.analyses,
      };
      try {
        const source = image.file.slice(0, image.file.size, image.inspection.metadata.mime_type);
        const [original, evidence, previews, previewDataUrl] = await Promise.all([
          readOriginal(source), collectPortableEvidence(snapshot.analyses),
          renderPreviews(image, snapshot.analyses, context.controller.signal).catch((error) => [{
            label: "Supplemental previews",
            unavailableReason: error.message || String(error),
          }]),
          snapshot.inspection.previewBlob ? imageDataUrl(snapshot.inspection.previewBlob) : undefined,
        ]);
        for (const { blob, ...preview } of previews) {
          try {
            evidence.push(blob ? { ...preview, dataUrl: await imageDataUrl(blob) }
              : { ...preview, unavailableReason: preview.unavailableReason || "No image available." });
          } catch {
            evidence.push({ ...preview, unavailableReason: "Preview could not be embedded." });
          }
        }
        if (current !== context) return;
        const html = portableReport(original, snapshot.filename, snapshot.summary_md, snapshot.report, evidence, previewDataUrl, {
          inspection: snapshot.inspection,
          analyses: snapshot.analyses,
        });
        download(`${snapshot.filename}_forensics_report.html`, html);
        context.message = "Portable report downloaded.";
      } catch (error) {
        context.message = `Could not prepare portable report: ${error.message}`;
      } finally {
        context.controller.abort();
        context.controller = null;
        context.busy = false;
        if (current === context) {
          button.disabled = !button.onclick;
          status.textContent = context.message;
        }
      }
    } : null;
  };
}
