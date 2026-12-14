// Linux, Node 22+, optional external Playwright. No instrumentation ships in the app.
import { build, preview } from "vite";
import { readFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir, cpus, totalmem } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createHash } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";

const [path, rounds = "3", source = "tests/fixtures/forensic-target.jpg", ...only] = process.argv.slice(2);
if (!path || process.platform !== "linux") throw Error("Pass Playwright index.mjs on Linux");
const { chromium } = await import(pathToFileURL(path));
const bytes = await readFile(source);
const outDir = await mkdtemp(join(tmpdir(), "forensic-profile-"));
const tasks = only.length ? only : ["suite", "statistical", "intake", "metadata", "ela", "keypoint", "shadow",
  "ghost-curve", "pca-preview", "steg", "keypoint-pairwise", "prnu"];

// Expose the production entry points in a temporary build. Do not modify the checkout.
const plugin = {
  name: "profile-entry",
  transform(code, id) {
    if (id !== resolve("src/static/js/app.js")) return;
    return code + `
      window.profile = { analyzeModule, inspectLocalFile, importImages, state,
        extra: key => key === "steg"
          ? new Worker(new URL("./steg.worker.js", import.meta.url), {type:"module"})
          : new Worker(new URL("./local-analysis.worker.js", import.meta.url), {type:"module"}) };
    `;
  },
};

async function snapshot(session) {
  const { processInfo } = await session.send("SystemInfo.getProcessInfo");
  const ms = performance.now();
  const memory = await Promise.all(processInfo.map(async ({ id }) => {
    try {
      const rollup = await readFile("/proc/" + id + "/smaps_rollup", "utf8");
      return Number(rollup.match(/^Pss:\s+(\d+)/m)[1]) / 1024;
    } catch (error) {
      if (error.code === "ENOENT" || error.code === "ESRCH") return 0;
      throw error;
    }
  }));
  return { ms, cpu: Object.fromEntries(processInfo.map(p => [p.id, p.cpuTime])), pss: memory.reduce((a,b) => a+b, 0) };
}

