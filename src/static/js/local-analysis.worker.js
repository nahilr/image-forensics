import { statisticalOutputs } from "./statistical-outputs.js";
import GhostWorker from "./jpeg-ghost.worker.js?worker";
import { ghostLaneCount, scanGhostLane, strongestGhost } from "./jpeg-ghost.js";
import { readBaselineCoefficients } from "./jpeg-coefficients.js";
import { jpegWithoutExif, readHiddenPng } from "./hidden-pixels.js";
import { ForensicCanvasEngine, blendPixels, jpegRecompressionFrame, renderThumbnailProofOverlay } from "./forensic_canvas.js";
import { extractPlane } from "./steg-planes.js";
import { cloneSettings } from "./clone-settings.js";
import { findApproximateClonePairs, paintQuantizedCloneBlock } from "./spatial-clone-features.js";

const SRGB_TO_LINEAR = Float32Array.from({ length: 256 }, (_, value) => {
  const v = value / 255;
  return 255 * (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
});

async function loadPixels(file, native = false, maxSide = Infinity) {
  const bitmap = await createImageBitmap(file, native ? {
    imageOrientation: "none", colorSpaceConversion: "none", premultiplyAlpha: "none",
  } : undefined);
  try {
    const { width: sourceWidth, height: sourceHeight } = bitmap;
    const scale = Math.min(1, maxSide / Math.max(sourceWidth, sourceHeight));
    const width = Math.max(1, Math.round(sourceWidth * scale));
    const height = Math.max(1, Math.round(sourceHeight * scale));
    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext("2d", { willReadFrequently: true });
    context.drawImage(bitmap, 0, 0, width, height);
    return { canvas, width, height, sourceWidth, sourceHeight, data: context.getImageData(0, 0, width, height).data };
  } finally {
    bitmap.close();
  }
}

function statistics({ data, width, height }) {
  const hist0 = new Uint32Array(256);
  const hist1 = new Uint32Array(256);
  const hist2 = new Uint32Array(256);
  const hist3 = new Uint32Array(256);
  let sum0 = 0, sum1 = 0, sum2 = 0;
  let sq0 = 0, sq1 = 0, sq2 = 0;
  let pair0 = 0, pair1 = 0, pair2 = 0;
  let transparent = false;
  const len = data.length;
  const pixels = len >>> 2;

  for (let i = 0; i < len; i += 4) {
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    if (data[i + 3] !== 255) transparent = true;
    hist0[r]++;
    hist1[g]++;
    hist2[b]++;
    const y = (0.2126 * r + 0.7152 * g + 0.0722 * b + 0.5) | 0;
    hist3[y > 255 ? 255 : y]++;
    sum0 += r; sum1 += g; sum2 += b;
    sq0 += r * r; sq1 += g * g; sq2 += b * b;
    pair0 += r * g; pair1 += r * b; pair2 += g * b;
  }

  const invPixels = 1 / pixels;
  const entropy = (counts) => {
    let result = 0;
    for (let i = 0; i < 256; i++) {
      const count = counts[i];
      if (count) {
        const p = count * invPixels;
        result -= p * Math.log2(p);
      }
    }
    return result;
  };

  const m0 = sum0 * invPixels, m1 = sum1 * invPixels, m2 = sum2 * invPixels;
  const v0 = Math.max(0, sq0 * invPixels - m0 * m0);
  const v1 = Math.max(0, sq1 * invPixels - m1 * m1);
  const v2 = Math.max(0, sq2 * invPixels - m2 * m2);
  const corr = (sumPair, ml, mr, vl, vr) => {
    const den = Math.sqrt(vl * vr);
    if (!den) return null;
    const c = (sumPair * invPixels - ml * mr) / den;
    return c < -1 ? -1 : c > 1 ? 1 : c;
  };

  const p95Rank = Math.ceil(pixels * 0.95);
  let cumulative = 0, p95 = 255;
  for (let i = 0; i < 256; i++) {
    cumulative += hist3[i];
    if (cumulative >= p95Rank) { p95 = i; break; }
  }

  let edgeDifference = 0, edgeSamples = 0;
  const rowStepBytes = width * 4;
  const colStepBytes = 4;
  for (let y = 0; y < height; y ++) {
    const rowBase = y * width * 4;
    for (let x = 0; x < width; x ++) {
      const index = rowBase + x * 4;
      const current = 0.2126 * data[index] + 0.7152 * data[index + 1] + 0.0722 * data[index + 2];
      if (x > 0) {
        const prev = index - colStepBytes;
        edgeDifference += Math.abs(current - (0.2126 * data[prev] + 0.7152 * data[prev + 1] + 0.0722 * data[prev + 2]));
        edgeSamples++;
      }
      if (y > 0) {
        const up = index - rowStepBytes;
        edgeDifference += Math.abs(current - (0.2126 * data[up] + 0.7152 * data[up + 1] + 0.0722 * data[up + 2]));
        edgeSamples++;
      }
    }
  }
  return {
    analyzed_width: width,
    analyzed_height: height,
    analyzed_pixels: pixels,
    includes_transparent_pixels: transparent,
    entropy_bits: { red: entropy(hist0), green: entropy(hist1), blue: entropy(hist2), luminance: entropy(hist3) },
    channel_means: { red: m0, green: m1, blue: m2 },
    channel_stddev: { red: Math.sqrt(v0), green: Math.sqrt(v1), blue: Math.sqrt(v2) },
    channel_correlations: {
      red_green: corr(pair0, m0, m1, v0, v1),
      red_blue: corr(pair1, m0, m2, v0, v2),
      green_blue: corr(pair2, m1, m2, v1, v2),
    },
    luminance_p95: p95,
    mean_neighbor_difference: edgeSamples ? edgeDifference / edgeSamples : 0,
    note: "Descriptive image statistics only; these measurements do not classify authenticity.",
  };
}

function hasTransparency(data) {
  for (let i = 3; i < data.length; i += 4) if (data[i] !== 255) return true;
  return false;
}

async function ela(file, metadata = {}, renderPreview = false) {
  const { canvas, width, height, sourceWidth, sourceHeight, data: original } = await loadPixels(file);
  const quality = Number.isFinite(metadata.jpeg_structure?.estimated_quality)
    ? metadata.jpeg_structure.estimated_quality / 100 : 0.9;
  const metrics = {
    available: true,
    source_format: metadata.format || null,
    analyzed_width: width,
    analyzed_height: height,
    resampled: width !== sourceWidth || height !== sourceHeight,
    jpeg_quality: quality,
  };
  if (hasTransparency(original)) {
    return { metrics: { ...metrics, available: false, reason: "JPEG recompression requires an opaque image." } };
  }
  const frame = jpegRecompressionFrame(canvas, metadata.format === "JPEG" ? metadata.orientation : null,
    (w, h) => new OffscreenCanvas(w, h));
  const encoded = await frame.canvas.convertToBlob({ type: "image/jpeg", quality });
  if (encoded.type !== "image/jpeg") throw new Error("The browser did not produce a JPEG for recompression analysis.");
  const recompressed = await createImageBitmap(encoded);
  const second = new OffscreenCanvas(width, height);
  const context = second.getContext("2d", { willReadFrequently: true });
  frame.draw(context, recompressed);
  recompressed.close();
  const changed = context.getImageData(0, 0, width, height).data;
  const count = width * height;
  const histogram = new Uint32Array(766);
  let total = 0;
  for (let i = 0, p = 0; p < count; i += 4, p++) {
    const sum = Math.abs(original[i] - changed[i]) + Math.abs(original[i + 1] - changed[i + 1]) + Math.abs(original[i + 2] - changed[i + 2]);
    histogram[sum]++;
    total += sum;
  }
  let cumulative = 0, p95 = 0;
  const p95Rank = Math.ceil(count * 0.95);
  for (let index = 0; index < histogram.length; index++) {
    cumulative += histogram[index];
    if (cumulative >= p95Rank) { p95 = index; break; }
  }
  const result = { metrics: { ...metrics, mean_difference: total / (count * 3), p95_difference: p95 / 3 } };
  if (renderPreview) {
    const display = context.createImageData(width, height);
    const gain = p95 > 0 ? 255 / p95 : 1 / 3;
    for (let i = 0; i < display.data.length; i += 4) {
      const difference = Math.abs(original[i] - changed[i]) + Math.abs(original[i + 1] - changed[i + 1])
        + Math.abs(original[i + 2] - changed[i + 2]);
      display.data[i] = display.data[i + 1] = display.data[i + 2] = Math.round(difference * gain);
      display.data[i + 3] = 255;
    }
    context.putImageData(display, 0, 0);
    result.blob = await second.convertToBlob({ type: "image/png" });
  }
  return result;
}

function grayResidual(image) {
  const { data, width, height } = image;
  const len = width * height;
  const gray = new Float32Array(len);
  for (let p = 0, i = 0; p < len; p++, i += 4) gray[p] = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
  const residual = new Float32Array(len);
  const inv9 = 1 / 9;
  for (let y = 1; y < height - 1; y++) {
    const row = y * width;
    for (let x = 1; x < width - 1; x++) {
      const p = row + x;
      const mean = (gray[p - width - 1] + gray[p - width] + gray[p - width + 1] + gray[p - 1] + gray[p] + gray[p + 1] + gray[p + width - 1] + gray[p + width] + gray[p + width + 1]) * inv9;
      residual[p] = gray[p] - mean;
    }
  }
  return residual;
}

function correlation(a, b, width, height, x0 = 0, y0 = 0, x1 = width, y1 = height) {
  let sumA = 0, sumB = 0;
  const count = (x1 - x0) * (y1 - y0);
  for (let y = y0; y < y1; y++) {
    const row = y * width;
    for (let x = x0; x < x1; x++) { const p = row + x; sumA += a[p]; sumB += b[p]; }
  }
  const meanA = sumA / count, meanB = sumB / count;
  let cov = 0, va = 0, vb = 0;
  for (let y = y0; y < y1; y++) {
    const row = y * width;
    for (let x = x0; x < x1; x++) { const p = row + x, da = a[p] - meanA, db = b[p] - meanB; cov += da * db; va += da * da; vb += db * db; }
  }
  return va > 1e-10 && vb > 1e-10
    ? Math.max(-1, Math.min(1, cov / Math.sqrt(va * vb))) : null;
}

async function prnu(file, references = []) {
  if (!references.length) return { metrics: { available: false, reason: "Add one or more reference images to compare high-pass residuals." } };
  const selected = references.slice(0, 6);
  const suspect = await loadPixels(file);
  if (suspect.width < 3 || suspect.height < 3) return unavailable("Reference residuals require a complete 3×3 neighborhood.");
  if (hasTransparency(suspect.data)) {
    return { metrics: { available: false, reason: "Reference residuals require opaque pixels in the target." } };
  }
  const noise = grayResidual(suspect);
  const pattern = new Float32Array(noise.length);
  let usable = 0;
  for (const ref of selected) {
    const image = await loadPixels(ref).catch(() => null);
    if (image?.width !== suspect.width || image.height !== suspect.height || hasTransparency(image.data)) continue;
    const residual = grayResidual(image);
    for (let p = 0; p < pattern.length; p++) pattern[p] += residual[p];
    usable++;
  }
  if (!usable) return { metrics: { available: false, reason: "None of the selected files decoded to opaque images with the target’s dimensions." } };
  for (let p = 0; p < pattern.length; p++) pattern[p] /= usable;
  const global = correlation(noise, pattern, suspect.width, suspect.height, 1, 1, suspect.width - 1, suspect.height - 1);
  const tile = 128;
  const values = [];
  for (let y = 1; y < suspect.height - 1; y += tile) {
    for (let x = 1; x < suspect.width - 1; x += tile) {
      const x1 = Math.min(x + tile, suspect.width - 1);
      const y1 = Math.min(y + tile, suspect.height - 1);
      values.push({ x, y, x1, y1, value: correlation(noise, pattern, suspect.width, suspect.height, x, y, x1, y1) });
    }
  }
  const measured = values.filter(({ value }) => value !== null);
  const sorted = measured.map(({ value }) => value).sort((a, b) => a - b);
  const median = sorted.length ? (sorted[Math.floor((sorted.length - 1) / 2)] + sorted[Math.floor(sorted.length / 2)]) / 2 : null;
  let evidence;
  if (measured.length) {
    const canvas = new OffscreenCanvas(suspect.width, suspect.height);
    const ctx = canvas.getContext("2d");
    ctx.drawImage(suspect.canvas, 0, 0);
    for (const { x, y, x1, y1, value } of measured) {
      const color = value < 0 ? "230, 135, 50" : "65, 165, 255";
      ctx.fillStyle = `rgba(${color}, ${0.65 * Math.abs(value)})`;
      ctx.fillRect(x, y, x1 - x, y1 - y);
    }
    evidence = await canvas.convertToBlob({ type: "image/png" });
  }
  return {
    metrics: {
      global_correlation: global,
      tile_correlation_median: median,
      references_used: usable,
      findings: [
        `Compared ${usable} of ${selected.length} selected reference images using a 3×3 high-pass residual.`,
        global !== null ? `Global residual correlation: ${global.toFixed(4)}.` : "Global correlation is undefined because a residual is constant.",
        median !== null ? `Median correlation: ${median.toFixed(4)} across ${measured.length} measured tiles. Orange indicates negative correlation and blue indicates positive correlation. Opacity represents magnitude from 0 to 1.` : "No measurable tile correlations.",
      ],
      limitations: ["The one-pixel border has no complete 3×3 neighborhood and is excluded. References must already be spatially aligned. The residuals include scene detail and cannot identify the camera or establish manipulation."]
    },
    evidence,
  };
}

function solarPosition(latitude, longitude, date) {
  const jd = date.getTime() / 86400000 + 2440587.5;
  const t = (jd - 2451545) / 36525, rad = Math.PI / 180;
  const meanLong = ((280.46646 + t * (36000.76983 + t * 0.0003032)) % 360 + 360) % 360;
  const meanAnomaly = 357.52911 + t * (35999.05029 - 0.0001537 * t);
  const eccentricity = 0.016708634 - t * (0.000042037 + 0.0000001267 * t);
  const equation = Math.sin(meanAnomaly * rad) * (1.914602 - t * (0.004817 + 0.000014 * t)) + Math.sin(2 * meanAnomaly * rad) * (0.019993 - 0.000101 * t) + Math.sin(3 * meanAnomaly * rad) * 0.000289;
  const longitudeApparent = meanLong + equation - 0.00569 - 0.00478 * Math.sin((125.04 - 1934.136 * t) * rad);
  const obliquity = 23 + (26 + (21.448 - t * (46.815 + t * (0.00059 - t * 0.001813))) / 60) / 60 + 0.00256 * Math.cos((125.04 - 1934.136 * t) * rad);
  const declination = Math.asin(Math.sin(obliquity * rad) * Math.sin(longitudeApparent * rad));
  const y = Math.tan(obliquity * rad / 2) ** 2;
  const eqTime = 4 / rad * (y * Math.sin(2 * meanLong * rad) - 2 * eccentricity * Math.sin(meanAnomaly * rad) + 4 * eccentricity * y * Math.sin(meanAnomaly * rad) * Math.cos(2 * meanLong * rad) - 0.5 * y * y * Math.sin(4 * meanLong * rad) - 1.25 * eccentricity ** 2 * Math.sin(2 * meanAnomaly * rad));
  const solarMinutes = ((date.getUTCHours() * 60 + date.getUTCMinutes() + date.getUTCSeconds() / 60 + eqTime + 4 * longitude) % 1440 + 1440) % 1440;
  const hourAngle = solarMinutes / 4 - 180;
  const lat = latitude * rad, ha = hourAngle * rad;
  const elevation = Math.asin(Math.sin(lat) * Math.sin(declination) + Math.cos(lat) * Math.cos(declination) * Math.cos(ha));
  let azimuth = Math.atan2(Math.sin(ha), Math.cos(ha) * Math.sin(lat) - Math.tan(declination) * Math.cos(lat)) / rad + 180;
  azimuth = (azimuth + 360) % 360;
  return { azimuth: azimuth.toFixed(1), elevation: (elevation / rad).toFixed(1) };
}

async function shadow(file, metadata = {}) {
  const gps = metadata.gps;
  const dateValue = metadata.capture_time_utc;
  const date = dateValue ? new Date(dateValue) : null;
  const findings = [];
  let sun = null;
  if (Number.isFinite(gps?.latitude) && Math.abs(gps.latitude) <= 90 &&
      Number.isFinite(gps?.longitude) && Math.abs(gps.longitude) <= 180 && date && Number.isFinite(date.getTime())) {
    sun = solarPosition(gps.latitude, gps.longitude, date);
    findings.push(`NOAA solar-position estimate from embedded GPS and capture time: azimuth ${sun.azimuth}° from north, elevation ${sun.elevation}°.`);
  } else findings.push("Solar position requires embedded GPS coordinates and a capture timestamp with an explicit UTC offset.");
  const image = await loadPixels(file);
  const { data, width, height } = image;
  if (hasTransparency(data)) {
    findings.push("Candidate shadow vectors require an opaque image.");
    return { metrics: { available: Boolean(sun), reason: findings[1], findings, solar_position: sun } };
  }
  const len = width * height;
  const gray = new Uint8Array(len);
  for (let p = 0, i = 0; p < len; p++, i += 4) gray[p] = Math.round(0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]);
  const radius = 30, localR = 15, stride = width + 1;
  const integral = new Float64Array(stride * (height + 1));
  for (let y = 1; y <= height; y++) {
    let row = 0;
    const gBase = (y - 1) * width;
    const iBase = y * stride;
    const prevBase = iBase - stride;
    for (let x = 1; x <= width; x++) {
      row += gray[gBase + x - 1];
      integral[iBase + x] = integral[prevBase + x] + row;
    }
  }
  const darker = new Int16Array(len);
  const bright = new Uint8Array(len);
  const darkHist = new Uint32Array(512);
  for (let y = 0; y < height; y++) {
    const y0 = y > radius ? y - radius : 0;
    const y1 = y + radius + 1 < height ? y + radius + 1 : height;
    const by0 = y > localR ? y - localR : 0;
    const by1 = y + localR + 1 < height ? y + localR + 1 : height;
    const rowY0 = y0 * stride, rowY1 = y1 * stride;
    const rowBY0 = by0 * stride, rowBY1 = by1 * stride;
    const dy = y1 - y0, dby = by1 - by0;
    const rowP = y * width;
    for (let x = 0; x < width; x++) {
      const x0 = x > radius ? x - radius : 0;
      const x1 = x + radius + 1 < width ? x + radius + 1 : width;
      const sum = integral[rowY1 + x1] - integral[rowY0 + x1] - integral[rowY1 + x0] + integral[rowY0 + x0];
      const mean = sum / ((x1 - x0) * dy);
      const p = rowP + x;
      const gv = gray[p];
      const dv = Math.round(mean - gv);
      darker[p] = dv;
      darkHist[dv + 255]++;
      const bx0 = x > localR ? x - localR : 0;
      const bx1 = x + localR + 1 < width ? x + localR + 1 : width;
      const localSum = integral[rowBY1 + bx1] - integral[rowBY0 + bx1] - integral[rowBY1 + bx0] + integral[rowBY0 + bx0];
      bright[p] = gv > localSum / ((bx1 - bx0) * dby) + 25 ? 1 : 0;
    }
  }
  const targetRank = Math.floor(len * 0.88);
  let acc = 0, darknessThreshold = 0;
  for (let b = 0; b < 512; b++) {
    acc += darkHist[b];
    if (acc > targetRank) { darknessThreshold = b - 255; break; }
  }
  const thresh = darknessThreshold > 0 ? darknessThreshold : 0;
  const mask = new Uint8Array(len);
  for (let p = 0; p < len; p++) if (darker[p] > thresh) mask[p] = 1;
  const seen = new Uint8Array(len);
  const queue = new Uint32Array(len);
  const minArea = Math.max(150, Math.floor(0.0015 * len));
  const components = (source) => {
    seen.fill(0);
    const output = [];
    for (let start = 0; start < len; start++) {
      if (!source[start] || seen[start]) continue;
      let head = 0, tail = 0;
      queue[tail++] = start;
      seen[start] = 1;
      let minX = width, minY = height, maxX = 0, maxY = 0, sumX = 0, sumY = 0, sumVal = 0, area = 0;
      while (head < tail) {
        const p = queue[head++];
        const y = (p / width) | 0;
        const x = p - y * width;
        area++; sumX += x; sumY += y; sumVal += gray[p];
        if (x < minX) minX = x; if (x > maxX) maxX = x;
        if (y < minY) minY = y; if (y > maxY) maxY = y;
        const yStart = y > 0 ? -1 : 0, yEnd = y + 1 < height ? 1 : 0;
        const xStart = x > 0 ? -1 : 0, xEnd = x + 1 < width ? 1 : 0;
        for (let dy = yStart; dy <= yEnd; dy++) {
          const nRow = (y + dy) * width;
          for (let dx = xStart; dx <= xEnd; dx++) {
            const np = nRow + x + dx;
            if (source[np] && !seen[np]) { seen[np] = 1; queue[tail++] = np; }
          }
        }
      }
      if (area >= minArea) output.push({ x: sumX / area, y: sumY / area, area, w: maxX - minX + 1, h: maxY - minY + 1, mean: sumVal / area });
    }
    return output;
  };
  const darkRegions = components(mask), brightRegions = components(bright), diagonal = Math.hypot(width, height), vectors = [];
  const maxDist = diagonal * 0.5, minDist = diagonal * 0.03;
  for (const dark of darkRegions) {
    if (Math.max(dark.w, dark.h) / Math.max(1, Math.min(dark.w, dark.h)) < 1.4) continue;
    let nearest = null, nearestDistance = Infinity;
    for (const lit of brightRegions) {
      if (lit.mean <= dark.mean) continue;
      const dx = lit.x - dark.x, dy = lit.y - dark.y;
      const d = Math.sqrt(dx * dx + dy * dy);
      if (d > 0 && d < nearestDistance && d < maxDist) { nearest = lit; nearestDistance = d; }
    }
    if (!nearest || nearestDistance < minDist) continue;
    const dx = dark.x - nearest.x, dy = dark.y - nearest.y;
    vectors.push({ x1: nearest.x, y1: nearest.y, x2: dark.x, y2: dark.y, angle: (Math.atan2(dx, -dy) * 180 / Math.PI + 360) % 360, length: nearestDistance });
  }
  vectors.sort((a, b) => b.length - a.length);
  const evidence = new OffscreenCanvas(width, height), ctx = evidence.getContext("2d"); ctx.drawImage(image.canvas, 0, 0);
  ctx.lineWidth = Math.max(2, width / 500); ctx.strokeStyle = "rgba(255, 55, 50, .9)"; ctx.fillStyle = "#ffd43b";
  for (const v of vectors.slice(0, 80)) { ctx.beginPath(); ctx.moveTo(v.x1, v.y1); ctx.lineTo(v.x2, v.y2); ctx.stroke(); ctx.beginPath(); ctx.arc(v.x1, v.y1, 4, 0, Math.PI * 2); ctx.fill(); }
  findings.push(`Heuristic image scan found ${vectors.length} candidate shadow vector(s) from ${brightRegions.length} bright and ${darkRegions.length} dark connected regions.`);
  if (vectors.length) findings.push(`Most prominent candidate direction: ${vectors[0].angle.toFixed(1)}° in image coordinates (0° points up, 90° right).`);
  return { metrics: { findings, limitations: ["Shadow segmentation is heuristic and can confuse dark scene regions with cast shadows. Image-space directions cannot be compared with world-space solar azimuth without camera pose."], candidate_vectors: vectors.length, solar_position: sun }, evidence: vectors.length ? await evidence.convertToBlob({ type: "image/png" }) : null };
}

