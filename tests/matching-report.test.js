import assert from "node:assert/strict";
import test from "node:test";
import { analyzeModule, releaseEvidence } from "../src/static/js/local-mode.js";

test("pairwise overlays identify descriptor candidates and fitted inliers", async (t) => {
  const image = { file: new Blob(), inspection: { metadata: {} } };
  const candidates = { geometry_status: "no_supported_fit", matched_descriptors: 8, overlay_drawn_matches: 8 };
  const inliers = {
    ...candidates,
    geometry_status: "supported",
    geometric_inliers: 6,
    overlay_drawn_matches: 6,
    target_inlier_bbox_fraction: 0.25,
    reference_inlier_bbox_fraction: 0.5,
  };
  let metrics = candidates;
  const previousWorker = globalThis.Worker;
  t.after(() => {
    if (previousWorker) globalThis.Worker = previousWorker;
    else delete globalThis.Worker;
  });
  globalThis.Worker = class {
    postMessage({ id }) {
      queueMicrotask(() => this.onmessage({ data: { id, type: "result", metrics, evidence: new Blob() } }));
    }
    terminate() {}
  };

  const signal = new AbortController().signal;
  const candidateReport = await analyzeModule("keypoint-pairwise", image, [image], signal);
  t.after(() => releaseEvidence(candidateReport));
  assert.match(candidateReport.evidence_files[0].label, /descriptor candidates/);
  assert.match(candidateReport.findings.join(" "), /No homography/);

  metrics = inliers;
  const fittedReport = await analyzeModule("keypoint-pairwise", image, [image], signal);
  t.after(() => releaseEvidence(fittedReport));
  assert.match(fittedReport.evidence_files[0].label, /homography inliers/);
  assert.match(fittedReport.findings.join(" "), /25.0% of the target and 50.0% of the reference/);
});
