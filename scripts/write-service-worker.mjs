import { createHash } from "node:crypto";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join, relative, resolve } from "node:path";

const output = resolve("dist");
const paths = [];

async function walk(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const absolute = join(directory, entry.name);
    if (entry.isDirectory()) await walk(absolute);
    else if (entry.name !== "sw.js") paths.push(relative(output, absolute));
  }
}

await walk(output);
paths.sort();
const revision = createHash("sha256").update(await readFile(new URL(import.meta.url)));
const urls = [];
for (const path of paths) {
  const url = path.split(/[\\/]/).map(encodeURIComponent).join("/");
  urls.push(url);
  revision.update(url).update("\0").update(createHash("sha256").update(await readFile(join(output, path))).digest());
}

const source = `const CACHE_PREFIX = "forensic-studio-";
const CACHE_NAME = CACHE_PREFIX + "${revision.digest("hex").slice(0, 16)}";
const APP_FILES = ${JSON.stringify(urls)};
const INDEX_URL = self.registration.scope;
const APP_URLS = new Set(APP_FILES.map((path) => path === "index.html" ? INDEX_URL : new URL(path, INDEX_URL).href));

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    try {
      await cache.addAll([...APP_URLS].map((url) => new Request(url, { cache: "reload" })));
    } catch (error) {
      await caches.delete(CACHE_NAME);
      throw error;
    }
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((key) => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME)
      .map((key) => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;
  if (request.mode === "navigate" && request.url.startsWith(self.registration.scope)) {
    event.respondWith(caches.open(CACHE_NAME).then(async (cache) => (await cache.match(INDEX_URL)) || fetch(request)));
  } else if (APP_URLS.has(request.url)) {
    // These static assets have the same bytes for every request origin.
    event.respondWith(caches.open(CACHE_NAME).then(async (cache) => (await cache.match(request, { ignoreVary: true })) || fetch(request)));
  }
});
`;

await writeFile(join(output, "sw.js"), source);
console.log(`Wrote offline service worker for ${urls.length} app assets.`);
