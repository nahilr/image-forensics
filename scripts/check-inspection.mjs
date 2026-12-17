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
      await page.setViewportSize({width:1920,height:1080});
      await switchTool("jpeg-compression");
      const jpegTabs = page.locator("#jpeg-compression-output-switcher .output-switcher-btn");
      await jpegTabs.nth(7).waitFor();
      await page.evaluate(() => document.fonts.ready);
      assert.equal(await jpegTabs.evaluateAll(tabs => new Set(tabs.map(tab => tab.offsetTop)).size),1);
      for (const width of [1440,390]) {
        await page.setViewportSize({width,height:850});
        for (const key of ["magnifier","level-sweep","luminance","noise","ela","pca"]) {
          await switchTool(key);
          if (key === "pca") {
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
          const percent = controls.getByRole("spinbutton",{name:"Zoom percentage"});
          await percent.fill("825");
          await percent.press("Enter");
          await view.locator(".pixel-grid").waitFor();
          assert.ok(Math.abs((await bounds()).width - 81*8.25) < 0.01);
          await action("actual");
          assert.equal((await bounds()).width,81);
          await action("fit");
          await action("in");
          if (key === "magnifier") continue;
          const port = view.locator(".inspection-port");
          const toggle = page.locator(`.btn-toggle-compare[data-tool="${key}"]`);
          const header = page.locator(`#tab-${key} .studio-header`);
          const options = header.getByRole("button", {name:"View options"});
          assert.equal(await header.locator(".btn-toggle-map-overlay").count(),0);
          assert.ok(await options.evaluate(el => el === [...el.closest(".inspection-actions").querySelectorAll("button")].at(-1)));
          const dock = page.locator(`#tab-${key} .studio-dock`);
          const overlay = dock.getByRole("checkbox", {name:"Show overlay"});
          const opacity = dock.locator("[data-layer-opacity], [id^=map-opacity-]");
          assert.ok(await overlay.isChecked());
          assert.equal(await opacity.inputValue(),"100");
          assert.ok(await opacity.isEnabled());
          if (key === "pca") {
            await opacity.fill("60");
            const original = view.locator(".inspection-original");
            assert.equal(await original.evaluate(el => el.style.opacity),"0.4");
            await overlay.uncheck();
            assert.equal(await original.evaluate(el => el.style.opacity),"1");
            await overlay.check();
            assert.equal(await original.evaluate(el => el.style.opacity),"0.4");
            await dock.locator("#overlay-controls-pca .reset-settings").click();
            assert.equal(await opacity.inputValue(),"100");
            assert.ok(await overlay.isChecked());
            // On phones the settings are below the image.
            await port.scrollIntoViewIfNeeded();
          }
          const before = await bounds();
          await toggle.click();
          if (key === "pca") assert.equal(await overlay.isChecked(),false);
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
          await handle.dblclick();
          assert.equal(await handle.getAttribute("aria-valuenow"),"50");
          const lens = controls.locator('[data-view="lens"]');
          const picker = controls.locator(".lens-value");
          assert.ok(await picker.isHidden());
          assert.equal(await lens.innerText(),"Lens");
          const hitArea = await lens.boundingBox();
          const icon = await lens.locator("svg").boundingBox();
          await action("lens");
          assert.ok(await picker.isVisible());
          assert.deepEqual(await lens.boundingBox(),hitArea);
          assert.deepEqual(await lens.locator("svg").boundingBox(),icon);
          assert.ok(await level.isHidden());
          await page.mouse.click(hitArea.x+hitArea.width/2,hitArea.y+hitArea.height/2);
          assert.equal(await lens.getAttribute("aria-pressed"),"false");
          await port.hover({position:{x:80,y:110}});
          await page.keyboard.press("m");
          await view.locator(".inspection-lens").waitFor();
          for (const factor of ["2","4","8","16"]) {
            await picker.click();
            await level.getByRole("button",{name:factor+"×",exact:true}).click();
            assert.equal(await lens.innerText(),factor+"×");
            assert.ok(await level.isHidden());
            await port.hover({position:{x:80+Number(factor),y:110}});
            await view.locator(".inspection-lens").waitFor();
            assert.deepEqual(await bounds(),before);
          }
          await action("lens");
          assert.ok(await level.isHidden());
          assert.ok(await picker.isHidden());
          assert.equal(await lens.innerText(),"Lens");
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
      const scale = await noise.locator(".inspection-scale input").inputValue();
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
      const layer = noise.locator("[data-show-overlay]");
      await page.keyboard.down("o");
      await page.keyboard.down("o");
      await page.keyboard.up("o");
      assert.equal(await layer.isChecked(),false);
      await page.keyboard.press("o");
      assert.ok(await layer.isChecked());
      await page.keyboard.down("Space");
      await noise.locator(".show-original .original-flash").waitFor();
      await page.keyboard.up("Space");
      assert.ok(await layer.isChecked());
      assert.equal(await noise.locator(".show-original").count(),0);
      await page.click('[data-tool="noise"].btn-toggle-compare');
      assert.deepEqual(await frame.boundingBox(),moved);
      await page.reload();
      await ready();
      await switchTool("noise");
      await noise.locator(`.inspection-scale input[value="${scale}"]`).waitFor();
      assert.equal((await frame.boundingBox()).width,before.width);
      await switchTool("luminance");
      await page.locator(`#tab-luminance .inspection-scale input[value="${scale}"]`).waitFor();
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
      await noise.locator('.inspection-scale input[value="150"]').waitFor();
      assert.deepEqual(errors,[]);
      console.log(engine,"pan and persisted zoom passed");
    } finally {
      await context?.close();
      await rm(profile,{recursive:true,force:true});
    }
  }
} finally { await server.close(); }
