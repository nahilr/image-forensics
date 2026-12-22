// Recover encoded colors before canvas premultiplication discards transparent RGB.
export async function readHiddenPng(file, { storedSamples = false, preserveAlpha = false, bytes: providedBytes } = {}) {
  const bytes = providedBytes ?? new Uint8Array(await file.arrayBuffer());
  const signature = [137, 80, 78, 71, 13, 10, 26, 10];
  if (!signature.every((byte, i) => bytes[i] === byte)) throw new Error('Hidden RGB inspection requires a PNG image.');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 33 || view.getUint32(8) !== 13 || String.fromCharCode(...bytes.subarray(12, 16)) !== 'IHDR') throw new Error('Invalid PNG header.');
  const width = view.getUint32(16), height = view.getUint32(20), depth = bytes[24], type = bytes[25], interlace = bytes[28];
  const depths = { 0: [1, 2, 4, 8, 16], 2: [8, 16], 3: [1, 2, 4, 8], 4: [8, 16], 6: [8, 16] };
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[type];
  if (!width || !height || width * height > 40000000 || !depths[type]?.includes(depth) || bytes[26] || bytes[27] || interlace > 1) throw new Error('Invalid or unsupported PNG format.');
  if (storedSamples && (depth !== 8 || (type !== 2 && type !== 6))) throw new Error("Stored RGB samples require an 8-bit truecolor PNG.");
  const parts = [];
  let palette, transparency, ended = false;
  for (let offset = 8; offset + 12 <= bytes.length;) {
    const size = view.getUint32(offset);
    if (size > bytes.length - offset - 12) throw new Error('Invalid PNG chunk length.');
    const name = String.fromCharCode(...bytes.subarray(offset + 4, offset + 8));
    const chunk = bytes.subarray(offset + 8, offset + 8 + size);
    if (name === 'IDAT') parts.push(chunk);
    if (name === 'PLTE') palette = chunk;
    if (name === 'tRNS') transparency = chunk;
    offset += size + 12;
    if (name === 'IEND') { ended = true; break; }
  }
  if (!ended || !parts.length || (type === 3 && (!palette || palette.length % 3 || palette.length > 768)) || (type === 0 && transparency && transparency.length !== 2) || (type === 2 && transparency && transparency.length !== 6) || (type === 3 && transparency && transparency.length > palette.length / 3)) throw new Error('Invalid PNG image data.');
  if (typeof DecompressionStream === 'undefined') throw new Error('PNG decompression is unavailable.');
  const passes = interlace ? [[0,0,8,8], [4,0,8,8], [0,4,4,8], [2,0,4,4], [0,2,2,4], [1,0,2,2], [0,1,1,2]] : [[0,0,1,1]];
  const dimensions = passes.map(([x, y, dx, dy]) => [Math.max(0, Math.ceil((width - x) / dx)), Math.max(0, Math.ceil((height - y) / dy))]);
  const expected = dimensions.reduce((sum, [w, h]) => sum + (w && h ? (Math.ceil(w * channels * depth / 8) + 1) * h : 0), 0);
  const reader = new Blob(parts).stream().pipeThrough(new DecompressionStream('deflate')).getReader();
  const raw = new Uint8Array(expected);
  let used = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    if (value.length > expected - used) { await reader.cancel(); throw new Error('Invalid PNG data length.'); }
    raw.set(value, used); used += value.length;
  }
  if (used !== expected) throw new Error('Incomplete PNG pixel data.');
  const result = new Uint8ClampedArray(width * height * 4);
  const sample = (row, index) => depth === 16 ? row[index * 2] * 256 + row[index * 2 + 1] : depth === 8 ? row[index] : (row[Math.floor(index * depth / 8)] >> (8 - depth - (index * depth % 8))) & ((1 << depth) - 1);
  const max = depth === 16 ? 65535 : (1 << depth) - 1;
  const scale = (value) => Math.round(value * 255 / max);
  const transparent = (index) => transparency[index] * 256 + transparency[index + 1];
  let offset = 0, count = 0;
  for (let pass = 0; pass < passes.length; pass++) {
    const [x0, y0, dx, dy] = passes[pass], [w, h] = dimensions[pass];
    if (!w || !h) continue;
    const rowBytes = Math.ceil(w * channels * depth / 8), bpp = Math.max(1, Math.ceil(channels * depth / 8));
    let previous = new Uint8Array(rowBytes);
    for (let y = 0; y < h; y++) {
      const filter = raw[offset++];
      const row = raw.subarray(offset, offset + rowBytes);
      offset += rowBytes;
      if (filter > 4) throw new Error('Invalid PNG filter.');
      if (filter === 1) {
        for (let x = bpp; x < rowBytes; x++) row[x] = (row[x] + row[x - bpp]) & 255;
      } else if (filter === 2) {
        for (let x = 0; x < rowBytes; x++) row[x] = (row[x] + previous[x]) & 255;
      } else if (filter === 3) {
        for (let x = 0; x < bpp; x++) row[x] = (row[x] + (previous[x] >> 1)) & 255;
        for (let x = bpp; x < rowBytes; x++) row[x] = (row[x] + ((row[x - bpp] + previous[x]) >> 1)) & 255;
      } else if (filter === 4) {
        for (let x = 0; x < bpp; x++) row[x] = (row[x] + previous[x]) & 255;
        for (let x = bpp; x < rowBytes; x++) {
          const a = row[x - bpp], b = previous[x], c = previous[x - bpp];
          const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
          row[x] = (row[x] + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c)) & 255;
        }
      }
      const rowOutBase = (y0 + y * dy) * width + x0;
      const stepOut = dx * 4;
      let out = rowOutBase * 4;
      if (depth === 8 && type === 6) {
        for (let x = 0, s = 0; x < w; x++, s += 4, out += stepOut) {
          if (storedSamples || row[s + 3] < 255) {
            result[out] = row[s];
            result[out + 1] = row[s + 1];
            result[out + 2] = row[s + 2];
            count++;
          }
          result[out + 3] = storedSamples && preserveAlpha ? row[s + 3] : 255;
        }
      } else if (depth === 8 && type === 2) {
        const hasTrns = Boolean(transparency);
        const tr0 = hasTrns ? transparent(0) : -1;
        const tr1 = hasTrns ? transparent(2) : -1;
        const tr2 = hasTrns ? transparent(4) : -1;
        for (let x = 0, s = 0; x < w; x++, s += 3, out += stepOut) {
          if (storedSamples || (hasTrns && row[s] === tr0 && row[s + 1] === tr1 && row[s + 2] === tr2)) {
            result[out] = row[s];
            result[out + 1] = row[s + 1];
            result[out + 2] = row[s + 2];
            count++;
          }
          result[out + 3] = 255;
        }
      } else if (depth === 8 && type === 4) {
        for (let x = 0, s = 0; x < w; x++, s += 2, out += stepOut) {
          if (row[s + 1] < 255) {
            const g = row[s];
            result[out] = g;
            result[out + 1] = g;
            result[out + 2] = g;
            count++;
          }
          result[out + 3] = 255;
        }
      } else {
        for (let x = 0; x < w; x++, out += stepOut) {
          const base = x * channels;
          if (type === 3) {
            const i = sample(row, base);
            if (i * 3 + 2 >= palette.length) throw new Error('Invalid PNG palette index.');
            const alpha = transparency?.[i] ?? 255;
            if (alpha < 255) {
              result[out] = palette[i * 3];
              result[out + 1] = palette[i * 3 + 1];
              result[out + 2] = palette[i * 3 + 2];
              count++;
            }
          } else if (type === 0 || type === 4) {
            const v0 = sample(row, base);
            const alpha = type === 4 ? sample(row, base + 1) : (transparency && v0 === transparent(0) ? 0 : max);
            if (alpha < max) {
              const g = scale(v0);
              result[out] = g;
              result[out + 1] = g;
              result[out + 2] = g;
              count++;
            }
          } else {
            const v0 = sample(row, base), v1 = sample(row, base + 1), v2 = sample(row, base + 2);
            const alpha = type === 6 ? sample(row, base + 3) : (transparency && v0 === transparent(0) && v1 === transparent(2) && v2 === transparent(4) ? 0 : max);
            if (alpha < max) {
              result[out] = scale(v0);
              result[out + 1] = scale(v1);
              result[out + 2] = scale(v2);
              count++;
            }
          }
          result[out + 3] = 255;
        }
      }
      previous = row;
    }
  }
  return { width, height, data: result, count, kind: 'png' };
}

