import exifr from "exifr";
import { createMD5, createSHA1, createSHA256 } from "hash-wasm";
import { photoshopPresets } from "./photoshop-presets.js";
import { computePerceptualHashesFromBitmap } from "./perceptual-hash.js";

const MAX_FILE_BYTES = 50 * 1024 * 1024;
const MAX_IMAGE_PIXELS = 40_000_000;
const CHUNK_BYTES = 1024 * 1024;
const INTERESTING_TAGS = [
  "photoshop", "adobe", "gimp", "lightroom", "canva", "snapseed", "paint.net",
  "affinity", "exif", "xmp", "jfif", "icc", "http://", "https://", "bfbmd",
  "creatortool", "software", "history", "gps", "dng", "apple", "samsung",
  "nikon", "canon", "sony", "midjourney", "dall-e", "dalle", "stable diffusion",
  "firefly", "ideogram", "flux", "c2pa", "jumbf", "synthid", "leonardo",
];
const INTERESTING_PATTERN = new RegExp(INTERESTING_TAGS.map((tag) => tag.replaceAll(".", "\\.")).join("|"), "i");

const STD_LUMA = [
  16, 11, 10, 16, 24, 40, 51, 61,
  12, 12, 14, 19, 26, 58, 60, 55,
  14, 13, 16, 24, 40, 57, 69, 56,
  14, 17, 22, 29, 51, 87, 80, 62,
  18, 22, 37, 56, 68, 109, 103, 77,
  24, 35, 55, 64, 81, 104, 113, 92,
  49, 64, 78, 87, 103, 121, 120, 101,
  72, 92, 95, 98, 112, 100, 103, 99,
];
const STD_CHROMA = [
  17, 18, 24, 47, 99, 99, 99, 99,
  18, 21, 26, 66, 99, 99, 99, 99,
  24, 26, 56, 99, 99, 99, 99, 99,
  47, 66, 99, 99, 99, 99, 99, 99,
  99, 99, 99, 99, 99, 99, 99, 99,
  99, 99, 99, 99, 99, 99, 99, 99,
  99, 99, 99, 99, 99, 99, 99, 99,
  99, 99, 99, 99, 99, 99, 99, 99,
];
const ZIGZAG = [
  0, 1, 8, 16, 9, 2, 3, 10,
  17, 24, 32, 25, 18, 11, 4, 5,
  12, 19, 26, 33, 40, 48, 41, 34,
  27, 20, 13, 6, 7, 14, 21, 28,
  35, 42, 49, 56, 57, 50, 43, 36,
  29, 22, 15, 23, 30, 37, 44, 51,
  58, 59, 52, 45, 38, 31, 39, 46,
  53, 60, 61, 54, 47, 55, 62, 63,
];

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const C2PA_UUID = [0x63, 0x32, 0x70, 0x61, 0x00, 0x11, 0x00, 0x10, 0x80, 0x00, 0x00, 0xaa, 0x00, 0x38, 0x9b, 0x71];
const JPEG_SOF_MARKERS = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);
const PNG_CRC_TABLE = Uint32Array.from({ length: 256 }, (_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ (value & 1 ? 0xedb88320 : 0);
  return value;
});

const WINDOWS_1252_DECODER = new TextDecoder("windows-1252");

const MIME_TYPES = {
  JPEG: "image/jpeg", PNG: "image/png", WEBP: "image/webp", GIF: "image/gif",
  AVIF: "image/avif", HEIC: "image/heic", BMP: "image/bmp", ICO: "image/x-icon", TIFF: "image/tiff",
};

function matches(bytes, offset, signature) {
  return signature.every((value, index) => bytes[offset + index] === value);
}

function ascii(bytes, offset, length) {
  return String.fromCharCode(...bytes.subarray(offset, offset + length));
}

export function identifyImageFormat(bytes) {
  if (matches(bytes, 0, [0xff, 0xd8, 0xff])) return "JPEG";
  if (matches(bytes, 0, PNG_SIGNATURE)) return "PNG";
  if (ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 4) === "WEBP") return "WEBP";
  if (["GIF87a", "GIF89a"].includes(ascii(bytes, 0, 6))) return "GIF";
  if (ascii(bytes, 0, 2) === "BM") return "BMP";
  if (matches(bytes, 0, [0, 0, 1, 0])) return "ICO";
  if (matches(bytes, 0, [0x49, 0x49, 0x2a, 0]) || matches(bytes, 0, [0x4d, 0x4d, 0, 0x2a])) return "TIFF";

  if (bytes.length >= 16 && ascii(bytes, 4, 4) === "ftyp") {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const end = view.getUint32(0);
    if (end < 16 || end > bytes.length || end % 4 !== 0) return null;
    let heic = false;
    for (let offset = 8; offset < end; offset += 4) {
      if (offset === 12) continue; // Minor version is not a brand.
      const brand = ascii(bytes, offset, 4);
      if (["avif", "avis"].includes(brand)) return "AVIF";
      if (["heic", "heix", "hevc", "hevx", "heim", "heis", "hevm", "hevs"].includes(brand)) heic = true;
    }
    if (heic) return "HEIC";
  }

  return null;
}

function qualityFromTable(candidate, standard) {
  if (!candidate) return null;
  const { precision, table } = candidate;
  const qualities = [];
  for (let quality = 1; quality <= 100; quality++) {
    const scale = quality < 50 ? Math.floor(5000 / quality) : 200 - quality * 2;
    const matchesQuality = standard.every((value, index) =>
      table[index] === Math.max(1, Math.min(precision === 8 ? 255 : 32767, Math.floor((value * scale + 50) / 100)))
    );
    if (matchesQuality) qualities.push(quality);
  }
  return qualities.length === 1 ? qualities[0] : null;
}

function readQuantizationTables(view, start, end) {
  const tables = [];
  for (let offset = start; offset < end;) {
    const header = view.getUint8(offset++);
    const precision = header >> 4;
    const id = header & 15;
    if (precision > 1 || id > 3 || offset + 64 * (precision + 1) > end) return null;
    const table = Array(64);
    for (let index = 0; index < 64; index++) {
      const value = precision ? view.getUint16(offset) : view.getUint8(offset);
      if (!value) return null;
      table[ZIGZAG[index]] = value;
      offset += precision + 1;
    }
    tables.push({ id, precision: precision ? 16 : 8, table });
  }
  return tables.length ? tables : null;
}

