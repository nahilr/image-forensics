import test from "node:test";
import assert from "node:assert/strict";
import { setImmediate as turn } from "node:timers/promises";
import { analysisSlots, AnalysisQueue } from "../src/static/js/analysis-queue.js";

test("full-resolution job concurrency uses both hardware and image dimensions", () => {
  const small = { width: 1200, height: 900 };
  const desktop = { hardwareConcurrency: 8, deviceMemory: 8 };
  assert.equal(analysisSlots(small, desktop), 3);
  assert.equal(analysisSlots(small, { ...desktop, hardwareConcurrency: 3 }), 2);
  assert.equal(analysisSlots(small, { ...desktop, deviceMemory: 2 }), 1);
  assert.equal(analysisSlots({ width: 4000, height: 3000 }, desktop), 1);
  assert.equal(analysisSlots(undefined, desktop), 1);
});

test("held statistics cannot block later checks or manual reruns", async () => {
  const held = Promise.withResolvers();
  const started = [];
  const failed = [];
  const queue = new AnalysisQueue(2, async key => {
    started.push(key);
    if (key === "statistical") await held.promise;
    if (key === "keypoint") throw new Error("isolated worker failure");
  }, (key, error) => { if (error) failed.push(key); });
  queue.enqueue(["metadata", "ela", "statistical", "keypoint", "shadow"]);
  assert.equal(queue.runningKeys.size, 2);
  await turn();
  assert.deepEqual(started, ["metadata", "ela", "statistical", "keypoint", "shadow"]);
  assert.deepEqual(failed, ["keypoint"]);
  assert.equal(queue.completed.size, 4);
  queue.enqueue(["statistical", "shadow", "shadow"]);
  await turn();
  assert.deepEqual(started.slice(5), ["shadow"]);
  assert.equal(queue.total, 5);
  held.resolve();
  await turn();
  assert.equal(queue.completed.size, 5);
  assert.equal(queue.runningKeys.size, 0);
});

test("one-slot scheduling completes the other checks before the expensive sweep", async () => {
  const seen = [];
  const queue = new AnalysisQueue(1, async key => seen.push(key), () => {});
  queue.enqueue(["jpeg-compression", "statistical", "keypoint", "shadow"]);
  await turn();
  assert.deepEqual(seen, ["statistical", "keypoint", "shadow", "jpeg-compression"]);
});

test("restarting copy-move leaves other workers alive and target changes abort the queue", async () => {
  const runs = [];
  const queue = new AnalysisQueue(2, (key, signal) => new Promise((resolve, reject) => {
    runs.push({ key, signal });
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  }), () => {});
  queue.enqueue(["statistical", "keypoint"]);
  queue.restart("keypoint");
  await turn();
  assert.equal(runs[0].signal.aborted, false);
  assert.equal(runs[1].signal.aborted, true);
  assert.equal(runs[2].key, "keypoint");
  queue.enqueue(["shadow"]);
  queue.cancel();
  await turn();
  assert.ok(runs.every(r => r.signal.aborted));
  assert.equal(runs.length, 3);
  assert.equal(queue.runningKeys.size, 0);
  assert.equal(queue.pending.size, 0);
});

test("a silent statistics worker times out independently while a sibling remains active", async t => {
  const { analyzeModule } = await import("../src/static/js/local-mode.js");
  const workers = new Map();
  const previous = globalThis.Worker;
  globalThis.Worker = class {
    postMessage({ key, id }) { this.id = id; workers.set(key, this); }
    terminate() { this.stopped = true; }
  };
  t.after(() => {
    if (previous) globalThis.Worker = previous;
    else delete globalThis.Worker;
  });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const target = { file: new Blob(["test"]) };
  const results = {};
  const queue = new AnalysisQueue(2, async (key, signal) => {
    results[key] = await analyzeModule(key, target, [], signal);
  }, () => {});
  queue.enqueue(["statistical"]);
  t.mock.timers.tick(1000);
  queue.enqueue(["shadow"]);
  t.mock.timers.tick(299000);
  await turn();
  assert.equal(results.statistical.status, "error");
  assert.match(results.statistical.findings[0], /timed out/);
  assert.equal(workers.get("statistical").stopped, true);
  assert.equal(workers.get("shadow").stopped, undefined);
  assert.equal(queue.runningKeys.has("shadow"), true);
  queue.cancel();
  await turn();
});