// Expose complete JPEG MCUs by extending the frame dimensions without changing encoded data.
export function expandJpegFrame(source, { allowExtended = false } = {}) {
  const bytes = new Uint8Array(source);
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) throw new Error('Select a PNG, JPEG, or WebP image.');
  let offset = 2, frame;
  while (offset + 4 <= bytes.length) {
    if (bytes[offset++] !== 0xff) throw new Error('Invalid JPEG marker.');
    while (bytes[offset] === 0xff) offset++;
    const marker = bytes[offset++];
    if (marker === 0xd9) break;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (offset + 2 > bytes.length) throw new Error('Invalid JPEG segment.');
    const length = bytes[offset] * 256 + bytes[offset + 1], end = offset + length;
    if (length < 2 || end > bytes.length) throw new Error('Invalid JPEG segment.');
    if ((marker >= 0xc0 && marker <= 0xcf) && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      const supportedSof = allowExtended ? (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) : marker === 0xc0;
      if (!supportedSof) throw new Error('JPEG edge inspection currently supports baseline sequential JPEGs only.');
      const count = bytes[offset + 7];
      if (!count || count > 4 || frame || length !== 8 + count * 3 || bytes[offset + 2] !== 8) throw new Error('Invalid JPEG frame.');
      const height = bytes[offset + 3] * 256 + bytes[offset + 4], width = bytes[offset + 5] * 256 + bytes[offset + 6];
      let maxH = 0, maxV = 0;
      for (let i = 0; i < count; i++) {
        const hv = bytes[offset + 9 + i * 3];
        maxH = Math.max(maxH, hv >> 4); maxV = Math.max(maxV, hv & 15);
      }
      if (!width || !height || !maxH || !maxV || maxH > 4 || maxV > 4) throw new Error('Invalid JPEG dimensions or sampling.');
      const paddedWidth = Math.ceil(width / (8 * (count === 1 ? 1 : maxH))) * (8 * (count === 1 ? 1 : maxH));
      const paddedHeight = Math.ceil(height / (8 * (count === 1 ? 1 : maxV))) * (8 * (count === 1 ? 1 : maxV));
      if (paddedWidth > 65535 || paddedHeight > 65535 || paddedWidth * paddedHeight > 40000000) throw new Error('JPEG padded dimensions exceed the inspection limit.');
      frame = { width, height, paddedWidth, paddedHeight, count, offset, progressive: marker === 0xc2 };
    }
    if (marker === 0xda) {
      const scanComponents = bytes[offset + 2];
      const validScan = allowExtended
        ? (frame && scanComponents >= 1 && scanComponents <= frame.count && length === 6 + 2 * scanComponents)
        : (frame && scanComponents === frame.count && length === 6 + 2 * frame.count);
      if (!validScan) throw new Error('JPEG edge inspection requires an interleaved baseline scan.');
      const patched = bytes.slice();
      patched[frame.offset + 3] = frame.paddedHeight >> 8; patched[frame.offset + 4] = frame.paddedHeight & 255;
      patched[frame.offset + 5] = frame.paddedWidth >> 8; patched[frame.offset + 6] = frame.paddedWidth & 255;
      return { ...frame, bytes: patched, interleaved: scanComponents === frame.count };
    }
    offset = end;
  }
  throw new Error('JPEG frame or scan not found.');
}

