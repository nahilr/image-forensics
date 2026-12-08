import { instantiate } from 'lcms-wasm';
import wasmUrl from 'lcms-wasm/dist/lcms.wasm?url';
import { embeddedIcc, convertIcc, parseIccHeader } from './icc-profile.js';

let lcmsPromise;

self.onmessage = async ({ data: file }) => {
  try {
    const profile = await embeddedIcc(new Uint8Array(await file.arrayBuffer()));
    if (!profile) throw new Error('No embedded ICC profile found in this image.');
    lcmsPromise ||= instantiate({ locateFile: () => wasmUrl });
    const [lcms, bitmap] = await Promise.all([
      lcmsPromise,
      createImageBitmap(file, { colorSpaceConversion: 'none' }),
    ]);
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
    const converted = convertIcc(lcms, profile, rgb);
    const profileInfo = parseIccHeader(profile);
    const output = new Uint8ClampedArray(width * 3 * height * 4);
    const stride = width * 4;
    const stride2 = width * 8;
    const outStride = width * 12;
    let changed = 0;
    for (let y = 0; y < height; y++) {
      const rowPix = y * width * 4;
      const rowSrc = y * width * 3;
      const rowOut = y * outStride;
      for (let x = 0; x < width; x++) {
        const pOff = rowPix + x * 4;
        const sOff = rowSrc + x * 3;
        const out = rowOut + x * 4;
        const alpha = pixels[pOff + 3];
        const a0 = rgb[sOff], a1 = rgb[sOff + 1], a2 = rgb[sOff + 2];
        const b0 = converted[sOff], b1 = converted[sOff + 1], b2 = converted[sOff + 2];
        output[out] = a0;
        output[out + 1] = a1;
        output[out + 2] = a2;
        output[out + 3] = alpha;
        const m = out + stride;
        output[m] = b0;
        output[m + 1] = b1;
        output[m + 2] = b2;
        output[m + 3] = alpha;
        const r = out + stride2;
        const d0 = a0 > b0 ? a0 - b0 : b0 - a0;
        const d1 = a1 > b1 ? a1 - b1 : b1 - a1;
        const d2 = a2 > b2 ? a2 - b2 : b2 - a2;
        output[r] = d0 > 31 ? 255 : d0 << 3;
        output[r + 1] = d1 > 31 ? 255 : d1 << 3;
        output[r + 2] = d2 > 31 ? 255 : d2 << 3;
        output[r + 3] = 255;
        if (alpha && (a0 !== b0 || a1 !== b1 || a2 !== b2)) changed++;
      }
    }
    self.postMessage({ width: width * 3, height, data: output, changed, profileInfo }, [output.buffer]);
  } catch (error) { self.postMessage({ error: error.message || 'ICC comparison failed.' }); }
};