// ---------------------------------------------------------------------------
// 1. True 2D FFT Frequency Spectrum
// ---------------------------------------------------------------------------

const FFT_N = 512;
const FFT_LOG2 = 9;
const FFT_HALF = FFT_N >> 1;
const FFT_BIT_REV = (() => {
  const rev = new Uint16Array(FFT_N);
  for (let i = 0; i < FFT_N; i++) {
    let r = 0;
    for (let j = 0; j < FFT_LOG2; j++) if ((i >> j) & 1) r |= 1 << (FFT_LOG2 - 1 - j);
    rev[i] = r;
  }
  return rev;
})();
const FFT_COS = new Float32Array(FFT_HALF);
const FFT_SIN = new Float32Array(FFT_HALF);
for (let i = 0; i < FFT_HALF; i++) {
  const a = (-2 * Math.PI * i) / FFT_N;
  FFT_COS[i] = Math.cos(a);
  FFT_SIN[i] = Math.sin(a);
}
const FFT_RADIAL_R = (() => {
  const arr = new Int16Array(FFT_N * FFT_N);
  for (let y = 0; y < FFT_N; y++) {
    const dy = y - FFT_HALF;
    const row = y * FFT_N;
    for (let x = 0; x < FFT_N; x++) {
      const dx = x - FFT_HALF;
      arr[row + x] = Math.round(Math.sqrt(dx * dx + dy * dy));
    }
  }
  return arr;
})();
const FFT_COLOR_R = new Uint8Array(256);
const FFT_COLOR_G = new Uint8Array(256);
const FFT_COLOR_B = new Uint8Array(256);
for (let val = 0; val < 256; val++) {
  if (val < 80) {
    FFT_COLOR_R[val] = Math.round(val * 0.2);
    FFT_COLOR_G[val] = Math.round(val * 0.6);
    FFT_COLOR_B[val] = Math.round(val * 1.6);
  } else if (val < 180) {
    const t = (val - 80) / 100;
    FFT_COLOR_R[val] = Math.round(16 + t * 40);
    FFT_COLOR_G[val] = Math.round(48 + t * 180);
    FFT_COLOR_B[val] = Math.round(128 + t * 127);
  } else {
    const t = (val - 180) / 75;
    FFT_COLOR_R[val] = Math.round(56 + t * 199);
    FFT_COLOR_G[val] = Math.round(228 + t * 27);
    FFT_COLOR_B[val] = Math.round(255 - t * 40);
  }
}

