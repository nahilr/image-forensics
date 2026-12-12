// Pass the path to Playwright's index.mjs to keep browser tooling optional.
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { createServer } from "vite";

const playwrightPath = process.argv[2];
if (!playwrightPath) throw new Error("Usage: node scripts/benchmark-browser.mjs /path/to/playwright/index.mjs");

const playwright = await import(pathToFileURL(playwrightPath));
const fixture = await readFile(new URL("../tests/fixtures/forensic-target.jpg", import.meta.url));
const server = await createServer({ configLoader: "runner", cacheDir: "/tmp/image-forensics-vite-benchmark", logLevel: "silent", server: { host: "127.0.0.1", port: 0 } });
const results = [];
try {
  await server.listen();
  const origin = server.resolvedUrls.local[0];
  const engines = process.argv.slice(3);
  for (const engine of engines.length ? engines : ["chromium", "firefox", "webkit"]) {
    let browser;
    try {
      browser = await playwright[engine].launch();
      const page = await browser.newPage({ serviceWorkers: "block" });
      await page.goto(origin);
      const measurements = await page.evaluate(async (base64) => {
        const { inspectLocalFile } = await import("/js/local-inspector.js");
        const file = new File([Uint8Array.from(atob(base64), (value) => value.charCodeAt(0))], "forensic-target.jpg", { type: "image/jpeg" });
        const { metadata } = await inspectLocalFile(file);
        const checks = {};
        for (const key of ["ela", "ghost-curve", "statistical"]) {
          const worker = new Worker("/js/local-analysis.worker.js?worker_file&type=module", { type: "module" });
          const start = performance.now();
          try {
            const result = await new Promise((resolve, reject) => {
              const startTimeout = () => setTimeout(() => reject(new Error("Worker stopped reporting progress")), 300_000);
              let timeout = startTimeout();
              worker.onmessage = (event) => {
                clearTimeout(timeout);
                if (event.data.type === "progress") timeout = startTimeout();
                else resolve(event.data);
              };
              worker.onerror = (event) => {
                clearTimeout(timeout);
                reject(new Error(event.message));
              };
              worker.postMessage({ id: key, key, file, metadata });
            });
            const measurement = result.type !== "result" ? { error: result.message || result.type }
              : key === "statistical" ? { dct: result.metrics.dct, ghost: result.metrics.ghost }
              : key === "ela" ? result.metrics : result.curve;
            checks[key] = { elapsed_ms: Math.round(performance.now() - start), measurement };
            if (result.evidence_files) {
              const hashes = {};
              for (const { name, blob } of result.evidence_files) {
                if (!blob) continue;
                const digest = await crypto.subtle.digest("SHA-256", await blob.arrayBuffer());
                hashes[name] = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
              }
              checks[key].evidence_sha256 = hashes;
            }
          } catch (error) {
            checks[key] = { error: error.message };
          } finally {
            worker.terminate();
          }
        }
        return { sha256: metadata.hashes.sha256, dimensions: metadata.dimensions, checks };
      }, fixture.toString("base64"));
      results.push({ engine, version: browser.version(), ...measurements });
    } catch (error) {
      results.push({ engine, error: error.message });
    } finally {
      await browser?.close();
    }
  }
} finally {
  await server.close();
}
console.log(JSON.stringify(results, null, 2));
if (results.some(({ error, checks }) => error || Object.values(checks || {}).some((check) => check.error || check.measurement?.error))) process.exitCode = 1;
