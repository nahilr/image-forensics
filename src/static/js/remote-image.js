const MAX_BYTES = 50 * 1024 * 1024;

export async function fetchRemoteImage(address) {
  let url;
  try { url = new URL(address); } catch { throw new Error("Enter a valid HTTP or HTTPS image URL."); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error("Enter an HTTP or HTTPS image URL without embedded credentials.");
  }
  const signal = AbortSignal.timeout(30000);
  let response;
  try {
    response = await fetch(url, { credentials: "omit", referrerPolicy: "no-referrer", signal });
  } catch {
    if (signal.aborted) throw new Error("The image server did not respond within 30 seconds.");
    throw new Error("Could not fetch this image. If the host blocks cross-origin access, download the image and open the file instead.");
  }
  let responseError;
  if (!response.ok) responseError = `Image server returned HTTP ${response.status}.`;
  else if (Number(response.headers.get("content-length")) > MAX_BYTES) responseError = "Image exceeds the 50 MiB limit.";
  if (responseError) {
    await response.body?.cancel().catch(() => {});
    throw new Error(responseError);
  }
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Image response has no readable body.");
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read().catch((error) => {
        const message = signal.aborted ? "The image download exceeded 30 seconds."
          : "The image download ended unexpectedly. Retry or open a downloaded copy.";
        throw new Error(message, { cause: error });
      });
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
