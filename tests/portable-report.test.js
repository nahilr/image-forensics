import assert from "node:assert/strict";
import test from "node:test";
import { collectPortableEvidence, createPortableReportControl, portableReport } from "../src/static/js/portable-report.js";

test("portable report embeds image and safely displays untrusted report fields", () => {
  const html = portableReport("data:image/png;base64,YWJj", 'file"><script>', '</pre><script>', { finding: '<img src=x onerror=alert(1)>' });
  assert.match(html, /data:image\/png;base64,YWJj/);
  assert.match(html, /&lt;\/pre&gt;&lt;script&gt;/);
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /default-src 'none'/);
  assert.match(html, /name="color-scheme" content="light dark"/);
  assert.match(html, /prefers-color-scheme: dark/);
  assert.match(html, /@media print/);
  assert.match(html, /text-wrap: balance/);
  assert.match(html, /container-type: inline-size/);
});

test("portable report renders rich metadata, structure, metrics, steganography, and categorized evidence safely", () => {
  const inspection = {
    metadata: {
      format: "JPEG",
      mime_type: "image/jpeg",
      size_bytes: 10000,
      dimensions: { width: 1200, height: 800 },
      image_end_found: true,
      trailing_bytes: 128,
      trailing_payload_type: "ZIP <archive>",
      container_layout: {
        image: 8000,
        metadata: 1200,
        count: 2,
        chunks: [
          { type: "IHDR", offset: 8, length: 13 },
          { type: "tEXt", offset: 33, length: 24 },
        ],
      },
      camera: "TestCam <X1>",
      software: "Editor Pro",
      date_original: "2026:01:02 03:04:05",
      date_modified: "2026:01:02 04:00:00",
      capture_time_utc: "2026-01-02T03:04:05.000Z",
      orientation: 6,
      gps: { formatted: "12.345678, -98.765432" },
      c2pa_present: true,
      c2pa_details: { segments: 2, bytes: 400 },
      hashes: { sha256: "abc256", sha1: "abc1", md5: "abc5" },
      perceptual_hashes: { phash: "0123456789abcdef", dhash: "fedcba9876543210", ahash: "0011223344556677" },
      jpeg_structure: {
        coding_mode: "Progressive DCT",
        subsampling: "4:2:0",
        component_count: 3,
        scan_count: 10,
        dht_count: 4,
        restart_interval: 64,
        estimated_quality: 88,
        estimated_quality_chroma: 85,
        mpf_present: false,
        app_segments: ["APP0 (JFIF)", "APP1 (EXIF)"],
        comments: ["CREATOR: <script>bad</script>"],
        marker_count: 42,
        markers: [{ marker: "D8", offset: 0 }],
      },
      service_info: { candidates: ["Adobe imaging pipeline"], signals: ["Contains APP13"] },
      ai_provenance: [
        { source: "XMP.Iptc4xmpExt.DigitalSourceType", label: "Composite synthetic", evidence: "compositeSynthetic", confidence: "metadata_declaration" },
      ],
      raw_tags: {
        "ifd0.Artist": "Alice",
        "XMP.dc.creator": "Bob",
        "exif.ISO": 400,
        "icc.ProfileDescription": "Display P3",
      },
    },
    strings: {
      total_extracted: 15,
      flagged_count: 1,
      jpeg_marker_counts: { soi: 2, eoi: 2 },
      distribution: [1, 4, 2, 0, 8],
      sample_strings: [{ text: "Adobe <Photoshop>", marker: "photoshop" }],
    },
  };
  const analyses = {
    statistical: {
      key: "statistical",
      label: "Frequency analysis",
      status: "complete",
      seconds: 0.42,
      findings: ["Luminance entropy: 7.123 bits."],
      limitations: ["Scene structure affects statistics."],
      references: [],
      metrics: {
        analyzed_width: 1200,
        analyzed_height: 800,
        entropy_bits: { luminance: 7.123, red: 7.1, green: 7.0, blue: 6.9 },
        mean_neighbor_difference: 4.567,
        fft: { peak_count: 12, jpeg_grid_strength_horizontal: 2.34, jpeg_grid_strength_vertical: 1.98 },
        pca: { variance_pct: [88.5, 9.2, 2.3] },
      },
      evidence_files: [{ name: "browser_2d_fft_spectrum.png", label: "2D FFT spectrum" }],
    },
    ela: {
      key: "ela",
      label: "Error level analysis",
      status: "complete",
      seconds: 0.18,
      findings: ["Mean RGB difference: 3.210."],
      limitations: ["Browser encoder dependent."],
      references: [],
      metrics: { available: true, jpeg_quality: 0.9, mean_difference: 3.21, p95_difference: 8.4, max_difference: 42, stddev_difference: 2.5, analyzed_width: 1200, analyzed_height: 800 },
      evidence_files: [],
    },
  };
  const report = {
    image_name: "specimen.jpg",
    format: "JPEG",
    generated_at: "2026-12-22T18:00:00.000Z",
    hashes: inspection.metadata.hashes,
    triage: {
      completed: 2,
      unavailable: 0,
      failed: 0,
      observations: [{ id: "trailing_data", label: "Bytes after terminator", description: "128 trailing bytes.", tool: "Metadata" }],
    },
    steganography: {
      structure: { trailing: 128, warnings: ["Trailing <warning>"] },
      stats: [["Blue LSB chi²/dof", "1.02"]],
      extractions: { range: { action: "range", offset: 9872, size: 128, sha256: "deadbeef" } },
    },
    analyses,
  };
  const evidence = [
    { label: "Baseline ELA difference", name: "baseline_ela_difference.png", category: "Recompression", tool: "Error level analysis", kind: "difference", description: "ELA diff", dataUrl: "data:image/png;base64,QQ==" },
    { label: "2D FFT spectrum", name: "browser_2d_fft_spectrum.png", category: "Frequency Analysis", tool: "Frequency analysis", kind: "map", description: "Log spectrum", dataUrl: "data:image/png;base64,Qg==" },
    { label: "Skipped map", name: "skipped.png", category: "Frequency Analysis", tool: "Frequency analysis", unavailableReason: "Not applicable" },
  ];

  const html = portableReport("data:image/jpeg;base64,YWJj", "specimen.jpg", "# Summary", report, evidence, "data:image/jpeg;base64,YWJj", { inspection, analyses });

  // Header & identity
  assert.match(html, /specimen\.jpg/);
  assert.match(html, /abc256/);
  assert.match(html, /0123456789abcdef/);
  assert.match(html, /Byte composition/);
  assert.match(html, /Scan data/);
  assert.match(html, /ZIP &lt;archive&gt;/);

  // Observations & triage
  assert.match(html, /Bytes after terminator/);
  assert.match(html, /128 trailing bytes\./);

  // Metadata, JPEG structure, AI provenance, cross-source diff, chunks, strings
  assert.match(html, /TestCam &lt;X1&gt;/);
  assert.match(html, /Rotate 90° CW \(6\)/);
  assert.match(html, /12\.345678, -98\.765432/);
  assert.match(html, /Progressive DCT/);
  assert.match(html, /4:2:0/);
  assert.match(html, /CREATOR: &lt;script&gt;bad&lt;\/script&gt;/);
  assert.match(html, /Composite synthetic/);
  assert.match(html, /Different text/);
  assert.match(html, /Display P3/);
  assert.match(html, /Container chunks/);
  assert.match(html, /Adobe &lt;Photoshop&gt;/);
  assert.match(html, /string-chart/);

  // Steganography
  assert.match(html, /Steganography inspection/);
  assert.match(html, /Trailing &lt;warning&gt;/);
  assert.match(html, /deadbeef/);

  // Structured tool metrics & PCA bars
  assert.match(html, /pca-bars/);
  assert.match(html, /88\.50%/);
  assert.match(html, /7\.100 bits/);
  assert.match(html, /Q90/);
  assert.match(html, /3\.210/);

  // Categorized evidence gallery ordering (Frequency Analysis before Recompression, available before unavailable)
  const fftIndex = html.indexOf("2D FFT spectrum");
  const skippedIndex = html.indexOf("Skipped map");
  const elaIndex = html.indexOf("Baseline ELA difference");
  assert.ok(fftIndex > 0 && elaIndex > fftIndex);
  assert.ok(skippedIndex > html.indexOf('id="ev-frequency-analysis-0"'));
  assert.match(html, /href="#ev-frequency-analysis-0"/);
  assert.match(html, /browser_2d_fft_spectrum\.png/);
  // Evidence data URLs must not be duplicated into download href attributes.
  assert.equal(html.split("data:image/png;base64,Qg==").length - 1, 1);
  assert.equal(html.split("data:image/png;base64,QQ==").length - 1, 1);
  assert.doesNotMatch(html, /<script>/);
});