function fft1dContiguous(re, im, base) {
  for (let i = 0; i < FFT_N; i++) {
    const j = FFT_BIT_REV[i];
    if (i < j) {
      const a = base + i, b = base + j;
      const tr = re[a]; re[a] = re[b]; re[b] = tr;
      const ti = im[a]; im[a] = im[b]; im[b] = ti;
    }
  }
  for (let i = 0; i < FFT_N; i += 4) {
    const a = base + i, b = a + 1, c = a + 2, d = a + 3;
    const ar = re[a], ai = im[a], br = re[b], bi = im[b];
    const cr = re[c], ci = im[c], dr = re[d], di = im[d];
    const t0r = ar + br, t0i = ai + bi;
    const t1r = ar - br, t1i = ai - bi;
    const t2r = cr + dr, t2i = ci + di;
    const t3r = cr - dr, t3i = ci - di;
    re[a] = t0r + t2r; im[a] = t0i + t2i;
    re[c] = t0r - t2r; im[c] = t0i - t2i;
    re[b] = t1r + t3i; im[b] = t1i - t3r;
    re[d] = t1r - t3i; im[d] = t1i + t3r;
  }
  for (let len = 8; len <= FFT_N; len <<= 1) {
    const half = len >> 1;
    const step = FFT_N / len;
    for (let i = 0; i < FFT_N; i += len) {
      for (let j = 0; j < half; j++) {
        const k = j * step;
        const cos = FFT_COS[k], sin = FFT_SIN[k];
        const u = base + i + j, v = u + half;
        const vr = re[v], vi = im[v];
        const tr = vr * cos - vi * sin;
        const ti = vr * sin + vi * cos;
        const ur = re[u], ui = im[u];
        re[u] = ur + tr; im[u] = ui + ti;
        re[v] = ur - tr; im[v] = ui - ti;
      }
    }
  }
}

function transpose512(arr) {
  const B = 32;
  for (let by = 0; by < FFT_N; by += B) {
    for (let bx = by; bx < FFT_N; bx += B) {
      if (bx === by) {
        for (let y = by; y < by + B; y++) {
          for (let x = y + 1; x < bx + B; x++) {
            const p1 = y * FFT_N + x, p2 = x * FFT_N + y;
            const t = arr[p1]; arr[p1] = arr[p2]; arr[p2] = t;
          }
        }
      } else {
        for (let y = by; y < by + B; y++) {
          for (let x = bx; x < bx + B; x++) {
            const p1 = y * FFT_N + x, p2 = x * FFT_N + y;
            const t = arr[p1]; arr[p1] = arr[p2]; arr[p2] = t;
          }
        }
      }
    }
  }
}

function selectKth(arr, k, left = 0, right = arr.length - 1) {
  while (left < right) {
    const mid = (left + right) >>> 1;
    const pivot = arr[mid];
    let i = left, j = right;
    while (i <= j) {
      while (arr[i] < pivot) i++;
      while (arr[j] > pivot) j--;
      if (i <= j) {
        const t = arr[i]; arr[i] = arr[j]; arr[j] = t;
        i++; j--;
      }
    }
    if (j < k) left = i;
    if (k < i) right = j;
  }
  return arr[k];
}

function fftTile(image, srcX, srcY, cropW, cropH, re, im) {
  const N = FFT_N;
  const { data, width } = image;
  re.fill(0);
  im.fill(0);

  let lumaSum = 0;
  const sampleCount = cropW * cropH;
  for (let y = 0; y < cropH; y++) {
    const rowOff = ((srcY + y) * width + srcX) * 4;
    for (let x = 0; x < cropW; x++) {
      const idx = rowOff + x * 4;
      lumaSum += 0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2];
    }
  }
  const meanLuma = sampleCount ? lumaSum / sampleCount : 128;

  const wxTable = new Float32Array(cropW);
  if (cropW < 3) wxTable.fill(1);
  else {
    const fx = (2 * Math.PI) / (cropW - 1);
    for (let x = 0; x < cropW; x++) wxTable[x] = 0.5 * (1 - Math.cos(fx * x));
  }
  const halfN = FFT_HALF;
  const fy = cropH < 3 ? 0 : (2 * Math.PI) / (cropH - 1);
  let y = 0;
  for (; y + 1 < cropH; y += 2) {
    const wy0 = cropH < 3 ? 1 : 0.5 * (1 - Math.cos(fy * y));
    const wy1 = cropH < 3 ? 1 : 0.5 * (1 - Math.cos(fy * (y + 1)));
    const rowOff0 = ((srcY + y) * width + srcX) * 4;
    const rowOff1 = ((srcY + y + 1) * width + srcX) * 4;
    const r0 = y * N;
    const r1 = (y + 1) * N;
    for (let x = 0; x < cropW; x++) {
      const i0 = rowOff0 + x * 4;
      const i1 = rowOff1 + x * 4;
      const wx = wxTable[x];
      re[r0 + x] = (0.299 * data[i0] + 0.587 * data[i0 + 1] + 0.114 * data[i0 + 2] - meanLuma) * wx * wy0;
      im[r0 + x] = (0.299 * data[i1] + 0.587 * data[i1 + 1] + 0.114 * data[i1 + 2] - meanLuma) * wx * wy1;
    }
    fft1dContiguous(re, im, r0);
    re[r1] = im[r0];
    im[r0] = 0;
    im[r1] = 0;
    re[r1 + halfN] = im[r0 + halfN];
    im[r0 + halfN] = 0;
    im[r1 + halfN] = 0;
    for (let m = 1; m < halfN; m++) {
      const m2 = N - m;
      const ar = re[r0 + m], ai = im[r0 + m];
      const br = re[r0 + m2], bi = im[r0 + m2];
      const xr = 0.5 * (ar + br), xi = 0.5 * (ai - bi);
      const yr = 0.5 * (ai + bi), yi = 0.5 * (br - ar);
      re[r0 + m] = xr; im[r0 + m] = xi;
      re[r0 + m2] = xr; im[r0 + m2] = -xi;
      re[r1 + m] = yr; im[r1 + m] = yi;
      re[r1 + m2] = yr; im[r1 + m2] = -yi;
    }
  }
  if (y < cropH) {
    const wy = cropH < 3 ? 1 : 0.5 * (1 - Math.cos(fy * y));
    const rowOff = ((srcY + y) * width + srcX) * 4;
    const r0 = y * N;
    for (let x = 0; x < cropW; x++) {
      const idx = rowOff + x * 4;
      re[r0 + x] = (0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2] - meanLuma) * wxTable[x] * wy;
    }
    fft1dContiguous(re, im, r0);
  }

  transpose512(re);
  transpose512(im);
  for (let x = 0; x < N; x++) fft1dContiguous(re, im, x * N);
}

