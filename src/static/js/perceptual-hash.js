const HASH_PATTERN = /^[0-9a-f]{16}$/i;

// Precompute 32×8 cosine basis for separable DCT-II (only frequencies 0..7 are needed).
const DCT_SIZE = 32;
const LOW_FREQ = 8;
const COS_TABLE = Array.from({ length: LOW_FREQ }, (_, u) => {
  const scale = u === 0 ? Math.sqrt(1 / DCT_SIZE) : Math.sqrt(2 / DCT_SIZE);
  return Float64Array.from({ length: DCT_SIZE }, (_, x) =>
    scale * Math.cos(((2 * x + 1) * u * Math.PI) / (2 * DCT_SIZE))
  );
});

function bitsToHex(bits) {
  let hex = "";
  for (let i = 0; i < 64; i += 4) {
    const nibble = (bits[i] << 3) | (bits[i + 1] << 2) | (bits[i + 2] << 1) | bits[i + 3];
    hex += nibble.toString(16);
  }
  return hex;
}

function grayscaleFromRgba(data) {
  const pixels = data.length >>> 2;
  const gray = new Float64Array(pixels);
  for (let i = 0, p = 0; i < pixels; i++, p += 4) {
    const alpha = data[p + 3] / 255;
    gray[i] = alpha * (0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2]);
  }
  return gray;
}

function popcount32(value) {
  let n = value >>> 0;
  n -= (n >>> 1) & 0x55555555;
  n = (n & 0x33333333) + ((n >>> 2) & 0x33333333);
  return (((n + (n >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}

export function hammingDistance(hashA, hashB) {
  if (typeof hashA !== "string" || typeof hashB !== "string") return null;
  if (!HASH_PATTERN.test(hashA) || !HASH_PATTERN.test(hashB)) return null;
  const aHi = parseInt(hashA.slice(0, 8), 16) >>> 0;
  const aLo = parseInt(hashA.slice(8, 16), 16) >>> 0;
  const bHi = parseInt(hashB.slice(0, 8), 16) >>> 0;
  const bLo = parseInt(hashB.slice(8, 16), 16) >>> 0;
  return popcount32(aHi ^ bHi) + popcount32(aLo ^ bLo);
}

export function perceptualSimilarity(distance) {
  if (distance == null || !Number.isFinite(distance)) return null;
  return 100 * (1 - distance / 64);
}

export function aHashFromGray(gray8x8) {
  let sum = 0;
  for (let i = 0; i < 64; i++) sum += gray8x8[i];
  const mean = sum / 64;
  const bits = new Uint8Array(64);
  for (let i = 0; i < 64; i++) bits[i] = gray8x8[i] >= mean ? 1 : 0;
  return bitsToHex(bits);
}

export function dHashFromGray(gray9x8) {
  const bits = new Uint8Array(64);
  let out = 0;
  for (let y = 0; y < 8; y++) {
    const row = y * 9;
    for (let x = 0; x < 8; x++) {
      bits[out++] = gray9x8[row + x] > gray9x8[row + x + 1] ? 1 : 0;
    }
  }
  return bitsToHex(bits);
}

export function pHashFromGray(gray32x32) {
  // First pass: transform rows (32 -> 8 low frequencies).
  const temp = new Float64Array(DCT_SIZE * LOW_FREQ);
  for (let y = 0; y < DCT_SIZE; y++) {
    const rowOffset = y * DCT_SIZE;
    const outOffset = y * LOW_FREQ;
    for (let u = 0; u < LOW_FREQ; u++) {
      const cosRow = COS_TABLE[u];
      let sum = 0;
      for (let x = 0; x < DCT_SIZE; x++) sum += gray32x32[rowOffset + x] * cosRow[x];
      temp[outOffset + u] = sum;
    }
  }
  // Second pass: transform columns (32 -> 8 low frequencies).
  const low = new Float64Array(64);
  for (let v = 0; v < LOW_FREQ; v++) {
    const cosCol = COS_TABLE[v];
    const outOffset = v * LOW_FREQ;
    for (let u = 0; u < LOW_FREQ; u++) {
      let sum = 0;
      for (let y = 0; y < DCT_SIZE; y++) sum += temp[y * LOW_FREQ + u] * cosCol[y];
      low[outOffset + u] = sum;
    }
  }
  // Exclude DC term (0,0) so uniform brightness shifts do not flip bits.
  const ac = Array.from(low.subarray(1)).sort((a, b) => a - b);
  const median = ac[31]; // 63 elements -> middle index is 31.
  const bits = new Uint8Array(64);
  bits[0] = 0;
  for (let i = 1; i < 64; i++) bits[i] = low[i] > median ? 1 : 0;
  return bitsToHex(bits);
}

function resampleGrayArea(srcGray, srcW, srcH, dstW, dstH) {
  const out = new Float64Array(dstW * dstH);
  const scaleX = srcW / dstW;
  const scaleY = srcH / dstH;
  for (let y = 0; y < dstH; y++) {
    const y0 = y * scaleY;
    const y1 = (y + 1) * scaleY;
    const iy0 = Math.floor(y0);
    const iy1 = Math.min(srcH, Math.ceil(y1));
    for (let x = 0; x < dstW; x++) {
      const x0 = x * scaleX;
      const x1 = (x + 1) * scaleX;
      const ix0 = Math.floor(x0);
      const ix1 = Math.min(srcW, Math.ceil(x1));
      let sum = 0;
      let weightSum = 0;
      for (let sy = iy0; sy < iy1; sy++) {
        const wy = Math.min(sy + 1, y1) - Math.max(sy, y0);
        const row = sy * srcW;
        for (let sx = ix0; sx < ix1; sx++) {
          const wx = Math.min(sx + 1, x1) - Math.max(sx, x0);
          const w = wx * wy;
          sum += srcGray[row + sx] * w;
          weightSum += w;
        }
      }
      out[y * dstW + x] = weightSum > 0 ? sum / weightSum : 0;
    }
  }
  return out;
}

export function computePerceptualHashesFromRgba(data, width, height) {
  if (!width || !height || !data?.length) return { ahash: null, dhash: null, phash: null };
  const gray = grayscaleFromRgba(data);
  const gray32x32 = resampleGrayArea(gray, width, height, DCT_SIZE, DCT_SIZE);
  const gray9x8 = resampleGrayArea(gray32x32, DCT_SIZE, DCT_SIZE, 9, 8);
  const gray8x8 = resampleGrayArea(gray32x32, DCT_SIZE, DCT_SIZE, 8, 8);
  return {
    ahash: aHashFromGray(gray8x8),
    dhash: dHashFromGray(gray9x8),
    phash: pHashFromGray(gray32x32),
  };
}

function sampleBitmapGray(bitmap, width, height) {
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(bitmap, 0, 0, width, height);
  return grayscaleFromRgba(ctx.getImageData(0, 0, width, height).data);
}

export function computePerceptualHashesFromBitmap(bitmap) {
  if (!bitmap?.width || !bitmap?.height || typeof OffscreenCanvas === "undefined") {
    return { ahash: null, dhash: null, phash: null };
  }
  const gray32x32 = sampleBitmapGray(bitmap, DCT_SIZE, DCT_SIZE);
  const gray9x8 = resampleGrayArea(gray32x32, DCT_SIZE, DCT_SIZE, 9, 8);
  const gray8x8 = resampleGrayArea(gray32x32, DCT_SIZE, DCT_SIZE, 8, 8);
  return {
    ahash: aHashFromGray(gray8x8),
    dhash: dHashFromGray(gray9x8),
    phash: pHashFromGray(gray32x32),
  };
}
