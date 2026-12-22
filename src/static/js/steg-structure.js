// All offsets are relative to the supplied byte view, never its underlying buffer.
// These are container boundaries and byte patterns, not proof of a second file.
const PNG = "\x89PNG\r\n\x1a\n";
const LIMIT = 256;
const prefixes = Array.from({ length: 256 }, () => null);
const hasPrefix = new Uint8Array(256);
for (const [type, magic] of [
  ["PNG", PNG], ["GIF", "GIF87a"], ["GIF", "GIF89a"], ["WebP", "RIFF"],
  ["TIFF", "II*\0"], ["TIFF", "MM\0*"], ["PDF", "%PDF-"],
  ["ZIP local header", "PK\x03\x04"], ["ZIP end record", "PK\x05\x06"],
  ["RAR", "Rar!\x1a\x07\0"], ["RAR", "Rar!\x1a\x07\x01\0"],
  ["7-Zip", "7z\xbc\xaf\x27\x1c"], ["XZ", "\xfd7zXZ\0"],
  ["SQLite", "SQLite format 3\0"], ["Ogg", "OggS\0"], ["FLAC", "fLaC"],
  ["JPEG", "\xff\xd8\xff"],
]) {
  const first = magic.charCodeAt(0);
  const magicBytes = Uint8Array.from(magic, (ch) => ch.charCodeAt(0));
  (prefixes[first] ??= []).push({ type, magicBytes, length: magicBytes.length });
  hasPrefix[first] = 1;
}

function matches(bytes, offset, magic) {
  for (let i = 0; i < magic.length; i++) {
    if (bytes[offset + i] !== magic.charCodeAt(i)) return false;
  }
  return true;
}

function matchesBytes(bytes, offset, magicBytes, length) {
  if (offset + length > bytes.length) return false;
  for (let i = 1; i < length; i++) {
    if (bytes[offset + i] !== magicBytes[i]) return false;
  }
  return true;
}

export function scanSignatures(bytes, start = 0) {
  const signatures = [];
  let total = 0;
  const len = bytes.length;
  for (let offset = start; offset < len; offset++) {
    const b = bytes[offset];
    if (!hasPrefix[b]) continue;
    const candidates = prefixes[b];
    for (let j = 0; j < candidates.length; j++) {
      const { type, magicBytes, length } = candidates[j];
      if (!matchesBytes(bytes, offset, magicBytes, length)) continue;
      if (type === "WebP" && (offset + 12 > len || bytes[offset + 8] !== 87 || bytes[offset + 9] !== 69 || bytes[offset + 10] !== 66 || bytes[offset + 11] !== 80)) continue;
      if (type === "JPEG") {
        const marker = bytes[offset + 3];
        if (marker === undefined || marker < 0xc0 || (marker >= 0xd0 && marker <= 0xd9)) continue;
      }
      total++;
      if (signatures.length < LIMIT) signatures.push({ type, offset });
    }
  }
  return { signatures, total };
}

// ITU-T T.81 Annex B. APP segments can contain entire thumbnail JPEGs.
// Only interpret unstuffed markers outside length-delimited segment payloads.
function jpegEnd(bytes, view) {
  let offset = 2, scan = false;
  while (offset < bytes.length) {
    if (scan) offset = bytes.indexOf(0xff, offset);
    if (offset < 0 || bytes[offset] !== 0xff) break;
    while (bytes[offset] === 0xff) offset++;
    const marker = bytes[offset++];
    if (marker === 0xd9) return offset;
    if (marker === 1) continue;
    if (marker === 0 || (marker >= 0xd0 && marker <= 0xd7)) {
      if (scan) continue;
      break;
    }
    if (marker === 0xd8 || offset + 2 > bytes.length) break;
    const length = view.getUint16(offset);
    if (length < 2 || offset + length > bytes.length) break;
    offset += length;
    scan = marker === 0xda;
  }
  return null;
}

// PNG 3, sections 5 and 11. Check the entire type and payload, excluding length.
const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
  for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0);
  return value;
});