async function generate2DFftSpectrum(image) {
  const N = FFT_N;
  const halfN = FFT_HALF;
  const { width, height } = image;
  const cropW = Math.min(width, N);
  const cropH = Math.min(height, N);
  const re = new Float32Array(N * N);
  const im = new Float32Array(N * N);
  const power = new Float64Array(N * N);
  let tiles = 0;
  for (let y = 0; y < height; y += N) {
    for (let x = 0; x < width; x += N) {
      fftTile(image, Math.min(x, width - cropW), Math.min(y, height - cropH), cropW, cropH, re, im);
      for (let i = 0; i < power.length; i++) power[i] += re[i] ** 2 + im[i] ** 2;
      tiles++;
    }
  }
  const total = N * N;
  const shiftedMag = new Float32Array(total);
  const magList = new Float32Array(total);

  for (let x = 0; x < N; x++) {
    const sx = (x + halfN) & (N - 1);
    const xBase = x * N;
    for (let y = 0; y < N; y++) {
      const sy = (y + halfN) & (N - 1);
      const idx = xBase + y;
      const m = Math.log1p(Math.sqrt(power[idx] / tiles));
      shiftedMag[sy * N + sx] = m;
      magList[idx] = m;
    }
  }

  const lowIdx = Math.floor(total * 0.01);
  const highIdx = Math.floor(total * 0.999);
  const pLow = selectKth(magList, lowIdx, 0, total - 1);
  const pHigh = selectKth(magList, highIdx, lowIdx + 1, total - 1) || magList[total - 1];
  const denom = pHigh > pLow ? pHigh - pLow : 1;

  const maxR = halfN;
  const radialSum = new Float64Array(maxR);
  const radialCount = new Uint32Array(maxR);
  for (let i = 0; i < total; i++) {
    const r = FFT_RADIAL_R[i];
    if (r < maxR) {
      radialSum[r] += shiftedMag[i];
      radialCount[r]++;
    }
  }
  const radialMean = new Float32Array(maxR);
  for (let r = 0; r < maxR; r++) {
    radialMean[r] = radialCount[r] ? radialSum[r] / radialCount[r] : 0;
  }

  let spikeCount = 0;
  const minSpikeR = Math.floor(N / 6);
  const maxSpikeR = halfN - 5;
  for (let y = halfN; y < N; y++) {
    const row = y * N;
    const xStart = y === halfN ? halfN + 1 : 0;
    for (let x = xStart; x < N; x++) {
      const position = row + x;
      const r = FFT_RADIAL_R[position];
      if (r >= minSpikeR && r < maxSpikeR) {
        const magnitude = shiftedMag[position];
        if (magnitude > radialMean[r] * 1.55 + 1.2 &&
            magnitude > shiftedMag[position - 1] &&
            magnitude > shiftedMag[position + 1] &&
            magnitude > shiftedMag[position - N] &&
            magnitude > shiftedMag[position + N]) {
          spikeCount++;
        }
      }
    }
  }

  const outCanvas = new OffscreenCanvas(N, N);
  const ctx = outCanvas.getContext("2d");
  const imgData = ctx.createImageData(N, N);
  const px = imgData.data;
  const scale = 255 / denom;

  for (let i = 0, p = 0; i < total; i++, p += 4) {
    let val = Math.round((shiftedMag[i] - pLow) * scale);
    if (val < 0) val = 0;
    else if (val > 255) val = 255;
    px[p] = FFT_COLOR_R[val];
    px[p + 1] = FFT_COLOR_G[val];
    px[p + 2] = FFT_COLOR_B[val];
    px[p + 3] = 255;
  }
  ctx.putImageData(imgData, 0, 0);

  ctx.strokeStyle = "rgba(255, 255, 255, 0.15)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(halfN, 0); ctx.lineTo(halfN, N);
  ctx.moveTo(0, halfN); ctx.lineTo(N, halfN);
  for (const radius of [N / 4, N / 2 - 2]) {
    ctx.moveTo(halfN + radius, halfN);
    ctx.arc(halfN, halfN, radius, 0, Math.PI * 2);
  }
  ctx.stroke();

  return outCanvas.convertToBlob({ type: "image/png" }).then(blob => ({
    blob,
    metrics: {
      fft_size: `${N}×${N}`,
      sample_width: cropW,
      sample_height: cropH,
      tiles_analyzed: tiles,
      spike_count: spikeCount,
      display_range_db: pLow > 0 && pHigh > pLow ? +(20 * Math.log10(Math.expm1(pHigh) / Math.expm1(pLow))).toFixed(1) : null,
    }
  }));
}

// ---------------------------------------------------------------------------
// 2. PCA Color-Space Eigensolver
// ---------------------------------------------------------------------------

function jacobi3(A) {
  const a = A.map(r => r.slice()), v = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  for (let sweep = 0; sweep < 50; sweep++) {
    const off = a[0][1] * a[0][1] + a[0][2] * a[0][2] + a[1][2] * a[1][2];
    if (off < 1e-18) break;
    for (const [pI, qI] of [[0, 1], [0, 2], [1, 2]]) {
      if (Math.abs(a[pI][qI]) < 1e-30) continue;
      const theta = (a[qI][qI] - a[pI][pI]) / (2 * a[pI][qI]);
      const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
      const c = 1 / Math.sqrt(t * t + 1), s = t * c;
      for (let k = 0; k < 3; k++) { const akp = a[k][pI], akq = a[k][qI]; a[k][pI] = c * akp - s * akq; a[k][qI] = s * akp + c * akq; }
      for (let k = 0; k < 3; k++) { const apk = a[pI][k], aqk = a[qI][k]; a[pI][k] = c * apk - s * aqk; a[qI][k] = s * apk + c * aqk; }
      for (let k = 0; k < 3; k++) { const vkp = v[k][pI], vkq = v[k][qI]; v[k][pI] = c * vkp - s * vkq; v[k][qI] = s * vkp + c * vkq; }
    }
  }
  const out = [0, 1, 2].map(i => ({ value: a[i][i], vector: [v[0][i], v[1][i], v[2][i]] })).sort((x, y) => y.value - x.value);
  for (const e of out) {
    let big = 0;
    for (let k = 1; k < 3; k++) if (Math.abs(e.vector[k]) > Math.abs(e.vector[big])) big = k;
    if (e.vector[big] < 0) e.vector = e.vector.map(z => -z);
  }
  return out;
}

function linearizePixels(src) {
  const out = new Float32Array(src.length);
  for (let i = 0; i < src.length; i += 4) {
    out[i] = SRGB_TO_LINEAR[src[i]];
    out[i + 1] = SRGB_TO_LINEAR[src[i + 1]];
    out[i + 2] = SRGB_TO_LINEAR[src[i + 2]];
    out[i + 3] = src[i + 3];
  }
  return out;
}

function solvePcaStats(data, n) {
  let sr = 0, sg = 0, sb = 0;
  for (let o = 0; o < data.length; o += 4) {
    sr += data[o];
    sg += data[o + 1];
    sb += data[o + 2];
  }
  const mr = sr / n, mg = sg / n, mb = sb / n;
  let rr = 0, rg = 0, rb = 0, gg = 0, gb = 0, bb = 0;
  for (let o = 0; o < data.length; o += 4) {
    const r = data[o] - mr, g = data[o + 1] - mg, b = data[o + 2] - mb;
    rr += r * r; rg += r * g; rb += r * b;
    gg += g * g; gb += g * b; bb += b * b;
  }
  const denom = Math.max(1, n - 1);
  const cov = [
    [rr / denom, rg / denom, rb / denom],
    [rg / denom, gg / denom, gb / denom],
    [rb / denom, gb / denom, bb / denom]
  ];
  const eig = jacobi3(cov);
  const tot = eig.reduce((s, e) => s + Math.max(0, e.value), 0) || 1;
  const varPct = eig.map(e => +(100 * Math.max(0, e.value) / tot).toFixed(2));
  return { eig, mr, mg, mb, varPct };
}

function generatePcaNoise(image, options = {}, cachedStats = null) {
  const { width, height } = image;
  const n = width * height;
  const data = options.linearize ? (cachedStats?.linearData || linearizePixels(image.data)) : image.data;
  const stats = cachedStats?.stats || solvePcaStats(data, n);
  const { eig, mr, mg, mb } = stats;

  const [vr, vg, vb] = eig[Math.max(0, Math.min(2, (options.component || 3) - 1))].vector;
  const pc3Vals = new Float32Array(n);
  const R = 255 * Math.sqrt(3);
  const NB = 4096;
  const BW = (2 * R) / NB;
  const invBW = 1 / BW;
  const hst = new Uint32Array(NB);
  const isDistance = options.mode === "distance";
  const len = data.length;

  for (let o = 0, p = 0; o < len; o += 4, p++) {
    const r = data[o] - mr, g = data[o + 1] - mg, b = data[o + 2] - mb;
    const pv = r * vr + g * vg + b * vb;
    let val = pv;
    if (isDistance) {
      const dr = r - pv * vr, dg = g - pv * vg, db = b - pv * vb;
      val = Math.sqrt(dr * dr + dg * dg + db * db);
    }
    pc3Vals[p] = val;
    const bin = ((val + R) * invBW) | 0;
    hst[bin < 0 ? 0 : bin < NB ? bin : NB - 1]++;
  }

  let accLo = 0, lo = -R;
  const targetLo = 0.005 * n;
  for (let b = 0; b < NB; b++) {
    accLo += hst[b];
    if (accLo >= targetLo) { lo = -R + (b + 0.5) * BW; break; }
  }
  let accHi = 0, hi = R;
  const targetHi = 0.995 * n;
  for (let b = 0; b < NB; b++) {
    accHi += hst[b];
    if (accHi >= targetHi) { hi = -R + (b + 0.5) * BW; break; }
  }
  const sc = hi > lo ? 255 / (hi - lo) : 0;

  const outCanvas = new OffscreenCanvas(width, height);
  const ctx = outCanvas.getContext("2d");
  const imgData = ctx.createImageData(width, height);
  const px = imgData.data;
  const srcAlpha = image.data;
  const noEnh = options.enhancement === "none";
  const equalize = options.enhancement === "equalize";
  const invert = Boolean(options.invert);
  const modeCode = options.mode === "component" ? 1 : options.mode === "difference" ? 2 : 0;
  const noEnhOffset = isDistance ? 0 : 128;

  for (let p = 0, o = 0; p < n; p++, o += 4) {
    const projection = pc3Vals[p];
    let c0, c1, c2;
    if (modeCode === 0) {
      let v;
      if (noEnh) {
        v = projection + noEnhOffset;
        if (v < 0) v = 0;
        else if (v > 255) v = 255;
      } else if (sc) {
        v = Math.round((projection - lo) * sc);
        if (v < 0) v = 0;
        else if (v > 255) v = 255;
      } else {
        v = 128;
      }
      c0 = c1 = c2 = v;
    } else if (modeCode === 1) {
      c0 = mr + projection * vr;
      c1 = mg + projection * vg;
      c2 = mb + projection * vb;
    } else {
      c0 = Math.abs(data[o] - (mr + projection * vr));
      c1 = Math.abs(data[o + 1] - (mg + projection * vg));
      c2 = Math.abs(data[o + 2] - (mb + projection * vb));
    }
    px[o] = c0;
    px[o + 1] = c1;
    px[o + 2] = c2;
    px[o + 3] = srcAlpha[o + 3];
  }
  let engine;
  if (equalize || invert) engine = new ForensicCanvasEngine();
  if (equalize) engine.equalizeRGB(imgData);
  if (invert) engine.invertColors(imgData);
  if (options.opacity < 100) {
    blendPixels(imgData, { data: options.originalData ?? image.data }, options.opacity / 100);
  }
  ctx.putImageData(imgData, 0, 0);

  return outCanvas.convertToBlob({ type: "image/png" }).then(blob => ({
    blob,
    metrics: pcaMetrics(stats),
  }));
}

