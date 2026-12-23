#!/usr/bin/env node
/**
 * Deterministic synthetic forensic test dataset generator.
 *
 * Produces a complete suite of ground-truth images and a manifest.json covering
 * every format, container anomaly, metadata case, compression artifact, copy-move
 * scenario, steganography payload, residual correlation case, and perceptual hash case.
 *
 * Usage:
 *   node scripts/generate-test-dataset.mjs [--out <dir>]
 *   (defaults to tests/fixtures/dataset)
 *
 * Programmatic usage:
 *   import { generateDataset } from "./scripts/generate-test-dataset.mjs";
 *   const manifest = await generateDataset(outputDir);
 */

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "..");

// ---------------------------------------------------------------------------
// Deterministic PRNG (Mulberry32)
// ---------------------------------------------------------------------------
function makeRng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------------------------
// Checksum helpers
// ---------------------------------------------------------------------------
function hashesOf(buffer) {
  return {
    md5: createHash("md5").update(buffer).digest("hex"),
    sha1: createHash("sha1").update(buffer).digest("hex"),
    sha256: createHash("sha256").update(buffer).digest("hex"),
  };
}

function crc32(buf) {
  let crc = 0xffffffff;
  for (const byte of buf) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function u32be(n) {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n >>> 0);
  return b;
}

// ---------------------------------------------------------------------------
// Minimal PNG encoder (exact byte control, zero color conversion)
// ---------------------------------------------------------------------------
function pngChunk(type, data) {
  const payload = Buffer.concat([Buffer.from(type, "ascii"), data]);
  return Buffer.concat([u32be(data.length), payload, u32be(crc32(payload))]);
}

function encodePng(width, height, rgba, { hasAlpha = false } = {}) {
  const signature = Buffer.from("89504e470d0a1a0a", "hex");
  const colorType = hasAlpha ? 6 : 2; // RGBA or RGB
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = colorType;
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const channels = hasAlpha ? 4 : 3;
  const raw = Buffer.alloc(height * (1 + width * channels));
  for (let y = 0; y < height; y++) {
    const rowStart = y * (1 + width * channels);
    raw[rowStart] = 0; // filter type None
    for (let x = 0; x < width; x++) {
      const si = (y * width + x) * 4;
      const di = rowStart + 1 + x * channels;
      raw[di] = rgba[si];
      raw[di + 1] = rgba[si + 1];
      raw[di + 2] = rgba[si + 2];
      if (hasAlpha) raw[di + 3] = rgba[si + 3];
    }
  }
  const idat = deflateSync(raw, { level: 6 });
  return Buffer.concat([
    signature,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", idat),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

// ---------------------------------------------------------------------------
// JPEG segment helpers
// ---------------------------------------------------------------------------
function jpegSegment(markerByte, data) {
  const header = Buffer.alloc(4);
  header[0] = 0xff;
  header[1] = markerByte;
  header.writeUInt16BE(data.length + 2, 2);
  return Buffer.concat([header, data]);
}

function insertBeforeSOS(jpegBytes, segment) {
  let offset = 2;
  while (offset + 4 <= jpegBytes.length) {
    if (jpegBytes[offset] !== 0xff) break;
    while (offset < jpegBytes.length && jpegBytes[offset] === 0xff) offset++;
    if (offset >= jpegBytes.length) break;
    const marker = jpegBytes[offset];
    if (marker === 0xda) {
      const insertAt = offset - 1;
      return Buffer.concat([jpegBytes.subarray(0, insertAt), segment, jpegBytes.subarray(insertAt)]);
    }
    if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
      offset++;
      continue;
    }
    if (offset + 2 >= jpegBytes.length) break;
    const len = jpegBytes.readUInt16BE(offset + 1);
    offset += 1 + len;
  }
  return Buffer.concat([jpegBytes.subarray(0, 2), segment, jpegBytes.subarray(2)]);
}

function findPrimaryEoi(jpegBytes) {
  for (let i = jpegBytes.length - 2; i >= 0; i--) {
    if (jpegBytes[i] === 0xff && jpegBytes[i + 1] === 0xd9) return i;
  }
  return -1;
}

// ---------------------------------------------------------------------------
// Synthetic pixel generators
// ---------------------------------------------------------------------------
function makeTexturedScene(width, height, seed = 42) {
  const rng = makeRng(seed);
  const rgba = new Uint8Array(width * height * 4);
  // Smooth multi-frequency background + fine deterministic grain
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const u = x / width;
      const v = y / height;
      const baseR = 90 + 80 * Math.sin(u * Math.PI * 2.1 + 0.3) * Math.cos(v * Math.PI * 1.7) + 40 * u;
      const baseG = 100 + 70 * Math.cos(u * Math.PI * 1.8 - 0.5) * Math.sin(v * Math.PI * 2.3 + 0.2) + 35 * v;
      const baseB = 115 + 65 * Math.sin((u + v) * Math.PI * 2.5) + 30 * (1 - u);
      const grain = (rng() - 0.5) * 44;
      const i = (y * width + x) * 4;
      rgba[i] = clamp(Math.round(baseR + grain));
      rgba[i + 1] = clamp(Math.round(baseG + grain * 0.92));
      rgba[i + 2] = clamp(Math.round(baseB + grain * 0.85));
      rgba[i + 3] = 255;
    }
  }
  // Draw a few distinct non-repeating geometric landmarks so ORB & visual tools have structure
  drawRect(rgba, width, height, 28, 32, 36, 26, [210, 75, 55]);
  drawCircle(rgba, width, height, Math.floor(width * 0.78), Math.floor(height * 0.26), 18, [45, 165, 210]);
  drawDiagonalLine(rgba, width, height, 20, height - 40, width - 30, 50, [240, 220, 120], 3);
  return rgba;
}

