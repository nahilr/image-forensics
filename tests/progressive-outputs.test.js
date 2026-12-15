import assert from "node:assert/strict";
import test from "node:test";
import { analyzeModule, buildReport, releaseEvidence } from "../src/static/js/local-mode.js";
import { statisticalOutputs } from "../src/static/js/statistical-outputs.js";

function startAnalysis(t) {
  let worker;
  const previous = globalThis.Worker;
  globalThis.Worker = class {
    postMessage({ id }) { this.id = id; worker = this; }
    terminate() {}
  };
  t.after(() => {
    if (previous) globalThis.Worker = previous;
    else delete globalThis.Worker;
  });
  const controller = new AbortController();
  const updates = [];
  const done = analyzeModule("statistical", { file: new Blob() }, [], controller.signal, undefined,
    (name, partial) => updates.push({ name, partial }));
  const send = data => worker.onmessage({ data: { id: worker.id, ...data } });
  const file = { ...statisticalOutputs.fft, blob: new Blob(["spectrum"]) };
  const metrics = {
    analyzed_width: 32, analyzed_height: 32, entropy_bits: { luminance: 4 },
    mean_neighbor_difference: 1, fft: { spike_count: 2 },
  };
  send({ type: "progress", output: file.name });
  send({ type: "progress", file, metrics });
  return { updates, done, send, controller, file, metrics };
}

test("statistics exposes completed evidence before the next stage and retains its URL", async t => {
  const { updates, done, send, file, metrics } = startAnalysis(t);
  send({ type: "progress", output: statisticalOutputs.radial.name });
  assert.equal(updates[0].name, file.name);
  assert.equal(updates[2].name, statisticalOutputs.radial.name);
  const partial = updates[1].partial;
  assert.equal(partial.metrics.fft.spike_count, 2);
  const url = partial.evidence_files[0].url;
  assert.equal(await (await fetch(url)).text(), "spectrum");
  send({ type: "result", metrics, evidence_files: [file] });
  const final = await done;
  t.after(() => releaseEvidence(final));
  assert.equal(final.status, "complete");
  assert.equal(final.evidence_files.length, 1);
  assert.equal(final.evidence_files[0].url, url);
  assert.deepEqual(final.findings, partial.findings);
});

test("cancelling a partial analysis releases streamed evidence", async t => {
  const { updates, done, controller } = startAnalysis(t);
  const url = updates[1].partial.evidence_files[0].url;
  controller.abort();
  await assert.rejects(done, { name: "AbortError" });
  await assert.rejects(fetch(url));
});

test("basic statistics identify the skipped ghost sweep in both report formats", async t => {
  const { done, send, file, metrics } = startAnalysis(t);
  send({
    type: "result",
    metrics: { ...metrics, ghost: { status: "not_run", reason: "Run full statistical checks." } },
    evidence_files: [file],
  });
  const result = await done;
  t.after(() => releaseEvidence(result));
  const { report, summary_md } = buildReport({ filename: "test.jpg" }, { statistical: result });
  assert.equal(report.analyses.statistical.metrics.ghost.status, "not_run");
  assert.match(summary_md, /JPEG ghost sweep: Not run/);
});

test("statistical review flags annotate strong results while weak results still have evidence", async t => {
  const { done, send, file, metrics } = startAnalysis(t);
  send({ type: "result", evidence_files: [file], metrics: {
    ...metrics,
    bag: { available: true, strength: 1.4, mismatched_blocks_pct: 20 },
    dct: { available: true, leading_period: 2, periodicity_ratio: 2, periodicity_bands_eligible: 3,
      periodicity_scores: [{ period: 2, supporting_bands: 3 }] },
    ghost: { available: true, tested_grid_offsets: [[0, 0]], measured_blocks: 1, candidate_grid_offset: [0, 0],
      dominant_quality: 80, foreign_quality: 70, largest_cluster: 1, mean_dip_depth: 0.1 },
  } });
  const result = await done;
  t.after(() => releaseEvidence(result));
  assert.deepEqual(result.observations.map(({ id }) => id), ["double_jpeg_periodicity", "grid_variation"]);
  assert.match(result.findings.join(" "), /minimum covers 1 block/);
  assert.ok(result.evidence_files[0].url);
});
