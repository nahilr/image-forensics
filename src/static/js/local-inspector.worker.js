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
  "nikon", "canon", "sony",
];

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

  let rawTags = {};
  let gps = null;
  let parseError = null;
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
  } catch (error) {
    parseError = error instanceof Error ? error.message : "Metadata could not be fully parsed.";
  }

  const hashes = await digestFile(file, (percent) => self.postMessage({ id, type: "progress", percent }));
  const strings = extractStrings(await file.slice(0, MAX_SCAN_BYTES).arrayBuffer());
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
  };
  self.postMessage({ id, type: "result", inspection: { metadata, strings } });
}

self.addEventListener("message", async (event) => {
  const { id, file } = event.data || {};
  try {
    await inspect(file, id);
  } catch (error) {
    self.postMessage({ id, type: "error", message: error instanceof Error ? error.message : String(error) });
  }
});