function pcaMetrics({ eig, varPct, mr, mg, mb }) {
  return {
    eigenvalues: eig.map(e => +Math.max(0, e.value).toFixed(2)),
    variance_pct: varPct,
    eigenvectors: eig.map(e => e.vector.map(v => +v.toFixed(4))),
    mean_rgb: [mr, mg, mb].map(v => +v.toFixed(1)),
  };
}

// ---------------------------------------------------------------------------
// 3. JPEG 8x8 Block Artifact Grid (BAG)
// ---------------------------------------------------------------------------

const bagSumsX = new Float64Array(8);
const bagCountsX = new Uint32Array(8);
const bagSumsY = new Float64Array(8);
const bagCountsY = new Uint32Array(8);

function strongestPhase(sums, counts, threshold) {
  let total = 0, peak = -1, phase = 0;
  const means = [0, 0, 0, 0, 0, 0, 0, 0];
  for (let i = 0; i < 8; i++) {
    const c = counts[i];
    if (!c) return { phase: null, strength: 0 };
    const m = sums[i] / c;
    means[i] = m;
    total += m;
    if (m > peak) { peak = m; phase = i; }
  }
  const baseline = (total - peak) / 7;
  const strength = peak / (baseline > 0.5 ? baseline : 0.5);
  return { phase: strength >= threshold ? phase : null, strength };
}

function blockGridPhases(gray, width, x0, y0, x1, y1, threshold) {
  bagSumsX.fill(0); bagCountsX.fill(0);
  bagSumsY.fill(0); bagCountsY.fill(0);
  for (let y = y0; y < y1; y++) {
    const row = y * width;
    const py = y & 7;
    const hasY = y > y0;
    for (let x = x0; x < x1; x++) {
      const index = row + x;
      const g = gray[index];
      if (x > x0) {
        const px = x & 7;
        bagSumsX[px] += Math.abs(g - gray[index - 1]);
        bagCountsX[px]++;
      }
      if (hasY) {
        bagSumsY[py] += Math.abs(g - gray[index - width]);
        bagCountsY[py]++;
      }
    }
  }
  return [strongestPhase(bagSumsX, bagCountsX, threshold), strongestPhase(bagSumsY, bagCountsY, threshold)];
}

async function generateBlockArtifactGrid(image) {
  const { data, width, height } = image;
  if (width < 32 || height < 32) {
    return unavailable("An 8×8 grid comparison requires at least 32 × 32 pixels.");
  }
  const len = width * height;
  const gray = new Float32Array(len);
  for (let i = 0, p = 0; p < len; i += 4, p++) {
    gray[p] = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
  }
  const phases = blockGridPhases(gray, width, 0, 0, width, height, 1.25);
  const offsetX = phases[0].phase;
  const offsetY = phases[1].phase;
  const detected = offsetX !== null || offsetY !== null;
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext("2d");
  ctx.drawImage(image.canvas, 0, 0);
  let measured = 0, mismatched = 0;
  const size = 32;

  if (detected) {
    const matchRects = [];
    const mismatchRects = [];
    for (let y = 0; y < height - 15; y += size) {
      const stepY = Math.min(size, height - y);
      for (let x = 0; x < width - 15; x += size) {
        const stepX = Math.min(size, width - x);
        const [lx, ly] = blockGridPhases(gray, width, x, y, x + stepX, y + stepY, 1.55);
        const mx = lx.phase !== null && offsetX !== null;
        const my = ly.phase !== null && offsetY !== null;
        if (!mx && !my) continue;
        const differs = (mx && lx.phase !== offsetX) || (my && ly.phase !== offsetY);
        measured++;
        if (differs) {
          mismatched++;
          mismatchRects.push(x, y, stepX, stepY);
        } else {
          matchRects.push(x, y, stepX, stepY);
        }
      }
    }
    if (matchRects.length) {
      ctx.fillStyle = "rgba(16, 185, 129, 0.16)";
      for (let i = 0; i < matchRects.length; i += 4) ctx.fillRect(matchRects[i], matchRects[i + 1], matchRects[i + 2], matchRects[i + 3]);
    }
    if (mismatchRects.length) {
      ctx.fillStyle = "rgba(244, 63, 94, 0.40)";
      for (let i = 0; i < mismatchRects.length; i += 4) ctx.fillRect(mismatchRects[i], mismatchRects[i + 1], mismatchRects[i + 2], mismatchRects[i + 3]);
    }
    ctx.strokeStyle = "rgba(255, 255, 255, 0.22)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    if (offsetX !== null) for (let x = offsetX || 8; x < width; x += 8) {
      ctx.moveTo(x, 0); ctx.lineTo(x, height);
    }
    if (offsetY !== null) for (let y = offsetY || 8; y < height; y += 8) {
      ctx.moveTo(0, y); ctx.lineTo(width, y);
    }
    ctx.stroke();
  }

  return {
    blob: detected ? await canvas.convertToBlob({ type: "image/png" }) : null,
    metrics: {
      available: true,
      grid_detected: detected,
      offset_x: offsetX,
      offset_y: offsetY,
      strength: +Math.max(phases[0].strength, phases[1].strength).toFixed(3),
      mismatched_blocks_pct: measured ? 100 * mismatched / measured : null,
      measured_blocks: measured,
    },
  };
}

// ---------------------------------------------------------------------------
// 4. JPEG Ghost Sweep & Discrepancy Detection
// ---------------------------------------------------------------------------

async function generateJpegGhost(image, sourceQuality, onProgress = () => {}) {
  const { canvas, width, height, data } = image;
  if (width < 32 || height < 32) {
    return unavailable("JPEG quality sweeps require at least 32 × 32 pixels.");
  }
  if (!Number.isFinite(sourceQuality)) {
    return unavailable("The JPEG quantization tables do not provide a comparable save-quality estimate.");
  }
  if (sourceQuality < 25) {
    return unavailable("The estimated save quality is below the supported lower-quality sweep range.");
  }
  const levels = [10, 15, 20, 25, 30, 35, 40, 45, 50, 55, 60, 65, 70, 75, 80, 85, 90, 95, 100]
    .filter((quality) => quality < sourceQuality);
  levels.push(sourceQuality);
  const size = 16;
  const testedOffsets = Array.from({ length: 64 }, (_, i) => [i % 8, Math.floor(i / 8)]);
  const measuredBlocks = testedOffsets.reduce((sum, [x, y]) =>
    sum + Math.floor((width - x) / size) * Math.floor((height - y) / size), 0);
  const params = { data, width, height, levels, sourceQuality, size };
  const count = ghostLaneCount(width * height, globalThis.navigator);
  const largest = await runGhostScan(canvas, params, count, onProgress);

  const suggested = (largest?.region.length || 0) >= 8;
  let blob = null;
  if (suggested) {
    const output = new OffscreenCanvas(width, height);
    const ctx = output.getContext("2d");
    ctx.drawImage(canvas, 0, 0);
    ctx.fillStyle = "rgba(250, 155, 44, 0.6)";
    const { x, y, columns, region } = largest;
    for (const index of region) ctx.fillRect(x + (index % columns) * size, y + Math.floor(index / columns) * size, size, size);
    blob = await output.convertToBlob({ type: "image/png" });
  }
  return {
    blob,
    metrics: {
      available: true,
      dominant_quality: sourceQuality,
      browser_quality_levels: levels,
      tested_grid_offsets: testedOffsets,
      candidate_grid_offset: largest ? [largest.x, largest.y] : null,
      measured_blocks: measuredBlocks,
      foreign_quality: largest?.quality ?? null,
      largest_cluster: largest?.region.length ?? 0,
      foreign_cluster_detected: suggested,
    },
  };
}

async function runGhostScan(canvas, params, count, onProgress) {
  const total = 64 * (params.levels?.length ?? 0);
  let done = 0;
  const tick = () => onProgress(++done, total);
  if (count > 1 && typeof Worker === "function") {
    const workers = [];
    try {
      const lanes = Array.from({ length: count }, (_, lane) => new Promise((resolve, reject) => {
        const worker = new GhostWorker();
        workers.push(worker);
        worker.onerror = (event) => {
          event.preventDefault();
          reject(event);
        };
        worker.onmessageerror = reject;
        worker.onmessage = ({ data }) => {
          if (data.progress) tick();
          else if (data.error) reject(new Error(data.error));
          else resolve(data.largest);
        };
        worker.postMessage({ ...params, lane, count });
      }));
      return (await Promise.all(lanes)).reduce(strongestGhost, null);
    } catch {
      // Nested workers can be blocked by browser policy. Discard partial
      // candidates and retry the complete scan on the analysis worker.
    } finally {
      for (const worker of workers) worker.terminate();
    }
  }
  done = 0;
  return scanGhostLane({ ...params, canvas, lane: 0, count: 1 }, tick);
}

// ---------------------------------------------------------------------------
// 5. LSB Bit-Plane Extraction & Chi-Square (χ²/dof) Stego Analysis
// ---------------------------------------------------------------------------

function generateLsbStego(image) {
  const { data, width, height } = image;
  if (hasTransparency(data)) {
    return unavailable("Decoded pixels with transparency can change during canvas processing, so their original RGB bit planes are unavailable.");
  }
  const n = width * height;
  const hist = new Uint32Array(256);
  let blueOnes = 0;

  for (let i = 0, o = 0; i < n; i++, o += 4) {
    const bVal = data[o + 2];
    hist[bVal]++;
    blueOnes += bVal & 1;
  }

  // Conditional Pearson statistic for equal counts within adjacent blue values.
  let chi = 0, dof = 0;
  for (let k = 0; k < 128; k++) {
    const a = hist[2 * k];
    const b = hist[2 * k + 1];
    if (a + b >= 10) {
      chi += (a - b) ** 2 / (a + b);
      dof++;
    }
  }

  const chiPerDof = dof ? chi / dof : null;
  const lsbOneRatio = blueOnes / n;
  const lsbBias = Math.abs(lsbOneRatio - 0.5);

  return {
    metrics: {
      available: true,
      chi_per_dof: chiPerDof === null ? null : +chiPerDof.toFixed(3),
      dof,
      lsb_one_ratio: +lsbOneRatio.toFixed(4),
      lsb_bias: +lsbBias.toFixed(4),
    },
  };
}

// ---------------------------------------------------------------------------
// 6. Pure-JS Spatial Block-Matching Copy-Move Engine
// ---------------------------------------------------------------------------

