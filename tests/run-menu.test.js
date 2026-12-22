import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("Run analysis split button exposes accessible popover menu with run-all and module actions", async () => {
  const html = await readFile(new URL("../src/static/index.html", import.meta.url), "utf8");
  const splitMatch = html.match(/<div class="ribbon-run-split">[\s\S]*?<\/div>\s*<div id="ribbon-progress-container"/);
  assert.ok(splitMatch, "split button wrapper should sit before progress indicator");
  const markup = splitMatch[0];

  assert.match(markup, /id="btn-run-all"/);
  assert.match(markup, /id="btn-run-menu-toggle"[^>]*popovertarget="run-analysis-menu"/);
  assert.match(markup, /id="btn-run-menu-toggle"[^>]*aria-haspopup="menu"/);
  assert.match(markup, /id="btn-run-menu-toggle"[^>]*aria-expanded="false"/);
  // Popover must immediately follow its trigger so no implicit aria-details is created.
  assert.match(markup, /<\/button>\s*<div id="run-analysis-menu" class="run-analysis-menu" popover="auto">/);
  assert.match(markup, /<div focusgroup="menu nomemory" aria-labelledby="btn-run-menu-toggle">/);
  assert.doesNotMatch(markup, /role="menu"/);
  assert.doesNotMatch(markup, /role="menuitem"/);
  assert.match(markup, /data-run-action="all-available"/);
  assert.match(markup, /data-run-action="quick"/);
  for (const mod of ["metadata", "ela", "statistical", "jpeg-compression", "keypoint", "shadow", "keypoint-pairwise", "prnu"]) {
    assert.match(markup, new RegExp(`data-module="${mod}"`));
  }

  const progressMatch = html.match(/<div id="ribbon-progress-container"[\s\S]*?<\/div>/);
  assert.ok(progressMatch, "progress pill should exist");
  assert.match(progressMatch[0], /id="btn-stop-analysis"[^>]*aria-label="Stop running analyses"/);
});
