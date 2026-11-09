import exifr from "exifr";
import { createMD5, createSHA1, createSHA256 } from "hash-wasm";

const MAX_FILE_BYTES = 50 * 1024 * 1024;
const MAX_IMAGE_PIXELS = 40_000_000;
const MAX_SCAN_BYTES = 50 * 1024 * 1024;
const CHUNK_BYTES = 1024 * 1024;
const INTERESTING_TAGS = [
  "photoshop", "adobe", "gimp", "lightroom", "canva", "snapseed", "paint.net",
  "affinity", "exif", "xmp", "jfif", "icc", "http://", "https://", "bfbmd",
  "creatortool", "software", "history", "gps", "dng", "apple", "samsung",
  "nikon", "canon", "sony", "midjourney", "dall-e", "dalle", "stable diffusion",
  "firefly", "ideogram", "flux", "c2pa", "jumbf", "synthid", "leonardo",
];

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

function qualityFromTable(tbl, std) {
  let sum = 0, n = 0;
  for (let i = 0; i < 64; i++) {
    if (tbl[i] > 0 && std[i] > 0) {
      sum += tbl[i] / std[i];
      n++;
    }
  }
  if (!n) return null;
  const scale = (sum / n) * 100;
  const q = scale <= 100 ? Math.round(100 - scale / 2) : Math.round(5000 / scale);
  return Math.max(1, Math.min(100, q));
}

export function parseJPEGStructure(u8) {
  const result = {
    is_jpeg: false,
    quantization_tables: [],
    estimated_quality: null,
    estimated_quality_chroma: null,
    c2pa_present: false,
    c2pa_segments: 0,
    c2pa_bytes: 0,
    eoi_offset: -1,
    trailing_bytes: 0,
    trailing_payload_type: null,
  };
  if (u8.length < 4 || u8[0] !== 0xFF || u8[1] !== 0xD8) return result;
  result.is_jpeg = true;
  let i = 2;
  let lastEoi = -1;
  while (i + 1 < u8.length) {
    if (u8[i] !== 0xFF) { i++; continue; }
    const marker = u8[i + 1];
    if (marker === 0xFF || marker === 0x00) { i++; continue; }
    if (marker === 0xD8 || (marker >= 0xD0 && marker <= 0xD7) || marker === 0x01) { i += 2; continue; }
    if (marker === 0xD9) {
      lastEoi = i;
      i += 2;
      continue;
    }
    if (i + 4 > u8.length) break;
    const len = (u8[i + 2] << 8) | u8[i + 3];
    const s = i + 4;
    const e = Math.min(u8.length, i + 2 + len);

    // DQT - 0xFFDB
    if (marker === 0xDB) {
      let p = s;
      while (p < e) {
        const pq = u8[p] >> 4;
        const tq = u8[p] & 15;
        p++;
        const tbl = new Array(64);
        for (let k = 0; k < 64; k++) {
          tbl[ZIGZAG[k]] = pq ? ((u8[p] << 8) | u8[p + 1]) : u8[p];
          p += pq ? 2 : 1;
        }
        result.quantization_tables.push({ id: tq, precision: pq ? 16 : 8, table: tbl });
      }
    }
    // APP11 - C2PA / JUMBF (0xFFEB)
    else if (marker === 0xEB) {
      let tag = "";
      for (let k = 0; k < Math.min(32, e - s); k++) tag += String.fromCharCode(u8[s + k]);
      if (/JP|jumb|c2pa|jumd/i.test(tag)) {
        result.c2pa_present = true;
        result.c2pa_segments++;
        result.c2pa_bytes += (e - s);
      }
    }
    // SOS - 0xFFDA (Start of Scan - skip entropy coded data)
    else if (marker === 0xDA) {
      let p = e;
      while (p + 1 < u8.length) {
        if (u8[p] === 0xFF && u8[p + 1] !== 0 && !(u8[p + 1] >= 0xD0 && u8[p + 1] <= 0xD7)) {
          break;
        }
        p++;
      }
      i = p;
      continue;
    }
    i = e;
  }

  if (lastEoi > 0) {
    result.eoi_offset = lastEoi;
    const trailing = u8.length - lastEoi - 2;
    if (trailing > 0) {
      result.trailing_bytes = trailing;
      const tail = u8.subarray(lastEoi + 2);
      if (tail.length >= 4 && tail[0] === 0x50 && tail[1] === 0x4B && tail[2] === 0x03 && tail[3] === 0x04) {
        result.trailing_payload_type = "ZIP / PK archive";
      } else if (tail.length >= 7 && tail[0] === 0x52 && tail[1] === 0x61 && tail[2] === 0x72 && tail[3] === 0x21) {
        result.trailing_payload_type = "RAR archive";
      } else if (tail.length >= 6 && tail[0] === 0x37 && tail[1] === 0x7A && tail[2] === 0xBC && tail[3] === 0xAF) {
        result.trailing_payload_type = "7-Zip archive";
      } else if (tail.length >= 5 && tail[0] === 0x25 && tail[1] === 0x50 && tail[2] === 0x44 && tail[3] === 0x46) {
        result.trailing_payload_type = "PDF document";
      } else if (tail.length >= 3 && tail[0] === 0xFF && tail[1] === 0xD8 && tail[2] === 0xFF) {
        result.trailing_payload_type = "Embedded JPEG image";
      } else {
        result.trailing_payload_type = "Unknown binary/data";
      }
    }
  }

  if (result.quantization_tables.length > 0) {
    const luma = result.quantization_tables.find(t => t.id === 0) || result.quantization_tables[0];
    const chroma = result.quantization_tables.find(t => t.id === 1);
    result.estimated_quality = qualityFromTable(luma.table, STD_LUMA);
    if (chroma) {
      result.estimated_quality_chroma = qualityFromTable(chroma.table, STD_CHROMA);
    }
  }

  return result;
}

