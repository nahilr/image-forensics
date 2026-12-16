import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { analyzeModule, buildReport, groupEvidenceFiles, matchingResidualReferences, residualReferencePlan, targetReferences } from "../src/static/js/local-mode.js";

const exec = promisify(execFile);
function image(id, hash = id, width = 50, height = 40, role = "prnu") {
  return {
    id,
    filename: `${id}.png`,
    role,
    file: new File([], `${id}.png`),
    inspection: { metadata: { format: "PNG", dimensions: { width, height }, hashes: { sha256: hash } } },
  };
}

test("targets own independent comparison and noise inputs, even for identical files", () => {
  const a = image("a", "a", 50, 40, "suspect");
  const b = { ...a, id: "b" };
  const noiseA = { ...image("one", "shared"), targetId: a.id };
  const noiseB = { ...image("two", "shared"), targetId: b.id };
  const pair = { ...image("pair"), role: "compare", targetId: b.id };
  const images = [a, b, image("legacy"), noiseA, noiseB, pair];
  assert.deepEqual(targetReferences(null, images), []);
  assert.deepEqual(targetReferences(a, images), [noiseA]);
  assert.deepEqual(targetReferences(b, images), [noiseB, pair]);
  assert.deepEqual(matchingResidualReferences(a, images), [noiseA]);
  assert.deepEqual(matchingResidualReferences(b, images), [noiseB]);
});

test("reference sets preserve order, exclude matching bytes and dimensions, and cap the worker input", () => {
  const target = image("target");
  const candidates = [image("same", "target"), image("wrong-size", "other", 20, 40), image("comparison", "other", 50, 40, "compare")];
  for (let i = 0; i < 8; i++) candidates.push(image(String(i)));
  candidates.splice(4, 0, image("duplicate", "0"));
  for (const candidate of candidates) candidate.targetId = target.id;
  const plan = residualReferencePlan(target, candidates);
  assert.deepEqual(plan.map(entry => entry.reason ?? entry.index), [
    "Identical to target", "Requires 50 × 40", 0, "Duplicate reference", 1, 2, 3, 4, 5,
    "Six-reference limit", "Six-reference limit",
  ]);
  assert.deepEqual(matchingResidualReferences(target, candidates).map(({ id }) => id), ["0", "1", "2", "3", "4", "5"]);
});

