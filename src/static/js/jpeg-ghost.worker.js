import { scanGhostLane } from "./jpeg-ghost.js";

self.onmessage = async ({ data: params }) => {
  try {
    // The native JPEG decode is opaque. Reuse its exact RGBA samples so
    // each lane sees the same orientation and color conversion.
    const { width, height, data } = params;
    const canvas = new OffscreenCanvas(width, height);
    canvas.getContext("2d", { willReadFrequently: true }).putImageData(new ImageData(data, width, height), 0, 0);
    const largest = await scanGhostLane({ ...params, canvas }, () => self.postMessage({ progress: true }));
    self.postMessage({ largest });
  } catch (error) {
    self.postMessage({ error: String(error) });
  }
};