export function parseNonJPEGStructure(u8) {
  const result = {
    is_png: false,
    eoi_offset: -1,
    trailing_bytes: 0,
    trailing_payload_type: null,
  };
  // PNG signature: 89 50 4E 47 0D 0A 1A 0A
  if (u8.length >= 8 && u8[0] === 0x89 && u8[1] === 0x50 && u8[2] === 0x4E && u8[3] === 0x47) {
    result.is_png = true;
    for (let p = 8; p + 8 <= u8.length;) {
      const len = (u8[p] << 24) | (u8[p + 1] << 16) | (u8[p + 2] << 8) | u8[p + 3];
      const chunkType = String.fromCharCode(u8[p + 4], u8[p + 5], u8[p + 6], u8[p + 7]);
      const nextChunk = p + 8 + len + 4; // len + type(4) + data(len) + crc(4)
      if (chunkType === "IEND") {
        result.eoi_offset = p;
        const trailing = u8.length - nextChunk;
        if (trailing > 0) {
          result.trailing_bytes = trailing;
          result.trailing_payload_type = "Unknown appended data";
        }
        break;
      }
      p = nextChunk;
    }
  }
  return result;
}

function serializable(value) {
  if (value instanceof Date) return value.toISOString();
  if (ArrayBuffer.isView(value)) return Array.from(value);
  if (Array.isArray(value)) return value.map(serializable);
  if (value && typeof value === "object") {
    const out = {};
    for (const [key, child] of Object.entries(value)) {
      if (typeof child !== "function" && child !== undefined) out[key] = serializable(child);
    }
    return out;
  }
  return value;
}