test("portable evidence includes local images and reports missing or revoked outputs safely", async () => {
  const analyses = { tool: { label: 'Tool <one>', evidence_files: [
    { label: 'Good <image>', name: 'good.png', category: 'Copy-move', kind: 'overlay', comparable: true, url: 'blob:good' },
    { label: 'Unavailable', unavailableReason: 'Not applicable <here>' },
    { label: 'Revoked', url: 'blob:revoked' },
    { label: 'External', url: 'https://example.com/image.png' },
  ] } };
  const requested = [];
  const evidence = await collectPortableEvidence(analyses, async (url) => {
    requested.push(url);
    if (url === 'blob:revoked') throw new Error('revoked');
    return { ok: true, blob: async () => new Blob(['x'], { type: 'image/png' }) };
  }, async () => 'data:image/png;base64,eA==');
  assert.deepEqual(requested, ['blob:good', 'blob:revoked']);
  assert.equal(evidence[0].dataUrl, 'data:image/png;base64,eA==');
  assert.equal(evidence[0].category, 'Copy-move');
  assert.equal(evidence[0].comparable, true);
  assert.equal(evidence[1].unavailableReason, 'Not applicable <here>');
  assert.match(evidence[2].unavailableReason, /could not be included/);
  const html = portableReport('data:image/png;base64,eA==', 'file', '', {}, evidence);
  assert.match(html, /Good &lt;image&gt;/);
  assert.match(html, /Tool &lt;one&gt;/);
  assert.match(html, /Not applicable &lt;here&gt;/);
  assert.match(html, /Evidence could not be included/);
  assert.doesNotMatch(html, /https:\/\/example.com/);
});

