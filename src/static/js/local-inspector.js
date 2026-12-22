export const INSPECTION_VERSION = 5;

// Pixel tools can use a locally decoded preview while byte-level tools keep the original file.
export function displayImageBytes({ file, inspection }) {
  const mime = inspection?.metadata?.mime_type;
  return inspection?.previewBlob || (mime ? file.slice(0, file.size, mime) : file);
}

export function inspectLocalFile(file, onProgress = () => {}) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./local-inspector.worker.js", import.meta.url), { type: "module" });
    const fail = (error) => {
      worker.terminate();
      reject(error);
    };

    worker.addEventListener("message", ({ data: message }) => {
      if (message?.type === "progress") {
        try {
          onProgress(message.percent);
        } catch (error) {
          fail(error);
        }
      } else if (message?.type === "result") {
        worker.terminate();
        resolve({ ...message.inspection, version: INSPECTION_VERSION, thumbnailBlob: message.thumbnailBlob || null, previewBlob: message.previewBlob || null });
      } else if (message?.type === "error") {
        fail(new Error(message.message));
      }
    });
    worker.addEventListener("error", (event) => {
      event.preventDefault();
      fail(new Error(event.message || "Local inspection worker failed."));
    }, { once: true });
    worker.addEventListener("messageerror", () => {
      fail(new Error("The browser could not read the inspection worker response."));
    }, { once: true });

    try {
      worker.postMessage({ file });
    } catch (error) {
      fail(error);
    }
  });
}
