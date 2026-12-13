// Run after npm run build with the optional Playwright install used by check-inspection.mjs.
import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";
import { preview } from "vite";

const playwright = await import(pathToFileURL(process.argv[2]));
const fixture = fileURLToPath(new URL("../tests/fixtures/forensic-target.jpg", import.meta.url));
const server = await preview({ configLoader: "runner", logLevel: "silent", preview: { host: "127.0.0.1", port: 0 } });
try {
  for (const engine of process.argv.slice(3).length ? process.argv.slice(3) : ["chromium"]) {
    const browser = await playwright[engine].launch();
    try {
      const page = await browser.newPage({ serviceWorkers: "block" });
      const errors = [];
      page.on("pageerror", error => errors.push(error.message));
      await page.addInitScript(() => {
        Object.defineProperty(navigator, "hardwareConcurrency", { value: 4 });
        Object.defineProperty(navigator, "deviceMemory", { value: 8 });
        // Hold just the statistics request until all other real workers finish.
        const send = Worker.prototype.postMessage;
        Worker.prototype.postMessage = function (message, ...rest) {
          if (message.key === "statistical" && !window.resumeSweep) {
            window.resumeSweep = () => send.call(this, message, ...rest);
            return;
          }
          return send.call(this, message, ...rest);
        };
      });
      await page.goto(server.resolvedUrls.local[0]);
      await page.setInputFiles("#file-input", fixture);
      const wait = predicate => page.waitForFunction(predicate, null, { timeout: 120000 });
      await wait(() => window.resumeSweep && document.querySelector("#ribbon-progress-pct").textContent === "80%");
      const rows = await page.locator("#case-module-matrix .nav-tab-badge").allTextContents();
      assert.equal(rows.filter(text => text.startsWith("Running")).length, 1);
      assert.ok(!rows.some(text => ["Failed", "Pending"].includes(text)), rows.join(", "));
      const statisticsLabel = await page.locator("#nav-tab-statistical .nav-tab-label").textContent();
      const statisticsRow = page.locator("#case-module-matrix .module-matrix-row").filter({ hasText: statisticsLabel });
      await statisticsRow.focus();
      assert.equal(await page.locator('[data-run-module="shadow"]').isEnabled(), true);
      await page.locator('[data-run-module="shadow"]').evaluate(button => button.click());
      await wait(() => !document.querySelector('[data-run-module="shadow"]').disabled);
      await page.evaluate(() => window.resumeSweep());
      await wait(() => document.querySelector("#ribbon-progress-container").title.startsWith("JPEG sweep"));
      await wait(() => !document.querySelector("#btn-run-all").disabled);
      assert.equal(await statisticsRow.evaluate(row => document.activeElement === row), true);
      await statisticsRow.press("Enter");
      assert.equal(await page.locator("#tab-statistical").isVisible(), true);
      assert.equal(await page.locator("#center-stage").evaluate(stage => document.activeElement === stage), true);
      assert.deepEqual(errors, []);
      const finalRows = await page.locator("#case-module-matrix .module-matrix-row").allTextContents();
      assert.ok(!finalRows.some(row => row.includes("Failed")), finalRows.map(row => row.trim()).join("\n"));
      console.log(engine, "independent completion, manual rerun, sweep progress and final results passed");
    } finally {
      await browser.close();
    }
  }
} finally {
  await server.close();
}