function rollingBlockHashes(grayInt, width, height, size) {
  const hashes = new Uint32Array(width * height);
  const rowBase = 257, columnBase = 263;
  let rowPower = 1, columnPower = 1;
  for (let i = 0; i < size; i++) {
    rowPower = Math.imul(rowPower, rowBase);
    columnPower = Math.imul(columnPower, columnBase);
  }
  for (let y = 0; y < height; y++) {
    let hash = 0;
    const start = y * width;
    for (let x = 0; x < width; x++) {
      hash = Math.imul(hash, rowBase) + grayInt[start + x];
      if (x >= size) hash -= Math.imul(grayInt[start + x - size], rowPower);
      hashes[start + x] = hash;
    }
  }
  const colStride = size * width;
  for (let x = size - 1; x < width; x++) {
    let hash = 0;
    for (let y = height - 1; y >= 0; y--) {
      const index = y * width + x;
      hash = Math.imul(hash, columnBase) + hashes[index];
      if (y + size < height) hash -= Math.imul(hashes[index + colStride], columnPower);
      hashes[index - size + 1] = hash;
    }
  }
  return hashes;
}

function largestConnectedMatches(matches, width, height, step, radius = step * 2) {
  const pending = new Map(matches);
  let largest = [];
  for (const [position, pair] of pending) {
    pending.delete(position);
    const region = [pair];
    for (let index = 0; index < region.length; index++) {
      const { x, y } = region[index].source;
      for (let dy = -radius; dy <= radius; dy += step) {
        const ny = y + dy;
        if (ny < 0 || ny >= height) continue;
        const nRow = ny * width;
        for (let dx = -radius; dx <= radius; dx += step) {
          const nx = x + dx;
          if (nx < 0 || nx >= width) continue;
          const next = nRow + nx;
          const neighbor = pending.get(next);
          if (!neighbor) continue;
          region.push(neighbor);
          pending.delete(next);
        }
      }
    }
    if (region.length > largest.length) largest = region;
  }
  return largest;
}

async function generateSpatialCopyMove(image, options) {
  const settings = cloneSettings(options);
  const { data, width, height, sourceWidth, sourceHeight } = image;
  const n = width * height;
  const showQuantized = options?.showQuantized === true;
  const gray = showQuantized ? null : new Float32Array(n);
  const grayInt = showQuantized ? null : new Uint8Array(n);
  const stride = width + 1;
  const sumInt = new Float64Array(stride * (height + 1));
  const sqInt = new Float64Array(stride * (height + 1));

  for (let y = 0; y < height; y++) {
    let rowSum = 0, rowSq = 0;
    const gBase = y * width;
    const dBase = gBase * 4;
    const iBase = (y + 1) * stride;
    const prevBase = y * stride;
    for (let x = 0; x < width; x++) {
      const di = dBase + x * 4;
      const g = 0.299 * data[di] + 0.587 * data[di + 1] + 0.114 * data[di + 2];
      if (!showQuantized) {
        gray[gBase + x] = g;
        grayInt[gBase + x] = Math.round(g);
      }
      rowSum += g;
      rowSq += g * g;
      sumInt[iBase + x + 1] = sumInt[prevBase + x + 1] + rowSum;
      sqInt[iBase + x + 1] = sqInt[prevBase + x + 1] + rowSq;
    }
  }

  const size = 2 ** settings.blockExponent;
  const grid = Math.min(size, 4);
  const cellSize = size / grid;
  const step = Math.max(4, cellSize);
  const blockArea = size * size;
  const quantizedCanvas = showQuantized ? new OffscreenCanvas(width, height) : null;
  const quantizedContext = quantizedCanvas?.getContext("2d");
  const quantized = quantizedContext?.createImageData(width, height);
  if (quantized) {
    for (let i = 3; i < quantized.data.length; i += 4) quantized.data[i] = 255;
  }
  const cols = Math.floor((width - size) / step) + 1;
  const rows = Math.floor((height - size) / step) + 1;
  const maxFeat = !showQuantized && width >= size && height >= size ? cols * rows : 0;
  const featX = new Uint32Array(maxFeat);
  const featY = new Uint32Array(maxFeat);
  let featCount = 0;
  const coefficients = showQuantized ? new Float64Array(size > 2 ? 16 : 4) : null;
  const invBlock = 1 / blockArea;
  const minDetail = settings.detail;

  const scanStep = showQuantized ? size : step;
  for (let y = 0; y + size <= height; y += scanStep) {
    const r0 = y * stride;
    const r16 = (y + size) * stride;
    for (let x = 0; x + size <= width; x += scanStep) {
      const x16 = x + size;
      const blockSum = sumInt[r16 + x16] - sumInt[r0 + x16] - sumInt[r16 + x] + sumInt[r0 + x];
      const blockSq = sqInt[r16 + x16] - sqInt[r0 + x16] - sqInt[r16 + x] + sqInt[r0 + x];
      const mean = blockSum * invBlock;
      const variance = blockSq * invBlock - mean * mean;
      if (variance < minDetail) continue;

      if (quantized) {
        if (!paintQuantizedCloneBlock(quantized.data, width, sumInt, x, y, size, coefficients, settings.difference)) continue;
      } else {
        featX[featCount] = x;
        featY[featCount] = y;
      }
      featCount++;
    }
  }

  const metrics = {
    analyzed_width: width,
    analyzed_height: height,
    resampled: width !== sourceWidth || height !== sourceHeight,
    clone_settings: settings,
    candidate_blocks: featCount,
  };
  if (quantized) {
    quantizedContext.putImageData(quantized, 0, 0);
    return { blob: await quantizedCanvas.convertToBlob({ type: "image/png" }), metrics: { ...metrics, quantized_preview: true } };
  }

  const groups = new Map();
  const approximateGroups = new Map();
  const maxExactDist = 0.5 * blockArea;
  const maxApproxDist = settings.difference * blockArea;

  function recordMatch(x1, y1, x2, y2, exact) {
    const dx = x2 - x1, dy = y2 - y1;
    const overlaps = Math.abs(dx) < size && Math.abs(dy) < size;
    if (dx * dx + dy * dy < 8 || (exact && overlaps)) return;
    const reverse = dx < 0 || (dx === 0 && dy < 0);
    const sx = reverse ? x2 : x1, sy = reverse ? y2 : y1;
    const tx = reverse ? x1 : x2, ty = reverse ? y1 : y2;
    const ndx = reverse ? -dx : dx, ndy = reverse ? -dy : dy;
    const bucketX = exact ? ndx : Math.round(ndx / 2);
    const bucketY = exact ? ndy : Math.round(ndy / 2);
    const key = (bucketX * (2 * height - 1) + bucketY + height - 1) * 2 + Number(overlaps);
    const index = sy * width + sx;
    const matchesByShift = exact ? groups : approximateGroups;
    let group = matchesByShift.get(key);
    if (group?.matches.has(index)) return;

    const sBase = sy * width + sx;
    const tBase = ty * width + tx;
    let bias = 0;
    if (!exact) {
      for (let y = 0; y < size; y++) {
        const rowOff = y * width;
        const sr = sBase + rowOff, tr = tBase + rowOff;
        for (let x = 0; x < size; x++) bias += gray[sr + x] - gray[tr + x];
      }
      bias *= invBlock;
    }

    let distance = 0;
    const limit = exact ? maxExactDist : maxApproxDist;
    for (let y = 0; y < size; y++) {
      const rowOff = y * width;
      const sr = sBase + rowOff, tr = tBase + rowOff;
      for (let x = 0; x < size; x++) {
        distance += Math.abs(gray[sr + x] - gray[tr + x] - bias);
      }
      if (distance > limit) return;
    }

    if (!group) {
      group = { dx: ndx, dy: ndy, overlaps, matches: new Map() };
      matchesByShift.set(key, group);
    }
    group.matches.set(index, { source: { x: sx, y: sy }, target: { x: tx, y: ty }, error: distance * invBlock });
  }

  if (featCount) {
    const hashSize = Math.min(size, 8);
    const hashes = rollingBlockHashes(grayInt, width, height, hashSize);

    let cap = 1024;
    while (cap < featCount * 4) cap <<= 1;
    const htMask = cap - 1;
    const htHash = new Uint32Array(cap);
    const htHead = new Int32Array(cap).fill(-1);
    const htCount = new Uint8Array(cap);
    const featNext = new Int32Array(featCount).fill(-1);

    for (let f = 0; f < featCount; f++) {
      const h = hashes[featY[f] * width + featX[f]];
      let slot = (h ^ (h >>> 16)) & htMask;
      while (htCount[slot] && htHash[slot] !== h) slot = (slot + 1) & htMask;
      if (!htCount[slot]) {
        htHash[slot] = h;
        htCount[slot] = 1;
        htHead[slot] = f;
      } else if (htCount[slot] <= 12) {
        htCount[slot]++;
        featNext[f] = htHead[slot];
        htHead[slot] = f;
      }
    }

    for (let y = 0; y + size <= height; y++) {
      const row = y * width;
      for (let x = 0; x + size <= width; x++) {
        const h = hashes[row + x];
        let slot = (h ^ (h >>> 16)) & htMask;
        let c = htCount[slot];
        if (!c) continue;
        while (c && htHash[slot] !== h) {
          slot = (slot + 1) & htMask;
          c = htCount[slot];
        }
        if (!c || c > 12) continue;
        for (let f = htHead[slot]; f >= 0; f = featNext[f]) {
          recordMatch(featX[f], featY[f], x, y, true);
        }
      }
    }
  }

  const approximateBlocks = findApproximateClonePairs({
    sums: sumInt, squares: sqInt, width, height, size, detail: settings.detail, difference: settings.difference,
  }, (a, b) => recordMatch(a % width, Math.floor(a / width), b % width, Math.floor(b / width), false));

  const clusters = [];
  function collect(source, exact) {
    for (const group of source.values()) {
      if (group.matches.size < settings.cluster) continue;
      const pairs = largestConnectedMatches(group.matches, width, height, exact ? step : 1, exact ? step * 2 : 4);
      if (pairs.length < settings.cluster) continue;
      const error = pairs.reduce((total, pair) => total + pair.error, 0) / pairs.length;
      const coherence = pairs.length / group.matches.size;
      const bounds = [width, height, 0, 0];
      for (const { source } of pairs) {
        bounds[0] = Math.min(bounds[0], source.x);
        bounds[1] = Math.min(bounds[1], source.y);
        bounds[2] = Math.max(bounds[2], source.x + size);
        bounds[3] = Math.max(bounds[3], source.y + size);
      }
      clusters.push({ dx: group.dx, dy: group.dy, overlaps: group.overlaps, pairs, coherence, error, exact, bounds });
    }
  }
  collect(groups, true);
  collect(approximateGroups, false);
  clusters.sort((a, b) => Number(b.exact) - Number(a.exact)
    || (b.pairs.length / (1 + b.error)) - (a.pairs.length / (1 + a.error)));
  const limit = options?.showMore ? 24 : 8;
  const shown = [];
  function showDistinct(overlaps, capacity) {
    for (const cluster of clusters) {
      if (shown.length >= capacity) break;
      if (cluster.overlaps !== overlaps) continue;
      const [x0, y0, x1, y1] = cluster.bounds;
      const area = (x1 - x0) * (y1 - y0);
      const duplicate = shown.some(other => {
        if (Math.abs(other.dx - cluster.dx) > 2 || Math.abs(other.dy - cluster.dy) > 2) return false;
        const [left, top, right, bottom] = other.bounds;
        const shared = Math.max(0, Math.min(x1, right) - Math.max(x0, left))
          * Math.max(0, Math.min(y1, bottom) - Math.max(y0, top));
        return shared >= 0.75 * Math.min(area, (right - left) * (bottom - top));
      });
      if (!duplicate) shown.push(cluster);
    }
  }
  // Reserve space for local repetition while giving separated regions the strongest colors.
  showDistinct(false, clusters.some(cluster => cluster.overlaps) ? Math.floor(limit * 0.75) : limit);
  showDistinct(true, limit);
  showDistinct(false, limit);
  let blob = null;
  if (shown.length) {
    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext("2d");
    context.drawImage(image.canvas, 0, 0);
    const colors = ["#f43f5e", "#0ea5e9", "#eab308", "#10b981", "#a855f7", "#f97316", "#67e8f9", "#f472b6"];
    let mask = new OffscreenCanvas(width, height);
    let maskContext = mask.getContext("2d");
    for (const [i, cluster] of shown.entries()) {
      if (i > 0) {
        if (maskContext.clearRect) {
          maskContext.clearRect(0, 0, width, height);
        } else {
          mask = new OffscreenCanvas(width, height);
          maskContext = mask.getContext("2d");
        }
      }
      maskContext.fillStyle = cluster.overlaps ? "#a1a1aa" : colors[i % colors.length];
      context.globalAlpha = cluster.overlaps ? 0.32 : 0.48;
      for (const { source, target } of cluster.pairs) {
        maskContext.fillRect(source.x, source.y, size, size);
        maskContext.fillRect(target.x, target.y, size, size);
      }
      context.drawImage(mask, 0, 0);
    }
    if (options?.showLines !== false) {
      context.globalAlpha = 0.85;
      context.lineWidth = 1.25;
      const halfBlock = size * 0.5;
      for (const [i, cluster] of shown.entries()) {
        if (cluster.overlaps) continue;
        context.strokeStyle = colors[i % colors.length];
        context.fillStyle = colors[i % colors.length];
        const pairs = cluster.pairs;
        const strideStep = Math.max(1, Math.ceil(pairs.length / (options?.showMore ? 12 : 24)));
        context.beginPath();
        for (let p = 0; p < pairs.length; p += strideStep) {
          const { source, target } = pairs[p];
          const sx = source.x + halfBlock, sy = source.y + halfBlock;
          const tx = target.x + halfBlock, ty = target.y + halfBlock;
          context.moveTo(sx, sy);
          context.lineTo(tx, ty);
          context.fillRect(sx - 2, sy - 2, 4, 4);
          context.fillRect(tx - 2, ty - 2, 4, 4);
        }
        context.stroke();
      }
    }
    context.globalAlpha = 1;
    blob = await canvas.convertToBlob({ type: "image/png" });
  }

  return {
    blob,
    metrics: {
      ...metrics,
      approximate_blocks: approximateBlocks,
      matched_pairs: shown.reduce((total, cluster) => total + cluster.pairs.length, 0),
      clusters_count: shown.length,
      qualifying_clusters: clusters.length,
      overlapping_clusters: shown.filter(cluster => cluster.overlaps).length,
      clusters: shown.map((cluster) => ({
        displacement_px: [cluster.dx, cluster.dy],
        candidate_matches: cluster.pairs.length,
        spatial_coherence: +cluster.coherence.toFixed(2),
        mean_luma_difference: +cluster.error.toFixed(2),
        match_type: cluster.overlaps ? "overlapping" : cluster.exact ? "near-exact" : "approximate",
      })),
      coherent_candidate: clusters.some(cluster => !cluster.overlaps && (cluster.exact
        ? cluster.pairs.length >= 8
        : cluster.pairs.length >= 30 && cluster.error <= 3)),
    },
  };
}