function extractStrings(buffer, maxStrings = 300) {
  const bytes = new Uint8Array(buffer, 0, Math.min(buffer.byteLength, MAX_SCAN_BYTES));
  const text = new TextDecoder("windows-1252").decode(bytes);
  const matches = text.match(/[\x20-\x7e]{4,}/g) || [];
  const flagged = [];
  const normal = [];
  for (const value of matches) {
    const clean = value.trim();
    if (!clean) continue;
    const lower = clean.toLowerCase();
    const marker = INTERESTING_TAGS.find((tag) => lower.includes(tag));
    if (marker) flagged.push({ text: clean, marker });
    else normal.push(clean);
  }
  const topFlagged = flagged.slice(0, 100);
  return {
    total_extracted: matches.length,
    flagged_count: flagged.length,
    sample_strings: topFlagged.concat(normal.slice(0, Math.max(0, maxStrings - topFlagged.length)).map((text) => ({ text, marker: null }))),
  };
}

export function detectAIAndProvenance(rawTags, strings) {
  const aiMatches = [];
  const AI_REGEXES = [
    { pattern: /dall[·\-\s]?e/i, label: "OpenAI DALL-E" },
    { pattern: /midjourney/i, label: "Midjourney" },
    { pattern: /stable\s*diffusion/i, label: "Stable Diffusion" },
    { pattern: /firefly/i, label: "Adobe Firefly" },
    { pattern: /ideogram/i, label: "Ideogram AI" },
    { pattern: /flux/i, label: "Black Forest Labs FLUX" },
    { pattern: /leonardo\.?ai/i, label: "Leonardo.Ai" },
    { pattern: /imagen/i, label: "Google Imagen" },
    { pattern: /synthid/i, label: "Google SynthID Watermark Marker" },
  ];

  // 1. Check rawTags (Software, CreatorTool, Description, IPTC DigitalSourceType)
  const candidateTags = [
    { name: "Software", val: rawTags.Software },
    { name: "CreatorTool", val: rawTags.CreatorTool },
    { name: "Description", val: rawTags.Description },
    { name: "ImageDescription", val: rawTags.ImageDescription },
    { name: "Credit", val: rawTags.Credit },
    { name: "Source", val: rawTags.Source },
    { name: "DigitalSourceType", val: rawTags.DigitalSourceType },
  ];

  for (const tag of candidateTags) {
    if (!tag.val) continue;
    const strVal = String(tag.val);
    for (const r of AI_REGEXES) {
      if (r.pattern.test(strVal)) {
        aiMatches.push({
          source: `Metadata field [${tag.name}]`,
          label: r.label,
          evidence: strVal,
          confidence: "definitive",
        });
      }
    }
    if (/trainedAlgorithmicMedia|compositeSynthetic/i.test(strVal)) {
      aiMatches.push({
        source: `IPTC DigitalSourceType`,
        label: "IPTC Synthetic/AI Provenance",
        evidence: strVal,
        confidence: "definitive",
      });
    }
  }

  // 2. Check flagged strings for AI markers if not already identified
  if (strings && strings.sample_strings) {
    for (const s of strings.sample_strings) {
      if (!s.marker) continue;
      const lower = s.text.toLowerCase();
      for (const r of AI_REGEXES) {
        if (r.pattern.test(lower)) {
          if (!aiMatches.some(m => m.label === r.label)) {
            aiMatches.push({
              source: `Binary text string`,
              label: r.label,
              evidence: s.text,
              confidence: "probable",
            });
          }
        }
      }
    }
  }

  return aiMatches;
}

async function digestFile(file, onProgress) {
  const [md5, sha1, sha256] = await Promise.all([createMD5(), createSHA1(), createSHA256()]);
  const hashers = [md5, sha1, sha256];
  for (let offset = 0; offset < file.size; offset += CHUNK_BYTES) {
    const chunk = new Uint8Array(await file.slice(offset, offset + CHUNK_BYTES).arrayBuffer());
    for (const hasher of hashers) hasher.update(chunk);
    onProgress(Math.min(100, Math.round(((offset + chunk.byteLength) / Math.max(file.size, 1)) * 100)));
  }
  return { md5: md5.digest("hex"), sha1: sha1.digest("hex"), sha256: sha256.digest("hex") };
}

