import { heatmapColors } from "./heatmap-palettes.js";
import { coefficientHistogram, detailMap, periodicityMap, regionBounds, regionalGhostCurves } from "./advanced-forensics.js";
import { jpegOutputs, statisticalOutputs } from "./statistical-outputs.js";
import GhostWorker from "./jpeg-ghost.worker.js?worker";
import { ghostLaneCount, scanGhostLane, strongestGhost } from "./jpeg-ghost.js";
import { readBaselineCoefficients } from "./jpeg-coefficients.js";
import { jpegWithoutExif, readHiddenPng } from "./hidden-pixels.js";
import { ForensicCanvasEngine, alignThumbnailProof, blendPixels, compareThumbnailLuminance, jpegRecompressionFrame, renderThumbnailProofOverlay } from "./forensic_canvas.js";
import { extractPlane } from "./steg-planes.js";
import { cloneSettings } from "./clone-settings.js";
import { findApproximateClonePairs, paintQuantizedCloneBlock } from "./spatial-clone-features.js";

const SRGB_TO_LINEAR = Float32Array.from({ length: 256 }, (_, value) => {
  const v = value / 255;
  return 255 * (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
});
let sharedCanvasEngine = null;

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

  let edgeDifference = 0, edgeSamples = 0;
  const prevRowLuma = new Float64Array(width);
  for (let y = 0; y < height; y++) {
    const rowBase = y * width * 4;
    let prevLuma = 0;
    for (let x = 0; x < width; x++) {
      const index = rowBase + x * 4;
      const r = data[index];
      const g = data[index + 1];
      const b = data[index + 2];
      if (data[index + 3] !== 255) transparent = true;
      hist0[r]++;
      hist1[g]++;
      hist2[b]++;
      const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      const yBin = (luma + 0.5) | 0;
      hist3[yBin > 255 ? 255 : yBin]++;
      sum0 += r; sum1 += g; sum2 += b;
      sq0 += r * r; sq1 += g * g; sq2 += b * b;
      pair0 += r * g; pair1 += r * b; pair2 += g * b;
      if (x > 0) {
        edgeDifference += Math.abs(luma - prevLuma);
        edgeSamples++;
      }
      if (y > 0) {
        edgeDifference += Math.abs(luma - prevRowLuma[x]);
        edgeSamples++;
      }
      prevLuma = luma;
      prevRowLuma[x] = luma;
    }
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
  let total = 0, squares = 0, maximum = 0;
  for (let i = 0, p = 0; p < count; i += 4, p++) {
    const sum = Math.abs(original[i] - changed[i]) + Math.abs(original[i + 1] - changed[i + 1]) + Math.abs(original[i + 2] - changed[i + 2]);
    histogram[sum]++;
    total += sum;
    squares += sum * sum;
    if (sum > maximum) maximum = sum;
  }
  let cumulative = 0, p95 = 0;
  const p95Rank = Math.ceil(count * 0.95);
  for (let index = 0; index < histogram.length; index++) {
    cumulative += histogram[index];
    if (cumulative >= p95Rank) { p95 = index; break; }
  }
  const mean = total / (count * 3);
  const result = { metrics: { ...metrics, mean_difference: mean, p95_difference: p95 / 3,
    max_difference: maximum / 3, stddev_difference: Math.sqrt(Math.max(0, squares / (count * 9) - mean ** 2)) } };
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
  const scores = [];
  for (const ref of selected) {
    const image = await loadPixels(ref).catch(() => null);
    const skipped = !image ? "Decode failed"
      : image.width !== suspect.width || image.height !== suspect.height ? "Decoded dimensions differ"
      : hasTransparency(image.data) ? "Contains transparency" : null;
    if (skipped) {
      scores.push({ skipped });
      continue;
    }
    const residual = grayResidual(image);
    scores.push({ correlation: correlation(noise, residual, suspect.width, suspect.height, 1, 1, suspect.width - 1, suspect.height - 1) });
    for (let p = 0; p < pattern.length; p++) pattern[p] += residual[p];
    usable++;
  }
  if (!usable) return { metrics: { available: false, reference_correlations: scores, reason: "None of the selected files decoded to opaque images with the target’s dimensions." } };
  for (let p = 0; p < pattern.length; p++) pattern[p] /= usable;
  const global = usable === 1 ? scores.find(score => !score.skipped).correlation
    : correlation(noise, pattern, suspect.width, suspect.height, 1, 1, suspect.width - 1, suspect.height - 1);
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
      reference_correlations: scores,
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
  const dark = new Uint8Array(len);
  const bright = new Uint8Array(len);
  for (let y = 0; y < height; y++) {
    const y0 = Math.max(0, y - radius);
    const y1 = Math.min(height, y + radius + 1);
    const by0 = Math.max(0, y - localR);
    const by1 = Math.min(height, y + localR + 1);
    for (let x = 0; x < width; x++) {
      const x0 = Math.max(0, x - radius);
      const x1 = Math.min(width, x + radius + 1);
      const sum = integral[y1 * stride + x1] - integral[y0 * stride + x1]
        - integral[y1 * stride + x0] + integral[y0 * stride + x0];
      const p = y * width + x;
      dark[p] = gray[p] * (x1 - x0) * (y1 - y0) < sum;
      const bx0 = Math.max(0, x - localR);
      const bx1 = Math.min(width, x + localR + 1);
      const localSum = integral[by1 * stride + bx1] - integral[by0 * stride + bx1]
        - integral[by1 * stride + bx0] + integral[by0 * stride + bx0];
      bright[p] = gray[p] * (bx1 - bx0) * (by1 - by0) > localSum;
    }
  }
  const seen = new Uint8Array(len);
  const queue = new Uint32Array(len);
  const regionLimit = 160;
  const components = (source) => {
    seen.fill(0);
    const output = [];
    let count = 0;
    for (let start = 0; start < len; start++) {
      if (!source[start] || seen[start]) continue;
      let head = 0, tail = 0;
      queue[tail++] = start;
      seen[start] = 1;
      let sumX = 0, sumY = 0, sumVal = 0, area = 0;
      while (head < tail) {
        const p = queue[head++];
        const y = (p / width) | 0;
        const x = p - y * width;
        area++; sumX += x; sumY += y; sumVal += gray[p];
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
      count++;
      output.push({ x: sumX / area, y: sumY / area, area, mean: sumVal / area });
      if (output.length === 2 * regionLimit) {
        output.sort((a, b) => b.area - a.area);
        output.length = regionLimit;
      }
    }
    return { count, regions: output.sort((a, b) => b.area - a.area).slice(0, regionLimit) };
  };
  const darkRegions = components(dark), brightRegions = components(bright), vectors = [];
  for (const dark of darkRegions.regions) {
    let nearest = null, nearestDistance = Infinity;
    for (const lit of brightRegions.regions) {
      if (lit.mean <= dark.mean) continue;
      const distance = Math.hypot(lit.x - dark.x, lit.y - dark.y);
      if (distance > 0 && distance < nearestDistance) {
        nearest = lit;
        nearestDistance = distance;
      }
    }
    if (!nearest) continue;
    const dx = dark.x - nearest.x, dy = dark.y - nearest.y;
    vectors.push({ x1: nearest.x, y1: nearest.y, x2: dark.x, y2: dark.y, angle: (Math.atan2(dx, -dy) * 180 / Math.PI + 360) % 360, length: nearestDistance });
  }
  vectors.sort((a, b) => b.length - a.length);
  const evidence = new OffscreenCanvas(width, height), ctx = evidence.getContext("2d"); ctx.drawImage(image.canvas, 0, 0);
  ctx.lineWidth = Math.max(2, width / 500); ctx.strokeStyle = "rgba(255, 55, 50, .9)"; ctx.fillStyle = "#ffd43b";
  for (const v of vectors.slice(0, 80)) { ctx.beginPath(); ctx.moveTo(v.x1, v.y1); ctx.lineTo(v.x2, v.y2); ctx.stroke(); ctx.beginPath(); ctx.arc(v.x1, v.y1, 4, 0, Math.PI * 2); ctx.fill(); }
  findings.push(`Heuristic image scan found ${brightRegions.count} bright and ${darkRegions.count} dark connected regions. Drew ${Math.min(vectors.length, 80)} of ${vectors.length} candidate vectors from the largest regions.`);
  if (vectors.length) findings.push(`Most prominent candidate direction: ${vectors[0].angle.toFixed(1)}° in image coordinates (0° points up, 90° right).`);
  return { metrics: { findings, limitations: ["Shadow segmentation is heuristic and can confuse dark scene regions with cast shadows. Image-space directions cannot be compared with world-space solar azimuth without camera pose."], candidate_vectors: vectors.length, solar_position: sun }, evidence: await evidence.convertToBlob({ type: "image/png" }) };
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

const fftWindowCache = new Map();
const FFT_TILE_LUMA = new Float64Array(FFT_N * FFT_N);

function fftWindowWeights(length, windowType) {
  const key = `${windowType}:${length}`;
  let table = fftWindowCache.get(key);
  if (table) return table;
  if (length < 3 || windowType === "none") {
    table = new Float32Array(length).fill(1);
  } else {
    const offset = windowType === "hamming" ? 0.54 : 0.5;
    const frequency = 2 * Math.PI / (length - 1);
    table = Float32Array.from({ length }, (_, index) => offset - (1 - offset) * Math.cos(frequency * index));
  }
  fftWindowCache.set(key, table);
  return table;
}

function fftTile(image, srcX, srcY, cropW, cropH, re, im, windowType = "hann") {
  const N = FFT_N;
  const { data, width } = image;
  re.fill(0);
  im.fill(0);

  let lumaSum = 0;
  const sampleCount = cropW * cropH;
  const tileLuma = FFT_TILE_LUMA;
  for (let y = 0; y < cropH; y++) {
    const rowOff = ((srcY + y) * width + srcX) * 4;
    const lRow = y * cropW;
    for (let x = 0; x < cropW; x++) {
      const idx = rowOff + x * 4;
      const g = 0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2];
      tileLuma[lRow + x] = g;
      lumaSum += g;
    }
  }
  const meanLuma = sampleCount ? lumaSum / sampleCount : 128;

  const wxTable = fftWindowWeights(cropW, windowType);
  const wyTable = fftWindowWeights(cropH, windowType);
  const halfN = FFT_HALF;
  let y = 0;
  for (; y + 1 < cropH; y += 2) {
    const wy0 = wyTable[y];
    const wy1 = wyTable[y + 1];
    const lRow0 = y * cropW;
    const lRow1 = (y + 1) * cropW;
    const r0 = y * N;
    const r1 = (y + 1) * N;
    for (let x = 0; x < cropW; x++) {
      const wx = wxTable[x];
      re[r0 + x] = (tileLuma[lRow0 + x] - meanLuma) * wx * wy0;
      im[r0 + x] = (tileLuma[lRow1 + x] - meanLuma) * wx * wy1;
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
    const wy = wyTable[y];
    const lRow = y * cropW;
    const r0 = y * N;
    for (let x = 0; x < cropW; x++) {
      re[r0 + x] = (tileLuma[lRow + x] - meanLuma) * wxTable[x] * wy;
    }
    fft1dContiguous(re, im, r0);
  }

  transpose512(re);
  transpose512(im);
  for (let x = 0; x < N; x++) fft1dContiguous(re, im, x * N);
}

const LOCAL_SPECTRUM_SIZE = 128;
const LOCAL_SPECTRUM_LIMIT = 4;
const POWER_FLOOR_DB = -60;

function sampleTileIndices(count) {
  const samples = Math.min(count, LOCAL_SPECTRUM_LIMIT);
  if (samples === 1) return new Set([0]);
  return new Set(Array.from({ length: samples }, (_, i) =>
    Math.round(i * (count - 1) / (samples - 1))));
}

function sampleLocalPower(re, im) {
  const size = LOCAL_SPECTRUM_SIZE;
  const stride = FFT_N / size;
  const power = new Float32Array(size * size);
  for (let x = 0; x < FFT_N; x++) {
    const sx = Math.floor(((x + FFT_HALF) % FFT_N) / stride);
    for (let y = 0; y < FFT_N; y++) {
      if (!x && !y) continue;
      const sy = Math.floor(((y + FFT_HALF) % FFT_N) / stride);
      const position = sy * size + sx;
      const i = x * FFT_N + y;
      power[position] = Math.max(power[position], re[i] ** 2 + im[i] ** 2);
    }
  }
  return power;
}

let fftProfileTables = null;
function getFftProfileTables() {
  if (fftProfileTables) return fftProfileTables;
  const total = FFT_N * FFT_N;
  const radialIdx = new Int16Array(total);
  const dirIdx = new Uint8Array(total);
  const radialCounts = new Uint32Array(FFT_HALF + 1);
  const directionalCounts = new Uint32Array(36);
  for (let x = -FFT_HALF; x < FFT_HALF; x++) {
    const row = ((x + FFT_N) % FFT_N) * FFT_N;
    for (let y = -FFT_HALF; y < FFT_HALF; y++) {
      const idx = row + (y + FFT_N) % FFT_N;
      const radius = Math.hypot(x, y);
      if (!radius || radius > FFT_HALF) {
        radialIdx[idx] = -1;
        continue;
      }
      const r = Math.round(radius);
      const angle = (Math.atan2(y, x) * 180 / Math.PI + 360) % 180;
      const d = Math.floor(angle / 5);
      radialIdx[idx] = r;
      dirIdx[idx] = d;
      radialCounts[r]++;
      directionalCounts[d]++;
    }
  }
  fftProfileTables = { radialIdx, dirIdx, radialCounts, directionalCounts };
  return fftProfileTables;
}

function frequencyPowerProfiles(power, tiles) {
  const { radialIdx, dirIdx, radialCounts, directionalCounts } = getFftProfileTables();
  const radial = new Float64Array(FFT_HALF + 1);
  const directional = new Float64Array(36);
  const total = FFT_N * FFT_N;
  for (let i = 0; i < total; i++) {
    const r = radialIdx[i];
    if (r < 0) continue;
    const value = power[i];
    radial[r] += value;
    directional[dirIdx[i]] += value;
  }
  return {
    radial: radial.slice(1).map((value, i) => value / (radialCounts[i + 1] * tiles)),
    directional: directional.map((value, i) => value / (directionalCounts[i] * tiles)),
  };
}

async function renderPowerProfile(values, { title, axis, ticks, unit, position, peakMetric, axisMaximum }) {
  const canvas = new OffscreenCanvas(800, 320);
  const ctx = canvas.getContext("2d");
  const left = 66, right = 774, top = 48, bottom = 245;
  const maximum = Math.max(...values);
  ctx.fillStyle = "#101827";
  ctx.fillRect(0, 0, 800, 320);
  ctx.fillStyle = "#e5edf7";
  ctx.font = "bold 18px sans-serif";
  ctx.fillText(title, left, 28);
  ctx.font = "13px sans-serif";
  ctx.strokeStyle = "#46566e";
  for (const db of [0, -15, -30, -45, -60]) {
    const y = top + (bottom - top) * db / POWER_FLOOR_DB;
    ctx.beginPath();
    ctx.moveTo(left, y);
    ctx.lineTo(right, y);
    ctx.stroke();
    ctx.fillText(`${db} dB`, 12, y + 4);
  }
  ctx.textAlign = "center";
  for (let i = 0; i < ticks.length; i++) {
    ctx.fillText(ticks[i] + unit, left + (right - left) * i / (ticks.length - 1), bottom + 23);
  }
  ctx.fillText(axis, (left + right) / 2, bottom + 51);
  if (maximum > 0) {
    ctx.beginPath();
    ctx.strokeStyle = "#5de2da";
    ctx.lineWidth = 2;
    values.forEach((value, i) => {
      const x = left + (right - left) * position(i);
      const db = Math.max(POWER_FLOOR_DB, 10 * Math.log10(value / maximum));
      const y = top + (bottom - top) * db / POWER_FLOOR_DB;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();
  } else {
    ctx.fillText("No measurable non-DC power", (left + right) / 2, (top + bottom) / 2);
  }
  return {
    blob: await canvas.convertToBlob({ type: "image/png" }),
    metrics: { bins_analyzed: values.length, [peakMetric]: maximum > 0 ? +(position(values.indexOf(maximum)) * axisMaximum).toFixed(5) : null },
  };
}

async function renderLocalSpectra(samples, columns, cropW, cropH) {
  const size = LOCAL_SPECTRUM_SIZE;
  const cell = size + 12;
  const rowHeight = size + 25;
  const canvas = new OffscreenCanvas(Math.max(240, columns * cell + 12), Math.ceil(samples.length / columns) * rowHeight + 52);
  const ctx = canvas.getContext("2d");
  const pixels = ctx.createImageData(size, size);
  let reference = 0;
  for (const sample of samples) {
    for (const value of sample.power) reference = Math.max(reference, value);
  }
  ctx.fillStyle = "#101827";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = "#e5edf7";
  ctx.font = "12px sans-serif";
  ctx.fillText("Tile origins (x, y) in source pixels", 12, 20);
  samples.forEach(({ x, y, power }, index) => {
    const left = 12 + (index % columns) * cell;
    const top = 32 + Math.floor(index / columns) * rowHeight;
    for (let i = 0; i < power.length; i++) {
      const db = reference ? 10 * Math.log10(power[i] / reference) : POWER_FLOOR_DB;
      const value = Math.round(255 * Math.max(0, 1 - db / POWER_FLOOR_DB));
      const offset = i * 4;
      pixels.data[offset] = FFT_COLOR_R[value];
      pixels.data[offset + 1] = FFT_COLOR_G[value];
      pixels.data[offset + 2] = FFT_COLOR_B[value];
      pixels.data[offset + 3] = 255;
    }
    ctx.putImageData(pixels, left, top);
    ctx.fillText(`(${x}, ${y})`, left, top + size + 16);
  });
  ctx.fillText("Shared scale: −60 to 0 dB", 12, canvas.height - 9);
  return {
    blob: await canvas.convertToBlob({ type: "image/png" }),
    metrics: { tiles_shown: samples.length, tile_width: cropW, tile_height: cropH },
  };
}

async function generate2DFftSpectrum(image, includeViews = false, windowType = "hann", selectedStage, palette = "default") {
  const N = FFT_N;
  const halfN = FFT_HALF;
  const { width, height } = image;
  const cropW = Math.min(width, N);
  const cropH = Math.min(height, N);
  const re = new Float32Array(N * N);
  const im = new Float32Array(N * N);
  const power = new Float64Array(N * N);
  const columns = Math.ceil(width / N);
  const rows = Math.ceil(height / N);
  const sampleColumns = sampleTileIndices(columns);
  const sampleRows = sampleTileIndices(rows);
  const samples = [];
  const tiles = columns * rows;
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < columns; col++) {
      const x = Math.min(col * N, width - cropW);
      const y = Math.min(row * N, height - cropH);
      fftTile(image, x, y, cropW, cropH, re, im, windowType);
      for (let i = 0; i < power.length; i++) {
        const rv = re[i], iv = im[i];
        power[i] += rv * rv + iv * iv;
      }
      if (includeViews && (!selectedStage || selectedStage === "fft" || selectedStage === "local") &&
          sampleRows.has(row) && sampleColumns.has(col)) {
        samples.push({ x, y, power: sampleLocalPower(re, im) });
      }
    }
  }
  async function renderViews(stage) {
    const profiles = stage === "local" ? null : frequencyPowerProfiles(power, tiles);
    const renderers = {
      radial: () => renderPowerProfile(profiles.radial, {
        title: "Radial power", axis: "Spatial frequency (cycles/pixel)",
        ticks: [0, 0.125, 0.25, 0.375, 0.5], unit: "",
        position: i => (i + 1) / FFT_HALF, peakMetric: "peak_frequency_cycles_per_pixel", axisMaximum: 0.5,
      }),
      directional: () => renderPowerProfile(profiles.directional, {
        title: "Directional power", axis: "Direction of intensity change",
        ticks: [0, 45, 90, 135, 180], unit: "°",
        position: i => (i + 0.5) / profiles.directional.length, peakMetric: "peak_direction_degrees", axisMaximum: 180,
      }),
      local: () => renderLocalSpectra(samples, sampleColumns.size, cropW, cropH),
    };
    if (stage) return renderers[stage]();
    const entries = await Promise.all(Object.entries(renderers).map(async ([name, render]) =>
      [name, await render().catch(unavailableFromError)]));
    return Object.fromEntries(entries);
  }

  if (selectedStage && selectedStage !== "fft") return renderViews(selectedStage);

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

  const maxR = Math.ceil(Math.SQRT2 * halfN) + 1;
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

  let peakCount = 0, peakExcess = 0;
  const peaks = [];
  for (let y = halfN; y + 1 < N; y++) {
    const row = y * N;
    const xStart = y === halfN ? halfN + 1 : 1;
    for (let x = xStart; x + 1 < N; x++) {
      const position = row + x;
      const r = FFT_RADIAL_R[position];
      if (!r || r >= maxR) continue;
      const magnitude = shiftedMag[position];
      if (magnitude > shiftedMag[position - 1] && magnitude > shiftedMag[position + 1] &&
          magnitude > shiftedMag[position - N] && magnitude > shiftedMag[position + N]) {
        peakCount++;
        const excess = magnitude - radialMean[r];
        peakExcess = Math.max(peakExcess, excess);
        if (includeViews) peaks.push({ x, y, excess });
      }
    }
  }

  const outCanvas = new OffscreenCanvas(N, N);
  const ctx = outCanvas.getContext("2d");
  const imgData = ctx.createImageData(N, N);
  const px = imgData.data;
  const scale = 255 / denom;

  const colors = palette === "default" ? null : heatmapColors(palette);

  for (let i = 0, p = 0; i < total; i++, p += 4) {
    let val = Math.round((shiftedMag[i] - pLow) * scale);
    if (val < 0) val = 0;
    else if (val > 255) val = 255;
    px[p] = colors?.[val][0] ?? FFT_COLOR_R[val];
    px[p + 1] = colors?.[val][1] ?? FFT_COLOR_G[val];
    px[p + 2] = colors?.[val][2] ?? FFT_COLOR_B[val];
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

  // Compare axial power at 1/8, 2/8, and 3/8 cycles/pixel with nearby bins.
  function gridStrength(stride, extent) {
    if (extent < 32) return null;
    const offset = Math.max(2, Math.ceil(2 * N / extent));
    let onGrid = 0, nearby = 0;
    for (const harmonic of [1, 2, 3]) {
      const bin = harmonic * N / 8;
      onGrid += power[bin * stride];
      nearby += (power[(bin - offset) * stride] + power[(bin + offset) * stride]) / 2;
    }
    return nearby > 0 ? onGrid / nearby : null;
  }
  const horizontalGrid = gridStrength(N, cropW);
  const verticalGrid = gridStrength(1, cropH);

  const result = {
    blob: await outCanvas.convertToBlob({ type: "image/png" }),
    metrics: {
      fft_size: `${N}×${N}`,
      window: windowType,
      palette,
      jpeg_grid_strength_horizontal: horizontalGrid,
      jpeg_grid_strength_vertical: verticalGrid,
      sample_width: cropW,
      sample_height: cropH,
      tiles_analyzed: tiles,
      peak_count: peakCount,
      max_peak_excess: peakCount ? +peakExcess.toFixed(3) : null,
      display_range_db: pLow > 0 && pHigh > pLow ? +(20 * Math.log10(Math.expm1(pHigh) / Math.expm1(pLow))).toFixed(1) : null,
    }
  };
  if (includeViews) {
    peaks.sort((a, b) => b.excess - a.excess);
    result.metrics.peaks = peaks.slice(0, 32).map(({ x, y, excess }) => {
      const stride = N / LOCAL_SPECTRUM_SIZE;
      const index = Math.floor(y / stride) * LOCAL_SPECTRUM_SIZE + Math.floor(x / stride);
      const strongest = samples.reduce((best, sample) => sample.power[index] > best.power[index] ? sample : best);
      return { x, y, excess, tile: [strongest.x, strongest.y] };
    });
    if (!selectedStage) result.views = await renderViews();
  }
  return result;
}

async function compareRegionSpectra(image, options) {
  const regions = options.points.map(point => regionBounds(image.width, image.height, point, Math.min(FFT_N, options.size)));
  const re = new Float32Array(FFT_N * FFT_N), im = new Float32Array(re.length);
  const samples = [], profiles = [];
  for (const region of regions) {
    fftTile(image, region.x, region.y, region.width, region.height, re, im);
    samples.push({ x: region.x, y: region.y, power: sampleLocalPower(re, im) });
    profiles.push(frequencyPowerProfiles(Float64Array.from(re, (value, i) => value ** 2 + im[i] ** 2), 1));
  }
  const makeChart = (key, xLabel, xValue) => {
    const maximum = Math.max(...profiles.flatMap(profile => Array.from(profile[key])));
    return {
      x: Array.from(profiles[0][key], (_, i) => xValue(i)),
      xLabel, yLabel: "Relative power (dB)", min: POWER_FLOOR_DB,
      series: profiles.map((profile, i) => ({
        label: `Region ${i ? "B" : "A"}`,
        values: Array.from(profile[key], value =>
          maximum > 0 ? Math.max(POWER_FLOOR_DB, 10 * Math.log10(value / maximum)) : POWER_FLOOR_DB),
      })),
    };
  };
  const spectra = await renderLocalSpectra(samples, 2, regions[0].width, regions[0].height);
  return {
    title: "Region spectrum comparison",
    summary: `Left: Region A. Right: Region B. Both ${regions[0].width} × ${regions[0].height} source-pixel selections use equal window sizes and a shared power scale for each view.`,
    images: [{ label: "Region A and B spectra", blob: spectra.blob }],
    charts: [
      makeChart("radial", "Spatial frequency (cycles/pixel)", i => (i + 1) / FFT_N),
      makeChart("directional", "Direction of intensity change (degrees)", i => 5 * (i + 0.5)),
    ],
  };
}

async function advancedAnalysis(file, options) {
  const { tool, points, size } = options;
  if (tool === "coefficient-histogram") {
    return coefficientHistogram(new Uint8Array(await file.arrayBuffer()), options.band, points[0], size);
  }
  if (tool === "detail-map") return detailMap(await loadPixels(file, false, 1280));
  if (tool === "region-spectra") return compareRegionSpectra(await loadPixels(file), options);
  if (tool === "resampling-map") return periodicityMap(await loadPixels(file), false);
  const original = await loadPixels(new Blob([
    jpegWithoutExif(new Uint8Array(await file.arrayBuffer())),
  ], { type: "image/jpeg" }), true);
  if (tool === "shifted-jpeg") return periodicityMap(original, true);
  if (tool !== "regional-ghost") throw new Error("Unknown advanced analysis.");
  const offset = options.offset.map((value, i) => Math.min(value, (i ? original.height : original.width) - 1));
  return regionalGhostCurves(original, points, size, offset, options.levels);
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

async function renderPcaAnomalies(image, projections, options, stats) {
  const { width, height, data } = image;
  const size = 32;
  const threshold = 2;
  let totalSquares = 0, pixelCount = 0;
  for (let pixel = 0; pixel < projections.length; pixel++) {
    if (!data[pixel * 4 + 3]) continue;
    totalSquares += projections[pixel] ** 2;
    pixelCount++;
  }
  const meanSquare = pixelCount ? totalSquares / pixelCount : 0;
  const colors = heatmapColors(options.palette);
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext("2d");
  const original = context.createImageData(width, height);
  original.data.set(options.originalData ?? data);
  context.putImageData(original, 0, 0);
  context.globalCompositeOperation = "source-atop";
  context.globalAlpha = (options.opacity ?? 100) / 100;
  const regions = [];
  let measured = 0, flagged = 0;
  for (let y = 0; y < height; y += size) {
    for (let x = 0; x < width; x += size) {
      const right = Math.min(width, x + size);
      const bottom = Math.min(height, y + size);
      let sum = 0, count = 0;
      for (let row = y; row < bottom; row++) {
        for (let col = x; col < right; col++) {
          const pixel = row * width + col;
          if (!data[pixel * 4 + 3]) continue;
          sum += projections[pixel] ** 2;
          count++;
        }
      }
      if (!count || !meanSquare) continue;
      measured++;
      const ratio = Math.sqrt(sum / count / meanSquare);
      if (ratio >= threshold) {
        flagged++;
        regions.push({ x, y, ratio });
      }
      const color = colors[Math.round(255 * Math.min(1, ratio / threshold))];
      context.fillStyle = `rgb(${color.join(",")})`;
      context.fillRect(x, y, right - x, bottom - y);
    }
  }
  regions.sort((a, b) => b.ratio - a.ratio);
  return {
    blob: await canvas.convertToBlob({ type: "image/png" }),
    metrics: { ...pcaMetrics(stats), anomaly: { threshold, measured, flagged, regions: regions.slice(0, 12) } },
  };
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

  if (options.mode === "anomaly") return renderPcaAnomalies(image, pc3Vals, options, stats);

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
  if (equalize || invert) sharedCanvasEngine ??= new ForensicCanvasEngine();
  if (equalize) sharedCanvasEngine.equalizeRGB(imgData);
  if (invert) sharedCanvasEngine.invertColors(imgData);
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

const bagSumsX = new Float64Array(16);
const bagCountsX = new Uint32Array(16);
const bagSumsY = new Float64Array(16);
const bagCountsY = new Uint32Array(16);

function strongestPhase(sums, counts, period) {
  let total = 0, peak = -1, phase = 0;
  for (let i = 0; i < period; i++) {
    const c = counts[i];
    if (!c) return { phase: null, strength: null };
    const m = sums[i] / c;
    total += m;
    if (m > peak) { peak = m; phase = i; }
  }
  const baseline = (total - peak) / (period - 1);
  return { phase: peak > baseline ? phase : null, strength: baseline ? peak / baseline : null };
}

function blockGridPhases(gray, width, x0, y0, x1, y1, period) {
  bagSumsX.fill(0); bagCountsX.fill(0);
  bagSumsY.fill(0); bagCountsY.fill(0);
  const pMask = period - 1;
  const cols = x1 - x0;
  const rows = y1 - y0;
  if (cols > 1) {
    const xCount = cols - 1;
    for (let y = y0; y < y1; y++) {
      const row = y * width;
      let prev = gray[row + x0];
      for (let x = x0 + 1; x < x1; x++) {
        const g = gray[row + x];
        bagSumsX[x & pMask] += g >= prev ? g - prev : prev - g;
        bagCountsX[x & pMask]++;
        prev = g;
      }
    }
  }
  if (rows > 1) {
    for (let y = y0 + 1; y < y1; y++) {
      const row = y * width;
      const prevRow = row - width;
      let rowSum = 0;
      for (let x = x0; x < x1; x++) {
        const d = gray[row + x] - gray[prevRow + x];
        rowSum += d >= 0 ? d : -d;
      }
      const py = y & pMask;
      bagSumsY[py] += rowSum;
      bagCountsY[py] += cols;
    }
  }
  return [strongestPhase(bagSumsX, bagCountsX, period), strongestPhase(bagSumsY, bagCountsY, period)];
}

async function generateBlockArtifactGrid(image, options) {
  const period = [4, 16].includes(options?.gridSize) ? options.gridSize : 8;
  const phaseMap = options?.gridView === "phase";
  const { data, width, height } = image;
  const len = width * height;
  const gray = new Float32Array(len);
  for (let i = 0, p = 0; p < len; i += 4, p++) {
    gray[p] = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
  }
  const manualPhase = Number.isInteger(options?.gridPhase) && options.gridPhase >= 0 && options.gridPhase < period
    ? options.gridPhase : null;
  const phases = blockGridPhases(gray, width, 0, 0, width, height, period);
  const offsetX = manualPhase ?? phases[0].phase;
  const offsetY = manualPhase ?? phases[1].phase;
  const detected = offsetX !== null || offsetY !== null;
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext("2d");
  ctx.drawImage(image.canvas, 0, 0);
  if (phaseMap) {
    ctx.fillStyle = "rgba(0, 0, 0, 0.7)";
    ctx.fillRect(0, 0, width, height);
  }
  const regions = [];
  let measured = 0, mismatched = 0;
  const size = 32;

  if (detected) {
    const matchRects = [];
    const mismatchRects = [];
    for (let y = 0; y < height; y += size) {
      const stepY = Math.min(size, height - y);
      for (let x = 0; x < width; x += size) {
        const stepX = Math.min(size, width - x);
        const [lx, ly] = blockGridPhases(gray, width, x, y, x + stepX, y + stepY, period);
        const mx = lx.phase !== null && offsetX !== null;
        const my = ly.phase !== null && offsetY !== null;
        if (!mx && !my) continue;
        const differs = (mx && lx.phase !== offsetX) || (my && ly.phase !== offsetY);
        measured++;
        if (phaseMap) {
          const scale = 255 / (period - 1);
          ctx.fillStyle = `rgba(${Math.round((lx.phase ?? 0) * scale)}, ${Math.round((ly.phase ?? 0) * scale)}, 120, 0.85)`;
          ctx.fillRect(x, y, stepX, stepY);
        }
        if (differs) {
          mismatched++;
          if (regions.length < 24) regions.push({ x, y, phase_x: lx.phase, phase_y: ly.phase });
          mismatchRects.push(x, y, stepX, stepY);
        } else {
          matchRects.push(x, y, stepX, stepY);
        }
      }
    }
    if (!phaseMap && matchRects.length) {
      ctx.fillStyle = "rgba(16, 185, 129, 0.16)";
      for (let i = 0; i < matchRects.length; i += 4) ctx.fillRect(matchRects[i], matchRects[i + 1], matchRects[i + 2], matchRects[i + 3]);
    }
    if (!phaseMap && mismatchRects.length) {
      ctx.fillStyle = "rgba(244, 63, 94, 0.40)";
      for (let i = 0; i < mismatchRects.length; i += 4) ctx.fillRect(mismatchRects[i], mismatchRects[i + 1], mismatchRects[i + 2], mismatchRects[i + 3]);
    }
    ctx.strokeStyle = "rgba(255, 255, 255, 0.22)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    if (!phaseMap && offsetX !== null) for (let x = offsetX || period; x < width; x += period) {
      ctx.moveTo(x, 0); ctx.lineTo(x, height);
    }
    if (!phaseMap && offsetY !== null) for (let y = offsetY || period; y < height; y += period) {
      ctx.moveTo(0, y); ctx.lineTo(width, y);
    }
    ctx.stroke();
  }

  return {
    blob: await canvas.convertToBlob({ type: "image/png" }),
    metrics: {
      available: true,
      phase_measured: detected,
      grid_spacing: period,
      grid_phase: manualPhase ?? "auto",
      view: phaseMap ? "Local phase map" : "Grid overlay",
      regions,
      offset_x: offsetX,
      offset_y: offsetY,
      strength: phases.some(phase => phase.strength !== null)
        ? +Math.max(phases[0].strength ?? 0, phases[1].strength ?? 0).toFixed(3) : null,
      mismatched_blocks_pct: measured ? 100 * mismatched / measured : null,
      measured_blocks: measured,
    },
  };
}

// ---------------------------------------------------------------------------
// 4. JPEG Ghost Sweep & Discrepancy Detection
// ---------------------------------------------------------------------------

async function generateJpegGhost(image, sourceQuality, onProgress = () => {}, range = {}) {
  const { canvas, width, height, data } = image;
  const size = 16;
  if (width < size || height < size) return unavailable("JPEG quality sweeps require a complete 16 × 16 block.");
  const estimatedQuality = Number.isFinite(sourceQuality) ? sourceQuality : null;
  const custom = [range.min, range.max, range.step].some(Number.isFinite);
  const levels = [];
  if (custom) {
    const min = Number.isFinite(range.min) ? range.min : 10;
    const max = Number.isFinite(range.max) ? range.max : estimatedQuality ?? 100;
    const step = Number.isFinite(range.step) ? range.step : 5;
    if (![min, max, step].every(Number.isInteger) || min < 1 || max > 100 || step < 1 || step > 25 || max - min < 2 * step) {
      return unavailable("Choose a JPEG Ghost range from Q1 to Q100 with at least three sampled qualities.");
    }
    for (let quality = min; quality <= max; quality += step) levels.push(quality);
    if (estimatedQuality !== null && levels[1] >= estimatedQuality) {
      return unavailable("The JPEG Ghost range needs an interior sample below the source quality estimate.");
    }
  } else {
    levels.push(...Array.from({ length: 19 }, (_, i) => 10 + i * 5)
      .filter(quality => estimatedQuality === null || quality < estimatedQuality));
    if (estimatedQuality !== null) {
      if (levels.length < 2) levels.unshift(...[1, 5].filter(quality => quality < estimatedQuality));
      levels.push(estimatedQuality);
      if (levels.length < 3) levels.push(...[5, 10, 15].filter(quality => quality > estimatedQuality).slice(0, 3 - levels.length));
    }
  }
  if (range.view === "quality") {
    const output = new OffscreenCanvas(width, height);
    const context = output.getContext("2d");
    context.drawImage(canvas, 0, 0);
    context.fillStyle = "rgba(0, 0, 0, 0.72)";
    context.fillRect(0, 0, width, height);
    const palette = range.palette && range.palette !== "default" ? range.palette : "viridis";
    const colors = heatmapColors(palette);
    const histogram = {};
    let blocksWithMinima = 0;
    const measuredBlocks = Math.floor(width / size) * Math.floor(height / size);
    let done = 0;
    await scanGhostLane({
      canvas, data, width, height, levels, size, sourceQuality: estimatedQuality,
      offsets: [[0, 0]], lane: 0, count: 1,
      onQualityMap(dips, columns) {
        for (let index = 0; index < dips.length; index++) {
          const quality = dips[index];
          if (!quality) continue;
          blocksWithMinima++;
          histogram[quality] = (histogram[quality] ?? 0) + 1;
          context.fillStyle = `rgb(${colors[Math.round(quality * 2.55)].join(",")})`;
          context.fillRect((index % columns) * size, Math.floor(index / columns) * size, size, size);
        }
      },
    }, () => onProgress(++done, levels.length));
    return {
      blob: await output.convertToBlob({ type: "image/png" }),
      metrics: {
        available: true,
        view: "Per-block quality map",
        palette,
        dominant_quality: estimatedQuality,
        browser_quality_levels: levels,
        tested_grid_offsets: [[0, 0]],
        measured_blocks: measuredBlocks,
        blocks_with_minima: blocksWithMinima,
        minimum_quality_histogram: histogram,
      },
    };
  }
  const testedOffsets = Array.from({ length: 64 }, (_, i) => [i % 8, Math.floor(i / 8)])
    .filter(([x, y]) => width - x >= size && height - y >= size);
  const measuredBlocks = testedOffsets.reduce((sum, [x, y]) =>
    sum + Math.floor((width - x) / size) * Math.floor((height - y) / size), 0);
  const params = { data, width, height, levels, size, sourceQuality: estimatedQuality, offsets: testedOffsets };
  const count = ghostLaneCount(width * height, globalThis.navigator);
  const largest = await runGhostScan(canvas, params, count, onProgress);

  const output = new OffscreenCanvas(width, height);
  const ctx = output.getContext("2d");
  ctx.drawImage(canvas, 0, 0);
  let candidateCenter = null;
  if (largest) {
    ctx.fillStyle = "rgba(250, 155, 44, 0.6)";
    const { x, y, columns, region } = largest;
    let centerX = 0, centerY = 0;
    for (const index of region) {
      const left = x + (index % columns) * size, top = y + Math.floor(index / columns) * size;
      ctx.fillRect(left, top, size, size);
      centerX += left + size / 2;
      centerY += top + size / 2;
    }
    candidateCenter = [centerX / (region.length * width), centerY / (region.length * height)];
  }
  return {
    blob: await output.convertToBlob({ type: "image/png" }),
    metrics: {
      available: true,
      dominant_quality: estimatedQuality,
      browser_quality_levels: levels,
      tested_grid_offsets: testedOffsets,
      candidate_grid_offset: largest ? [largest.x, largest.y] : null,
      candidate_center: candidateCenter,
      measured_blocks: measuredBlocks,
      foreign_quality: largest?.quality ?? null,
      largest_cluster: largest?.region.length ?? 0,
      mean_dip_depth: largest?.meanDepth ?? null,
    },
  };
}

async function runGhostScan(canvas, params, count, onProgress) {
  const total = (params.offsets?.length ?? 64) * (params.levels?.length ?? 0);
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
    if (a + b > 0) {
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
  // Fused bottom-up row-major sweep with a (size + 1)-row ring buffer avoids
  // column-strided cache/TLB thrashing while producing identical 32-bit hashes.
  const ringRows = size + 1;
  const ring = new Uint32Array(ringRows * width);
  const colHash = new Uint32Array(width);
  const shift = size - 1;

  for (let y = height - 1; y >= 0; y--) {
    const start = y * width;
    const curOff = (y % ringRows) * width;
    const hasOld = y + size < height;
    const oldOff = hasOld ? ((y + size) % ringRows) * width : 0;

    let rowHash = 0;
    for (let x = 0; x < shift; x++) {
      rowHash = Math.imul(rowHash, rowBase) + grayInt[start + x];
      ring[curOff + x] = rowHash;
    }
    if (hasOld) {
      for (let x = shift; x < width; x++) {
        rowHash = Math.imul(rowHash, rowBase) + grayInt[start + x];
        if (x >= size) rowHash -= Math.imul(grayInt[start + x - size], rowPower);
        const rh = rowHash >>> 0;
        ring[curOff + x] = rh;
        const ch = (Math.imul(colHash[x], columnBase) + rh - Math.imul(ring[oldOff + x], columnPower)) >>> 0;
        colHash[x] = ch;
        hashes[start + x - shift] = ch;
      }
    } else {
      for (let x = shift; x < width; x++) {
        rowHash = Math.imul(rowHash, rowBase) + grayInt[start + x];
        if (x >= size) rowHash -= Math.imul(grayInt[start + x - size], rowPower);
        const rh = rowHash >>> 0;
        ring[curOff + x] = rh;
        const ch = (Math.imul(colHash[x], columnBase) + rh) >>> 0;
        colHash[x] = ch;
        hashes[start + x - shift] = ch;
      }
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

  for (let y = 0; y < height; y++) {
    let rowSum = 0;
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
      sumInt[iBase + x + 1] = sumInt[prevBase + x + 1] + rowSum;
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

  const scanStep = showQuantized ? size : step;
  for (let y = 0; y + size <= height; y += scanStep) {
    for (let x = 0; x + size <= width; x += scanStep) {
      if (quantized) {
        paintQuantizedCloneBlock(quantized.data, width, sumInt, x, y, size, coefficients);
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

  const maxMatchError = Number.isFinite(options?.maxMatchError)
    ? Math.min(255, Math.max(0, options.maxMatchError)) : null;
  const minContrast = Number.isFinite(settings.minContrast) ? Math.max(0, Math.min(100, settings.minContrast)) : 0;
  const minSeparation = Number.isFinite(settings.minSeparation) ? Math.max(0, Math.min(250, settings.minSeparation)) : 0;
  const minPairs = Number.isFinite(settings.minPairs) ? Math.max(1, Math.min(50, settings.minPairs)) : 1;
  const groups = new Map();
  const approximateGroups = new Map();

  function blockContrast(x, y) {
    let min = 255, max = 0;
    const base = y * width + x;
    for (let dy = 0; dy < size; dy++) {
      const row = base + dy * width;
      for (let dx = 0; dx < size; dx++) {
        const v = grayInt[row + dx];
        if (v < min) min = v;
        if (v > max) max = v;
        if (max - min >= minContrast) return max - min;
      }
    }
    return max - min;
  }

  function recordMatch(x1, y1, x2, y2, exact, occurrences) {
    const dx = x2 - x1, dy = y2 - y1;
    const overlaps = Math.abs(dx) < size && Math.abs(dy) < size;
    if (!dx && !dy) return;
    if (minSeparation > 0 && Math.hypot(dx, dy) < minSeparation) return;
    if (minContrast > 0 && blockContrast(x1, y1) < minContrast) return;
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
    let distance = 0;
    if (exact) {
      const cornerOff = (size - 1) * width + size - 1;
      const midOff = (size >> 1) * width + (size >> 1);
      if (grayInt[sBase] !== grayInt[tBase]
          || grayInt[sBase + cornerOff] !== grayInt[tBase + cornerOff]
          || grayInt[sBase + midOff] !== grayInt[tBase + midOff]) {
        return;
      }
      for (let y = 0; y < size; y++) {
        const rowOff = y * width;
        const sr = sBase + rowOff, tr = tBase + rowOff;
        for (let x = 0; x < size; x++) {
          if (grayInt[sr + x] !== grayInt[tr + x]) return;
          distance += Math.abs(gray[sr + x] - gray[tr + x]);
        }
      }
    } else {
      let bias = 0;
      for (let y = 0; y < size; y++) {
        const rowOff = y * width;
        const sr = sBase + rowOff, tr = tBase + rowOff;
        for (let x = 0; x < size; x++) bias += gray[sr + x] - gray[tr + x];
      }
      bias *= invBlock;
      for (let y = 0; y < size; y++) {
        const rowOff = y * width;
        const sr = sBase + rowOff, tr = tBase + rowOff;
        for (let x = 0; x < size; x++) {
          distance += Math.abs(gray[sr + x] - gray[tr + x] - bias);
        }
      }
    }

    const error = distance * invBlock;
    if (!exact && maxMatchError !== null && error > maxMatchError) return;

    if (!group) {
      group = { dx: ndx, dy: ndy, overlaps, matches: new Map() };
      matchesByShift.set(key, group);
    }
    group.matches.set(index, { source: { x: sx, y: sy }, target: { x: tx, y: ty }, error, occurrences });
  }

  if (featCount) {
    const hashes = rollingBlockHashes(grayInt, width, height, size);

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
        // The descriptor pass already samples highly repeated patterns.
        if (!c || c > 12) continue;
        for (let f = htHead[slot]; f >= 0; f = featNext[f]) {
          recordMatch(featX[f], featY[f], x, y, true, c);
        }
      }
    }
  }

  const approximateBlocks = findApproximateClonePairs({
    sums: sumInt, width, height, size,
  }, (a, b, occurrences) => recordMatch(a % width, Math.floor(a / width), b % width, Math.floor(b / width), false, occurrences));

  const clusters = [];
  function collect(source, exact) {
    for (const group of source.values()) {
      const pairs = largestConnectedMatches(group.matches, width, height, exact ? step : 1, exact ? step * 2 : 4);
      if (pairs.length < minPairs) continue;
      const error = pairs.reduce((total, pair) => total + pair.error, 0) / pairs.length;
      const coherence = pairs.length / group.matches.size;
      const ambiguity = pairs.reduce((total, pair) => total + pair.occurrences, 0) / pairs.length;
      const score = pairs.length / ((1 + error) * Math.sqrt(Math.max(1, ambiguity - 1)));
      clusters.push({ dx: group.dx, dy: group.dy, overlaps: group.overlaps, pairs, coherence, error, exact, score });
    }
  }
  collect(groups, true);
  collect(approximateGroups, false);
  clusters.sort((a, b) => b.score - a.score);
  const limit = options?.showMore ? 24 : 8;
  const separated = clusters.filter(cluster => !cluster.overlaps);
  const overlapping = clusters.filter(cluster => cluster.overlaps);
  const localCount = Math.min(overlapping.length, Math.max(Math.floor(limit / 4), limit - separated.length));
  const selected = [...separated.slice(0, limit - localCount), ...overlapping.slice(0, localCount)];
  const maxDisplayedPairs = Number.isFinite(options?.maxDisplayedPairs)
    ? Math.min(5000, Math.max(1, Math.floor(options.maxDisplayedPairs))) : null;
  let remainingPairs = maxDisplayedPairs ?? Infinity;
  const shown = [];
  for (const cluster of selected) {
    if (remainingPairs <= 0) break;
    const pairs = cluster.pairs.slice(0, remainingPairs);
    shown.push({ ...cluster, pairs });
    remainingPairs -= pairs.length;
  }
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext("2d");
  context.drawImage(image.canvas, 0, 0);
  if (shown.length) {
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
  }

  return {
    blob: await canvas.convertToBlob({ type: "image/png" }),
    metrics: {
      ...metrics,
      approximate_blocks: approximateBlocks,
      matched_pairs: shown.reduce((total, cluster) => total + cluster.pairs.length, 0),
      clusters_count: shown.length,
      candidate_clusters: clusters.length,
      repeated_region_signal: selected.some(cluster => !cluster.overlaps &&
        (cluster.exact ? cluster.pairs.length >= 8 : cluster.pairs.length >= 30 && +cluster.error.toFixed(2) <= 3)),
      max_match_error: maxMatchError,
      max_displayed_pairs: maxDisplayedPairs,
      display_truncated: shown.reduce((total, cluster) => total + cluster.pairs.length, 0) <
        clusters.reduce((total, cluster) => total + cluster.pairs.length, 0),
      overlapping_clusters: shown.filter(cluster => cluster.overlaps).length,
      clusters: shown.map((cluster) => ({
        displacement_px: [cluster.dx, cluster.dy],
        candidate_matches: cluster.pairs.length,
        spatial_coherence: +cluster.coherence.toFixed(2),
        mean_luma_difference: +cluster.error.toFixed(2),
        match_type: cluster.overlaps ? "overlapping" : cluster.exact ? "exact" : "approximate",
      })),
    },
  };
}

async function generateDctAnalysis(jpegBytes, palette = "default") {
  let width, height, bxCount, byCount, energies;
  // (0,1), (1,0), (1,1), (2,0), (0,2) in JPEG zigzag order.
  const bandCoords = [1, 2, 4, 3, 5];
  const bandHists = bandCoords.map(() => new Map());
  const bandMax = new Uint32Array(bandCoords.length);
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
        const value = Math.abs(block[bandCoords[b]]);
        if (!value) continue;
        const hist = bandHists[b];
        hist.set(value, (hist.get(value) ?? 0) + 1);
        if (value > bandMax[b]) bandMax[b] = value;
        bandNonZero[b]++;
      }
    });
  } catch (error) {
    return unavailable(error.message);
  }

  const totalBlocks = bxCount * byCount;
  // Test candidate quantization periods q = 2..16 across low-frequency AC bands
  const periodicityScores = [];
  for (let q = 2; q <= 16; q++) {
    let weightedRatio = 0, samples = 0, supportingBands = 0;
    for (let b = 0; b < bandHists.length; b++) {
      const n = bandNonZero[b];
      if (!n) continue;
      const bins = Math.max(q, bandMax[b]);
      const onBins = Math.floor(bins / q);
      let onGrid = 0;
      for (const [value, count] of bandHists[b]) {
        if (value % q === 0) onGrid += count;
      }
      // Smooth each bin so an empty side yields a finite descriptive ratio.
      const ratio = (onGrid / onBins + 0.5) / ((n - onGrid) / (bins - onBins) + 0.5);
      if (n >= 300 && onGrid >= 80 && ratio >= 1.85) supportingBands++;
      weightedRatio += n * ratio;
      samples += n;
    }
    if (samples) periodicityScores.push({ period: q, ratio: +(weightedRatio / samples).toFixed(3), supporting_bands: supportingBands });
  }
  periodicityScores.sort((a, b) => b.ratio - a.ratio);
  const bestPeriod = periodicityScores[0];

  const scratch = energies.slice();
  const lowIdx = Math.floor(totalBlocks * 0.01);
  const highIdx = Math.floor(totalBlocks * 0.99);
  const pLow = selectKth(scratch, lowIdx, 0, totalBlocks - 1);
  let pHigh = highIdx > lowIdx ? selectKth(scratch, highIdx, lowIdx + 1, totalBlocks - 1) : scratch[highIdx];
  if (!pHigh) {
    for (let i = 0; i < totalBlocks; i++) if (scratch[i] > pHigh) pHigh = scratch[i];
  }
  const scale = pHigh > pLow ? 255 / (pHigh - pLow) : 0;

  const outCanvas = new OffscreenCanvas(width, height);
  const ctx = outCanvas.getContext("2d");
  const imgData = ctx.createImageData(width, height);
  const px = imgData.data;

  const colors = palette === "default" ? null : heatmapColors(palette);
  for (let by = 0; by < byCount; by++) {
    for (let bx = 0; bx < bxCount; bx++) {
      const e = energies[by * bxCount + bx];
      let val = scale ? Math.round((e - pLow) * scale) : 0;
      if (val < 0) val = 0;
      else if (val > 255) val = 255;
      const [r, g, b] = colors?.[val] ?? [FFT_COLOR_R[val], FFT_COLOR_G[val], FFT_COLOR_B[val]];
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
      palette,
      blocks_analyzed: totalBlocks,
      coefficient_source: "stored_quantized_ac",
      periodicity_bands_eligible: bandNonZero.filter(Boolean).length,
      leading_period: bestPeriod?.period ?? null,
      periodicity_ratio: bestPeriod?.ratio ?? null,
      periodicity_scores: periodicityScores,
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

async function compareThumbnailWorker(file, thumbnailBlob) {
  const [thumbnail, primary] = await Promise.all([
    createImageBitmap(thumbnailBlob),
    createImageBitmap(file),
  ]);
  try {
    return await alignThumbnailProof(thumbnail, primary);
  } finally {
    thumbnail.close();
    primary.close();
  }
}

async function portablePreviews(file, metadata, options) {
  const previews = [];
  const add = async (label, tool, meta, render) => {
    try {
      const blob = await render();
      previews.push({ label, tool, ...meta, blob });
    } catch (error) {
      previews.push({ label, tool, ...meta, unavailableReason: error.message || String(error) });
    }
  };
  if (options.pca) await add("PC3 projection", "Color decomposition", {
    name: "pca_pc3_projection.png",
    category: "Color Decomposition",
    kind: "map",
    description: "Third principal component (lowest-variance RGB direction), stretched between the 0.5th and 99.5th percentiles. Useful for spotting noise or color-balance differences.",
  }, async () => (await generatePcaNoise(await loadPixels(file))).blob);
  if (options.ela) await add("Baseline ELA difference", "Error level analysis", {
    name: "baseline_ela_difference.png",
    category: "Recompression",
    kind: "difference",
    description: "Absolute RGB difference after browser JPEG recompression. Scene edges, contrast, and encoder behavior affect brightness.",
  }, async () => (await ela(file, metadata, true)).blob);
  if (options.thumbnailProof) await add("Thumbnail RGB difference", "Metadata", {
    name: "thumbnail_rgb_difference.png",
    category: "Metadata comparison",
    kind: "difference",
    description: "Unamplified absolute RGB difference between the aligned embedded thumbnail and the center-cropped primary image.",
  }, async () => {
    const bitmap = await createImageBitmap(options.thumbnailProof);
    try {
      const canvas = new OffscreenCanvas(1, 1);
      if (!renderThumbnailProofOverlay(canvas, bitmap, 100, "diff-raw")) throw new Error("Could not render thumbnail difference.");
      return canvas.convertToBlob({ type: "image/png" });
    } finally {
      bitmap.close();
    }
  });
  if (options.lsb) await add("RGB bit 0", "Steganography", {
    name: "rgb_bit0_plane.png",
    category: "Bit-Plane Analysis",
    kind: "map",
    description: "Least-significant bit (bit 0) extracted directly from stored PNG RGB scanlines, including samples beneath transparency.",
  }, async () => {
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
    if (key === "advanced-analysis") {
      const result = await advancedAnalysis(file, options);
      self.postMessage({ id, type: "result", result });
      return;
    }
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
      self.postMessage({ id, type: "result", evidence: result.blob, metrics: result.metrics });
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
    if (key === "statistical" || key === "jpeg-compression") {
      const metrics = {};
      const specs = key === "statistical" ? statisticalOutputs : jpegOutputs;
      const files = [];
      const startOutput = stage => self.postMessage({ id, type: "progress", output: specs[stage].name });
      const finishOutput = (stage, result, sample = {}) => {
        metrics[stage] = { ...sample, ...result.metrics };
        const spec = specs[stage];
        const file = {
          ...spec, blob: result.blob, comparable: spec.comparable ?? sample.comparable,
          ...(result.metrics?.view === "Per-block quality map" ? {
            label: "JPEG Ghost per-block quality map",
            description: "Strongest measured local recompression minimum for each complete 16 × 16 block at grid offset (0, 0). The selected palette runs from low to high quality. Dimmed blocks have no measured minimum.",
          } : null),
          unavailableReason: result.blob ? undefined : (result.metrics?.reason || "This check did not produce an output for the selected source."),
        };
        files.push(file);
        self.postMessage({ id, type: "progress", file, metrics });
      };

      const selectedStage = Object.keys(specs).find(stage => specs[stage].name === options?.outputName);
      const runs = stage => !selectedStage || selectedStage === stage;

      if (key === "statistical") {
        const image = await loadPixels(file);
        if (!selectedStage) Object.assign(metrics, statistics(image), { resampled: false });
        startOutput(selectedStage ?? "fft");
        const windowType = ["hamming", "none"].includes(options?.fftWindow) ? options.fftWindow : "hann";
        const spectrum = await generate2DFftSpectrum(image, true, windowType, selectedStage, options?.fftPalette).catch(unavailableFromError);
        finishOutput(selectedStage ?? "fft", spectrum);
        if (!selectedStage) {
          for (const stage of ["radial", "directional", "local"]) {
            startOutput(stage);
            finishOutput(stage, spectrum.views?.[stage] ?? unavailable("The Fourier transform is unavailable."));
          }
          metrics.pca = pcaMetrics(solvePcaStats(image.data, image.width * image.height));

          try {
            const truecolorPng = metadata.format === "PNG" && await pngHasSupportedBitDepth(file);
            const storedPng = truecolorPng ? await readHiddenPng(file, { storedSamples: true }) : null;
            const lsbSample = storedPng ? nativeSampleMetrics({ ...storedPng, sourceWidth: storedPng.width, sourceHeight: storedPng.height }, metadata) : {};
            const lsb = storedPng ? generateLsbStego(storedPng) : unavailable("LSB statistics require an 8-bit truecolor PNG.");
            metrics.lsb = { ...lsbSample, ...lsb.metrics };
          } catch (error) {
            metrics.lsb = unavailableFromError(error).metrics;
          }
        }
      } else {
        const jpeg = metadata.format === "JPEG";
        if (jpeg) startOutput(selectedStage ?? "bag");
        const jpegBytes = jpeg ? file.arrayBuffer().then(buffer => new Uint8Array(buffer)) : null;
        const { native, decodeFailure } = jpeg ? await jpegBytes
          .then(async bytes => ({ native: await loadPixels(jpegWithoutExif(bytes), true) }))
          .catch(error => ({ decodeFailure: unavailableFromError(error) })) : {};
        const sample = native ? nativeSampleMetrics(native, metadata) : {};
        if (runs("bag")) finishOutput("bag", native ? await generateBlockArtifactGrid(native, options).catch(unavailableFromError)
          : decodeFailure ?? unavailable("JPEG block grid analysis requires a JPEG source."), sample);
        if (runs("dct")) {
          if (jpeg) startOutput("dct");
          finishOutput("dct", jpeg ? await jpegBytes.then(bytes => generateDctAnalysis(bytes, options?.dctPalette)).catch(unavailableFromError)
            : unavailable("8×8 DCT periodicity analysis requires a JPEG source."), sample);
        }
        for (const ghostStage of ["ghost", "ghostQuality"]) {
          if (!runs(ghostStage) || (options?.skipGhost && jpeg)) continue;
          if (jpeg) startOutput(ghostStage);
          let lastUpdate = 0;
          const reportSweep = (done, total) => {
            const now = performance.now();
            if (done !== 1 && done !== total && now - lastUpdate < 500) return;
            lastUpdate = now;
            self.postMessage({ id, type: "progress", sweep: { done, total } });
          };
          const ghost = native ? await generateJpegGhost(native, metadata.jpeg_structure?.estimated_quality, reportSweep, { ...options?.ghostRange, view: ghostStage === "ghostQuality" ? "quality" : "cluster" }).catch(unavailableFromError)
            : decodeFailure ?? unavailable("JPEG ghost analysis requires a JPEG source.");
          finishOutput(ghostStage, ghost, sample);
        }
        if (!selectedStage && options?.skipGhost && jpeg) {
          metrics.ghost = { status: "not_run", reason: "The sweep starts when its subtab opens." };
          metrics.ghostQuality = { status: "not_run", reason: "The quality map starts when its subtab opens." };
        }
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