test("portable report rejects unsupported and malformed data URLs", () => {
  for (const source of ['data:image/svg+xml;base64,YWJj', 'data:image/png;base64,YWJj" onerror="alert(1)', 'https://example.com/image.png']) {
    assert.throws(() => portableReport(source, 'x', '', {}), /cannot be embedded/);
  }
});

test("portable export retains its click-time report across progressive analysis updates", async () => {
  const button = {};
  const status = {};
  const downloads = [];
  let finishReading;
  const render = createPortableReportControl(button, status,
    (name, html) => downloads.push({ name, html }),
    () => new Promise((resolve) => { finishReading = resolve; }));
  const image = {
    filename: 'target.png', file: new Blob(['x']), inspection: { metadata: { mime_type: 'image/png', hashes: { sha256: 'hash-a' } } },
  };
  const partial = { summary_md: 'Click-time findings', report: { analyses: {} }, analyses: {} };
  const complete = { summary_md: 'Later findings', report: { analyses: {} }, analyses: {} };

  render(image, partial);
  const exportJob = button.onclick();
  render(image, complete);
  assert.equal(button.disabled, true);
  assert.match(status.textContent, /Preparing/);
  await button.onclick();
  finishReading('data:image/png;base64,eA==');
  await exportJob;

  assert.equal(downloads.length, 1);
  assert.equal(downloads[0].name, 'target.png_forensics_report.html');
  assert.match(downloads[0].html, /Click-time findings/);
  assert.match(downloads[0].html, /hash-a/);
  assert.doesNotMatch(downloads[0].html, /Later findings/);
  assert.equal(button.disabled, false);
  assert.match(status.textContent, /downloaded/);

  const previousTargetJob = button.onclick();
  render({ ...image, filename: 'different.png' }, complete);
  finishReading('data:image/png;base64,eA==');
  await previousTargetJob;
  assert.equal(downloads.length, 1);
  assert.equal(status.textContent, '');
  assert.equal(button.disabled, false);
});
