// Run after npm run build with the optional Playwright install used by check-inspection.mjs.
import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";
import { preview } from "vite";

const playwright = await import(pathToFileURL(process.argv[2]));
const fixture = fileURLToPath(new URL("../tests/fixtures/forensic-target.jpg", import.meta.url));
const reference = fileURLToPath(new URL("../tests/fixtures/steghide/default.jpg", import.meta.url));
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
        // Observe basic statistics and hold only the request that includes the sweep.
        window.requestedChecks = [];
        window.basicStatisticsRequests = 0;
        const send = Worker.prototype.postMessage;
        Worker.prototype.postMessage = function (message, ...rest) {
          if (message.key === "statistical" && message.options?.skipGhost) {
            window.basicStatisticsRequests++;
          } else if (message.key) {
            window.requestedChecks.push(message.key);
          }
          if (message.key === "statistical" && !message.options?.skipGhost && !window.resumeSweep) {
            window.resumeSweep = () => send.call(this, message, ...rest);
            return;
          }
          return send.call(this, message, ...rest);
        };
      });
      await page.goto(server.resolvedUrls.local[0]);
      await page.setInputFiles("#file-input", fixture);
      const wait = predicate => page.waitForFunction(predicate, null, { timeout: 120000 });
      await wait(() => !document.querySelector("#btn-run-all").disabled);
      const heavyChecks = () => page.evaluate(() => window.requestedChecks.filter(
        key => ["statistical", "keypoint", "keypoint-regions"].includes(key),
      ));
      assert.deepEqual(await heavyChecks(), []);
      assert.equal(await page.evaluate(() => window.basicStatisticsRequests), 1);
      const rows = await page.locator("#case-module-matrix .nav-tab-badge").allTextContents();
      assert.equal(rows.filter(text => text === "On demand").length, 1);
      assert.ok(!rows.some(text => ["Failed", "Pending"].includes(text)), rows.join(", "));
      await page.locator('[data-target="tab-keypoint"][data-analysis-mode="pairwise"]').click();
      await page.setInputFiles("#compare-file-input", reference);
      const pairwise = page.locator('[data-run-module="keypoint-pairwise"]');
      await wait(() => !document.querySelector('[data-run-module="keypoint-pairwise"]').disabled);
      assert.deepEqual(await heavyChecks(), []);
      await pairwise.click();
      await wait(() => !document.querySelector('[data-run-module="keypoint-pairwise"]').disabled);
      assert.deepEqual(await heavyChecks(), ["keypoint"]);

      await page.locator('[data-target="tab-keypoint"][data-analysis-mode="copy-move"]').click();
      await page.locator('[data-clone-preset="strict"]').click();
      assert.deepEqual(await heavyChecks(), ["keypoint"]);
      await page.locator('[data-run-module="keypoint"]').click();
      await wait(() => !document.querySelector('[data-run-module="keypoint"]').disabled);
      assert.ok((await heavyChecks()).includes("keypoint-regions"));

      await page.locator("#nav-tab-statistical").click();
      await page.locator("#statistical-evidence-gallery img").first().waitFor();
      await page.getByRole("tab", { name: "JPEG ghost sweep", exact: true }).click();
      assert.match(await page.locator("#statistical-evidence-gallery").textContent(), /Run full statistical checks/);
      assert.ok(!(await heavyChecks()).includes("statistical"));
      await page.locator('[data-run-module="statistical"]').click();
      await wait(() => Boolean(window.resumeSweep));
      await page.locator("#nav-tab-case").click();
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
      console.log(engine, "on-demand heavy checks, independent completion, and sweep progress passed");
    } finally {
      await browser.close();
    }
  }
} finally {
  await server.close();
}
