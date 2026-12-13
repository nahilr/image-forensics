// Run against the built app with an external Playwright install, as in benchmark-browser.mjs.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";
import { preview } from "vite";

if (!process.argv[2]) throw new Error("Pass the path to Playwright's index.mjs");
const playwright = await import(pathToFileURL(process.argv[2]));
const fixture = fileURLToPath(new URL("../tests/fixtures/steghide/default.jpg", import.meta.url));
const server = await preview({ configLoader:"runner", logLevel:"silent", preview:{host:"127.0.0.1",port:0} });
try {
  for (const engine of process.argv.slice(3).length ? process.argv.slice(3) : ["chromium"]) {
    const profile = await mkdtemp(join(tmpdir(),"inspection-test-"));
    let context;
    try {
      context = await playwright[engine].launchPersistentContext(profile,{headless:true});
      const page = context.pages()[0] ?? await context.newPage();
      page.on("console", message => {
        if (message.type() === "warning") console.warn(message.text());
      });
      const errors = [];
      page.on("pageerror", error => errors.push(error.message));
      page.setDefaultTimeout(15000);
      await page.goto(server.resolvedUrls.local[0]);
      await page.setInputFiles("#file-input", fixture);
      const ready = () => page.waitForFunction(() => document.getElementById("steg-name").textContent === "default.jpg");
      await ready();
      for (const key of ["metadata", "statistical", "shadow"]) {
        assert.equal(await page.locator(`#tab-${key} .studio-title-group [data-run-module="${key}"]`).count(), 1);
      }
      assert.equal(await page.locator(".studio-header .btn-toggle-compare:not(.inspection-actions *)").count(),0);
      const switchTool = key => page.locator(`[data-target="tab-${key}"]`).evaluate(node => node.click());
      for (const width of [1440,390]) {
        await page.setViewportSize({width,height:850});
        for (const key of ["magnifier","level-sweep","luminance","noise","ela","statistical"]) {
          await switchTool(key);
          if (key === "statistical") {
            await page.getByRole("tab", { name: "Interactive PCA", exact: true }).click();
            await page.locator("#pca-preview-image").evaluate(async image => {
              if (!image.getAttribute("src")) {
                await new Promise(resolve => image.addEventListener("load", resolve, { once: true }));
              }
              await image.decode();
            });
          }
          const view = page.locator(`#tab-${key} .inspection-view:visible`).first();
          const controls = page.locator(`#tab-${key} .studio-header .inspection-tools`);
          const action = name => controls.locator(`[data-view="${name}"]`).click();
          const frame = view.locator(".inspection-frame");
          const bounds = () => frame.boundingBox();
          await controls.locator(".inspection-scale").filter({hasText:"%"}).waitFor();
          await action("actual");
          assert.equal((await bounds()).width,81);
          await action("fit");
          await action("in");
          if (key === "magnifier") continue;
          const port = view.locator(".inspection-port");
          const before = await bounds();
          const toggle = page.locator(`.btn-toggle-compare[data-tool="${key}"]`);
          await toggle.click();
          await view.locator(".inspection-original").evaluate(img => img.decode());
          assert.deepEqual(await bounds(),before);
          assert.deepEqual(await view.locator(".inspection-original").boundingBox(),before);
          const handle = view.getByRole("slider");
          assert.equal(await handle.getAttribute("aria-valuenow"),"50");
          assert.equal(await toggle.getAttribute("aria-pressed"),"true");
          const level = controls.getByRole("group",{name:"Lens magnification"});
          assert.ok(await level.isHidden());
          assert.equal(await page.locator(`#tab-${key} .inspection-actions select:visible`).count(),0);
          await handle.press("ArrowRight");
          assert.equal(await handle.getAttribute("aria-valuenow"),"51");
          const box = await port.boundingBox();
          const grip = await handle.boundingBox();
          const y = grip.y + grip.height/2;
          await page.mouse.move(grip.x + grip.width/2,y);
          await page.mouse.down();
          await page.mouse.move(box.x + box.width/4,y,{steps:5});
          await page.mouse.up();
          assert.equal(await handle.getAttribute("aria-valuenow"),"25");
          await action("lens");
          await level.waitFor();
          for (const factor of ["2","4","8","16"]) {
            if (!await level.isVisible()) await controls.locator(".lens-value").click();
            await level.getByRole("button",{name:factor+"×",exact:true}).click();
            assert.equal(await controls.locator(".lens-value span").textContent(),factor+"×");
            assert.ok(await level.isHidden());
            await port.hover({position:{x:80+Number(factor),y:110}});
            await view.locator(".inspection-lens").waitFor();
            assert.deepEqual(await bounds(),before);
          }
          await action("lens");
          assert.ok(await level.isHidden());
          const prior = await bounds();
          await toggle.click();
          assert.deepEqual(await bounds(),prior);
          await action("fit");
        }
        console.log(engine,width,"comparison geometry passed");
      }
      await switchTool("noise");
      const noise = page.locator("#tab-noise");
      await noise.locator('[data-view="in"]').click();
      await noise.locator('[data-view="in"]').click();
      const scale = await noise.locator(".inspection-scale").textContent();
      const port = noise.locator(".inspection-port");
      const frame = noise.locator(".inspection-frame");
      const before = await frame.boundingBox();
      const box = await port.boundingBox();
      await page.mouse.move(box.x+100,box.y+100);
      await page.mouse.down();
      await page.mouse.move(box.x+150,box.y+120,{steps:4});
      await page.mouse.up();
      const moved = await frame.boundingBox();
      assert.equal(moved.x-before.x,50);
      assert.equal(moved.y-before.y,20);
      await page.click('[data-tool="noise"].btn-toggle-compare');
      assert.deepEqual(await frame.boundingBox(),moved);
      await page.reload();
      await ready();
      await switchTool("noise");
      await noise.locator(".inspection-scale").filter({hasText:scale}).waitFor();
      assert.equal((await frame.boundingBox()).width,before.width);
      await switchTool("luminance");
      await page.locator("#tab-luminance .inspection-scale").filter({hasText:scale}).waitFor();
      await page.locator('#tab-luminance [data-view="actual"]').click();
      await switchTool("noise");
      await noise.locator('[data-view="actual"][aria-pressed="true"]').waitFor();
      const second = fileURLToPath(new URL("../tests/fixtures/steghide/small-steg.bmp", import.meta.url));
      await page.setInputFiles("#file-input", second);
      await page.waitForFunction(() => document.getElementById("steg-name").textContent === "small-steg.bmp");
      await switchTool("noise");
      await noise.locator('[data-view="fit"][aria-pressed="true"]').waitFor();
      await noise.locator('[data-view="actual"]').click();
      await noise.locator('[data-view="in"]').click();
      await page.locator(".ribbon-card").filter({hasText:"default.jpg"}).click();
      await noise.locator('[data-view="actual"][aria-pressed="true"]').waitFor();
      await page.locator(".ribbon-card").filter({hasText:"small-steg.bmp"}).click();
      await noise.locator(".inspection-scale").filter({hasText:"150%"}).waitFor();
      assert.deepEqual(errors,[]);
      console.log(engine,"pan and persisted zoom passed");
    } finally {
      await context?.close();
      await rm(profile,{recursive:true,force:true});
    }
  }
} finally { await server.close(); }
