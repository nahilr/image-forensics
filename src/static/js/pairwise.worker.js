import { comparePixels } from "./pairwise.js";

async function pixels(file) {
  const bitmap = await createImageBitmap(file);
  try {
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(bitmap, 0, 0);
    return ctx.getImageData(0, 0, bitmap.width, bitmap.height);
  } finally {
    bitmap.close();
  }
}

self.onmessage = async ({ data: { id, file, referenceFile, options } }) => {
  try {
    const target = await pixels(file);
    const metrics = comparePixels(target, await pixels(referenceFile), options.matrix, options.view === "difference");
    const canvas = new OffscreenCanvas(target.width, target.height);
    canvas.getContext("2d").putImageData(target, 0, 0);
    const evidence = await canvas.convertToBlob({ type: "image/png" });
    self.postMessage({ id, type: "result", metrics, evidence });
  } catch (error) {
    self.postMessage({ id, type: "error", message: error.message });
  }
};