test("reports preserve observations and unavailable outcomes without browser object URLs", async () => {
  const target = image("one\n# fake heading");
  target.inspection.metadata.trailing_bytes = 4;
  const signal = new AbortController().signal;
  const metadata = await analyzeModule("metadata", target, [], signal);
  metadata.evidence_files.push({ name: "proof.png", url: "blob:local-only", label: "Thumbnail" });
  const pairwise = await analyzeModule("keypoint-pairwise", target, [], signal);
  const { report, summary_md: markdown } = buildReport(target, { metadata, "keypoint-pairwise": pairwise });

  assert.equal(pairwise.status, "unavailable");
  assert.equal(report.triage.completed, 1);
  assert.equal(report.triage.unavailable, 1);
  assert.equal(report.triage.observations[0].id, "trailing_data");
  assert.deepEqual(report.analyses.metadata.evidence_files, [{ name: "proof.png", label: "Thumbnail" }]);
  assert.doesNotMatch(JSON.stringify(report), /blob:|score|verdict/i);
  assert.doesNotMatch(markdown, /\n# fake heading/);
});

test("grouped evidence follows the canonical category order and lists unavailable outputs last", () => {
  const groups = groupEvidenceFiles([
    { name: "lsb.png", label: "LSB", category: "Bit-Plane Analysis", url: "blob:x" },
    { name: "fft.png", label: "FFT", category: "Frequency Analysis", url: "blob:x" },
    { name: "bag-flat.png", label: "A grid", category: "Compression Grid", url: null, unavailableReason: "JPEG only" },
    { name: "bag.png", label: "B grid", category: "Compression Grid", url: "blob:x" },
    { name: "pca.png", label: "PCA", category: "Color Decomposition", url: "blob:x" },
  ]);
  assert.deepEqual(groups.map(({ category }) => category), [
    "Frequency Analysis", "Color Decomposition", "Compression Grid", "Bit-Plane Analysis",
  ]);
  assert.deepEqual(groups[2].files.map(({ label }) => label), ["B grid", "A grid"]);
});

test("the report keeps output metadata and groups it in the Markdown summary", () => {
  const target = image("grouped");
  const statistical = {
    key: "statistical",
    label: "Image statistics",
    status: "complete",
    findings: [],
    limitations: [],
    observations: [],
    references: [],
    evidence_files: [
      {
        name: "fft.png", label: "FFT", category: "Frequency Analysis", kind: "spectrum",
        description: "Global frequency spectrum.", url: "blob:local-only", comparable: false,
      },
      {
        name: "lsb.png", label: "LSB", category: "Bit-Plane Analysis", kind: "bitplane",
        description: "Least-significant-bit planes.", url: null, comparable: false,
        unavailableReason: "Requires an 8-bit truecolor PNG.",
      },
    ],
  };
  const { report, summary_md: markdown } = buildReport(target, { statistical });
  assert.deepEqual(report.analyses.statistical.evidence_files, [
    {
      name: "fft.png", label: "FFT", category: "Frequency Analysis", kind: "spectrum",
      description: "Global frequency spectrum.",
    },
    {
      name: "lsb.png", label: "LSB", category: "Bit-Plane Analysis", kind: "bitplane",
      description: "Least-significant-bit planes.", unavailableReason: "Requires an 8-bit truecolor PNG.",
    },
  ]);
  assert.match(markdown, /#### Outputs/);
  assert.match(markdown, /Frequency Analysis/);
  assert.match(markdown, /unavailable: Requires an 8-bit truecolor PNG\./);
  assert.doesNotMatch(markdown, /blob:/);
});

test("switching targets aborts the running worker and a worker error stays local to its result", async (t) => {
  let instance;
  const previousWorker = globalThis.Worker;
  globalThis.Worker = class {
    constructor(url) {
      this.url = url;
      instance = this;
    }
    postMessage({ id, key }) {
      this.id = id;
      this.key = key;
    }
    terminate() { this.terminated = true; }
  };
  t.after(() => {
    if (previousWorker) globalThis.Worker = previousWorker;
    else delete globalThis.Worker;
  });
  const target = image("target");
  const controller = new AbortController();
  const pending = analyzeModule("keypoint", target, [], controller.signal);
  assert.equal(instance.key, "keypoint");
  assert.match(instance.url.pathname, /local-analysis\.worker\.js$/);
  controller.abort();
  await assert.rejects(pending, { name: "AbortError" });
  assert.equal(instance.terminated, true);

  const failed = analyzeModule("ela", target, [], new AbortController().signal);
  instance.onmessage({ data: { id: instance.id, type: "error", message: "Encoding failed" } });
  const result = await failed;
  assert.equal(result.status, "error");
  assert.deepEqual(result.findings, ["Encoding failed"]);
  assert.equal(instance.terminated, true);
});

test("a change to a same-name static asset changes the offline cache revision", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "forensics-worker-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(join(dir, "dist"));
  const page = join(dir, "dist", "index.html");
  const worker = fileURLToPath(new URL("../scripts/write-service-worker.mjs", import.meta.url));
  const build = async (content) => {
    await writeFile(page, content);
    await exec(process.execPath, [worker], { cwd: dir });
    return readFile(join(dir, "dist", "sw.js"), "utf8");
  };
  const first = await build("<p>first</p>");
  assert.equal(await build("<p>first</p>"), first);
  assert.notEqual(await build("<p>second</p>"), first);
});

test("steganography report preserves a snapshot of successful measurements", () => {
  const target = image("carrier");
  target.stego = {
    structure: {trailing:0,warnings:[]}, stats:[["RS","indeterminate"]],
    extractions:{steghide:{action:"steghide",encryption:"none",checksumVerified:true,size:123,sha256:"abc"}},
  };
  const {report,summary_md} = buildReport(target,{});
  assert.match(summary_md,/CRC verified.*123 bytes, SHA-256 abc/);
  assert.match(summary_md,/RS: indeterminate/);
  target.stego.extractions.steghide.size = 0;
  assert.equal(report.steganography.extractions.steghide.size,123);
});