function makeRichPatch(width, height, x0, y0, size, seed = 777) {
  const rng = makeRng(seed);
  const rgba = new Uint8Array(size * size * 4);
  for (let dy = 0; dy < size; dy++) {
    for (let dx = 0; dx < size; dx++) {
      const r = 40 + ((dx * 7 + dy * 13) % 180) + (rng() - 0.5) * 40;
      const g = 50 + ((dx * 11 + dy * 5) % 170) + (rng() - 0.5) * 40;
      const b = 60 + ((dx * 3 + dy * 17) % 160) + (rng() - 0.5) * 40;
      const i = (dy * size + dx) * 4;
      rgba[i] = clamp(Math.round(r));
      rgba[i + 1] = clamp(Math.round(g));
      rgba[i + 2] = clamp(Math.round(b));
      rgba[i + 3] = 255;
    }
  }
  return rgba;
}

function blitPatch(dst, dstW, dstH, src, srcW, srcH, x0, y0, delta = 0) {
  for (let dy = 0; dy < srcH; dy++) {
    const y = y0 + dy;
    if (y < 0 || y >= dstH) continue;
    for (let dx = 0; dx < srcW; dx++) {
      const x = x0 + dx;
      if (x < 0 || x >= dstW) continue;
      const si = (dy * srcW + dx) * 4;
      const di = (y * dstW + x) * 4;
      dst[di] = clamp(src[si] + delta);
      dst[di + 1] = clamp(src[si + 1] + delta);
      dst[di + 2] = clamp(src[si + 2] + delta);
      dst[di + 3] = 255;
    }
  }
}

function drawRect(rgba, w, h, x0, y0, rw, rh, rgb) {
  for (let y = Math.max(0, y0); y < Math.min(h, y0 + rh); y++) {
    for (let x = Math.max(0, x0); x < Math.min(w, x0 + rw); x++) {
      const i = (y * w + x) * 4;
      rgba[i] = rgb[0];
      rgba[i + 1] = rgb[1];
      rgba[i + 2] = rgb[2];
    }
  }
}

function drawCircle(rgba, w, h, cx, cy, r, rgb) {
  const r2 = r * r;
  for (let y = Math.max(0, cy - r); y < Math.min(h, cy + r); y++) {
    for (let x = Math.max(0, cx - r); x < Math.min(w, cx + r); x++) {
      if ((x - cx) ** 2 + (y - cy) ** 2 <= r2) {
        const i = (y * w + x) * 4;
        rgba[i] = rgb[0];
        rgba[i + 1] = rgb[1];
        rgba[i + 2] = rgb[2];
      }
    }
  }
}

function drawDiagonalLine(rgba, w, h, x0, y0, x1, y1, rgb, thickness = 2) {
  const steps = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0));
  for (let s = 0; s <= steps; s++) {
    const cx = Math.round(x0 + ((x1 - x0) * s) / steps);
    const cy = Math.round(y0 + ((y1 - y0) * s) / steps);
    drawRect(rgba, w, h, cx - thickness, cy - thickness, thickness * 2 + 1, thickness * 2 + 1, rgb);
  }
}

function clamp(v) {
  return v < 0 ? 0 : v > 255 ? 255 : v;
}