// Work on a decode-only copy because some browsers still honor EXIF orientation.
export function jpegWithoutExif(bytes) {
  const parts = [];
  let offset = 2, keepFrom = 0;
  while (offset + 4 <= bytes.length && bytes[offset] === 255) {
    const start = offset++;
    while (bytes[offset] === 255) offset++;
    const marker = bytes[offset++];
    if (marker === 0xda || marker === 0xd9) break;
    if (marker === 1 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    const length = bytes[offset] * 256 + bytes[offset + 1];
    const end = offset + length;
    if (!(length >= 2) || end > bytes.length) break;
    if (marker === 0xe1 && length >= 8 &&
        String.fromCharCode(...bytes.subarray(offset + 2, offset + 8)) === 'Exif\0\0') {
      parts.push(bytes.subarray(keepFrom, start));
      keepFrom = end;
    }
    offset = end;
  }
  parts.push(bytes.subarray(keepFrom));
  return new Blob(parts, { type: 'image/jpeg' });
}

export async function readHiddenJpeg(file) {
  const frame = expandJpegFrame(new Uint8Array(await file.arrayBuffer()), { allowExtended: true });
  if (frame.width === frame.paddedWidth && frame.height === frame.paddedHeight) {
    const data = new Uint8ClampedArray(frame.width * frame.height * 4);
    for (let i = 3; i < data.length; i += 4) data[i] = 255;
    return { kind: 'jpeg', width: frame.width, height: frame.height, count: 0, data, progressive: frame.progressive };
  }
  const image = await createImageBitmap(jpegWithoutExif(frame.bytes), { imageOrientation: 'none' });
  try {
    if (image.width !== frame.paddedWidth || image.height !== frame.paddedHeight) throw new Error('Browser could not decode the expanded JPEG frame.');
    const canvas = new OffscreenCanvas(image.width, image.height), ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(image, 0, 0);
    const result = ctx.getImageData(0, 0, image.width, image.height).data;
    for (let y = 0; y < frame.height; y++) {
      const row = y * image.width * 4;
      for (let x = 0; x < frame.width; x++) {
        const i = row + x * 4;
        result[i] = result[i + 1] = result[i + 2] = 0;
      }
    }
    return { kind: 'jpeg', width: image.width, height: image.height, count: image.width * image.height - frame.width * frame.height, data: result, progressive: frame.progressive };
  } finally { image.close(); }
}

export async function readHiddenWebp(file) {
  const header = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  if (String.fromCharCode(...header.subarray(0, 4)) !== 'RIFF' || String.fromCharCode(...header.subarray(8, 12)) !== 'WEBP') {
    throw new Error('Hidden RGB inspection requires a PNG, JPEG, or WebP image.');
  }
  const bitmap = await createImageBitmap(file, { imageOrientation: 'none', colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
  try {
    const { width, height } = bitmap;
    if (width * height > 40000000) throw new Error('WebP dimensions exceed the inspection limit.');
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(bitmap, 0, 0);
    const result = ctx.getImageData(0, 0, width, height).data;
    let count = 0;
    for (let i = 0; i < result.length; i += 4) {
      if (result[i + 3] < 255) {
        count++;
      } else {
        result[i] = result[i + 1] = result[i + 2] = 0;
      }
      result[i + 3] = 255;
    }
    return { kind: 'webp', width, height, count, data: result };
  } finally {
    bitmap.close();
  }
}
