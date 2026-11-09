export function inspectLocalFile(file, onProgress = () => {}) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./local-inspector.worker.js", import.meta.url), { type: "module" });
    const id = crypto.randomUUID();
    const cleanup = () => worker.terminate();
    worker.addEventListener("message", (event) => {
      const message = event.data;
      if (message.id !== id) return;
      if (message.type === "progress") onProgress(message.percent);
      if (message.type === "result") {
        cleanup();
        const inspection = message.inspection || {};
        if (message.thumbnailBlob) {
          inspection.thumbnailBlob = message.thumbnailBlob;
        }
        resolve(inspection);
      }
      if (message.type === "error") { cleanup(); reject(new Error(message.message)); }
    });
    worker.addEventListener("error", (event) => {
      cleanup();
      reject(new Error(event.message || "Local inspection worker failed."));
    }, { once: true });
    worker.postMessage({ id, file });
  });
}