// Identify a JUMBF description by its box types, C2PA UUID and label.
function manifestStoreLength(bytes, view, start, end) {
  if (start + 38 > end || ascii(bytes, start + 4, 4) !== "jumb" || ascii(bytes, start + 12, 4) !== "jumd") return 0;
  const length = view.getUint32(start);
  const descriptionLength = view.getUint32(start + 8);
  if (descriptionLength < 30 || start + 8 + descriptionLength > end || length < 8 + descriptionLength + 8) return 0;
  if (!matches(bytes, start + 16, C2PA_UUID) || !(bytes[start + 32] & 2) || ascii(bytes, start + 33, 5) !== "c2pa\0") return 0;
  return length;
}

function trailingType(tail) {
  if (matches(tail, 0, [0x50, 0x4b, 0x03, 0x04]) || matches(tail, 0, [0x50, 0x4b, 0x05, 0x06])) return "ZIP signature";
  if (matches(tail, 0, [0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x00]) ||
      matches(tail, 0, [0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x01, 0x00])) return "RAR signature";
  if (matches(tail, 0, [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c])) return "7-Zip signature";
  if (ascii(tail, 0, 5) === "%PDF-") return "PDF signature";
  if (matches(tail, 0, [0xff, 0xd8, 0xff])) return "Additional JPEG signature";
  if (tail.every((byte) => byte === 0)) return "Zero padding";
  return null;
}

const JPEG_CODING_MODES = {
  0xc0: "Baseline sequential (SOF0)",
  0xc1: "Extended sequential (SOF1)",
  0xc2: "Progressive (SOF2)",
  0xc3: "Lossless (SOF3)",
};

function describeSubsampling(bytes, start, end) {
  const componentCount = bytes[start + 5];
  if (!componentCount || end - start < 6 + componentCount * 3) return { componentCount: null, subsampling: null };
  if (componentCount === 1) return { componentCount: 1, subsampling: "Grayscale (1 component)" };
  const factors = [];
  for (let i = 0; i < componentCount; i++) {
    const hv = bytes[start + 7 + i * 3];
    factors.push([hv >> 4, hv & 15]);
  }
  const [yH, yV] = factors[0];
  const restSame = factors.slice(1).every(([h, v]) => h === factors[1][0] && v === factors[1][1]);
  if (componentCount === 3 && restSame) {
    const [cH, cV] = factors[1];
    if (yH === 1 && yV === 1 && cH === 1 && cV === 1) return { componentCount, subsampling: "4:4:4" };
    if (yH === 2 && yV === 1 && cH === 1 && cV === 1) return { componentCount, subsampling: "4:2:2" };
    if (yH === 2 && yV === 2 && cH === 1 && cV === 1) return { componentCount, subsampling: "4:2:0" };
    if (yH === 1 && yV === 2 && cH === 1 && cV === 1) return { componentCount, subsampling: "4:4:0" };
    if (yH === 4 && yV === 1 && cH === 1 && cV === 1) return { componentCount, subsampling: "4:1:1" };
  }
  return { componentCount, subsampling: factors.map(([h, v]) => `${h}x${v}`).join(" / ") };
}

function appSegmentLabel(marker, bytes, start, end) {
  const len = end - start;
  if (marker === 0xe0 && len >= 5 && ascii(bytes, start, 5) === "JFIF\0") return "APP0 (JFIF)";
  if (marker === 0xe1 && len >= 6 && ascii(bytes, start, 6) === "Exif\0\0") return "APP1 (EXIF)";
  if (marker === 0xe1 && len >= 29 && ascii(bytes, start, 29) === "http://ns.adobe.com/xap/1.0/\0") return "APP1 (XMP)";
  if (marker === 0xe1 && len >= 35 && ascii(bytes, start, 35) === "http://ns.adobe.com/xmp/extension/\0") return "APP1 (ExtXMP)";
  if (marker === 0xe2 && len >= 12 && ascii(bytes, start, 12) === "ICC_PROFILE\0") return "APP2 (ICC)";
  if (marker === 0xe2 && len >= 4 && ascii(bytes, start, 4) === "MPF\0") return "APP2 (MPF)";
  if (marker === 0xeb && len >= 2 && ascii(bytes, start, 2) === "JP") return "APP11 (JUMBF/C2PA)";
  if (marker === 0xed && len >= 14 && ascii(bytes, start, 14) === "Photoshop 3.0\0") return "APP13 (Photoshop/IPTC)";
  if (marker === 0xee && len >= 5 && ascii(bytes, start, 5) === "Adobe") return "APP14 (Adobe)";
  return `APP${marker - 0xe0}`;
}

