import test from "node:test";
import assert from "node:assert/strict";
import { setToolBusy, syncTabBusy } from "../src/static/js/tool-activity.js";

test("sidebar activity distinguishes matching modes and waits for overlapping checks", (t) => {
  const tabs = new Map(["metadata", "keypoint-copy-move", "keypoint-pairwise"].map(id => [
    "nav-tab-" + id, {
      id: "nav-tab-" + id,
      setAttribute(name, value) { this[name] = value; },
      removeAttribute(name) { delete this[name]; },
    },
  ]));
  globalThis.document = { getElementById: id => tabs.get(id) };
  t.after(() => { delete globalThis.document; });
  const busy = id => tabs.get("nav-tab-" + id)["aria-busy"];

  setToolBusy("keypoint", true);
  assert.equal(busy("keypoint-copy-move"), "true");
  assert.equal(busy("keypoint-pairwise"), undefined);
  setToolBusy("keypoint", false);
  setToolBusy("keypoint-pairwise", true);
  assert.equal(busy("keypoint-copy-move"), undefined);
  assert.equal(busy("keypoint-pairwise"), "true");
  setToolBusy("keypoint-pairwise", false);

  setToolBusy("metadata", true);
  setToolBusy("metadata", true, "color");
  setToolBusy("metadata", false);
  assert.equal(busy("metadata"), "true");
  setToolBusy("metadata", false, "color");
  assert.equal(busy("metadata"), undefined);
});

test("output tabs follow worker stages, rebuilds and concurrent previews", (t) => {
  const tabs = new Map();
  function create(id) {
    const tab = {
      id,
      setAttribute(name, value) { this[name] = value; },
      removeAttribute(name) { delete this[name]; },
    };
    tabs.set(id, tab);
    return tab;
  }
  globalThis.document = { getElementById: id => tabs.get(id) };
  t.after(() => { delete globalThis.document; });
  const row = create("nav-tab-statistical");
  const fft = create("fft");
  const preview = create("preview");
  setToolBusy("statistical", true, "analysis", ["fft"]);
  setToolBusy("statistical", true, "pca", ["preview"]);
  assert.equal(fft["aria-busy"], "true");
  setToolBusy("statistical", true, "analysis", ["ghost"]);
  assert.equal(fft["aria-busy"], undefined);
  const ghost = create("ghost");
  syncTabBusy(ghost);
  assert.equal(ghost["aria-busy"], "true");
  setToolBusy("statistical", false);
  assert.equal(ghost["aria-busy"], undefined);
  assert.equal(preview["aria-busy"], "true");
  assert.equal(row["aria-busy"], "true");
  setToolBusy("statistical", false, "pca");
  assert.equal(row["aria-busy"], undefined);
});
