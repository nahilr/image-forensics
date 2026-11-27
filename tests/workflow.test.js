import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { analyzeModule, buildReport, matchingResidualReferences } from "../src/static/js/local-mode.js";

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

test("reference sets preserve order, exclude matching bytes and dimensions, and cap the worker input", () => {
  const target = image("target");
  const candidates = [image("same", "target"), image("wrong-size", "other", 20, 40), image("comparison", "other", 50, 40, "compare")];
  for (let i = 0; i < 8; i++) candidates.push(image(String(i)));
  candidates.splice(4, 0, image("duplicate", "0"));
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