export function parseJPEGStructure(bytes) {
  const result = {
    image_bytes: 0, metadata_bytes: 0,
    is_jpeg: matches(bytes, 0, [0xff, 0xd8]),
    quantization_tables: [],
    markers: [],
    marker_count: 0,
    comments: [],
    comments_truncated: false,
    estimated_quality: null,
    estimated_quality_chroma: null,
    frame_dimensions: null,
    coding_mode: null,
    subsampling: null,
    component_count: null,
    frame_components: [],
    scan_count: 0,
    dht_count: 0,
    restart_interval: null,
    app_segments: [],
    mpf_present: false,
    c2pa_present: false,
    c2pa_segments: 0,
    c2pa_bytes: 0,
    eoi_offset: -1,
    trailing_bytes: 0,
    trailing_payload_type: null,
    structure_warning: null,
  };
  if (!result.is_jpeg) return result;

  const recordMarker = (marker, offset) => {
    result.marker_count++;
    // shortcut: only the first 4096 markers are retained, use paging if complete marker export is needed.
    if (result.markers.length < 4096) result.markers.push({ marker: marker.toString(16).toUpperCase().padStart(2, "0"), offset });
  };
  recordMarker(0xd8, 0);

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 2;
  let inScan = false;
  let scanStart = 0;
  let manifest = null;
  let manifestCount = 0;
  const quantizationTables = new Map();
  const redefinedTables = new Set();

  while (offset + 1 < bytes.length) {
    if (inScan) {
      offset = bytes.indexOf(0xff, offset);
      if (offset < 0) break;
    } else if (bytes[offset] !== 0xff) {
      result.structure_warning = "Unexpected data between JPEG markers.";
      break;
    }

    while (bytes[offset + 1] === 0xff) offset++;
    const marker = bytes[offset + 1];
    if (marker === undefined) break;
    if (inScan && (marker === 0 || (marker >= 0xd0 && marker <= 0xd7))) {
      if (marker !== 0) recordMarker(marker, offset);
      offset += 2;
      continue;
    }
    if (inScan) result.image_bytes += offset - scanStart;
    recordMarker(marker, offset);
    if (marker === 0xd9) {
      result.eoi_offset = offset;
      const tail = bytes.subarray(offset + 2);
      result.trailing_bytes = tail.length;
      if (tail.length) result.trailing_payload_type = trailingType(tail);
      break;
    }
    if (marker === 0xd8 || marker === 0 || (marker >= 0xd0 && marker <= 0xd7)) {
      result.structure_warning = "Unexpected standalone JPEG marker.";
      break;
    }
    if (marker === 0x01) {
      offset += 2;
      continue;
    }

    if (offset + 4 > bytes.length) break;
    const length = view.getUint16(offset + 2);
    const start = offset + 4;
    const end = offset + 2 + length;
    if (length < 2 || end > bytes.length) {
      result.structure_warning = "Invalid or incomplete JPEG marker length.";
      break;
    }

    if (marker === 0xfe || (marker >= 0xe0 && marker <= 0xef)) result.metadata_bytes += length - 2;
    if (marker === 0xfe) {
      // shortcut: comments are capped at 100 entries and 4096 bytes, add paging for full comment export.
      if (result.comments.length < 100) result.comments.push(WINDOWS_1252_DECODER.decode(bytes.subarray(start, Math.min(end, start + 4096))));
      else result.comments_truncated = true;
      if (end - start > 4096) result.comments_truncated = true;
    } else if (marker === 0xc4) {
      result.dht_count++;
    } else if (marker === 0xdd && end - start >= 2) {
      result.restart_interval = view.getUint16(start);
    } else if (marker === 0xda) {
      result.scan_count++;
    } else if (marker === 0xdb) {
      const tables = readQuantizationTables(view, start, end);
      if (tables) {
        for (const table of tables) {
          const previous = quantizationTables.get(table.id);
          if (previous && table.table.some((value, index) => value !== previous.table[index])) {
            redefinedTables.add(table.id);
          }
          quantizationTables.set(table.id, table);
        }
      } else {
        result.structure_warning ||= "An invalid JPEG quantization segment was skipped.";
      }
    } else if (JPEG_SOF_MARKERS.has(marker) && end - start >= 6 && !result.frame_dimensions) {
      const width = view.getUint16(start + 3);
      const height = view.getUint16(start + 1);
      if (width && height) result.frame_dimensions = { width, height };
      result.coding_mode = JPEG_CODING_MODES[marker] || `SOF${marker - 0xc0}`;
      const info = describeSubsampling(bytes, start, end);
      result.component_count = info.componentCount;
      result.subsampling = info.subsampling;
      result.frame_components = Array.from({ length: info.componentCount ?? 0 }, (_, index) => ({
        id: bytes[start + 6 + 3 * index],
        table_id: bytes[start + 8 + 3 * index],
      }));
    } else if (marker >= 0xe0 && marker <= 0xef) {
      if (result.app_segments.length < 32) {
        const label = appSegmentLabel(marker, bytes, start, end);
        if (!result.app_segments.includes(label)) result.app_segments.push(label);
      }
      if (marker === 0xe2 && end - start >= 4 && ascii(bytes, start, 4) === "MPF\0") {
        result.mpf_present = true;
      } else if (marker === 0xeb && end - start >= 16 && ascii(bytes, start, 2) === "JP") {
        const instance = view.getUint16(start + 2);
        const sequence = view.getUint32(start + 4);
        const length = view.getUint32(start + 8);
        const boxType = ascii(bytes, start + 12, 4);
        if (sequence === 1) {
          const storeLength = manifestStoreLength(bytes, view, start + 8, end);
          if (storeLength) {
            manifestCount++;
            manifest = { instance, length: storeLength, segments: 1, bytes: end - start - 8, end };
          }
        } else if (manifest && offset === manifest.end && boxType === "jumb" && length === manifest.length &&
                   instance === manifest.instance && sequence === manifest.segments + 1 &&
                   manifest.bytes < manifest.length && end > start + 16) {
          manifest.segments++;
          manifest.bytes += end - start - 16;
          manifest.end = end;
        }
      }
    }

    scanStart = end;
    inScan = marker === 0xda || (inScan && marker === 0xdc); // DNL can interrupt a scan.
    offset = end;
  }

  if (manifestCount === 1 && manifest.bytes === manifest.length) {
    result.c2pa_present = true;
    result.c2pa_segments = manifest.segments;
    result.c2pa_bytes = manifest.bytes;
  }
  if (result.eoi_offset < 0) {
    result.structure_warning = [result.structure_warning, "The primary JPEG end marker could not be located."].filter(Boolean).join(" ");
  }
  result.quantization_tables = [...quantizationTables.values()];
  result.photoshop_compatible_presets = redefinedTables.size || quantizationTables.size !== 2 ? [] : Object.entries(photoshopPresets)
    .filter(([, pair]) => pair.every((reference, id) => {
      const table = quantizationTables.get(id);
      return table?.precision === 8 && reference.every((value, index) => table.table[index] === value);
    }))
    .map(([name]) => name);
  if (!redefinedTables.has(0)) result.estimated_quality = qualityFromTable(quantizationTables.get(0), STD_LUMA);
  if (!redefinedTables.has(1)) result.estimated_quality_chroma = qualityFromTable(quantizationTables.get(1), STD_CHROMA);
  for (const table of result.quantization_tables) {
    const reference = table.id === 0 ? STD_LUMA : table.id === 1 ? STD_CHROMA : null;
    table.quality = reference && !redefinedTables.has(table.id) ? qualityFromTable(table, reference) : null;
    table.classification = redefinedTables.has(table.id) ? "redefined" : !reference ? "unknown table role" : table.quality == null ? "no exact standard match" : "standard IJG match";
  }
  return result;
}