async function generateDctAnalysis(jpegBytes) {
  let width, height, bxCount, byCount, energies;
  // (0,1), (1,0), (1,1), (2,0), (0,2) in JPEG zigzag order.
  const bandCoords = [1, 2, 4, 3, 5];
  const bandHists = bandCoords.map(() => new Uint32Array(97));
  const bandNonZero = new Uint32Array(bandCoords.length);
  try {
    readBaselineCoefficients(jpegBytes, (block, quant, bx, by, w, h) => {
      if (!energies) {
        width = w;
        height = h;
        bxCount = Math.ceil(w / 8);
        byCount = Math.ceil(h / 8);
        energies = new Float32Array(bxCount * byCount);
      }
      let acSq = 0;
      for (let i = 1; i < 64; i++) acSq += (block[i] * quant[i]) ** 2;
      energies[by * bxCount + bx] = Math.log1p(Math.sqrt(acSq / 63));
      // Encoder padding influences edge blocks, so omit those from the histogram.
      if ((bx + 1) * 8 > width || (by + 1) * 8 > height) return;
      for (let b = 0; b < bandCoords.length; b++) {
        const value = block[bandCoords[b]];
        if (value && Math.abs(value) <= 48) {
          bandHists[b][value + 48]++;
          bandNonZero[b]++;
        }
      }
    });
  } catch (error) {
    return unavailable(error.message);
  }

  const totalBlocks = bxCount * byCount;
  // Test candidate quantization periods q = 2..16 across low-frequency AC bands
  let bestPeriod = null;
  let bestScore = 0;
  for (let q = 2; q <= 16; q++) {
    let bandHits = 0;
    let scoreSum = 0;
    for (let b = 0; b < 5; b++) {
      if (bandNonZero[b] < 300) continue;
      const hist = bandHists[b];
      let onGrid = 0, onCount = 0, offGrid = 0, offCount = 0;
      for (let v = -48; v <= 48; v++) {
        if (v === 0) continue;
        const count = hist[v + 48];
        if (v % q === 0) { onGrid += count; onCount++; }
        else { offGrid += count; offCount++; }
      }
      const onMean = onCount ? onGrid / onCount : 0;
      const offMean = offCount ? offGrid / offCount : 0;
      const ratio = onMean / Math.max(offMean, 0.5);
      if (ratio >= 1.85 && onGrid >= 80) {
        bandHits++;
        scoreSum += ratio;
      }
    }
    if (bandHits >= 3) {
      const avgRatio = scoreSum / bandHits;
      if (avgRatio > bestScore) {
        bestScore = avgRatio;
        bestPeriod = q;
      }
    }
  }

  const sorted = energies.slice().sort();
  const pLow = sorted[Math.floor(totalBlocks * 0.01)];
  const pHigh = sorted[Math.floor(totalBlocks * 0.99)] || sorted[totalBlocks - 1];
  const scale = pHigh > pLow ? 255 / (pHigh - pLow) : 0;

  const outCanvas = new OffscreenCanvas(width, height);
  const ctx = outCanvas.getContext("2d");
  const imgData = ctx.createImageData(width, height);
  const px = imgData.data;

  for (let by = 0; by < byCount; by++) {
    for (let bx = 0; bx < bxCount; bx++) {
      const e = energies[by * bxCount + bx];
      let val = scale ? Math.round((e - pLow) * scale) : 0;
      if (val < 0) val = 0;
      else if (val > 255) val = 255;
      const r = FFT_COLOR_R[val], g = FFT_COLOR_G[val], b = FFT_COLOR_B[val];
      for (let dy = 0; dy < 8 && by * 8 + dy < height; dy++) {
        let off = ((by * 8 + dy) * width + bx * 8) * 4;
        for (let dx = 0; dx < 8 && bx * 8 + dx < width; dx++, off += 4) {
          px[off] = r; px[off + 1] = g; px[off + 2] = b; px[off + 3] = 255;
        }
      }
    }
  }
  ctx.putImageData(imgData, 0, 0);

  return {
    blob: await outCanvas.convertToBlob({ type: "image/png" }),
    metrics: {
      available: true,
      blocks_analyzed: totalBlocks,
      coefficient_source: "stored_quantized_ac",
      periodicity_bands_eligible: bandNonZero.filter((count) => count >= 300).length,
      detected_period: bestPeriod,
      periodicity_ratio: bestPeriod ? +bestScore.toFixed(2) : null,
      double_compression_signal: Boolean(bestPeriod),
    },
  };
}

async function ghostCurveWorker(file) {
  const image = await loadPixels(file);
  const { canvas, width, height, data } = image;
  if (hasTransparency(data)) {
    throw new Error("JPEG quality curve scanning requires an opaque image.");
  }
  const qualities = [15, 20, 25, 30, 35, 40, 45, 50, 55, 60, 65, 70, 75, 80, 85, 90, 95, 100];
  const scratch = new OffscreenCanvas(width, height);
  const ctx = scratch.getContext("2d", { willReadFrequently: true });
  const invDenom = 1 / (width * height * 3);
  const curve = [];
  for (let i = 0; i < qualities.length; i++) {
    const blob = await canvas.convertToBlob({ type: "image/jpeg", quality: qualities[i] / 100 });
    if (blob.type !== "image/jpeg") throw new Error("The browser did not produce a JPEG for the quality sweep.");
    const bitmap = await createImageBitmap(blob);
    try {
      ctx.drawImage(bitmap, 0, 0);
    } finally {
      bitmap.close();
    }
    const pixels = ctx.getImageData(0, 0, width, height).data;
    let mse = 0;
    for (let p = 0; p < data.length; p += 4) {
      const dr = data[p] - pixels[p];
      const dg = data[p + 1] - pixels[p + 1];
      const db = data[p + 2] - pixels[p + 2];
      mse += dr * dr + dg * dg + db * db;
    }
    curve.push({ quality: qualities[i], mse: +(mse * invDenom).toFixed(3) });
  }
  return { curve, width, height };
}

function unavailable(reason) {
  return { metrics: { available: false, reason }, blob: null };
}

function unavailableFromError(error) {
  return unavailable(error instanceof Error ? error.message : String(error));
}

async function pngHasSupportedBitDepth(file) {
  const header = new Uint8Array(await file.slice(0, 26).arrayBuffer());
  return header[24] === 8 && (header[25] === 2 || header[25] === 6);
}

function nativeSampleMetrics(image, metadata) {
  return {
    analyzed_width: image.width,
    analyzed_height: image.height,
    cropped: image.width !== image.sourceWidth || image.height !== image.sourceHeight,
    comparable: image.width === image.sourceWidth && image.height === image.sourceHeight &&
      (metadata.orientation === 1 || metadata.orientation == null) &&
      image.width === metadata.dimensions?.width && image.height === metadata.dimensions?.height,
  };
}

function thumbnailCanvas(source, angle, mirror, w, h) {
  const canvas = new OffscreenCanvas(w, h);
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.translate(w / 2, h / 2);
  ctx.scale(mirror ? -1 : 1, 1);
  ctx.rotate(angle * Math.PI / 180);
  const swap = angle % 180 !== 0;
  const width = swap ? h : w;
  const height = swap ? w : h;
  ctx.drawImage(source, -width / 2, -height / 2, width, height);
  return canvas;
}

