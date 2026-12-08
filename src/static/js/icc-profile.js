const LIMIT = 4 * 1024 * 1024;
const text = (bytes, start, length) => String.fromCharCode(...bytes.subarray(start, start + length));

// Extract embedded ICC bytes without relying on the browser's color-managed decode.
export async function embeddedIcc(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    const parts = [];
    let total = 0;
    for (let i = 2; i + 4 <= bytes.length;) {
      if (bytes[i++] !== 0xff) throw new Error('Malformed JPEG marker.');
      while (bytes[i] === 0xff) i++;
      const marker = bytes[i++];
      if (marker === 0xda || marker === 0xd9) break;
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
      if (i + 2 > bytes.length) throw new Error('Truncated JPEG marker.');
      const size = view.getUint16(i);
      if (size < 2 || i + size > bytes.length) throw new Error('Invalid JPEG marker length.');
      if (marker === 0xe2 && size >= 16 && text(bytes, i + 2, 12) === 'ICC_PROFILE\0') {
        const index = bytes[i + 14], count = bytes[i + 15];
        if (!index || !count || index > count || (total && total !== count) || parts[index]) throw new Error('Invalid JPEG ICC segment sequence.');
        total = count;
        parts[index] = bytes.slice(i + 16, i + size);
      }
      i += size;
    }
    if (!total) return null;
    if (parts.filter(Boolean).length !== total) throw new Error('Incomplete JPEG ICC profile.');
    return combine(parts.slice(1));
  }
  if (text(bytes, 0, 8) === '\x89PNG\r\n\x1a\n') {
    for (let i = 8; i + 12 <= bytes.length;) {
      const size = view.getUint32(i);
      if (size > bytes.length - i - 12) throw new Error('Invalid PNG chunk length.');
      const type = text(bytes, i + 4, 4);
      if (type === 'iCCP') {
        const data = bytes.subarray(i + 8, i + 8 + size), zero = data.indexOf(0);
        if (zero < 1 || zero > 79 || zero + 2 > data.length || data[zero + 1] !== 0) throw new Error('Invalid PNG ICC profile.');
        const reader = new Blob([data.subarray(zero + 2)]).stream().pipeThrough(new DecompressionStream('deflate')).getReader();
        const parts = []; let length = 0;
        try {
          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            length += value.length;
            if (length > LIMIT) throw new Error('ICC profile exceeds 4 MiB.');
            parts.push(value);
          }
        } finally { await reader.cancel().catch(() => {}); }
        return combine(parts);
      }
      if (type === 'IEND') break;
      i += size + 12;
    }
    return null;
  }
  if (text(bytes, 0, 4) === 'RIFF' && text(bytes, 8, 4) === 'WEBP') {
    const end = view.getUint32(4, true) + 8;
    if (end > bytes.length || end < 12) throw new Error('Invalid WebP length.');
    for (let i = 12; i + 8 <= end;) {
      const size = view.getUint32(i + 4, true);
      if (size > end - i - 8) throw new Error('Invalid WebP chunk length.');
      if (text(bytes, i, 4) === 'ICCP') return combine([bytes.subarray(i + 8, i + 8 + size)]);
      i += 8 + size + (size & 1);
    }
    return null;
  }
  throw new Error('Embedded ICC inspection supports JPEG, PNG and WebP.');
}

function combine(parts) {
  const size = parts.reduce((sum, part) => sum + part.length, 0);
  if (size > LIMIT) throw new Error('ICC profile exceeds 4 MiB.');
  const result = new Uint8Array(size); let offset = 0;
  for (const part of parts) { result.set(part, offset); offset += part.length; }
  return result;
}

export function convertIcc(lcms, bytes, rgb) {
  let source = 0, destination = 0, transform = 0;
  try {
    source = lcms.cmsOpenProfileFromMem(bytes, bytes.length);
    if (!source) throw new Error('The embedded ICC profile is invalid.');
    if (lcms.cmsGetColorSpaceASCII(source) !== 'RGB') throw new Error('Only RGB ICC profiles can be compared with browser-decoded RGB pixels.');
    destination = lcms.cmsCreate_sRGBProfile();
    const format = (4 << 16) | (3 << 3) | 1; // LittleCMS TYPE_RGB_8
    transform = lcms.cmsCreateTransform(source, format, destination, format, 1, 0);
    if (!transform) throw new Error('Unable to create ICC color transform.');
    return lcms.cmsDoTransform(transform, rgb, rgb.length / 3);
  } finally {
    if (transform) lcms.cmsDeleteTransform(transform);
    // lcms-wasm 1.0.3 binds cmsCloseProfile to the wrong symbol.
    if (destination) lcms.ccall('cmsCloseProfile', 'number', ['number'], [destination]);
    if (source) lcms.ccall('cmsCloseProfile', 'number', ['number'], [source]);
  }
}
