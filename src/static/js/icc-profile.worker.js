import { instantiate } from 'lcms-wasm';
import wasmUrl from 'lcms-wasm/dist/lcms.wasm?url';
import { embeddedIcc, convertIcc } from './icc-profile.js';

self.onmessage = async ({ data: file }) => {
  try {
    const profile = await embeddedIcc(new Uint8Array(await file.arrayBuffer()));
    if (!profile) throw new Error('No embedded ICC profile found in this image.');
    const bitmap = await createImageBitmap(file, { colorSpaceConversion: 'none' });
    let width, height, pixels;
    try {
      const scale = Math.min(1, 1000 / Math.max(bitmap.width, bitmap.height));
      width = Math.max(1, Math.round(bitmap.width * scale));
      height = Math.max(1, Math.round(bitmap.height * scale));
      const canvas = new OffscreenCanvas(width, height), ctx = canvas.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(bitmap, 0, 0, width, height);
      pixels = ctx.getImageData(0, 0, width, height).data;
    } finally { bitmap.close(); }
    const rgb = new Uint8Array(width * height * 3);
    for (let i = 0, j = 0; i < pixels.length; i += 4) {
      rgb[j++] = pixels[i]; rgb[j++] = pixels[i + 1]; rgb[j++] = pixels[i + 2];
    }
    const lcms = await instantiate({ locateFile: () => wasmUrl });
    const converted = convertIcc(lcms, profile, rgb);
    const output = new Uint8ClampedArray(width * 3 * height * 4);
    let changed = 0;
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const pixel = y * width + x, source = pixel * 3, alpha = pixels[pixel * 4 + 3];
      const out = (y * width * 3 + x) * 4;
      let diff = false;
      for (let c = 0; c < 3; c++) {
        const a = rgb[source + c], b = converted[source + c];
        output[out + c] = a;
        output[out + width * 4 + c] = b;
        output[out + width * 8 + c] = Math.min(255, Math.abs(a - b) * 8);
        diff ||= a !== b;
      }
      output[out + 3] = alpha;
      output[out + width * 4 + 3] = alpha;
      output[out + width * 8 + 3] = 255;
      if (diff && alpha) changed++;
    }
    self.postMessage({ width: width * 3, height, data: output, changed }, [output.buffer]);
  } catch (error) { self.postMessage({ error: error.message || 'ICC comparison failed.' }); }
};
