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
});

test("portable evidence includes local images and reports missing or revoked outputs safely", async () => {
  const analyses = { tool: { label: 'Tool <one>', evidence_files: [
    { label: 'Good <image>', url: 'blob:good' },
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
    filename: 'target.png', file: new Blob(['x']), inspection: { metadata: { mime_type: 'image/png' } },
  };
  const partial = { summary_md: 'Click-time findings', report: {} };
  const complete = { summary_md: 'Later findings', report: {} };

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
