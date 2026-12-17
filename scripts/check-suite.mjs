// Run after npm run build with the optional Playwright install used by check-inspection.mjs.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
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
        // Observe the initial JPEG checks and hold only the request that includes the sweep.
        window.requestedChecks = [];
        window.basicJpegRequests = 0;
        window.scopedOutputs = [];
        const send = Worker.prototype.postMessage;
        Worker.prototype.postMessage = function (message, ...rest) {
          if (message.options?.outputName) window.scopedOutputs.push(message.options.outputName);
          if (message.key === "jpeg-compression" && message.options?.skipGhost) {
            window.basicJpegRequests++;
          } else if (message.key) {
            window.requestedChecks.push(message.key);
          }
          if (message.key === "jpeg-compression" && !message.options?.skipGhost && !window.resumeSweep) {
            window.resumeSweep = () => send.call(this, message, ...rest);
            return;
          }
          return send.call(this, message, ...rest);
        };
      });
      await page.goto(server.resolvedUrls.local[0]);
      // The fixture declares synthetic provenance. Add trailing bytes so the
      // metadata flags also exercise two distinct subtabs.
      await page.setInputFiles("#file-input", {
        name: "forensic-target.jpg",
        mimeType: "image/jpeg",
        buffer: Buffer.concat([await readFile(fixture), Buffer.from("Trailing test bytes")]),
      });
      const wait = predicate => page.waitForFunction(predicate, null, { timeout: 120000 });
      await wait(() => !document.querySelector("#btn-run-all").disabled);
      await page.locator('[data-target="tab-metadata"]').click();
      assert.equal(await page.locator("#badge-nav-metadata").textContent(), "2");
      for (const subtab of ["meta-tab-summary", "meta-tab-tags"]) {
        const tab = page.locator(`#${subtab}`);
        const dot = tab.locator(".subtab-flag-dot");
        assert.ok(await dot.isVisible());
        assert.equal(await dot.textContent(), "");
        assert.equal(await tab.getAttribute("aria-description"), "1 review flag");
        await page.locator("#btn-toggle-findings").click();
        await page.locator(`[data-triage-subtab="${subtab}"]`).click();
        assert.equal(await tab.getAttribute("aria-selected"), "true");
        assert.equal(await tab.evaluate(node => node === document.activeElement), true);
      }
      assert.equal(await page.locator("#meta-tab-jpeg .subtab-flag-dot").count(), 0);
      assert.deepEqual((await page.locator("#metadata-tablist .subtab-btn").allTextContents()).slice(0, 2),
        ["Summary & GPS", "EXIF / XMP / IPTC"]);
      const sources = page.locator("#metadata-sources");
      assert.ok(await sources.getByRole("region", { name: "EXIF GPS tags", exact: true }).isVisible());
      assert.ok(await sources.getByRole("region", { name: "XMP dc tags", exact: true }).isVisible());
      const search = page.locator("#exif-search-input");
      await search.fill("Capture settings");
      assert.ok(await sources.getByRole("region", { name: "EXIF Capture settings tags", exact: true }).isVisible());
      assert.equal(await sources.getByRole("region", { name: "EXIF GPS tags", exact: true }).count(), 0);
      await search.fill("");
      const heavyChecks = () => page.evaluate(() => window.requestedChecks.filter(
        key => ["jpeg-compression", "keypoint", "keypoint-regions"].includes(key),
      ));
      assert.deepEqual(await heavyChecks(), ["keypoint", "keypoint-regions"]);
      assert.equal(await page.evaluate(() => window.basicJpegRequests), 1);
      await page.locator('[data-target="tab-export"]').click();
      const downloadReady = page.waitForEvent("download");
      await page.locator("#btn-download-portable").click();
      const exported = await readFile(await (await downloadReady).path(), "utf8");
      assert.match(exported, /JPEG ghost sweep: Not run/);
      for (const label of ["PC3 projection", "Baseline ELA difference", "Thumbnail RGB difference"]) {
        assert.ok(exported.includes(`<h3>${label}</h3>`), label);
        assert.ok(exported.includes(`alt="${label}"`), `${label} must be embedded`);
      }
      await page.locator("#nav-tab-case").click();
      assert.equal(await page.locator("#case-module-matrix").count(), 0);
      assert.equal(await page.locator(".target-hero-card #case-inventory-count").textContent(), "1 file in session");
      await page.locator('[data-target="tab-keypoint"][data-analysis-mode="pairwise"]').click();
      await page.setInputFiles("#compare-file-input", reference);
      const pairwise = page.locator('[data-run-module="keypoint-pairwise"]');
      await wait(() => !document.querySelector('[data-run-module="keypoint-pairwise"]').disabled);
      assert.deepEqual(await heavyChecks(), ["keypoint", "keypoint-regions", "keypoint"]);
      await pairwise.click();
      await wait(() => !document.querySelector('[data-run-module="keypoint-pairwise"]').disabled);
      assert.deepEqual(await heavyChecks(), ["keypoint", "keypoint-regions", "keypoint", "keypoint"]);

      await page.locator('[data-target="tab-keypoint"][data-analysis-mode="copy-move"]').click();
      await page.locator('#clone-settings [name="showMore"]').check();
      assert.deepEqual(await heavyChecks(), ["keypoint", "keypoint-regions", "keypoint", "keypoint"]);
      await page.locator('[data-run-module="keypoint"]').click();
      await wait(() => !document.querySelector('[data-run-module="keypoint"]').disabled);
      assert.equal((await heavyChecks()).filter(key => key === "keypoint-regions").length, 1);
      assert.equal(await page.evaluate(() => window.scopedOutputs.at(-1)), "spatial_copy_move_candidates.png");
      await page.locator('[id="output-keypoint-repeated_region_feature_matches.png"]').click();
      const featureReport = await page.locator("#outputs-keypoint").innerText();
      assert.match(featureReport, /Overlapping pairs/);
      assert.match(featureReport, /Separate neighborhoods/i);
      await page.locator('[data-run-module="keypoint"]').click();
      await wait(() => !document.querySelector('[data-run-module="keypoint"]').disabled);
      assert.equal((await heavyChecks()).filter(key => key === "keypoint-regions").length, 2);

      await wait(() => document.querySelector("#pca-preview-image").naturalWidth > 0);
      assert.equal(await page.evaluate(() => window.requestedChecks.filter(key => key === "pca-preview").length), 1);
      await page.locator("#nav-tab-pca").click();
      await page.locator("#pca-preview-image").waitFor();
      assert.equal(await page.locator("#pca-preview-download").getAttribute("download"), "forensic-target_pca_pc1_distance_color_equalize.png");
      await page.locator("#nav-tab-statistical").click();
      assert.equal(await page.getByRole("tab", { name: "Interactive PCA", exact: true }).count(), 0);
      await page.getByRole("tab", { name: "Frequency (2D FFT)", exact: true }).click();
      await page.locator("#statistical-evidence-gallery img").first().waitFor();
      assert.ok(await page.locator("#fft-window-controls").isVisible());
      for (const name of ["Radial power", "Directional power", "Local spectra"]) {
        await page.getByRole("tab", { name, exact: true }).click();
        await wait(() => document.querySelector("#statistical-evidence-gallery img")?.naturalWidth > 0);
        assert.equal(await page.locator("#fft-window-controls").isVisible(), false);
      }
      await page.locator('[data-run-module="statistical"]').click();
      await wait(() => !document.querySelector('[data-run-module="statistical"]').disabled);
      assert.equal(await page.evaluate(() => window.scopedOutputs.at(-1)), "browser_local_spectra.png");
      assert.equal(await page.getByRole("tab", { name: "JPEG ghost sweep", exact: true }).count(), 0);
      await page.locator("#nav-tab-jpeg-compression").click();
      await page.getByRole("tab", { name: "DCT coefficient energy", exact: true }).click();
      assert.equal(await page.locator("#ghost-range-controls").isVisible(), false);
      const dctPreview = await page.locator("#jpeg-compression-evidence-gallery img").getAttribute("src");
      await page.evaluate(() => {
        document.getElementById("ghost-quality-min").value = "15";
        document.getElementById("ghost-quality-max").value = "30";
      });
      await page.getByRole("tab", { name: "JPEG ghost sweep", exact: true }).click();
      assert.ok(await page.locator("#ghost-range-controls").isVisible());
      const runJpeg = page.locator('[data-run-module="jpeg-compression"]');
      await wait(() => Boolean(window.resumeSweep));
      assert.equal((await runJpeg.textContent()).trim(), "Running…");
      assert.ok(await runJpeg.isDisabled());
      assert.equal(await page.evaluate(() => window.scopedOutputs.at(-1)), "browser_jpeg_ghost_map.png");
      await page.locator("#nav-tab-case").click();
      assert.equal(await page.locator('[data-run-module="shadow"]').isEnabled(), true);
      await page.locator('[data-run-module="shadow"]').evaluate(button => button.click());
      await wait(() => !document.querySelector('[data-run-module="shadow"]').disabled);
      await page.evaluate(() => window.resumeSweep());
      await wait(() => document.querySelector("#ribbon-progress-container").title.startsWith("JPEG sweep"));
      await wait(() => !document.querySelector("#btn-run-all").disabled);
      await page.locator("#nav-tab-jpeg-compression").click();
      assert.equal((await runJpeg.textContent()).trim(), "Run analysis");
      await page.getByRole("tab", { name: "DCT coefficient energy", exact: true }).click();
      assert.equal(await page.locator("#jpeg-compression-evidence-gallery img").getAttribute("src"), dctPreview);
      const advancedCount = () => page.evaluate(() => window.requestedChecks.filter(key => key === "advanced-analysis").length);
      const runAdvanced = async (label, expected) => {
        const tab = page.getByRole("tab", { name: label, exact: true });
        assert.match(await tab.getAttribute("class"), /is-on-demand/);
        const before = await advancedCount();
        await tab.click();
        const pane = page.locator(".tab-content:visible .advanced-analysis-view");
        await pane.getByText(expected).first().waitFor();
        assert.equal(await advancedCount(), before + 1);
        assert.doesNotMatch(await tab.getAttribute("class"), /is-on-demand/);
      };

      await page.getByRole("tab", { name: "Quantization table comparison", exact: true }).click();
      await page.getByText(/of 64 entries differ/).first().waitFor();
      assert.equal(await page.locator("#ghost-range-controls").isVisible(), false);
      await runAdvanced("DCT coefficient histogram", /Whole image: .* blocks/);
      await runAdvanced("JPEG Ghost region curves", /Candidate local minima/);
      await runAdvanced("Shifted double-JPEG map", /tiles measured/);

      await page.locator("#nav-tab-statistical").click();
      await page.getByRole("tab", { name: "Frequency (2D FFT)", exact: true }).click();
      assert.equal(await page.locator("[data-peak-inspector]").count(), 1);
      const peakPanel = page.locator("[data-peak-inspector]");
      await page.locator("#statistical-advanced-controls").getByLabel("Measured peak").selectOption("1");
      await peakPanel.locator(".peak-source-tile").waitFor();
      assert.equal(await page.locator("#statistical-evidence-gallery .evidence-card-img:not([data-peak-inspector] *)").count(), 1);
      assert.equal(await peakPanel.locator(".evidence-card-img").count(), 1);
      await page.getByText(/cycles\/pixel.*repeat spacing/).first().waitFor();
      await page.getByRole("tab", { name: "Multiscale detail map", exact: true }).click();
      await page.getByRole("img", { name: "Detail response by scale" }).waitFor();
      await runAdvanced("Region spectrum comparison", /Both .* source-pixel selections/);
      await runAdvanced("Resampling periodicity map", /tiles measured/);

      await page.locator("#nav-tab-pca").click();
      await wait(() => document.querySelector("#pca-preview-image").complete
        && document.querySelector("#pca-preview-image").naturalWidth > 0);
      const originalPca = await page.locator("#pca-preview-image").getAttribute("src");
      await page.setInputFiles("#file-input", reference);
      await wait(() => document.querySelector("#steg-name").textContent === "default.jpg");
      assert.equal(await page.locator("#metadata-tablist .subtab-flag-dot").count(), 0);
      assert.equal(await page.locator("#meta-tab-tags").getAttribute("aria-description"), null);
      await page.locator("#nav-tab-pca").click();
      await wait(() => document.querySelector("#pca-preview-status").textContent.startsWith("PC1 · Distance"));
      assert.equal(await page.locator("#pca-presets, [data-pca-component]").count(), 0);
      await page.locator("#pca-component").getByText("PC3", { exact: true }).click();
      await page.locator("#pca-mode").selectOption("projection");
      await wait(() => document.querySelector("#pca-preview-status").textContent.startsWith("PC3 · Projection"));
      await page.locator("button[data-ribbon-image]").filter({ hasText: "forensic-target.jpg" }).click();
      assert.equal(await page.locator("#pca-preview-image").getAttribute("src"), originalPca);
      assert.equal(await page.locator("#pca-mode").inputValue(), "distance");
      assert.equal(await page.locator("#pca-component :checked").inputValue(), "1");
      await page.locator("#nav-tab-statistical").click();
      const cachedScan = page.getByRole("tab", { name: "Resampling periodicity map", exact: true });
      assert.doesNotMatch(await cachedScan.getAttribute("class"), /is-on-demand/);
      const beforeCached = await advancedCount();
      await cachedScan.click();
      await page.getByText(/tiles measured/).first().waitFor();
      assert.equal(await advancedCount(), beforeCached);
      const png = await page.evaluate(async () => {
        const canvas = new OffscreenCanvas(16, 16);
        const context = canvas.getContext("2d");
        context.fillStyle = "rgb(51, 80, 101)";
        context.fillRect(0, 0, 16, 16);
        return [...new Uint8Array(await (await canvas.convertToBlob({ type: "image/png" })).arrayBuffer())];
      });
      await page.setInputFiles("#file-input", { name: "bit-plane.png", mimeType: "image/png", buffer: Buffer.from(png) });
      await wait(() => document.querySelector("#steg-name").textContent === "bit-plane.png" &&
        !document.querySelector("#btn-run-all").disabled);
      await page.locator('[data-target="tab-export"]').click();
      const pngDownloadReady = page.waitForEvent("download");
      await page.locator("#btn-download-portable").click();
      const pngExport = await readFile(await (await pngDownloadReady).path(), "utf8");
      assert.ok(pngExport.includes('alt="RGB bit 0"'), "The PNG bit-plane preview must be embedded");
      const comparison = page.locator(".ribbon-file").filter({ has: page.locator(".ribbon-badge-compare") });
      const removeComparison = comparison.getByRole("button", { name: "Remove default.jpg from case" });
      await removeComparison.focus();
      assert.equal(await removeComparison.evaluate(button => getComputedStyle(button).opacity), "1");
      await removeComparison.press("Enter");
      await comparison.waitFor({ state: "detached" });
      assert.ok(await page.locator('.ribbon-card.active').getByText("bit-plane.png").isVisible());

      const removeActive = page.getByRole("button", { name: "Remove bit-plane.png from case" });
      await removeActive.locator("..").hover();
      await removeActive.click();
      await page.locator(".ribbon-card.active").getByText("default.jpg").waitFor();
      await page.reload();
      await page.locator(".ribbon-card.active").getByText("default.jpg").waitFor();
      assert.equal(await page.locator(".ribbon-file").count(), 2);
      await page.getByRole("button", { name: "Remove forensic-target.jpg from case" }).press("Enter");
      await page.getByRole("button", { name: "Remove forensic-target.jpg from case" }).waitFor({ state: "detached" });
      await page.getByRole("button", { name: "Remove default.jpg from case" }).press("Enter");
      await page.locator("#case-empty-intake-panel").waitFor();
      assert.equal(await page.locator(".ribbon-file").count(), 0);
      assert.deepEqual(errors, []);
      console.log(engine, "automatic tab analysis, scoped reruns, and advanced views passed");
    } finally {
      await browser.close();
    }
  }
} finally {
  await server.close();
}