async function inspect(file, id) {
  if (file.size > MAX_FILE_BYTES) throw new Error("Image exceeds the 50 MB local processing limit.");

  let bitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error("This browser cannot decode the selected image format.");
  }
  const { width, height } = bitmap;
  bitmap.close();
  if (width * height > MAX_IMAGE_PIXELS) throw new Error("Image exceeds the 40 megapixel local processing limit.");

  const rawBytes = await file.arrayBuffer();
  const u8Bytes = new Uint8Array(rawBytes);

  // JPEG / PNG structure, DQT tables, Trailing bytes, C2PA
  const jpegStruct = parseJPEGStructure(u8Bytes);
  const nonJpegStruct = !jpegStruct.is_jpeg ? parseNonJPEGStructure(u8Bytes) : null;

  let rawTags = {};
  let gps = null;
  let parseError = null;
  let thumbnailBlob = null;
  let thumbnailBytesCount = 0;

  try {
    rawTags = serializable((await exifr.parse(file, true)) || {});
    const coordinates = await exifr.gps(file);
    if (coordinates && Number.isFinite(coordinates.latitude) && Number.isFinite(coordinates.longitude)) {
      gps = {
        latitude: coordinates.latitude,
        longitude: coordinates.longitude,
        formatted: `${coordinates.latitude.toFixed(6)}, ${coordinates.longitude.toFixed(6)}`,
      };
    }
    const thumbData = await exifr.thumbnail(file);
    if (thumbData && thumbData.length > 0) {
      thumbnailBytesCount = thumbData.length;
      thumbnailBlob = new Blob([thumbData], { type: "image/jpeg" });
    }
  } catch (error) {
    parseError = error instanceof Error ? error.message : "Metadata could not be fully parsed.";
  }

  const hashes = await digestFile(file, (percent) => self.postMessage({ id, type: "progress", percent }));
  const strings = extractStrings(rawBytes);
  const aiFindings = detectAIAndProvenance(rawTags, strings);

  const make = rawTags.Make || "";
  const model = rawTags.Model || "";
  const camera = [make, model].filter(Boolean).join(" ").trim() || null;
  const software = rawTags.Software || rawTags.ProcessingSoftware || rawTags.CreatorTool || rawTags.HostComputer || null;

  const metadata = {
    dimensions: { width, height, channels: 3 },
    format: (file.name.split(".").pop() || file.type || "image").toUpperCase(),
    mime_type: file.type || null,
    size_bytes: file.size,
    has_gps: Boolean(gps),
    gps,
    camera,
    software: software == null ? null : String(software),
    date_original: rawTags.DateTimeOriginal || rawTags.CreateDate || null,
    date_modified: rawTags.ModifyDate || null,
    raw_tags: rawTags,
    parser: "exifr",
    parser_warning: parseError,
    hashes,
    // Sprint 1 additions
    jpeg_structure: jpegStruct.is_jpeg ? jpegStruct : null,
    trailing_bytes: jpegStruct.is_jpeg ? jpegStruct.trailing_bytes : (nonJpegStruct?.trailing_bytes || 0),
    trailing_payload_type: jpegStruct.is_jpeg ? jpegStruct.trailing_payload_type : (nonJpegStruct?.trailing_payload_type || null),
    c2pa_present: jpegStruct.c2pa_present,
    c2pa_details: jpegStruct.c2pa_present ? { segments: jpegStruct.c2pa_segments, bytes: jpegStruct.c2pa_bytes } : null,
    ai_provenance: aiFindings,
    thumbnail_present: Boolean(thumbnailBlob),
    thumbnail_bytes: thumbnailBytesCount,
  };

  self.postMessage({
    id,
    type: "result",
    inspection: { metadata, strings },
    thumbnailBlob,
  });
}

self.addEventListener("message", async (event) => {
  const { id, file } = event.data || {};
  try {
    await inspect(file, id);
  } catch (error) {
    self.postMessage({ id, type: "error", message: error instanceof Error ? error.message : String(error) });
  }
});