function compareLuminance(a, b) {
  const count = a.length >>> 2;
  let sumA = 0, sumB = 0, squareA = 0, squareB = 0, products = 0, delta = 0;
  for (let i = 0; i < a.length; i += 4) {
    const x = 0.299 * a[i] + 0.587 * a[i + 1] + 0.114 * a[i + 2];
    const y = 0.299 * b[i] + 0.587 * b[i + 1] + 0.114 * b[i + 2];
    sumA += x;
    sumB += y;
    squareA += x * x;
    squareB += y * y;
    products += x * y;
    delta += Math.abs(x - y);
  }
  const inv = 1 / count;
  const ma = sumA * inv, mb = sumB * inv;
  const varianceA = Math.max(0, squareA * inv - ma * ma);
  const varianceB = Math.max(0, squareB * inv - mb * mb);
  const correlation = varianceA >= 4 && varianceB >= 4
    ? Math.max(-1, Math.min(1, (products * inv - ma * mb) / Math.sqrt(varianceA * varianceB)))
    : null;
  return { correlation, mean_difference: delta * inv };
}

async function compareThumbnailWorker(file, thumbnailBlob) {
  const [thumbnail, primary] = await Promise.all([
    createImageBitmap(thumbnailBlob),
    createImageBitmap(file),
  ]);
  try {
    const aspect = primary.width / primary.height;
    const primaryCache = new Map();
    let best;
    for (const angle of [0, 90, 180, 270]) {
      const swap = angle % 180 !== 0;
      const width = swap ? thumbnail.height : thumbnail.width;
      const height = swap ? thumbnail.width : thumbnail.height;
      if (Math.abs(Math.log((width / height) / aspect)) > Math.log(1.08)) continue;
      const scale = Math.min(1, 256 / Math.max(width, height));
      const w = Math.max(1, Math.round(width * scale));
      const h = Math.max(1, Math.round(height * scale));
      const dimKey = `${w}x${h}`;
      let mainEntry = primaryCache.get(dimKey);
      if (!mainEntry) {
        const main = thumbnailCanvas(primary, 0, false, w, h);
        const pixels = main.getContext("2d").getImageData(0, 0, w, h).data;
        mainEntry = { main, pixels };
        primaryCache.set(dimKey, mainEntry);
      }
      for (const mirrored of [false, true]) {
        const thumb = thumbnailCanvas(thumbnail, angle, mirrored, w, h);
        const thumbImg = thumb.getContext("2d").getImageData(0, 0, w, h);
        const metrics = compareLuminance(thumbImg.data, mainEntry.pixels);
        if (!best || (metrics.correlation ?? -2) > (best.metrics.correlation ?? -2)) {
          best = {
            thumbnail: thumb,
            primary: mainEntry.main,
            metrics: { ...metrics, rotation_degrees: angle, mirrored },
          };
        }
      }
    }
    if (!best) return { reason: "Thumbnail comparison skipped because the aspect ratios differ." };
    const { width, height } = best.thumbnail;
    const proof = new OffscreenCanvas(width * 2 + 8, height);
    const ctx = proof.getContext("2d");
    ctx.drawImage(best.thumbnail, 0, 0);
    ctx.drawImage(best.primary, width + 8, 0);
    return { metrics: best.metrics, blob: await proof.convertToBlob({ type: "image/png" }) };
  } finally {
    thumbnail.close();
    primary.close();
  }
}

async function portablePreviews(file, metadata, options) {
  const previews = [];
  const add = async (label, tool, render) => {
    try {
      const blob = await render();
      previews.push({ label, tool, blob });
    } catch (error) {
      previews.push({ label, tool, unavailableReason: error.message || String(error) });
    }
  };
  if (options.pca) await add("PC3 projection", "Statistical analysis", async () =>
    (await generatePcaNoise(await loadPixels(file))).blob);
  if (options.ela) await add("Baseline ELA difference", "Error level analysis", async () =>
    (await ela(file, metadata, true)).blob);
  if (options.thumbnailProof) await add("Thumbnail RGB difference", "Metadata", async () => {
    const bitmap = await createImageBitmap(options.thumbnailProof);
    try {
      const canvas = new OffscreenCanvas(1, 1);
      if (!renderThumbnailProofOverlay(canvas, bitmap, 100, "diff-raw")) throw new Error("Could not render thumbnail difference.");
      return canvas.convertToBlob({ type: "image/png" });
    } finally {
      bitmap.close();
    }
  });
  if (options.lsb) await add("RGB bit 0", "Steganography", async () => {
    const samples = await readHiddenPng(file, { storedSamples: true });
    const { width, height, pixels } = extractPlane(samples, {
      channels: "RGB", bit: 0, order: "row", packing: "msb",
    });
    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext("2d");
    const output = context.createImageData(width, height);
    output.data.set(pixels);
    context.putImageData(output, 0, 0);
    return canvas.convertToBlob({ type: "image/png" });
  });
  return previews;
}

let pcaPreviewCache = null;

self.addEventListener("message", async (event) => {
  const { id, key, file, imageId, thumbnailBlob, references, metadata = {}, options } = event.data || {};
  try {
    if (key === "portable-previews") {
      const previews = await portablePreviews(file, metadata, options);
      self.postMessage({ id, type: "result", previews });
      return;
    }
    if (key === "pca-preview") {
      let cache = pcaPreviewCache;
      if (!imageId || cache?.imageId !== imageId) {
        const image = await loadPixels(file);
        cache = { imageId, image, srgb: null, linearData: null, linear: null };
        if (imageId) pcaPreviewCache = cache;
      }
      const original = cache.image;
      let image = original;
      let inputCache = cache;
      if (options?.input === "gradient") {
        if (!cache.gradient) {
          const data = new Uint8ClampedArray(original.data.length);
          new ForensicCanvasEngine().processLuminanceGradient(original, { data }, 2);
          cache.gradient = { image: { width: original.width, height: original.height, data } };
        }
        inputCache = cache.gradient;
        image = inputCache.image;
      }
      const pixels = image.width * image.height;
      let cachedStats;
      if (options?.linearize) {
        inputCache.linearData ??= linearizePixels(image.data);
        inputCache.linear ??= solvePcaStats(inputCache.linearData, pixels);
        cachedStats = { linearData: inputCache.linearData, stats: inputCache.linear };
      } else {
        inputCache.srgb ??= solvePcaStats(image.data, pixels);
        cachedStats = { stats: inputCache.srgb };
      }
      const result = await generatePcaNoise(image, { ...options, originalData: original.data }, cachedStats);
      self.postMessage({ id, type: "result", evidence: result.blob });
      return;
    }
    if (key === "compare-thumbnail") {
      const comparison = await compareThumbnailWorker(file, thumbnailBlob);
      self.postMessage({ id, type: "result", comparison });
      return;
    }
    if (key === "ghost-curve") {
      const result = await ghostCurveWorker(file);
      self.postMessage({ id, type: "result", ...result });
      return;
    }
    if (key === "statistical") {
      const jpeg = metadata.format === "JPEG";
      let image = await loadPixels(file);
      const basicStats = statistics(image);
      const metrics = { ...basicStats, resampled: false };
      const files = [];
      const startOutput = stage => self.postMessage({ id, type: "progress", output: statisticalOutputs[stage].name });
      const finishOutput = (stage, result, sample = {}) => {
        metrics[stage] = { ...sample, ...result.metrics };
        const spec = statisticalOutputs[stage];
        const file = {
          ...spec, blob: result.blob, comparable: spec.comparable ?? sample.comparable,
          unavailableReason: result.blob ? undefined : (result.metrics?.reason || "This check did not produce an output for the selected source."),
        };
        files.push(file);
        self.postMessage({ id, type: "progress", file, metrics });
      };

      startOutput("fft");
      finishOutput("fft", await generate2DFftSpectrum(image).catch(unavailableFromError));
      metrics.pca = pcaMetrics(solvePcaStats(image.data, image.width * image.height));
      image = null;

      if (jpeg) startOutput("bag");
      const jpegBytes = jpeg ? file.arrayBuffer().then(buffer => new Uint8Array(buffer)) : null;
      const { native, decodeFailure } = jpeg ? await jpegBytes
        .then(async bytes => ({ native: await loadPixels(jpegWithoutExif(bytes), true) }))
        .catch(error => ({ decodeFailure: unavailableFromError(error) })) : {};
      const sample = native ? nativeSampleMetrics(native, metadata) : {};
      finishOutput("bag", native ? await generateBlockArtifactGrid(native).catch(unavailableFromError)
        : decodeFailure ?? unavailable("JPEG block grid analysis requires a JPEG source."), sample);
      if (jpeg) startOutput("dct");
      finishOutput("dct", jpeg ? await jpegBytes.then(generateDctAnalysis).catch(unavailableFromError)
        : unavailable("8×8 DCT periodicity analysis requires a JPEG source."), sample);
      if (!options?.skipGhost || !jpeg) {
        if (jpeg) startOutput("ghost");
        let lastUpdate = 0;
        const reportSweep = (done, total) => {
          const now = performance.now();
          if (done !== 1 && done !== total && now - lastUpdate < 500) return;
          lastUpdate = now;
          self.postMessage({ id, type: "progress", sweep: { done, total } });
        };
        const ghost = native ? await generateJpegGhost(native, metadata.jpeg_structure?.estimated_quality, reportSweep).catch(unavailableFromError)
          : decodeFailure ?? unavailable("JPEG ghost analysis requires a JPEG source.");
        finishOutput("ghost", ghost, sample);
      } else {
        metrics.ghost = { status: "not_run", reason: "Run full statistical checks to include the JPEG ghost sweep." };
      }

      try {
        const truecolorPng = metadata.format === "PNG" && await pngHasSupportedBitDepth(file);
        const storedPng = truecolorPng ? await readHiddenPng(file, { storedSamples: true }) : null;
        const lsbSample = storedPng ? nativeSampleMetrics({ ...storedPng, sourceWidth: storedPng.width, sourceHeight: storedPng.height }, metadata) : {};
        const lsb = storedPng ? generateLsbStego(storedPng) : unavailable("LSB statistics require an 8-bit truecolor PNG.");
        metrics.lsb = { ...lsbSample, ...lsb.metrics };
      } catch (error) {
        metrics.lsb = unavailableFromError(error).metrics;
      }
      self.postMessage({ id, type: "result", metrics, evidence_files: files });
    } else if (key === "keypoint") {
      const maxSide = options?.fullResolution ? Infinity : cloneSettings(options).maxImageSize;
      const image = await loadPixels(file, false, maxSide);
      const result = await generateSpatialCopyMove(image, options);
      self.postMessage({ id, type: "result", metrics: result.metrics, evidence: result.blob });
    } else if (key === "ela") {
      const result = await ela(file, metadata);
      self.postMessage({ id, type: "result", metrics: result.metrics });
    } else if (key === "prnu") {
      const result = await prnu(file, references);
      self.postMessage({ id, type: "result", metrics: result.metrics, evidence: result.evidence });
    } else if (key === "shadow") {
      const result = await shadow(file, metadata);
      self.postMessage({ id, type: "result", metrics: result.metrics, evidence: result.evidence });
    } else {
      self.postMessage({ id, type: "unsupported" });
    }
  } catch (error) {
    self.postMessage({ id, type: "error", message: error instanceof Error ? error.message : String(error) });
  }
});
