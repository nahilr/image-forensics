import { test } from "node:test";
import assert from "node:assert/strict";
import { File } from "node:buffer";
import { fetchRemoteImage } from "../src/static/js/remote-image.js";

test("URL import rejects unsupported URLs and limits response size", async () => {
  await assert.rejects(fetchRemoteImage("file:///tmp/photo.jpg"), /HTTP or HTTPS/);
  await assert.rejects(fetchRemoteImage("https://user:secret@example.com/image.jpg"), /credentials/);
  const originalFetch = globalThis.fetch;
  const originalFile = globalThis.File;
  globalThis.File = File;
  try {
    globalThis.fetch = async () => new Response(new Uint8Array([1, 2, 3]), { headers: { "content-type": "image/png" } });
    const file = await fetchRemoteImage("https://example.com/image.png");
    assert.equal(file.name, "image.png");
    assert.equal(file.size, 3);
    let cancelled = 0;
    const pendingBody = () => new ReadableStream({ cancel() { cancelled++; } });
    globalThis.fetch = async () => new Response(pendingBody(), { headers: { "content-length": String(51 * 1024 * 1024) } });
    await assert.rejects(fetchRemoteImage("https://example.com/image.png"), /50 MiB/);
    globalThis.fetch = async () => new Response(pendingBody(), { status: 503 });
    await assert.rejects(fetchRemoteImage("https://example.com/image.png"), /HTTP 503/);
    assert.equal(cancelled, 2);

    globalThis.fetch = async () => new Response(new ReadableStream({
      pull(controller) { controller.error(new Error("Transport closed")); },
    }));
    await assert.rejects(fetchRemoteImage("https://example.com/image.png"), /download ended unexpectedly/);
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.File = originalFile;
  }
});