const imageChunks = new Set(["IDAT", "fdAT", "VP8 ", "VP8L", "ALPH", "ANMF"]);
const metadataChunks = new Set(["iCCP", "eXIf", "tEXt", "iTXt", "zTXt", "caBX", "ICCP", "EXIF", "XMP ", "C2PA"]);

function recordChunk(result, type, offset, length) {
  result.chunk_count++;
  if (result.chunks.length < 4096) result.chunks.push({ type, offset, length });
  if (imageChunks.has(type)) result.image_bytes += length;
  else if (metadataChunks.has(type)) result.metadata_bytes += length;
}

export function parseNonJPEGStructure(bytes) {
  const result = {
    chunks: [], chunk_count: 0, image_bytes: 0, metadata_bytes: 0,
    is_png: matches(bytes, 0, PNG_SIGNATURE),
    frame_dimensions: null,
    c2pa_present: false,
    c2pa_segments: 0,
    c2pa_bytes: 0,
    eoi_offset: -1,
    trailing_bytes: 0,
    trailing_payload_type: null,
    structure_warning: null,
  };
  if (!result.is_png) return result;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let manifestCount = 0;
  let manifestBytes = 0;
  for (let offset = 8; offset + 12 <= bytes.length;) {
    const length = view.getUint32(offset);
    const type = ascii(bytes, offset + 4, 4);
    const start = offset + 8;
    const end = start + length;
    const next = end + 4;
    if (length > 0x7fffffff || next > bytes.length) break;

    recordChunk(result, type, offset, length);
    if (offset === 8) {
      if (type !== "IHDR" || length !== 13) break;
      const width = view.getUint32(start);
      const height = view.getUint32(start + 4);
      if (width && height) result.frame_dimensions = { width, height };
    } else if (type === "caBX" && length > 0 && manifestStoreLength(bytes, view, start, end) === length &&
               pngCRC(bytes, offset + 4, end) === view.getUint32(end)) {
      manifestCount++;
      manifestBytes = length;
    } else if (type === "IEND") {
      if (length !== 0 || view.getUint32(end) !== 0xae426082) break;
      result.eoi_offset = offset;
      const tail = bytes.subarray(next);
      result.trailing_bytes = tail.length;
      if (tail.length) result.trailing_payload_type = trailingType(tail);
      break;
    }
    offset = next;
  }
  if (manifestCount === 1) {
    result.c2pa_present = true;
    result.c2pa_segments = 1;
    result.c2pa_bytes = manifestBytes;
  }
  if (result.eoi_offset < 0) result.structure_warning = "A complete PNG end chunk (IEND) could not be located.";
  return result;
}