function pngEnd(bytes, view, ancillary, warnings) {
  let count = 0, badCRCs = 0, end = null;
  for (let offset = 8; offset + 12 <= bytes.length;) {
    const length = view.getUint32(offset);
    const payload = offset + 8, crcOffset = payload + length;
    if (length > 0x7fffffff || crcOffset + 4 > bytes.length) break;
    const type = String.fromCharCode(...bytes.subarray(offset + 4, payload));
    if (!/^[A-Za-z]{4}$/.test(type)) break;
    if ((offset === 8) !== (type === "IHDR")) break;
    if (type === "IHDR" && length !== 13) break;
    let crc = 0xffffffff;
    for (let i = offset + 4; i < crcOffset; i++) crc = (crc >>> 8) ^ crcTable[(crc ^ bytes[i]) & 255];
    const valid = (~crc >>> 0) === view.getUint32(crcOffset);
    if (!valid) {
      if (!badCRCs) warnings.push(`PNG CRC mismatch in ${type} at byte ${offset}. Treat chunk ranges with caution.`);
      badCRCs++;
    }
    offset = crcOffset + 4;
    if (type === "IEND") {
      if (length === 0 && valid) end = offset;
      break;
    }
    if (type.charCodeAt(0) & 32) {
      count++;
      if (count <= LIMIT) ancillary.push({ type, offset: payload, length });
    }
  }
  if (badCRCs > 1) warnings.push(`${badCRCs} PNG chunks failed their CRC checks.`);
  if (count > LIMIT) warnings.push(`Showing the first ${LIMIT} of ${count} ancillary chunks.`);
  return end;
}

// WebP RIFF size excludes the first 8 bytes. Chunks include odd-size padding.
function webpEnd(bytes, view, warnings) {
  const end = view.getUint32(4, true) + 8;
  if (end < 12 || end > bytes.length) return null;
  let offset = 12, oddPadding = false;
  while (offset + 8 <= end) {
    const length = view.getUint32(offset + 4, true);
    offset += 8 + length + (length & 1);
    if (offset > end) return null;
    if ((length & 1) && bytes[offset - 1] !== 0) oddPadding = true;
  }
  if (oddPadding) warnings.push("WebP contains nonzero RIFF padding.");
  return offset === end ? end : null;
}

// Empirical Shannon entropy over consecutive non-overlapping windows, including
// the final partial window. A high value is common in ordinary compressed files.
function profile(bytes, blockSize) {
  const counts = new Uint32Array(256), entropy = [];
  for (let start = 0; start < bytes.length; start += blockSize) {
    const end = Math.min(bytes.length, start + blockSize);
    counts.fill(0);
    for (let offset = start; offset < end; offset++) counts[bytes[offset]]++;
    let bits = 0;
    for (const count of counts) {
      if (!count) continue;
      const p = count / (end - start);
      bits -= p * Math.log2(p);
    }
    entropy.push(bits);
  }
  return entropy;
}

export function inspectStructure(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const warnings = [], ancillary = [];
  let format = "Unknown", end = null;
  if (matches(bytes, 0, "\xff\xd8")) {
    format = "JPEG";
    end = jpegEnd(bytes, view);
  } else if (matches(bytes, 0, PNG)) {
    format = "PNG";
    end = pngEnd(bytes, view, ancillary, warnings);
  } else if (matches(bytes, 0, "BM")) {
    format = "BMP";
    if (bytes.length >= 54) {
      const size = view.getUint32(2,true), start = view.getUint32(10,true), dib = view.getUint32(14,true);
      const width = view.getInt32(18,true), height = Math.abs(view.getInt32(22,true));
      const depth = view.getUint16(28,true);
      const pixelEnd = start + Math.ceil(width * depth / 32) * 4 * height;
      if ([40,52,56,108,124].includes(dib) && start >= 14 + dib && width > 0 && height > 0 &&
          view.getUint16(26,true) === 1 && [1,4,8,16,24,32].includes(depth) &&
          !view.getUint32(30,true) && pixelEnd <= size && size <= bytes.length) {
        end = size;
        if (pixelEnd < size) warnings.push((size-pixelEnd) + " bytes after BMP rows within declared size. May include profile data.");
      }
    }
  } else if (matches(bytes, 0, "RIFF") && matches(bytes, 8, "WEBP")) {
    format = "WebP";
    end = webpEnd(bytes, view, warnings);
  }
  if (format === "Unknown") warnings.push("Container boundaries are supported for JPEG, PNG, uncompressed Windows BMP and WebP only.");
  else if (end === null) warnings.push(`Unsupported, incomplete or malformed ${format} structure. Trailing length unavailable.`);
  const { signatures, total } = scanSignatures(bytes, 1);
  if (total > LIMIT) warnings.push(`Showing the first ${LIMIT} of ${total} signature matches.`);
  const blockSize = Math.max(1024, Math.ceil(bytes.length / 512));
  return {
    format, end, trailing: end === null ? null : bytes.length - end,
    signatures, ancillary, entropy: profile(bytes, blockSize), blockSize, warnings,
  };
}