async function profile(origin, key) {
  const browser = await chromium.launch();
  try {
    const session = await browser.newBrowserCDPSession();
    const page = await browser.newPage({ serviceWorkers: "block" });
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    await page.goto(origin);
    await page.waitForFunction(() => window.profile && !window.profile.state.intakeBusy);
    const device = await page.evaluate(async ({ base64, key }) => {
      const p = window.profile;
      p.file = new File([Uint8Array.from(atob(base64), c => c.charCodeAt(0))], "target.jpg", { type: "image/jpeg" });
      if (!["suite","intake"].includes(key)) {
        p.image = { file:p.file, inspection:await p.inspectLocalFile(p.file), id:"target", filename:p.file.name };
      }
      if (["keypoint-pairwise","prnu"].includes(key)) {
        const bitmap = await createImageBitmap(p.file);
        const canvas = new OffscreenCanvas(bitmap.width,bitmap.height);
        canvas.getContext("2d").drawImage(bitmap,0,0);
        bitmap.close();
        const file = await canvas.convertToBlob({ type:"image/jpeg", quality:0.9 });
        p.refs = [{ file, inspection:await p.inspectLocalFile(file), id:"reference", filename:"q90.jpg" }];
      }
      return [navigator.hardwareConcurrency, navigator.deviceMemory];
    }, { base64:bytes.toString("base64"), key });
    await sleep(200);
    const samples = [await snapshot(session)];
    let finished = false;
    const sampling = (async () => {
      while (!finished) {
        await sleep(40);
        if (!finished) samples.push(await snapshot(session));
      }
    })();
    const start = performance.now();
    const result = await page.evaluate(async key => {
      const p = window.profile;
      const start = performance.now();
      const clock = () => Math.round(performance.now()-start);
      const marks = {};
      let checks;
      if (key === "suite") {
        await p.importImages([p.file], "suspect");
        marks.imported = clock();
        while (p.state.analysisJob) {
          if (clock() > 600000) throw Error("Automatic checks timed out");
          await new Promise(requestAnimationFrame);
        }
        document.getElementById("btn-run-all").click();
        while (p.state.analysisJob) {
          if (clock() > 600000) throw Error("Suite timeout");
          for (const k of p.state.analysisJob.completed) marks[k] ??= clock();
          await new Promise(requestAnimationFrame);
        }
        checks = Object.fromEntries(Object.entries(p.state.analysisResults.analyses).map(([k,v]) => [k,v.status]));
        if (Object.keys(checks).length !== 5 || Object.values(checks).includes("error")) throw Error(JSON.stringify(checks));
      } else if (key === "intake") {
        const { metadata } = await p.inspectLocalFile(p.file);
        checks = { dimensions:metadata.dimensions, quality:metadata.jpeg_structure?.estimated_quality };
      } else if (["ghost-curve","pca-preview","steg"].includes(key)) {
        const worker = p.extra(key);
        await new Promise((resolve,reject) => {
          worker.onerror = e => reject(Error(e.message));
          worker.onmessage = ({data}) => {
            if (data.error || data.type === "error") reject(Error(data.error || data.message));
            else if (data.type !== "progress") resolve();
          };
          worker.postMessage({id:key, key, file:p.file, action:"scan", options:{}});
        });
        worker.terminate();
      } else {
        const output = await p.analyzeModule(key,p.image,p.refs || [],new AbortController().signal,undefined,
          (name,partial) => {
            if (name) marks[name] = clock();
            if (partial?.metrics?.ghost) marks.ghostEnd ??= clock();
          });
        p.output = output;
        if (output.status !== "complete") throw Error(key + JSON.stringify(output.findings));
        if (key === "statistical") checks = { offsets:output.metrics.ghost.tested_grid_offsets?.length,
          levels:output.metrics.ghost.browser_quality_levels?.length };
      }
      return { wall:clock(), marks, checks };
    }, key).finally(() => { finished = true; });
    const last = await snapshot(session);
    await sampling;
    samples.push(last);
    samples.sort((a,b) => a.ms-b.ms);
    // Hash results after timing so verification does not inflate the benchmark.
    const verification = await page.evaluate(async () => {
      const p = window.profile;
      const results = p.output ? [p.output] : Object.values(p.state.caseResults.get(p.state.currentImage?.id) || {});
      const hashes = {};
      const digest = async bytes => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
        byte => byte.toString(16).padStart(2,"0")).join("");
      for (const result of results) {
        hashes[result.key] = await digest(new TextEncoder().encode(JSON.stringify(result.metrics)));
        for (const file of result.evidence_files) {
          if (file.url) hashes[result.key + "/" + file.name] = await digest(await (await fetch(file.url)).arrayBuffer());
        }
      }
      return hashes;
    });
    if (errors.length) throw Error(errors.join("\n"));
    const base = samples[0];
    const cpu = s => Object.entries(s.cpu).reduce((sum,[id,t]) => sum + Math.max(0,t-(base.cpu[id] || 0)),0);
    const trace = samples.map(s => [Math.round(s.ms-start), +cpu(s).toFixed(3), +s.pss.toFixed(1)]);
    return { key, verification, browser:browser.version(), device, ...result, cpu:+cpu(last).toFixed(3),
      baseMiB:+base.pss.toFixed(1), peakMiB:Math.max(...trace.map(s=>s[2])), trace };
  } finally {
    await browser.close();
  }
}

let server;
try {
  await build({ plugins:[plugin], build:{outDir}, logLevel:"silent" });
  server = await preview({ build:{outDir}, logLevel:"silent", preview:{host:"127.0.0.1",port:0} });
  console.log(JSON.stringify({ cpu:cpus()[0].model, ram:totalmem(), sha256:createHash("sha256").update(bytes).digest("hex") }));
  for (let run=1; run<=Number(rounds); run++) {
    for (const key of tasks) {
      const result = await profile(server.resolvedUrls.local[0],key);
      console.log(JSON.stringify({ run, ...result }));
      console.error(run, key, result.wall, result.cpu, Math.round(result.peakMiB-result.baseMiB));
    }
  }
} finally {
  await server?.close();
  await rm(outDir,{recursive:true,force:true});
}
