import { comparePixels, directMatrix, invertHomography, isDirectPairwiseMode } from "./pairwise.js";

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
    const swapped = Boolean(options.swap);
    const primaryFile = swapped ? referenceFile : file;
    const secondaryFile = swapped ? file : referenceFile;
    const target = await pixels(primaryFile);
    const reference = await pixels(secondaryFile);
    let matrix = options.matrix;
    let method = options.method;
    if (isDirectPairwiseMode(options.mode)) {
      const resolved = directMatrix(target.width, target.height, reference.width, reference.height, options.mode);
      matrix = resolved.matrix;
      method = resolved.method;
    } else if (swapped) {
      matrix = invertHomography(options.matrix);
      if (!matrix) throw new Error("The fitted transform cannot be inverted for swapped A/B comparison.");
    }
    const isDiff = options.view === "difference";
    const metrics = comparePixels(target, reference, matrix, isDiff, {
      gain: options.gain,
      threshold: options.threshold,
      visualization: options.visualization,
    });
    const canvas = new OffscreenCanvas(target.width, target.height);
    canvas.getContext("2d").putImageData(target, 0, 0);
    const evidence = await canvas.convertToBlob({ type: "image/png" });
    self.postMessage({ id, type: "result", metrics: { ...metrics, method, swapped }, evidence });
  } catch (error) {
    self.postMessage({ id, type: "error", message: error.message });
  }
};
