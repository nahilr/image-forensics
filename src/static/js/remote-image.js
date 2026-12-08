const MAX_BYTES = 50 * 1024 * 1024;

export async function fetchRemoteImage(address) {
  let url;
  try { url = new URL(address); } catch { throw new Error("Enter a valid HTTP or HTTPS image URL."); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error("Enter an HTTP or HTTPS image URL without embedded credentials.");
  }
  let response;
  try {
    response = await fetch(url, { credentials: "omit", referrerPolicy: "no-referrer", signal: AbortSignal.timeout(30000) });
  } catch {
    throw new Error("Could not fetch this image. The host may block cross-origin access; download it and choose the file instead.");
  }
  if (!response.ok) throw new Error(`Image server returned HTTP ${response.status}.`);
  if (Number(response.headers.get("content-length")) > MAX_BYTES) throw new Error("Image exceeds the 50 MiB limit.");
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Image response has no readable body.");
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BYTES) throw new Error("Image exceeds the 50 MiB limit.");
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  const name = url.pathname.split("/").pop() || "remote-image";
  return new File(chunks, name, { type: response.headers.get("content-type") || "" });
}