function pngCRC(bytes, start, end) {
  let crc = 0xffffffff;
  for (let offset = start; offset < end; offset++) {
    crc = (crc >>> 8) ^ PNG_CRC_TABLE[(crc ^ bytes[offset]) & 0xff];
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function serializable(value) {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
  if (ArrayBuffer.isView(value)) return Array.from(value);
  if (Array.isArray(value)) return value.map(serializable);
  if (value && typeof value === "object") {
    const out = {};
    for (const key of Object.keys(value)) {
      const child = value[key];
      if (typeof child !== "function" && child !== undefined) out[key] = serializable(child);
    }
    return out;
  }
  return value;
}

function decodeAsciiSlice(bytes, start, end) {
  const n = end - start;
  if (n <= 24) {
    let out = "";
    for (let i = start; i < end; i++) out += String.fromCharCode(bytes[i]);
    return out;
  }
  return WINDOWS_1252_DECODER.decode(bytes.subarray(start, end));
}

function asciiBytesContains(bytes, start, end, needleLower) {
  const nLen = needleLower.length;
  const limit = end - nLen;
  if (limit < start) return false;
  const first = needleLower[0];
  const firstUpper = first >= 97 && first <= 122 ? first - 32 : first;
  outer: for (let p = start; p <= limit; p++) {
    const b = bytes[p];
    if (b !== first && b !== firstUpper) continue;
    for (let k = 1; k < nLen; k++) {
      let c = bytes[p + k];
      if (c >= 65 && c <= 90) c += 32;
      if (c !== needleLower[k]) continue outer;
    }
    return true;
  }
  return false;
}

export function extractStrings(bytes) {
  const flagged = [];
  const normal = [];
  const initialPage = [];
  const distribution = Array(48).fill(0);
  let total = 0;
  let flaggedCount = 0;
  const len = bytes.length;
  let i = 0;
  while (i + 3 < len) {
    const b3 = bytes[i + 3];
    if (b3 < 0x20 || b3 > 0x7e) { i += 4; continue; }
    if (bytes[i + 2] < 0x20 || bytes[i + 2] > 0x7e) { i += 3; continue; }
    if (bytes[i + 1] < 0x20 || bytes[i + 1] > 0x7e) { i += 2; continue; }
    if (bytes[i] < 0x20 || bytes[i] > 0x7e) { i += 1; continue; }
    const runStart = i;
    i += 4;
    while (i < len) {
      const c = bytes[i];
      if (c < 0x20 || c > 0x7e) break;
      i++;
    }
    let s = runStart, e = i;
    while (s < e && bytes[s] === 0x20) s++;
    while (e > s && bytes[e - 1] === 0x20) e--;
    if (s >= e) continue;
    distribution[Math.floor(s * distribution.length / len)]++;
    total++;
    const fullLen = e - s;
    const sampleEnd = fullLen > 512 ? s + 512 : e;
    const sample = decodeAsciiSlice(bytes, s, sampleEnd);
    const marker = INTERESTING_PATTERN.exec(sample)?.[0].toLowerCase() || null;
    if (marker) flaggedCount++;
    const bucket = marker ? flagged : normal;
    if (bucket.length < (marker ? 100 : 300)) {
      bucket.push({ text: fullLen > 512 ? sample + "…" : sample, marker });
    }
    if (initialPage.length < 100) {
      const fullText = fullLen <= 512 ? sample : decodeAsciiSlice(bytes, s, e);
      const pageMarker = fullLen <= 512 ? marker : (INTERESTING_PATTERN.exec(fullText)?.[0].toLowerCase() || null);
      initialPage.push({ text: fullText, marker: pageMarker, offset: s });
    }
  }
  return {
    total_extracted: total,
    flagged_count: flaggedCount,
    sample_strings: flagged.concat(normal.slice(0, 300 - flagged.length)),
    initial_page: initialPage, distribution,
  };
}

const stringCategories = {
  contact: /(?:https?:\/\/|www\.)[^\s<>"']+|[\w.%+-]+@[\w.-]+\.[a-z]{2,}/i,
  software: /photoshop|lightroom|\bgimp\b|imagemagick|adobe|capture one|software|creator tool/i,
  provenance: /c2pa|jumbf|content credentials|digitalsourcetype|compositesynthetic|trainedalgorithmicmedia/i,
};

export function searchStrings(bytes, query = "", page = 0, kind = "") {
  const category = Object.hasOwn(stringCategories, kind) ? stringCategories[kind] : null;
  const needle = query.toLowerCase().trim();
  const asciiNeedle = needle && /^[\x20-\x7e]+$/.test(needle)
    ? Uint8Array.from(needle, (ch) => ch.charCodeAt(0))
    : null;
  const items = [];
  const startRank = page * 100;
  let total = 0;
  const len = bytes.length;
  let i = 0;
  while (i + 3 < len) {
    const b3 = bytes[i + 3];
    if (b3 < 0x20 || b3 > 0x7e) { i += 4; continue; }
    if (bytes[i + 2] < 0x20 || bytes[i + 2] > 0x7e) { i += 3; continue; }
    if (bytes[i + 1] < 0x20 || bytes[i + 1] > 0x7e) { i += 2; continue; }
    if (bytes[i] < 0x20 || bytes[i] > 0x7e) { i += 1; continue; }
    const runStart = i;
    i += 4;
    while (i < len) {
      const c = bytes[i];
      if (c < 0x20 || c > 0x7e) break;
      i++;
    }
    let s = runStart, e = i;
    while (s < e && bytes[s] === 0x20) s++;
    while (e > s && bytes[e - 1] === 0x20) e--;
    if (s >= e) continue;
    if (needle) {
      if (asciiNeedle) {
        if (!asciiBytesContains(bytes, s, e, asciiNeedle)) continue;
      } else if (!decodeAsciiSlice(bytes, s, e).toLowerCase().includes(needle)) {
        continue;
      }
    }
    const categorized = category ? decodeAsciiSlice(bytes, s, e) : null;
    if (category && !category.test(categorized)) continue;
    if (total >= startRank && items.length < 100) {
      const clean = categorized ?? decodeAsciiSlice(bytes, s, e);
      items.push({ text: clean, marker: INTERESTING_PATTERN.exec(clean)?.[0].toLowerCase() || null, offset: s });
    }
    total++;
  }
  return { items, total };
}

const DIGITAL_SOURCE_TYPES = {
  trainedAlgorithmicMedia: "IPTC declares creation using generative AI",
  compositeWithTrainedAlgorithmicMedia: "IPTC declares editing using generative AI",
  compositeSynthetic: "IPTC declares a composite with synthetic elements",
  compositeIncludingSyntheticElements: "IPTC declares a composite with synthetic elements",
};
const DIGITAL_SOURCE_PREFIX = /^https?:\/\/cv\.iptc\.org\/newscodes\/digitalsourcetype\//i;
const GENERATION_TOOLS = [
  [/\bdall[·\-\s]?e\b/i, "OpenAI DALL-E"],
  [/\bmidjourney\b/i, "Midjourney"],
  [/\bstable[\s-]*diffusion\b/i, "Stable Diffusion"],
  [/\badobe\s+firefly\b/i, "Adobe Firefly"],
  [/\bideogram[.\s]+ai\b/i, "Ideogram AI"],
  [/\b(?:black forest labs\s+flux|flux\.[12])\b/i, "Black Forest Labs FLUX"],
  [/\bleonardo[.\s]+ai\b/i, "Leonardo.Ai"],
  [/\bgoogle\s+imagen\b/i, "Google Imagen"],
];
const AI_TEXT_FIELDS = new Set(["Software", "ProcessingSoftware", "CreatorTool", "Description", "description", "ImageDescription", "Credit", "Source"]);

export function detectAIAndProvenance(rawTags) {
  const declarations = [];
  const mentions = new Map();
  for (const [field, value] of Object.entries(rawTags)) {
    const tag = field.split(".").at(-1);
    const isSourceType = tag === "DigitalSourceType" && field.startsWith("XMP.");
    if (!isSourceType && !AI_TEXT_FIELDS.has(tag)) continue;
    const evidence = metadataText(value);
    if (!evidence) continue;
    if (isSourceType) {
      const term = evidence.replace(DIGITAL_SOURCE_PREFIX, "");
      const label = Object.hasOwn(DIGITAL_SOURCE_TYPES, term) && DIGITAL_SOURCE_TYPES[term];
      if (label && (term !== evidence || /^XMP\.Iptc4xmpExt\./i.test(field))) {
        declarations.push({ source: field, label, evidence, confidence: "metadata_declaration" });
      }
    } else {
      for (const [pattern, label] of GENERATION_TOOLS) {
        if (pattern.test(evidence) && !mentions.has(label)) {
          mentions.set(label, { source: field, label, evidence, confidence: "metadata_text" });
        }
      }
    }
  }
  return [...declarations, ...mentions.values()];
}

function metadataText(value) {
  if (typeof value === "string") return value.trim() || null;
  if (Array.isArray(value)) {
    const text = value.map(metadataText).filter(Boolean).join(" / ");
    return text || null;
  }
  if (value && typeof value.value === "string") return value.value.trim() || null;
  return null;
}

export function captureTimeUTC(timestamp, offset) {
  if (typeof timestamp !== "string") return null;
  const date = /^(\d{4})([:-])(\d{2})\2(\d{2})[T ](\d{2}):(\d{2}):(\d{2})(\.\d{1,9})?(Z|[+-]\d{2}:\d{2})?$/.exec(timestamp.trim());
  if (!date) return null;
  const [, year, , month, day, hour, minute, second, fraction, embeddedOffset] = date;
  const tagOffset = typeof offset === "string" ? offset.trim() : "";
  const zone = embeddedOffset || tagOffset;
  const offsetKey = (value) => value === "Z" ? "+00:00" : value;
  if (!zone || zone === "-00:00" || (embeddedOffset && tagOffset && offsetKey(embeddedOffset) !== offsetKey(tagOffset))) return null;
  if (zone !== "Z" && !/^[+-](?:0\d|1[0-3]):[0-5]\d$|^[+-]14:00$/.test(zone)) return null;

  const dateTime = `${year}-${month}-${day}T${hour}:${minute}:${second}`;
  const wallClock = new Date(`${dateTime}Z`);
  if (!Number.isFinite(wallClock.getTime()) || wallClock.toISOString().slice(0, 19) !== dateTime) return null;
  const instant = new Date(`${dateTime}${fraction || ""}${zone}`);
  return Number.isFinite(instant.getTime()) ? instant.toISOString() : null;
}

async function digestBytes(bytes, onProgress) {
  const hashers = await Promise.all([createMD5(), createSHA1(), createSHA256()]);
  for (let offset = 0; offset < bytes.length; offset += CHUNK_BYTES) {
    const chunk = bytes.subarray(offset, offset + CHUNK_BYTES);
    for (const hasher of hashers) hasher.update(chunk);
    onProgress(Math.round((offset + chunk.length) / bytes.length * 100));
  }
  const [md5, sha1, sha256] = hashers.map((hasher) => hasher.digest("hex"));
  return { md5, sha1, sha256 };
}

const EXIF_OPTIONS = {
  ifd1: true, interop: true, icc: true, iptc: true, jfif: true, ihdr: true,
  translateValues: false, reviveValues: false, mergeOutput: false,
};
const XMP_OPTIONS = { tiff: false, xmp: true, mergeOutput: false };

function metadataFields(groups, prefix = "") {
  return Object.fromEntries(Object.entries(groups || {})
    .filter(([section, tags]) => section !== "errors" && tags && typeof tags === "object")
    .flatMap(([section, tags]) => Object.entries(tags)
      .map(([name, value]) => [`${prefix}${section}.${name}`, serializable(value)])));
}

function validOrientation(value) {
  return Number.isInteger(value) && value >= 1 && value <= 8 ? value : null;
}

function gpsCoordinate(parts, direction, limit, positiveDirection, negativeDirection) {
  if (!Array.isArray(parts) || parts.length !== 3 || !parts.every(Number.isFinite)) return null;
  if (direction !== positiveDirection && direction !== negativeDirection) return null;
  const [degrees, minutes, seconds] = parts;
  if (degrees < 0 || minutes < 0 || minutes >= 60 || seconds < 0 || seconds >= 60) return null;
  const coordinate = degrees + minutes / 60 + seconds / 3600;
  if (coordinate > limit) return null;
  return direction === negativeDirection ? -coordinate : coordinate;
}

async function readMetadata(bytes, format, webpMetadata) {
  const warnings = [];
  let tags = {};
  let xmp = {};
  let thumbnailBlob = null;
  const isExifReadable = ["JPEG", "PNG", "TIFF", "AVIF", "HEIC"].includes(format);
  if (isExifReadable || webpMetadata?.exif) {
    const parser = new exifr.Exifr(EXIF_OPTIONS);
    try {
      await parser.read(webpMetadata?.exif || bytes);
      tags = (await parser.parse()) || {};
      warnings.push(...parser.errors.map((error) => error.message));
      if ((["JPEG", "TIFF"].includes(format) || webpMetadata?.exif) && tags.ifd1?.ThumbnailOffset > 0 && tags.ifd1?.ThumbnailLength > 0) {
        try {
          const thumb = await parser.extractThumbnail();
          if (thumb && identifyImageFormat(thumb) === "JPEG") thumbnailBlob = new Blob([thumb], { type: "image/jpeg" });
          else warnings.push("The EXIF thumbnail is missing or has an unsupported encoding.");
        } catch (error) {
          warnings.push(`The EXIF thumbnail could not be read: ${error.message}`);
        }
      }
    } catch (error) {
      warnings.push(`Embedded metadata could not be fully read: ${error.message}`);
    }
  }

  if (isExifReadable || webpMetadata?.xmp) {
    try {
      if (webpMetadata?.xmp) {
        xmp = (await exifr.sidecar(webpMetadata.xmp, XMP_OPTIONS, "xmp")) || {};
      } else {
        const parser = new exifr.Exifr(XMP_OPTIONS);
        await parser.read(bytes);
        xmp = (await parser.parse()) || {};
        warnings.push(...parser.errors.map((error) => error.message));
      }
    } catch (error) {
      warnings.push(`XMP metadata could not be fully read: ${error.message}`);
    }
  }

  const latitude = gpsCoordinate(tags.gps?.GPSLatitude, tags.gps?.GPSLatitudeRef, 90, "N", "S");
  const longitude = gpsCoordinate(tags.gps?.GPSLongitude, tags.gps?.GPSLongitudeRef, 180, "E", "W");
  const gps = latitude != null && longitude != null
    ? { latitude, longitude, formatted: `${latitude.toFixed(6)}, ${longitude.toFixed(6)}` }
    : null;
  const camera = [
    metadataText(tags.ifd0?.Make) || metadataText(xmp.ifd0?.Make),
    metadataText(tags.ifd0?.Model) || metadataText(xmp.ifd0?.Model),
  ].filter(Boolean).join(" ") || null;
  const software = [tags.ifd0?.Software, tags.ifd0?.ProcessingSoftware, xmp.xmp?.CreatorTool, tags.ifd0?.HostComputer]
    .map(metadataText).find(Boolean) || null;
  const dateOriginal = metadataText(tags.exif?.DateTimeOriginal) || metadataText(xmp.exif?.DateTimeOriginal);
  const timeSource = tags.exif?.DateTimeOriginal == null ? xmp.exif : tags.exif;
  const rawTags = { ...metadataFields(tags), ...metadataFields(xmp, "XMP.") };

  return {
    tags: {
      has_gps: Boolean(gps),
      gps,
      camera,
      software,
      date_original: dateOriginal,
      date_created: metadataText(tags.exif?.CreateDate) || metadataText(xmp.xmp?.CreateDate),
      date_modified: metadataText(tags.ifd0?.ModifyDate) || metadataText(xmp.xmp?.ModifyDate),
      capture_time_utc: captureTimeUTC(timeSource?.DateTimeOriginal, timeSource?.OffsetTimeOriginal),
      orientation: validOrientation(tags.ifd0?.Orientation),
      thumbnail_orientation: validOrientation(tags.ifd1?.Orientation),
      raw_tags: rawTags,
      parser: isExifReadable || webpMetadata?.exif || webpMetadata?.xmp ? "exifr" : null,
      parser_warning: warnings.length ? [...new Set(warnings)].join(" ") : null,
      ai_provenance: detectAIAndProvenance(rawTags),
      thumbnail_present: Boolean(thumbnailBlob),
      thumbnail_bytes: thumbnailBlob?.size || 0,
    },
    thumbnailBlob,
  };
}

export function readWebP(bytes) {
  const result = {
    chunks: [], chunk_count: 0, image_bytes: 0, metadata_bytes: 0,
    exif: null, xmp: null, frame_dimensions: null, c2pa_present: false, c2pa_segments: 0, c2pa_bytes: 0,
    eoi_offset: -1, trailing_bytes: 0, trailing_payload_type: null, structure_warning: null,
  };
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const end = view.getUint32(4, true) + 8;
  if (end < 12 || end > bytes.length) {
    result.structure_warning = "The WebP RIFF size is invalid or extends beyond the available bytes.";
    return result;
  }
  let manifestCount = 0;
  let manifestBytes = 0;
  let offset = 12;
  while (offset + 8 <= end) {
    const type = ascii(bytes, offset, 4);
    const length = view.getUint32(offset + 4, true);
    const start = offset + 8;
    const chunkEnd = start + length;
    const next = chunkEnd + (length & 1);
    if (next > end) break;
    recordChunk(result, type, offset, length);
    if (type === "VP8X" && length === 10 && !result.frame_dimensions) {
      const width = 1 + (view.getUint32(start + 4, true) & 0xffffff);
      const height = 1 + (view.getUint32(start + 6, true) >>> 8);
      result.frame_dimensions = { width, height };
    } else if (type === "VP8L" && length >= 5 && bytes[start] === 0x2f && !result.frame_dimensions) {
      const packed = view.getUint32(start + 1, true);
      result.frame_dimensions = { width: 1 + (packed & 0x3fff), height: 1 + ((packed >>> 14) & 0x3fff) };
    } else if (type === "VP8 " && length >= 10 && matches(bytes, start + 3, [0x9d, 0x01, 0x2a]) && !result.frame_dimensions) {
      const width = view.getUint16(start + 6, true) & 0x3fff;
      const height = view.getUint16(start + 8, true) & 0x3fff;
      if (width && height) result.frame_dimensions = { width, height };
    } else if (type === "EXIF" && length && !result.exif) {
      const exifOffset = length >= 6 && ascii(bytes, start, 6) === "Exif\0\0" ? start + 6 : start;
      result.exif = bytes.subarray(exifOffset, chunkEnd);
    } else if (type === "XMP " && length && !result.xmp) {
      result.xmp = bytes.subarray(start, chunkEnd);
    } else if (type === "C2PA" && next === end && length && manifestStoreLength(bytes, view, start, chunkEnd) === length) {
      manifestCount++;
      manifestBytes = length;
    }
    offset = next;
  }
  if (offset !== end) {
    result.structure_warning = "The WebP RIFF chunks do not reach the declared container boundary.";
  } else {
    result.eoi_offset = end;
    const tail = bytes.subarray(end);
    result.trailing_bytes = tail.length;
    if (tail.length) result.trailing_payload_type = trailingType(tail);
  }
  if (manifestCount === 1) {
    result.c2pa_present = true;
    result.c2pa_segments = 1;
    result.c2pa_bytes = manifestBytes;
  }
  return result;
}

export function inferServiceIndicators(metadata) {
  const candidates = [];
  const signals = [];
  const jpeg = metadata.jpeg_structure;
  const raw = metadata.raw_tags || {};
  const software = String(metadata.software || "");
  const camera = String(metadata.camera || "");
  const rawEntries = Object.entries(raw);
  const tagCount = rawEntries.length;
  const commentsText = (jpeg?.comments || []).join(" ");
  const apps = new Set(jpeg?.app_segments || []);

  const hasFbmd = rawEntries.some(([k, v]) => /fbmd/i.test(k) || (typeof v === "string" && /\bfbmd/i.test(v)));
  const hasIptcInstructions = String(raw["iptc.SpecialInstructions"] || raw["XMP.photoshop.Instructions"] || "");
  if (hasFbmd || /\bFBMD[0-9a-f]{8,}/i.test(hasIptcInstructions)) {
    candidates.push("Meta / Facebook pipeline");
    signals.push("Contains FBMD metadata identifier associated with Meta image ingestion.");
  }

  if (jpeg) {
    if (jpeg.photoshop_compatible_presets?.length) {
      candidates.push(`Adobe Photoshop-compatible tables (${jpeg.photoshop_compatible_presets.join(", ")})`);
      signals.push("Quantization tables match Photoshop Save-for-Web / quality presets.");
    }
    if (apps.has("APP13 (Photoshop/IPTC)") || apps.has("APP14 (Adobe)") || /photoshop|lightroom/i.test(software)) {
      if (!candidates.some((c) => c.includes("Photoshop"))) candidates.push("Adobe imaging pipeline");
      signals.push("Contains Photoshop/Adobe APP13/APP14 markers or Adobe software tags.");
    }
    if (jpeg.restart_interval > 0 && jpeg.coding_mode?.startsWith("Progressive")) {
      signals.push(`Uses JPEG restart markers (DRI=${jpeg.restart_interval}) common in web/MozJPEG encoders.`);
    }
    if (/CREATOR:\s*gd-jpeg/i.test(commentsText)) {
      candidates.push("PHP GD / libjpeg");
      signals.push("JPEG comment contains gd-jpeg encoder signature.");
    } else if (/Created with GIMP/i.test(commentsText) || /\bGIMP\b/i.test(software)) {
      candidates.push("GIMP / libjpeg");
      signals.push("Comments or software tag reference GIMP.");
    } else if (/\bLavc\b/i.test(commentsText)) {
      candidates.push("FFmpeg / libavcodec");
      signals.push("JPEG comment contains Lavc signature.");
    }
  }

  if (/Apple/i.test(camera) || /Display P3/i.test(String(raw["icc.ProfileDescription"] || raw["ICC.ProfileDescription"] || ""))) {
    candidates.push("Apple iOS / macOS ImageIO");
    signals.push("Camera metadata or Display P3 ICC profile indicates Apple imaging pipeline.");
  } else if (!jpeg && tagCount === 0 && !metadata.c2pa_present) {
    signals.push("Container carries no EXIF, XMP, or IPTC metadata tags.");
  }

  return {
    candidates: [...new Set(candidates)],
    signals: [...new Set(signals)],
  };
}

export async function inspectFile(file, onProgress = () => {}) {
  if (!file?.size) throw new Error("The selected file is empty.");
  if (file.size > MAX_FILE_BYTES) throw new Error("Image exceeds the 50 MiB local processing limit.");

  const bytes = new Uint8Array(await file.arrayBuffer());
  const format = identifyImageFormat(bytes);
  if (!format) throw new Error("The selected file does not have a supported raster image signature.");
  const structure = format === "JPEG" ? parseJPEGStructure(bytes)
    : format === "PNG" ? parseNonJPEGStructure(bytes)
    : format === "WEBP" ? readWebP(bytes)
    : null;
  const storedDimensions = structure?.frame_dimensions;
  if (storedDimensions && storedDimensions.width * storedDimensions.height > MAX_IMAGE_PIXELS) {
    throw new Error("Image exceeds the 40 megapixel local processing limit.");
  }

  const terminator = structure?.eoi_offset ?? -1;
  const metadataBytes = terminator >= 0 && (format === "JPEG" || format === "PNG")
    ? bytes.subarray(0, terminator + (format === "JPEG" ? 2 : 12))
    : bytes;

  const decoded = format === "TIFF"
    ? import("./tiff-preview.js").then(async ({ decodeTiffPreview }) => {
      const preview = await decodeTiffPreview(bytes.buffer, MAX_IMAGE_PIXELS);
      let perceptual = { ahash: null, dhash: null, phash: null };
      if (preview.previewBlob && typeof createImageBitmap === "function") {
        try {
          const bitmap = await createImageBitmap(preview.previewBlob);
          try { perceptual = computePerceptualHashesFromBitmap(bitmap); } finally { bitmap.close(); }
        } catch { /* Perceptual hashes remain unavailable if bitmap readback fails. */ }
      }
      return { ...preview, perceptual };
    })
    : createImageBitmap(file.slice(0, file.size, MIME_TYPES[format])).then((bitmap) => {
      try {
        const dims = { width: bitmap.width, height: bitmap.height };
        let perceptual = { ahash: null, dhash: null, phash: null };
        try { perceptual = computePerceptualHashesFromBitmap(bitmap); } catch { /* Optional in non-canvas environments. */ }
        return { ...dims, perceptual };
      } finally {
        bitmap.close();
      }
    }).catch(() => {
      throw new Error(`This browser could not decode the selected ${format} image. The format may be unsupported or the file may be damaged.`);
    });
  const [{ width, height, previewBlob, perceptual }, { tags, thumbnailBlob }] = await Promise.all([
    decoded,
    readMetadata(metadataBytes, format, format === "WEBP" ? structure : null),
  ]);
  if (width * height > MAX_IMAGE_PIXELS) throw new Error("Image exceeds the 40 megapixel local processing limit.");
  const hashes = await digestBytes(bytes, onProgress);
  const metadata = {
    dimensions: { width, height },
    format,
    mime_type: MIME_TYPES[format],
    declared_mime_type: file.type || null,
    size_bytes: file.size,
    ...tags,
    hashes,
    perceptual_hashes: perceptual,
    container_layout: structure ? {
      chunks: structure.chunks, count: structure.chunk_count,
      image: structure.image_bytes, metadata: structure.metadata_bytes,
    } : null,
    jpeg_structure: format === "JPEG" ? structure : null,
    structure_warning: structure?.structure_warning || null,
    image_end_found: structure ? structure.eoi_offset >= 0 : null,
    trailing_bytes: structure?.trailing_bytes || 0,
    trailing_payload_type: structure?.trailing_payload_type || null,
    c2pa_present: structure?.c2pa_present || false,
    c2pa_details: structure?.c2pa_present ? { segments: structure.c2pa_segments, bytes: structure.c2pa_bytes } : null,
  };
  metadata.service_info = inferServiceIndicators(metadata);
  const strings = extractStrings(bytes);
  if (format === "JPEG") {
    let soi = 0, eoi = 0;
    for (let index = 0; index + 1 < bytes.length; index++) {
      if (bytes[index] !== 0xff) continue;
      if (bytes[index + 1] === 0xd8) soi++;
      if (bytes[index + 1] === 0xd9) eoi++;
    }
    strings.jpeg_marker_counts = { soi, eoi };
  }
  return { inspection: { metadata, strings }, thumbnailBlob, previewBlob };
}

let cachedStringsFileKey = "";
let cachedStringsBytes = null;

export async function handleStringsSearch({ file, fileId, query, page, kind }) {
  const key = fileId ? `id:${fileId}` : `${file.name || ""}:${file.size}:${file.lastModified || 0}`;
  if (!cachedStringsBytes || cachedStringsFileKey !== key) {
    cachedStringsBytes = new Uint8Array(await file.arrayBuffer());
    cachedStringsFileKey = key;
  }
  return searchStrings(cachedStringsBytes, query, page, kind);
}

if (typeof WorkerGlobalScope !== "undefined" && self instanceof WorkerGlobalScope) {
  self.addEventListener("message", async ({ data }) => {
    try {
      if (data?.type === "search-strings") {
        self.postMessage({ type: "strings-result", requestId: data.requestId, ...await handleStringsSearch(data) });
        return;
      }
      const result = await inspectFile(data?.file, (percent) => self.postMessage({ type: "progress", percent }));
      self.postMessage({ type: "result", ...result });
    } catch (error) {
      self.postMessage({ type: "error", requestId: data?.requestId, message: error instanceof Error ? error.message : String(error) });
    }
  });
}