function hasCommand(cmd) {
  try {
    execFileSync("which", [cmd], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

function run(cmd, args) {
  execFileSync(cmd, args, { stdio: "pipe" });
}

// ---------------------------------------------------------------------------
// Main generator
// ---------------------------------------------------------------------------
export async function generateDataset(outputDir) {
  const out = resolve(outputDir);
  await rm(out, { recursive: true, force: true });
  await mkdir(out, { recursive: true });

  const hasMagick = hasCommand("magick");
  const hasExiftool = hasCommand("exiftool");
  const hasSteghide = hasCommand("steghide");

  const entries = [];
  const record = async (file, category, meta = {}) => {
    const bytes = await readFile(join(out, file));
    entries.push({
      file,
      category,
      size_bytes: bytes.length,
      hashes: hashesOf(bytes),
      ...meta,
    });
  };

  const writeAndRecord = async (file, buffer, category, meta = {}) => {
    await writeFile(join(out, file), buffer);
    entries.push({
      file,
      category,
      size_bytes: buffer.length,
      hashes: hashesOf(buffer),
      ...meta,
    });
  };

  // =========================================================================
  // 1. Base PNGs (pure Node, always available)
  // =========================================================================
  const W = 256;
  const H = 256;
  const cleanScene = makeTexturedScene(W, H, 1001);
  const cleanPngBytes = encodePng(W, H, cleanScene);
  await writeAndRecord("cm-clean-control.png", cleanPngBytes, "copy-move", {
    width: W, height: H, format: "PNG", expected: { clone_detected: false },
  });

  // Flat field
  const flatRgba = new Uint8Array(W * H * 4);
  for (let i = 0; i < W * H; i++) {
    flatRgba[i * 4] = 128;
    flatRgba[i * 4 + 1] = 128;
    flatRgba[i * 4 + 2] = 128;
    flatRgba[i * 4 + 3] = 255;
  }
  await writeAndRecord("cm-flat-field.png", encodePng(W, H, flatRgba), "copy-move", {
    width: W, height: H, format: "PNG", expected: { flat: true, clone_detected: false, fft_peaks: 0 },
  });

  // Exact copy-move with off-grid displacement (dx=103, dy=71)
  const exactScene = makeTexturedScene(W, H, 2002);
  const patchSize = 48;
  const patchSrc = { x: 25, y: 31 };
  const patchDst = { x: 128, y: 102 }; // dx=103, dy=71 (off 8/16 grid)
  const patchPixels = makeRichPatch(W, H, patchSrc.x, patchSrc.y, patchSize, 888);
  blitPatch(exactScene, W, H, patchPixels, patchSize, patchSize, patchSrc.x, patchSrc.y, 0);
  blitPatch(exactScene, W, H, patchPixels, patchSize, patchSize, patchDst.x, patchDst.y, 0);
  await writeAndRecord("cm-exact-clone.png", encodePng(W, H, exactScene), "copy-move", {
    width: W, height: H, format: "PNG",
    expected: {
      clone_detected: true,
      dx: patchDst.x - patchSrc.x,
      dy: patchDst.y - patchSrc.y,
      patch_size: patchSize,
      source: patchSrc,
      destination: patchDst,
    },
  });

  // Perturbed copy-move (dx=97, dy=67, brightness delta=+4)
  const pertScene = makeTexturedScene(W, H, 3003);
  const pSrc = { x: 30, y: 40 };
  const pDst = { x: 127, y: 107 }; // dx=97, dy=67
  const pPixels = makeRichPatch(W, H, pSrc.x, pSrc.y, patchSize, 999);
  blitPatch(pertScene, W, H, pPixels, patchSize, patchSize, pSrc.x, pSrc.y, 0);
  blitPatch(pertScene, W, H, pPixels, patchSize, patchSize, pDst.x, pDst.y, 4);
  await writeAndRecord("cm-perturbed-clone.png", encodePng(W, H, pertScene), "copy-move", {
    width: W, height: H, format: "PNG",
    expected: {
      clone_detected: true,
      dx: pDst.x - pSrc.x,
      dy: pDst.y - pSrc.y,
      patch_size: patchSize,
      delta: 4,
    },
  });

  // Periodic repeating tile (known benign repetition control)
  const tileRgba = new Uint8Array(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const checker = ((Math.floor(x / 16) + Math.floor(y / 16)) & 1) ? 200 : 60;
      const i = (y * W + x) * 4;
      tileRgba[i] = checker;
      tileRgba[i + 1] = checker;
      tileRgba[i + 2] = checker;
      tileRgba[i + 3] = 255;
    }
  }
  await writeAndRecord("cm-periodic-tile.png", encodePng(W, H, tileRgba), "copy-move", {
    width: W, height: H, format: "PNG", expected: { periodic: true },
  });

  // =========================================================================
  // 2. Statistical ground truth PNGs (FFT, BAG, PCA)
  // =========================================================================
  // Horizontal grating (period = 8 px -> harmonic at 1/8 cycles/px)
  const gratH = new Uint8Array(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const v = clamp(Math.round(128 + 90 * Math.cos((2 * Math.PI * x) / 8)));
      const i = (y * W + x) * 4;
      gratH[i] = v;
      gratH[i + 1] = v;
      gratH[i + 2] = v;
      gratH[i + 3] = 255;
    }
  }
  await writeAndRecord("stat-grating-horizontal.png", encodePng(W, H, gratH), "statistics", {
    width: W, height: H, format: "PNG", expected: { grating_axis: "horizontal", period: 8 },
  });

  // Diagonal grating (45 degrees)
  const gratD = new Uint8Array(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const v = clamp(Math.round(128 + 90 * Math.cos((2 * Math.PI * (x + y)) / 12)));
      const i = (y * W + x) * 4;
      gratD[i] = v;
      gratD[i + 1] = v;
      gratD[i + 2] = v;
      gratD[i + 3] = 255;
    }
  }
  await writeAndRecord("stat-grating-diagonal.png", encodePng(W, H, gratD), "statistics", {
    width: W, height: H, format: "PNG", expected: { grating_axis: "diagonal", angle_deg: 45 },
  });

  // Block artifact grid (8x8 aligned at phase 0, 0)
  const makeBagImage = (period, phaseX, phaseY) => {
    const rgba = new Uint8Array(W * H * 4);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const bx = Math.floor((x - phaseX + period * 10) / period);
        const by = Math.floor((y - phaseY + period * 10) / period);
        const v = clamp(100 + ((bx * 37 + by * 53) % 90));
        const i = (y * W + x) * 4;
        rgba[i] = v;
        rgba[i + 1] = v;
        rgba[i + 2] = v;
        rgba[i + 3] = 255;
      }
    }
    return rgba;
  };
  await writeAndRecord("stat-bag-grid-8.png", encodePng(W, H, makeBagImage(8, 0, 0)), "statistics", {
    width: W, height: H, format: "PNG", expected: { period: 8, phase_x: 0, phase_y: 0 },
  });
  await writeAndRecord("stat-bag-shifted-3-5.png", encodePng(W, H, makeBagImage(8, 3, 5)), "statistics", {
    width: W, height: H, format: "PNG", expected: { period: 8, phase_x: 3, phase_y: 5 },
  });
  await writeAndRecord("stat-bag-period-4.png", encodePng(W, H, makeBagImage(4, 2, 1)), "statistics", {
    width: W, height: H, format: "PNG", expected: { period: 4, phase_x: 2, phase_y: 1 },
  });

  // PCA correlated grayscale (PC1 = 100% variance)
  const pcaCorr = new Uint8Array(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const v = Math.round(((x + y) / (W + H - 2)) * 255);
      const i = (y * W + x) * 4;
      pcaCorr[i] = v;
      pcaCorr[i + 1] = v;
      pcaCorr[i + 2] = v;
      pcaCorr[i + 3] = 255;
    }
  }
  await writeAndRecord("stat-pca-correlated.png", encodePng(W, H, pcaCorr), "statistics", {
    width: W, height: H, format: "PNG", expected: { pc1_variance_pct: 100 },
  });

  // PCA anomaly (neutral grayscale with bright chromatic 32x32 block)
  const pcaAnom = new Uint8Array(W * H * 4);
  const anomRng = makeRng(444);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const v = clamp(Math.round(128 + (anomRng() - 0.5) * 20));
      const i = (y * W + x) * 4;
      pcaAnom[i] = v;
      pcaAnom[i + 1] = v;
      pcaAnom[i + 2] = v;
      pcaAnom[i + 3] = 255;
    }
  }
  // Strong chromatic block aligned at (96, 96), size 32x32
  for (let y = 96; y < 128; y++) {
    for (let x = 96; x < 128; x++) {
      const i = (y * W + x) * 4;
      pcaAnom[i] = 250;
      pcaAnom[i + 1] = 20;
      pcaAnom[i + 2] = 240;
    }
  }
  await writeAndRecord("stat-pca-anomaly.png", encodePng(W, H, pcaAnom), "statistics", {
    width: W, height: H, format: "PNG", expected: { anomaly_block: { x: 96, y: 96, size: 32 } },
  });

  // =========================================================================
  // 3. Steganography & Hidden Pixels PNGs
  // =========================================================================
  const makeLsbImage = (ratePct) => {
    const rgba = new Uint8Array(W * H * 4);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const idx = y * W + x;
        const base = clamp(Math.floor((x + y) / 3) + ((x * y) % 11) + 20);
        let h = idx;
        for (let j = 0; j < 2; j++) h = Math.imul(h ^ (h >>> 16), 0x45d9f3b);
        h = (h ^ (h >>> 16)) >>> 0;
        const blue = h % 100 < ratePct ? (base & 254) | (h >>> 31) : base;
        rgba[idx * 4] = base;
        rgba[idx * 4 + 1] = base;
        rgba[idx * 4 + 2] = blue;
        rgba[idx * 4 + 3] = 255;
      }
    }
    return rgba;
  };
  for (const pct of [0, 50, 80, 100]) {
    const name = pct === 0 ? "steg-clean-png.png" : `steg-lsb-${pct}pct.png`;
    await writeAndRecord(name, encodePng(W, H, makeLsbImage(pct)), "steganography", {
      width: W, height: H, format: "PNG", expected: { lsb_replacement_pct: pct },
    });
  }

  // Hidden RGB beneath alpha=0 in PNG
  const hiddenPng = makeTexturedScene(128, 128, 555);
  for (let y = 32; y < 96; y++) {
    for (let x = 32; x < 96; x++) {
      const i = (y * 128 + x) * 4;
      hiddenPng[i] = 255;     // secret red
      hiddenPng[i + 1] = 42;  // secret green
      hiddenPng[i + 2] = 199; // secret blue
      hiddenPng[i + 3] = 0;   // fully transparent
    }
  }
  await writeAndRecord("format-png-rgba-hidden.png", encodePng(128, 128, hiddenPng, { hasAlpha: true }), "hidden-pixels", {
    width: 128, height: 128, format: "PNG",
    expected: { hidden_rect: { x: 32, y: 32, w: 64, h: 64 }, hidden_rgb: [255, 42, 199] },
  });

  // Clean RGB PNG
  await writeAndRecord("format-png-rgb.png", encodePng(64, 64, makeTexturedScene(64, 64, 12)), "format", {
    width: 64, height: 64, format: "PNG", expected: { clean_crc: true, trailing_bytes: 0 },
  });

  // PNG with trailing ZIP
  const basePng = encodePng(64, 64, makeTexturedScene(64, 64, 12));
  const zipTail = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from("synthetic-zip-payload")]);
  await writeAndRecord("format-png-trailing-zip.png", Buffer.concat([basePng, zipTail]), "format", {
    width: 64, height: 64, format: "PNG",
    expected: { trailing_bytes: zipTail.length, trailing_type: "ZIP" },
  });

  // PNG with corrupted IEND CRC
  const badCrcPng = Buffer.from(basePng);
  badCrcPng[badCrcPng.length - 1] ^= 0xff;
  await writeAndRecord("format-png-bad-crc.png", badCrcPng, "format", {
    width: 64, height: 64, format: "PNG", expected: { structure_warning: true },
  });

  // =========================================================================
  // 4. Reference residuals (PRNU-style) PNGs
  // =========================================================================
  const rW = 192;
  const rH = 192;
  const rRng = makeRng(7070);
  const sharedNoise = new Float32Array(rW * rH);
  for (let i = 0; i < rW * rH; i++) sharedNoise[i] = (rRng() - 0.5) * 40;
  const indepRng = makeRng(8080);
  const makeResidualPng = (baseLevel, noiseSign, customNoise = null) => {
    const rgba = new Uint8Array(rW * rH * 4);
    for (let i = 0; i < rW * rH; i++) {
      const n = customNoise ? customNoise[i] : sharedNoise[i] * noiseSign;
      const v = clamp(Math.round(baseLevel + n));
      rgba[i * 4] = v;
      rgba[i * 4 + 1] = v;
      rgba[i * 4 + 2] = v;
      rgba[i * 4 + 3] = 255;
    }
    return encodePng(rW, rH, rgba);
  };
  await writeAndRecord("res-target.png", makeResidualPng(128, 1), "residuals", {
    width: rW, height: rH, format: "PNG", expected: { role: "target" },
  });
  await writeAndRecord("res-same-noise.png", makeResidualPng(160, 1), "residuals", {
    width: rW, height: rH, format: "PNG", expected: { correlation: "positive" },
  });
  await writeAndRecord("res-inverted-noise.png", makeResidualPng(128, -1), "residuals", {
    width: rW, height: rH, format: "PNG", expected: { correlation: "negative" },
  });
  const indepNoise = new Float32Array(rW * rH);
  for (let i = 0; i < rW * rH; i++) indepNoise[i] = (indepRng() - 0.5) * 40;
  await writeAndRecord("res-independent-noise.png", makeResidualPng(128, 1, indepNoise), "residuals", {
    width: rW, height: rH, format: "PNG", expected: { correlation: "near_zero" },
  });
  await writeAndRecord("res-wrong-size.png", encodePng(128, 128, makeTexturedScene(128, 128, 99)), "residuals", {
    width: 128, height: 128, format: "PNG", expected: { rejected: "dimension_mismatch" },
  });

  // =========================================================================
  // 5. Pairwise comparison PNGs
  // =========================================================================
  const pairBase = makeTexturedScene(256, 256, 9090);
  await writeAndRecord("pair-reference.png", encodePng(256, 256, pairBase), "pairwise", {
    width: 256, height: 256, format: "PNG",
  });
  const pairShifted = new Uint8Array(256 * 256 * 4);
  for (let y = 0; y < 256; y++) {
    for (let x = 0; x < 256; x++) {
      const sx = (x + 24) % 256;
      const sy = (y + 18) % 256;
      const si = (sy * 256 + sx) * 4;
      const di = (y * 256 + x) * 4;
      pairShifted[di] = pairBase[si];
      pairShifted[di + 1] = pairBase[si + 1];
      pairShifted[di + 2] = pairBase[si + 2];
      pairShifted[di + 3] = 255;
    }
  }
  await writeAndRecord("pair-shifted.png", encodePng(256, 256, pairShifted), "pairwise", {
    width: 256, height: 256, format: "PNG", expected: { shift: { dx: -24, dy: -18 } },
  });
  await writeAndRecord("pair-unrelated.png", encodePng(256, 256, makeTexturedScene(256, 256, 424242)), "pairwise", {
    width: 256, height: 256, format: "PNG", expected: { related: false },
  });

  // =========================================================================
  // 6. Synthetic non-JPEG container headers (pure Node)
  // =========================================================================
  // AVIF ftyp header
  const avifFtyp = Buffer.concat([
    u32be(24), Buffer.from("ftypavif"), u32be(0), Buffer.from("avifmif1"),
  ]);
  await writeAndRecord("format-avif-header.avif", avifFtyp, "format", {
    format: "AVIF", expected: { detected_format: "AVIF" },
  });

  // HEIC ftyp header
  const heicFtyp = Buffer.concat([
    u32be(24), Buffer.from("ftypheic"), u32be(0), Buffer.from("heicmif1"),
  ]);
  await writeAndRecord("format-heic-header.heic", heicFtyp, "format", {
    format: "HEIC", expected: { detected_format: "HEIC" },
  });

  // ICO header
  const icoBuf = Buffer.concat([Buffer.from([0x00, 0x00, 0x01, 0x00, 0x01, 0x00]), Buffer.alloc(16)]);
  await writeAndRecord("format-ico.ico", icoBuf, "format", {
    format: "ICO", expected: { detected_format: "ICO" },
  });

  // Unknown random binary
  const unkRng = makeRng(1337);
  const unkBuf = Buffer.alloc(256);
  for (let i = 0; i < unkBuf.length; i++) unkBuf[i] = Math.floor(unkRng() * 256);
  unkBuf[0] = 0xde; unkBuf[1] = 0xad; unkBuf[2] = 0xbe; unkBuf[3] = 0xef;
  await writeAndRecord("format-unknown.bin", unkBuf, "format", {
    format: "UNKNOWN", expected: { detected_format: null },
  });

  // =========================================================================
  // 7. ImageMagick-generated formats & JPEGs
  // =========================================================================
  const cleanPngPath = join(out, "cm-clean-control.png");
  if (hasMagick) {
    // Baseline JPEG Q85
    const jpgBaselinePath = join(out, "format-jpeg-baseline.jpg");
    run("magick", [cleanPngPath, "-sampling-factor", "4:2:0", "-quality", "85", "-strip", jpgBaselinePath]);
    // Add a JPEG comment segment (COM 0xFE) before SOS
    const baseJpg = insertBeforeSOS(await readFile(jpgBaselinePath), jpegSegment(0xfe, Buffer.from("Synthetic forensic test image")));
    await writeAndRecord("format-jpeg-baseline.jpg", baseJpg, "format", {
      width: W, height: H, format: "JPEG", expected: { coding: "baseline", quality: 85, comment: true },
    });

    // Progressive JPEG Q80
    const jpgProgPath = join(out, "format-jpeg-progressive.jpg");
    run("magick", [cleanPngPath, "-interlace", "Plane", "-quality", "80", "-strip", jpgProgPath]);
    await record("format-jpeg-progressive.jpg", "format", {
      width: W, height: H, format: "JPEG", expected: { coding: "progressive", quality: 80 },
    });

    // Mismatched extension: JPEG bytes named .png
    await writeAndRecord("format-mismatch.png", baseJpg, "format", {
      width: W, height: H, format: "JPEG", expected: { detected_format: "JPEG", extension: ".png" },
    });

    // Corrupt truncated JPEG (missing EOI)
    const truncJpg = baseJpg.subarray(0, Math.floor(baseJpg.length * 0.6));
    await writeAndRecord("format-jpeg-corrupt-truncated.jpg", truncJpg, "format", {
      format: "JPEG", expected: { structure_warning: true, image_end_found: false },
    });

    // JPEG with trailing payloads
    const trailingSpecs = [
      ["format-jpeg-trailing-zip.jpg", Buffer.from([0x50, 0x4b, 0x03, 0x04, ...Buffer.from("zip-data")]), "ZIP"],
      ["format-jpeg-trailing-pdf.jpg", Buffer.from("%PDF-1.7\n%synthetic\n"), "PDF"],
      ["format-jpeg-trailing-rar.jpg", Buffer.from("Rar!\x1a\x07\x00synthetic"), "RAR"],
      ["format-jpeg-trailing-7z.jpg", Buffer.from([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c, 0x00, 0x04]), "7-Zip"],
      ["format-jpeg-trailing-zeros.jpg", Buffer.alloc(64, 0), "zero"],
      ["format-jpeg-trailing-jpeg.jpg", baseJpg, "JPEG"],
    ];
    for (const [name, payload, label] of trailingSpecs) {
      await writeAndRecord(name, Buffer.concat([baseJpg, payload]), "format", {
        format: "JPEG", expected: { trailing_bytes: payload.length, trailing_type: label },
      });
    }

    // JPEG with APP2 MPF marker + auxiliary JPEG
    const mpfHeader = Buffer.concat([Buffer.from("MPF\0"), Buffer.from("II*\0\x08\x00\x00\x00")]);
    const mpfJpg = Buffer.concat([insertBeforeSOS(baseJpg, jpegSegment(0xe2, mpfHeader)), baseJpg]);
    await writeAndRecord("format-jpeg-mpf.jpg", mpfJpg, "format", {
      format: "JPEG", expected: { mpf_present: true, trailing_bytes: baseJpg.length },
    });

    // JPEG with custom non-IJG quantization table (quality should be null)
    const customJpg = Buffer.from(baseJpg);
    const dqtIdx = customJpg.indexOf(Buffer.from([0xff, 0xdb]));
    if (dqtIdx >= 0 && dqtIdx + 10 < customJpg.length) {
      customJpg[dqtIdx + 5] = 17;
      customJpg[dqtIdx + 6] = 29;
      customJpg[dqtIdx + 7] = 41;
    }
    await writeAndRecord("format-jpeg-custom-q.jpg", customJpg, "format", {
      format: "JPEG", expected: { estimated_quality: null, classification: "custom" },
    });

    // GIF, BMP, TIFF, WebP
    const gifPath = join(out, "format-gif.gif");
    run("magick", [cleanPngPath, "-resize", "64x64", gifPath]);
    await record("format-gif.gif", "format", { format: "GIF", expected: { detected_format: "GIF" } });

    const bmpPath = join(out, "format-bmp.bmp");
    run("magick", [cleanPngPath, "-resize", "64x64", "-type", "TrueColor", "BMP3:" + bmpPath]);
    await record("format-bmp.bmp", "format", { format: "BMP", expected: { detected_format: "BMP" } });

    const tiffPath = join(out, "format-tiff.tif");
    run("magick", [cleanPngPath, "-resize", "64x64", tiffPath]);
    await record("format-tiff.tif", "format", { format: "TIFF", expected: { detected_format: "TIFF" } });

    const webpPath = join(out, "format-webp-vp8.webp");
    run("magick", [cleanPngPath, "-resize", "128x128", "-quality", "80", webpPath]);
    await record("format-webp-vp8.webp", "format", { format: "WebP", expected: { detected_format: "WebP" } });

    // WebP with trailing bytes past RIFF size
    const webpBytes = await readFile(webpPath);
    const webpTail = Buffer.from("trailing-webp-bytes");
    await writeAndRecord("format-webp-trailing.webp", Buffer.concat([webpBytes, webpTail]), "format", {
      format: "WebP", expected: { trailing_bytes: webpTail.length },
    });

    // Lossless WebP with hidden RGB under alpha=0
    const hiddenPngPath = join(out, "format-png-rgba-hidden.png");
    const webpHiddenPath = join(out, "format-webp-vp8l-alpha.webp");
    run("magick", [hiddenPngPath, "-define", "webp:lossless=true", webpHiddenPath]);
    await record("format-webp-vp8l-alpha.webp", "hidden-pixels", {
      format: "WebP", expected: { lossless: true, has_alpha: true },
    });

    // Double-compressed JPEG (Q60 -> Q92)
    const tmpQ60 = join(out, "_tmp_q60.jpg");
    const dblPath = join(out, "stat-double-jpeg-q60-q92.jpg");
    run("magick", [cleanPngPath, "-quality", "60", "-strip", tmpQ60]);
    run("magick", [tmpQ60, "-quality", "92", "-strip", dblPath]);
    await rm(tmpQ60, { force: true });
    await record("stat-double-jpeg-q60-q92.jpg", "statistics", {
      width: W, height: H, format: "JPEG", expected: { q1: 60, q2: 92, double_compressed: true },
    });

    // Single-save JPEG Q85 for DCT baseline
    const singlePath = join(out, "stat-dct-single-q85.jpg");
    run("magick", [cleanPngPath, "-sampling-factor", "4:2:0", "-quality", "85", "-strip", singlePath]);
    await record("stat-dct-single-q85.jpg", "statistics", {
      width: W, height: H, format: "JPEG", expected: { quality: 85, single_save: true },
    });

    // Ghost splice: Q92 background with a 64x64 patch previously saved at Q55
    const tmpPatchPng = join(out, "_tmp_patch.png");
    const tmpPatchQ55 = join(out, "_tmp_patch_q55.jpg");
    const tmpBgQ92 = join(out, "_tmp_bg_q92.jpg");
    const ghostPath = join(out, "stat-ghost-splice.jpg");
    await writeFile(tmpPatchPng, encodePng(96, 96, makeTexturedScene(96, 96, 654321)));
    run("magick", [tmpPatchPng, "-quality", "55", "-strip", tmpPatchQ55]);
    run("magick", [cleanPngPath, "-quality", "92", "-strip", tmpBgQ92]);
    run("magick", [tmpBgQ92, tmpPatchQ55, "-geometry", "+80+80", "-composite", "-quality", "92", "-strip", ghostPath]);
    await Promise.all([rm(tmpPatchPng, { force: true }), rm(tmpPatchQ55, { force: true }), rm(tmpBgQ92, { force: true })]);
    await record("stat-ghost-splice.jpg", "statistics", {
      width: W, height: H, format: "JPEG",
      expected: { bg_quality: 92, patch_quality: 55, patch_rect: { x: 80, y: 80, w: 96, h: 96 } },
    });

    // Strings-rich JPEG (contact, software, provenance, >5000 char ASCII run)
    const longRun = "A".repeat(5200);
    const stringsPayload = Buffer.from(
      `Contact: analyst@example.com | Adobe Photoshop 25.0 | c2pa manifest synthid | ${longRun}`
    );
    const stringsJpg = insertBeforeSOS(baseJpg, jpegSegment(0xfe, stringsPayload.subarray(0, 6000)));
    await writeAndRecord("meta-strings-rich.jpg", stringsJpg, "metadata", {
      format: "JPEG", expected: { contact: true, software: true, provenance: true, long_run: true },
    });

    // Embedded ICC profile (using repo's existing srgb.icc fixture)
    const iccFixture = join(REPO_ROOT, "tests", "fixtures", "srgb.icc");
    const iccPath = join(out, "icc-embedded.jpg");
    try {
      run("magick", [jpgBaselinePath, "-profile", iccFixture, iccPath]);
      await record("icc-embedded.jpg", "icc", { format: "JPEG", expected: { has_icc: true } });
    } catch {
      // Skip if ICC fixture unavailable
    }

    // Metadata stripped control
    const strippedPath = join(out, "meta-stripped.jpg");
    run("magick", [cleanPngPath, "-quality", "90", "-strip", strippedPath]);
    await record("meta-stripped.jpg", "metadata", { format: "JPEG", expected: { stripped: true } });

    // -----------------------------------------------------------------------
    // ExifTool metadata, GPS, timestamps, AI provenance, thumbnails
    // -----------------------------------------------------------------------
    if (hasExiftool) {
      const fullMetaPath = join(out, "meta-full-exif-gps.jpg");
      run("magick", [cleanPngPath, "-quality", "88", "-strip", fullMetaPath]);
      run("exiftool", [
        "-overwrite_original",
        "-Make=TestCam",
        "-Model=Forensic-X1",
        "-Software=CaptureSuite 3.2",
        "-DateTimeOriginal=2025:06:21 12:00:00",
        "-OffsetTimeOriginal=+02:00",
        "-Orientation#=6",
        "-GPSLatitude=48.8566", "-GPSLatitudeRef=N",
        "-GPSLongitude=2.3522", "-GPSLongitudeRef=E",
        "-GPSAltitude=35", "-GPSAltitudeRef=0",
        "-XMP-dc:Creator=Test Analyst",
        "-IPTC:Keywords=forensics",
        "-IPTC:Caption-Abstract=Synthetic calibration sample",
        fullMetaPath,
      ]);
      await record("meta-full-exif-gps.jpg", "metadata", {
        format: "JPEG",
        expected: {
          camera: "TestCam Forensic-X1",
          orientation: 6,
          utc: "2025-06-21T10:00:00.000Z",
          gps: { lat: 48.8566, lon: 2.3522 },
        },
      });

      const swMetaPath = join(out, "meta-gps-south-west.jpg");
      run("magick", [cleanPngPath, "-quality", "88", "-strip", swMetaPath]);
      run("exiftool", [
        "-overwrite_original",
        "-DateTimeOriginal=2025:12:21 12:00:00",
        "-OffsetTimeOriginal=-05:00",
        "-GPSLatitude=33.8688", "-GPSLatitudeRef=S",
        "-GPSLongitude=70.6693", "-GPSLongitudeRef=W",
        swMetaPath,
      ]);
      await record("meta-gps-south-west.jpg", "metadata", {
        format: "JPEG",
        expected: {
          utc: "2025-12-21T17:00:00.000Z",
          gps: { lat: -33.8688, lon: -70.6693 },
        },
      });

      // AI declared (XMP DigitalSourceType)
      const aiDeclPath = join(out, "meta-ai-declared.jpg");
      run("magick", [cleanPngPath, "-quality", "88", "-strip", aiDeclPath]);
      run("exiftool", [
        "-overwrite_original",
        "-XMP-iptcExt:DigitalSourceType=http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia",
        aiDeclPath,
      ]);
      await record("meta-ai-declared.jpg", "metadata", {
        format: "JPEG", expected: { ai_confidence: "metadata_declaration" },
      });

      // AI mentioned in Software/Description only (NOT declaration)
      const aiMentionPath = join(out, "meta-ai-mentioned.jpg");
      run("magick", [cleanPngPath, "-quality", "88", "-strip", aiMentionPath]);
      run("exiftool", [
        "-overwrite_original",
        "-Software=Midjourney v6",
        "-ImageDescription=Generated with Stable Diffusion",
        aiMentionPath,
      ]);
      await record("meta-ai-mentioned.jpg", "metadata", {
        format: "JPEG", expected: { ai_confidence: "metadata_text" },
      });

      // Thumbnails: matching, rotated 90, mismatched
      const tmpThumbMatch = join(out, "_thumb_match.jpg");
      const tmpThumbRot = join(out, "_thumb_rot.jpg");
      const tmpThumbBad = join(out, "_thumb_bad.jpg");
      run("magick", [cleanPngPath, "-resize", "128x128", "-quality", "75", tmpThumbMatch]);
      run("magick", [cleanPngPath, "-resize", "128x128", "-rotate", "90", "-quality", "75", tmpThumbRot]);
      run("magick", ["-size", "128x128", "xc:blue", "-quality", "75", tmpThumbBad]);

      const thumbMatchPath = join(out, "thumb-matching.jpg");
      run("magick", [cleanPngPath, "-quality", "88", "-strip", thumbMatchPath]);
      run("exiftool", ["-overwrite_original", `-ThumbnailImage<=${tmpThumbMatch}`, thumbMatchPath]);
      await record("thumb-matching.jpg", "thumbnail", { format: "JPEG", expected: { match: true } });

      const thumbRotPath = join(out, "thumb-rotated-90.jpg");
      run("magick", [cleanPngPath, "-quality", "88", "-strip", thumbRotPath]);
      run("exiftool", ["-overwrite_original", `-ThumbnailImage<=${tmpThumbRot}`, thumbRotPath]);
      await record("thumb-rotated-90.jpg", "thumbnail", { format: "JPEG", expected: { rotated: 90 } });

      const thumbBadPath = join(out, "thumb-mismatched.jpg");
      run("magick", [cleanPngPath, "-quality", "88", "-strip", thumbBadPath]);
      run("exiftool", ["-overwrite_original", `-ThumbnailImage<=${tmpThumbBad}`, thumbBadPath]);
      await record("thumb-mismatched.jpg", "thumbnail", { format: "JPEG", expected: { match: false } });

      await Promise.all([
        rm(tmpThumbMatch, { force: true }),
        rm(tmpThumbRot, { force: true }),
        rm(tmpThumbBad, { force: true }),
      ]);
    }

    // -----------------------------------------------------------------------
    // Steghide real JPEG embed (if steghide CLI is installed)
    // -----------------------------------------------------------------------
    if (hasSteghide) {
      const coverPath = join(out, "steg-steghide-embedded.jpg");
      const secretPath = join(out, "_secret.txt");
      run("magick", [cleanPngPath, "-sampling-factor", "4:2:0", "-quality", "85", "-strip", coverPath]);
      await writeFile(secretPath, "FORENSIC_TEST_SECRET_PAYLOAD_2026\n");
      run("steghide", ["embed", "-cf", coverPath, "-ef", secretPath, "-p", "testpass", "-f"]);
      await rm(secretPath, { force: true });
      await record("steg-steghide-embedded.jpg", "steganography", {
        format: "JPEG", expected: { steghide: true, passphrase: "testpass" },
      });
    }
  }

  const manifest = {
    version: 1,
    tools: { magick: hasMagick, exiftool: hasExiftool, steghide: hasSteghide },
    file_count: entries.length,
    files: entries,
  };
  await writeFile(join(out, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
  return manifest;
}

// CLI entrypoint
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const outIdx = process.argv.indexOf("--out");
  const outDir = outIdx >= 0 && process.argv[outIdx + 1]
    ? process.argv[outIdx + 1]
    : join(REPO_ROOT, "tests", "fixtures", "dataset");
  const manifest = await generateDataset(outDir);
  console.log(`Generated ${manifest.file_count} synthetic test files in ${outDir}`);
  console.log(`Tools: magick=${manifest.tools.magick}, exiftool=${manifest.tools.exiftool}, steghide=${manifest.tools.steghide}`);
}
