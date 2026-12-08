// Recover encoded colors before canvas premultiplication discards transparent RGB.
export async function readHiddenPng(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const signature = [137, 80, 78, 71, 13, 10, 26, 10];
  if (!signature.every((byte, i) => bytes[i] === byte)) throw new Error('Hidden RGB inspection requires a PNG image.');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 33 || view.getUint32(8) !== 13 || String.fromCharCode(...bytes.subarray(12, 16)) !== 'IHDR') throw new Error('Invalid PNG header.');
  const width = view.getUint32(16), height = view.getUint32(20), depth = bytes[24], type = bytes[25], interlace = bytes[28];
  const depths = { 0: [1, 2, 4, 8, 16], 2: [8, 16], 3: [1, 2, 4, 8], 4: [8, 16], 6: [8, 16] };
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[type];
  if (!width || !height || width * height > 40000000 || !depths[type]?.includes(depth) || bytes[26] || bytes[27] || interlace > 1) throw new Error('Invalid or unsupported PNG format.');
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
      const filter = raw[offset++], row = raw.slice(offset, offset + rowBytes); offset += rowBytes;
      if (filter > 4) throw new Error('Invalid PNG filter.');
      for (let x = 0; x < row.length; x++) {
        const a = x >= bpp ? row[x - bpp] : 0, b = previous[x], c = x >= bpp ? previous[x - bpp] : 0;
        const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        row[x] = (row[x] + (filter === 1 ? a : filter === 2 ? b : filter === 3 ? Math.floor((a + b) / 2) : filter === 4 ? (pa <= pb && pa <= pc ? a : pb <= pc ? b : c) : 0)) & 255;
      }
      for (let x = 0; x < w; x++) {
        const values = Array.from({ length: channels }, (_, c) => sample(row, x * channels + c));
        let rgb, alpha = max;
        if (type === 3) {
          const i = values[0];
          if (i * 3 + 2 >= palette.length) throw new Error('Invalid PNG palette index.');
          rgb = [palette[i * 3], palette[i * 3 + 1], palette[i * 3 + 2]];
          alpha = transparency?.[i] ?? 255;
        } else if (type === 0 || type === 4) {
          rgb = Array(3).fill(scale(values[0]));
          if (type === 4) alpha = values[1];
          else if (transparency && values[0] === transparent(0)) alpha = 0;
        } else {
          rgb = values.slice(0, 3).map(scale);
          if (type === 6) alpha = values[3];
          else if (transparency && values.slice(0, 3).every((value, i) => value === transparent(i * 2))) alpha = 0;
        }
        const out = ((y0 + y * dy) * width + x0 + x * dx) * 4;
        if (alpha < (type === 3 ? 255 : max)) { result.set(rgb, out); count++; }
        result[out + 3] = 255;
      }
      previous = row;
    }
  }
  return { width, height, data: result, count, kind: 'png' };
}

// Expose complete baseline JPEG MCUs by extending the frame dimensions without changing encoded data.
export function expandJpegFrame(source) {
  const bytes = new Uint8Array(source);
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) throw new Error('Select a PNG or JPEG image.');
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
      if (marker !== 0xc0) throw new Error('JPEG edge inspection currently supports baseline sequential JPEGs only.');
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
      frame = { width, height, paddedWidth, paddedHeight, count, offset };
    }
    if (marker === 0xda) {
      // shortcut: progressive and non-interleaved scans are rejected; support them with a coefficient-aware decoder.
      if (!frame || bytes[offset + 2] !== frame.count || length !== 6 + 2 * frame.count) throw new Error('JPEG edge inspection requires an interleaved baseline scan.');
      const patched = bytes.slice();
      patched[frame.offset + 3] = frame.paddedHeight >> 8; patched[frame.offset + 4] = frame.paddedHeight & 255;
      patched[frame.offset + 5] = frame.paddedWidth >> 8; patched[frame.offset + 6] = frame.paddedWidth & 255;
      return { ...frame, bytes: patched };
    }
    offset = end;
  }
  throw new Error('JPEG frame or scan not found.');
}

export async function readHiddenJpeg(file) {
  const frame = expandJpegFrame(new Uint8Array(await file.arrayBuffer()));
  if (frame.width === frame.paddedWidth && frame.height === frame.paddedHeight) {
    const data = new Uint8ClampedArray(frame.width * frame.height * 4);
    for (let i = 3; i < data.length; i += 4) data[i] = 255;
    return { kind: 'jpeg', width: frame.width, height: frame.height, count: 0, data };
  }
  const image = await createImageBitmap(new Blob([frame.bytes], { type: 'image/jpeg' }), { imageOrientation: 'none' });
  try {
    if (image.width !== frame.paddedWidth || image.height !== frame.paddedHeight) throw new Error('Browser could not decode the expanded JPEG frame.');
    const canvas = new OffscreenCanvas(image.width, image.height), ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(image, 0, 0);
    const result = ctx.getImageData(0, 0, image.width, image.height).data;
    for (let y = 0; y < frame.height; y++) for (let x = 0; x < frame.width; x++) {
      const i = (y * image.width + x) * 4;
      result[i] = result[i + 1] = result[i + 2] = 0;
    }
    return { kind: 'jpeg', width: image.width, height: image.height, count: image.width * image.height - frame.width * frame.height, data: result };
  } finally { image.close(); }
}
