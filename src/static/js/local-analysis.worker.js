import { cloneSettings } from "./clone-settings.js";
async function loadPixels(file, maxSide = 1800, native = false) {
  const bitmap = await createImageBitmap(file, native ? {
    imageOrientation: "none", colorSpaceConversion: "none", premultiplyAlpha: "none",
  } : undefined);
  try {
    const { width: sourceWidth, height: sourceHeight } = bitmap;
    const scale = Math.min(1, maxSide / Math.max(sourceWidth, sourceHeight));
    const width = native ? Math.min(maxSide, sourceWidth) : Math.max(1, Math.round(sourceWidth * scale));
    const height = native ? Math.min(maxSide, sourceHeight) : Math.max(1, Math.round(sourceHeight * scale));
    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (native) context.drawImage(bitmap, 0, 0);
    else context.drawImage(bitmap, 0, 0, width, height);
    return { canvas, width, height, sourceWidth, sourceHeight, data: context.getImageData(0, 0, width, height).data };
  } finally {
    bitmap.close();
  }
}

function statistics({ data, width, height }) {
  const hist = [new Uint32Array(256), new Uint32Array(256), new Uint32Array(256), new Uint32Array(256)];
  const sums = [0, 0, 0];
  const squares = [0, 0, 0];
  const pair = [0, 0, 0];
  let pixels = 0;
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i], g = data[i + 1], b = data[i + 2];
    hist[0][r]++; hist[1][g]++; hist[2][b]++;
    const y = Math.max(0, Math.min(255, Math.round(0.2126 * r + 0.7152 * g + 0.0722 * b)));
    hist[3][y]++;
    sums[0] += r; sums[1] += g; sums[2] += b;
    squares[0] += r * r; squares[1] += g * g; squares[2] += b * b;
    pair[0] += r * g; pair[1] += r * b; pair[2] += g * b;
    pixels++;
  }
  const entropy = (counts) => {
    let result = 0;
    for (const count of counts) if (count) {
      const p = count / pixels;
      result -= p * Math.log2(p);
    }
    return result;
  };
  const means = sums.map((sum) => sum / pixels);
  const variances = squares.map((sum, channel) => Math.max(0, sum / pixels - means[channel] ** 2));
  const correlations = pair.map((sum, index) => {
    const left = index === 2 ? 1 : 0;
    const right = index === 0 ? 1 : 2;
    const covariance = sum / pixels - means[left] * means[right];
    const denominator = Math.sqrt(variances[left] * variances[right]);
    return denominator ? Math.max(-1, Math.min(1, covariance / denominator)) : null;
  });
  const lumaValues = hist[3];
  const p95Rank = Math.ceil(pixels * 0.95);
  let cumulative = 0, p95 = 255;
  for (let i = 0; i < 256; i++) { cumulative += lumaValues[i]; if (cumulative >= p95Rank) { p95 = i; break; } }
  let edgeDifference = 0, edgeSamples = 0;
  const step = Math.max(1, Math.floor(Math.min(width, height) / 512));
  const luma = (index) => 0.2126 * data[index] + 0.7152 * data[index + 1] + 0.0722 * data[index + 2];
  for (let y = 0; y < height; y += step) for (let x = 0; x < width; x += step) {
    const index = (y * width + x) * 4;
    const current = luma(index);
    if (x >= step) { edgeDifference += Math.abs(current - luma(index - step * 4)); edgeSamples++; }
    if (y >= step) { edgeDifference += Math.abs(current - luma(index - step * width * 4)); edgeSamples++; }
  }
  return {
    analyzed_width: width,
    analyzed_height: height,
    analyzed_pixels: pixels,
    includes_transparent_pixels: hasTransparency(data),
    entropy_bits: { red: entropy(hist[0]), green: entropy(hist[1]), blue: entropy(hist[2]), luminance: entropy(hist[3]) },
    channel_means: { red: means[0], green: means[1], blue: means[2] },
    channel_stddev: { red: Math.sqrt(variances[0]), green: Math.sqrt(variances[1]), blue: Math.sqrt(variances[2]) },
    channel_correlations: { red_green: correlations[0], red_blue: correlations[1], green_blue: correlations[2] },
    luminance_p95: p95,
    mean_neighbor_difference: edgeSamples ? edgeDifference / edgeSamples : 0,
    note: "Descriptive image statistics only; these measurements do not classify authenticity.",
  };
}

function hasTransparency(data) {
  for (let i = 3; i < data.length; i += 4) if (data[i] !== 255) return true;
  return false;
}

async function ela(file, metadata = {}) {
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
  const encoded = await canvas.convertToBlob({ type: "image/jpeg", quality });
  if (encoded.type !== "image/jpeg") throw new Error("The browser did not produce a JPEG for recompression analysis.");
  const recompressed = await createImageBitmap(encoded);
  const second = new OffscreenCanvas(width, height);
  const context = second.getContext("2d", { willReadFrequently: true });
  context.drawImage(recompressed, 0, 0, width, height);
  recompressed.close();
  const changed = context.getImageData(0, 0, width, height).data;
  const deltas = new Uint8ClampedArray(original.length);
  let total = 0;
  const values = new Uint8Array(width * height);
  const histogram = new Uint32Array(256);
  for (let i = 0, p = 0; i < original.length; i += 4, p++) {
    const sum = Math.abs(original[i] - changed[i]) + Math.abs(original[i + 1] - changed[i + 1]) + Math.abs(original[i + 2] - changed[i + 2]);
    const delta = Math.round(sum / 3);
    values[p] = delta;
    histogram[delta]++;
    total += sum;
  }
  let cumulative = 0, p95 = 0;
  const p95Rank = Math.ceil(values.length * 0.95);
  for (let index = 0; index < histogram.length; index++) {
    cumulative += histogram[index];
    if (cumulative >= p95Rank) { p95 = index; break; }
  }
  const scale = p95 > 0 ? 255 / p95 : 1;
  for (let p = 0, i = 0; p < values.length; p++, i += 4) {
    const shade = Math.max(0, Math.min(255, Math.round(values[p] * scale)));
    deltas[i] = shade; deltas[i + 1] = shade; deltas[i + 2] = shade; deltas[i + 3] = 255;
  }
  const proof = new ImageData(deltas, width, height);
  const output = new OffscreenCanvas(width, height);
  output.getContext("2d").putImageData(proof, 0, 0);
  return {
    metrics: { ...metrics, mean_difference: total / (values.length * 3), p95_difference: p95 },
    evidence: await output.convertToBlob({ type: "image/png" }),
  };
}

function grayResidual(image) {
  const { data, width, height } = image;
  const gray = new Float32Array(width * height);
  for (let p = 0, i = 0; p < gray.length; p++, i += 4) gray[p] = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
  const residual = new Float32Array(gray.length);
  for (let y = 1; y < height - 1; y++) for (let x = 1; x < width - 1; x++) {
    const p = y * width + x;
    const mean = (gray[p - width - 1] + gray[p - width] + gray[p - width + 1] + gray[p - 1] + gray[p] + gray[p + 1] + gray[p + width - 1] + gray[p + width] + gray[p + width + 1]) / 9;
    residual[p] = gray[p] - mean;
  }
  return residual;
}

function correlation(a, b, width, height, x0 = 0, y0 = 0, x1 = width, y1 = height) {
  let sumA = 0, sumB = 0, count = 0;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { const p = y * width + x; sumA += a[p]; sumB += b[p]; count++; }
  const meanA = sumA / count, meanB = sumB / count;
  let cov = 0, va = 0, vb = 0;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { const p = y * width + x, da = a[p] - meanA, db = b[p] - meanB; cov += da * db; va += da * da; vb += db * db; }
  return va > 1e-10 && vb > 1e-10
    ? Math.max(-1, Math.min(1, cov / Math.sqrt(va * vb))) : null;
}

async function prnu(file, references = []) {
  if (!references.length) return { metrics: { available: false, reason: "Add one or more reference images to compare high-pass residuals." } };
  const suspect = await loadPixels(file, 1000);
  if (hasTransparency(suspect.data)) {
    return { metrics: { available: false, reason: "Reference residuals require opaque pixels in the target." } };
  }
  const usable = [];
  const selected = references.slice(0, 6);
  for (const ref of selected) {
    const image = await loadPixels(ref, 1000).catch(() => null);
    if (image?.sourceWidth === suspect.sourceWidth && image.sourceHeight === suspect.sourceHeight && !hasTransparency(image.data)) {
      usable.push(grayResidual(image));
    }
  }
  if (!usable.length) return { metrics: { available: false, reason: "None of the selected files decoded to opaque images with the target’s dimensions." } };
  const noise = grayResidual(suspect);
  const pattern = new Float32Array(noise.length);
  for (const residual of usable) for (let p = 0; p < pattern.length; p++) pattern[p] += residual[p] / usable.length;
  const global = correlation(noise, pattern, suspect.width, suspect.height);
  const tile = 128, nx = Math.floor(suspect.width / tile), ny = Math.floor(suspect.height / tile);
  const values = [];
  for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) values.push({ x, y, value: correlation(noise, pattern, suspect.width, suspect.height, x * tile, y * tile, (x + 1) * tile, (y + 1) * tile) });
  const measured = values.filter(({ value }) => value !== null);
  const sorted = measured.map(({ value }) => value).sort((a, b) => a - b);
  const median = sorted.length ? (sorted[Math.floor((sorted.length - 1) / 2)] + sorted[Math.floor(sorted.length / 2)]) / 2 : null;
  let evidence;
  if (measured.length) {
    const canvas = new OffscreenCanvas(suspect.width, suspect.height);
    const ctx = canvas.getContext("2d");
    ctx.drawImage(suspect.canvas, 0, 0);
    for (const { x, y, value } of measured) {
      const color = value < 0 ? "230, 135, 50" : "65, 165, 255";
      ctx.fillStyle = `rgba(${color}, ${0.65 * Math.abs(value)})`;
      ctx.fillRect(x * tile, y * tile, tile, tile);
    }
    evidence = await canvas.convertToBlob({ type: "image/png" });
  }
  return {
    metrics: {
      global_correlation: global,
      tile_correlation_median: median,
      references_used: usable.length,
      findings: [
        `Compared ${usable.length} of ${selected.length} selected reference images using a 3×3 high-pass residual.`,
        global !== null ? `Global residual correlation: ${global.toFixed(4)}.` : "Global correlation is undefined because a residual is constant.",
        median !== null ? `Median correlation: ${median.toFixed(4)} across ${measured.length} measured tiles. Orange indicates negative correlation and blue indicates positive correlation. Opacity represents magnitude from 0 to 1.` : "No measurable 128 px tile correlations.",
      ],
      limitations: ["References must already be spatially aligned. The residuals include scene detail and cannot identify the camera or establish manipulation."]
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
  const image = await loadPixels(file, 900);
  const { data, width, height } = image;
  if (hasTransparency(data)) {
    findings.push("Candidate shadow vectors require an opaque image.");
    return { metrics: { available: Boolean(sun), reason: findings[1], findings, solar_position: sun } };
  }
  const gray = new Uint8Array(width * height);
  for (let p = 0, i = 0; p < gray.length; p++, i += 4) gray[p] = Math.round(0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]);
  const radius = 30, stride = width + 1, integral = new Float64Array((width + 1) * (height + 1));
  for (let y = 1; y <= height; y++) { let row = 0; for (let x = 1; x <= width; x++) { row += gray[(y - 1) * width + x - 1]; integral[y * stride + x] = integral[(y - 1) * stride + x] + row; } }
  const darker = new Int16Array(gray.length), bright = new Uint8Array(gray.length), darknessValues = [];
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const x0 = Math.max(0, x - radius), x1 = Math.min(width, x + radius + 1), y0 = Math.max(0, y - radius), y1 = Math.min(height, y + radius + 1);
    const sum = integral[y1 * stride + x1] - integral[y0 * stride + x1] - integral[y1 * stride + x0] + integral[y0 * stride + x0];
    const mean = sum / ((x1 - x0) * (y1 - y0)), p = y * width + x;
    darker[p] = Math.round(mean - gray[p]); darknessValues.push(darker[p]);
    const localR = 15, bx0 = Math.max(0, x - localR), bx1 = Math.min(width, x + localR + 1), by0 = Math.max(0, y - localR), by1 = Math.min(height, y + localR + 1);
    const localSum = integral[by1 * stride + bx1] - integral[by0 * stride + bx1] - integral[by1 * stride + bx0] + integral[by0 * stride + bx0];
    bright[p] = gray[p] > localSum / ((bx1 - bx0) * (by1 - by0)) + 25 ? 1 : 0;
  }
  darknessValues.sort((a, b) => a - b);
  const darknessThreshold = darknessValues[Math.floor(darknessValues.length * 0.88)] || 0;
  const mask = new Uint8Array(gray.length); for (let p = 0; p < mask.length; p++) mask[p] = darker[p] > Math.max(0, darknessThreshold) ? 1 : 0;
  const components = (source) => {
    const seen = new Uint8Array(source.length), queue = new Uint32Array(source.length), output = [];
    const minArea = Math.max(150, Math.floor(0.0015 * source.length));
    for (let start = 0; start < source.length; start++) {
      if (!source[start] || seen[start]) continue;
      let head = 0, tail = 0; queue[tail++] = start; seen[start] = 1;
      let minX = width, minY = height, maxX = 0, maxY = 0, sumX = 0, sumY = 0, sumVal = 0, area = 0;
      while (head < tail) {
        const p = queue[head++], x = p % width, y = Math.floor(p / width); area++; sumX += x; sumY += y; sumVal += gray[p]; minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y);
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const nx = x + dx, ny = y + dy, np = ny * width + nx; if (nx >= 0 && ny >= 0 && nx < width && ny < height && source[np] && !seen[np]) { seen[np] = 1; queue[tail++] = np; } }
      }
      if (area >= minArea) output.push({ x: sumX / area, y: sumY / area, area, w: maxX - minX + 1, h: maxY - minY + 1, mean: sumVal / area });
    }
    return output;
  };
  const darkRegions = components(mask), brightRegions = components(bright), diagonal = Math.hypot(width, height), vectors = [];
  for (const dark of darkRegions) {
    if (Math.max(dark.w, dark.h) / Math.max(1, Math.min(dark.w, dark.h)) < 1.4) continue;
    let nearest = null, nearestDistance = Infinity;
    for (const lit of brightRegions) { const d = Math.hypot(lit.x - dark.x, lit.y - dark.y); if (d < nearestDistance && d > 0 && d < diagonal * 0.5 && lit.mean > dark.mean) { nearest = lit; nearestDistance = d; } }
    if (!nearest || nearestDistance < diagonal * 0.03) continue;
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

function generate2DFftSpectrum(image) {
  const N = 512;
  const log2N = 9;
  const { data, width, height } = image;

  const srcX = Math.max(0, Math.floor((width - N) / 2));
  const srcY = Math.max(0, Math.floor((height - N) / 2));
  const cropW = Math.min(width, N);
  const cropH = Math.min(height, N);

  const re = new Float32Array(N * N);
  const im = new Float32Array(N * N);

  let lumaSum = 0;
  let sampleCount = 0;
  for (let y = 0; y < cropH; y++) {
    for (let x = 0; x < cropW; x++) {
      const idx = ((srcY + y) * width + (srcX + x)) * 4;
      lumaSum += 0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2];
      sampleCount++;
    }
  }
  const meanLuma = sampleCount ? lumaSum / sampleCount : 128;

  for (let y = 0; y < cropH; y++) {
    const wy = cropH < 3 ? 1 : 0.5 * (1 - Math.cos((2 * Math.PI * y) / (cropH - 1)));
    for (let x = 0; x < cropW; x++) {
      const wx = cropW < 3 ? 1 : 0.5 * (1 - Math.cos((2 * Math.PI * x) / (cropW - 1)));
      const idx = ((srcY + y) * width + (srcX + x)) * 4;
      const luma = 0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2];
      re[y * N + x] = (luma - meanLuma) * wx * wy;
    }
  }

  const bitRev = new Uint32Array(N);
  for (let i = 0; i < N; i++) {
    let rev = 0;
    for (let j = 0; j < log2N; j++) if ((i >> j) & 1) rev |= (1 << (log2N - 1 - j));
    bitRev[i] = rev;
  }
  const cosTable = new Float32Array(N / 2);
  const sinTable = new Float32Array(N / 2);
  for (let i = 0; i < N / 2; i++) {
    const angle = (-2 * Math.PI * i) / N;
    cosTable[i] = Math.cos(angle);
    sinTable[i] = Math.sin(angle);
  }

  function fft1d(offset, stride) {
    for (let i = 0; i < N; i++) {
      const j = bitRev[i];
      if (i < j) {
        const idxI = offset + i * stride;
        const idxJ = offset + j * stride;
        const tr = re[idxI]; re[idxI] = re[idxJ]; re[idxJ] = tr;
        const ti = im[idxI]; im[idxI] = im[idxJ]; im[idxJ] = ti;
      }
    }
    for (let len = 2; len <= N; len <<= 1) {
      const half = len >> 1;
      const step = N / len;
      for (let i = 0; i < N; i += len) {
        for (let j = 0; j < half; j++) {
          const k = j * step;
          const cos = cosTable[k];
          const sin = sinTable[k];
          const uIdx = offset + (i + j) * stride;
          const vIdx = offset + (i + j + half) * stride;
          const uRe = re[uIdx], uIm = im[uIdx];
          const vRe = re[vIdx], vIm = im[vIdx];
          const tRe = vRe * cos - vIm * sin;
          const tIm = vRe * sin + vIm * cos;
          re[uIdx] = uRe + tRe;
          im[uIdx] = uIm + tIm;
          re[vIdx] = uRe - tRe;
          im[vIdx] = uIm - tIm;
        }
      }
    }
  }

  for (let y = 0; y < N; y++) fft1d(y * N, 1);
  for (let x = 0; x < N; x++) fft1d(x, N);

  const halfN = N >> 1;
  const shiftedMag = new Float32Array(N * N);
  const magList = new Float32Array(N * N);

  for (let y = 0; y < N; y++) {
    const sy = (y + halfN) % N;
    for (let x = 0; x < N; x++) {
      const sx = (x + halfN) % N;
      const idx = y * N + x;
      const m = Math.log1p(Math.hypot(re[idx], im[idx]));
      shiftedMag[sy * N + sx] = m;
      magList[idx] = m;
    }
  }

  magList.sort();
  const pLow = magList[Math.floor(magList.length * 0.01)];
  const pHigh = magList[Math.floor(magList.length * 0.999)] || magList.at(-1);
  const denom = pHigh > pLow ? pHigh - pLow : 1;

  const maxR = halfN;
  const radialSum = new Float64Array(maxR);
  const radialCount = new Uint32Array(maxR);
  for (let y = 0; y < N; y++) {
    const dy = y - halfN;
    for (let x = 0; x < N; x++) {
      const dx = x - halfN;
      const r = Math.round(Math.hypot(dx, dy));
      if (r < maxR) {
        radialSum[r] += shiftedMag[y * N + x];
        radialCount[r]++;
      }
    }
  }
  const radialMean = new Float32Array(maxR);
  for (let r = 0; r < maxR; r++) {
    radialMean[r] = radialCount[r] ? radialSum[r] / radialCount[r] : 0;
  }

  let spikeCount = 0;
  for (let y = 0; y < N; y++) {
    const dy = y - halfN;
    for (let x = 0; x < N; x++) {
      const dx = x - halfN;
      const r = Math.round(Math.hypot(dx, dy));
      // Real-valued image data has mirrored FFT magnitudes. Count one side.
      if ((dy > 0 || (dy === 0 && dx > 0)) && r >= Math.floor(N / 6) && r < halfN - 5) {
        const baseline = radialMean[r];
        const position = y * N + x;
        const magnitude = shiftedMag[position];
        if (magnitude > baseline * 1.55 + 1.2 && magnitude > shiftedMag[position - 1] &&
            magnitude > shiftedMag[position + 1] && magnitude > shiftedMag[position - N] &&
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

  for (let i = 0, p = 0; i < shiftedMag.length; i++, p += 4) {
    const val = Math.max(0, Math.min(255, Math.round(255 * (shiftedMag[i] - pLow) / denom)));
    let r = 0, g = 0, b = 0;
    if (val < 80) {
      r = Math.round(val * 0.2);
      g = Math.round(val * 0.6);
      b = Math.round(val * 1.6);
    } else if (val < 180) {
      const t = (val - 80) / 100;
      r = Math.round(16 + t * 40);
      g = Math.round(48 + t * 180);
      b = Math.round(128 + t * 127);
    } else {
      const t = (val - 180) / 75;
      r = Math.round(56 + t * 199);
      g = Math.round(228 + t * 27);
      b = Math.round(255 - t * 40);
    }
    px[p] = r;
    px[p + 1] = g;
    px[p + 2] = b;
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
      sample_x: srcX,
      sample_y: srcY,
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

function generatePcaNoise(image, options = {}) {
  const { width, height } = image;
  const data = options.linearize ? Float32Array.from(image.data, (value, i) => {
    if (i % 4 === 3) return value;
    const v = value / 255;
    return 255 * (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  }) : image.data;
  const n = width * height;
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
  const cov = [
    [rr / Math.max(1, n - 1), rg / Math.max(1, n - 1), rb / Math.max(1, n - 1)],
    [rg / Math.max(1, n - 1), gg / Math.max(1, n - 1), gb / Math.max(1, n - 1)],
    [rb / Math.max(1, n - 1), gb / Math.max(1, n - 1), bb / Math.max(1, n - 1)]
  ];
  const eig = jacobi3(cov);
  const tot = eig.reduce((s, e) => s + Math.max(0, e.value), 0) || 1;
  const varPct = eig.map(e => +(100 * Math.max(0, e.value) / tot).toFixed(2));

  const [vr, vg, vb] = eig[Math.max(0, Math.min(2, (options.component || 3) - 1))].vector;
  const pc3Vals = new Float32Array(n);
  const R = 255 * Math.sqrt(3);
  const NB = 4096;
  const BW = (2 * R) / NB;
  const hst = new Uint32Array(NB);

  for (let o = 0, p = 0; o < data.length; o += 4, p++) {
    const pv = (data[o] - mr) * vr + (data[o + 1] - mg) * vg + (data[o + 2] - mb) * vb;
    const r = data[o] - mr, g = data[o + 1] - mg, b = data[o + 2] - mb;
    pc3Vals[p] = options.mode === "distance" ? Math.hypot(r - pv * vr, g - pv * vg, b - pv * vb) : pv;
    const bin = Math.floor((pc3Vals[p] + R) / BW);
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

  for (let p = 0, o = 0; p < n; p++, o += 4) {
    const projection = pc3Vals[p];
    const v = options.enhancement === "none" ? Math.max(0, Math.min(255, projection + (options.mode === "distance" ? 0 : 128))) : sc ? Math.max(0, Math.min(255, Math.round((projection - lo) * sc))) : 128;
    const reconstructed = [mr + projection * vr, mg + projection * vg, mb + projection * vb];
    for (let c = 0; c < 3; c++) {
      let value = options.mode === "component" ? reconstructed[c] : options.mode === "difference" ? Math.abs(data[o + c] - reconstructed[c]) : v;
      if (options.invert) value = 255 - value;
      px[o + c] = value;
    }
    px[o + 3] = image.data[o + 3];
  }
  ctx.putImageData(imgData, 0, 0);

  return outCanvas.convertToBlob({ type: "image/png" }).then(blob => ({
    blob,
    metrics: {
      eigenvalues: eig.map(e => +Math.max(0, e.value).toFixed(2)),
      variance_pct: varPct,
      eigenvectors: eig.map(e => e.vector.map(v => +v.toFixed(4))),
      mean_rgb: [mr, mg, mb].map(v => +v.toFixed(1)),
    }
  }));
}

// ---------------------------------------------------------------------------
// 3. JPEG 8x8 Block Artifact Grid (BAG)
// ---------------------------------------------------------------------------

function blockGridPhases(gray, width, x0, y0, x1, y1, threshold) {
  const sumsX = new Float64Array(8), countsX = new Uint32Array(8);
  const sumsY = new Float64Array(8), countsY = new Uint32Array(8);
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const index = y * width + x;
      if (x > x0) {
        sumsX[x % 8] += Math.abs(gray[index] - gray[index - 1]);
        countsX[x % 8]++;
      }
      if (y > y0) {
        sumsY[y % 8] += Math.abs(gray[index] - gray[index - width]);
        countsY[y % 8]++;
      }
    }
  }
  const strongest = (sums, counts) => {
    if (counts.includes(0)) return { phase: null, strength: 0 };
    const means = sums.map((sum, i) => sum / counts[i]);
    const peak = Math.max(...means);
    const phase = means.indexOf(peak);
    const baseline = (means.reduce((sum, mean) => sum + mean, 0) - peak) / 7;
    const strength = peak / Math.max(baseline, 0.5);
    return { phase: strength >= threshold ? phase : null, strength };
  };
  return [strongest(sumsX, countsX), strongest(sumsY, countsY)];
}

async function generateBlockArtifactGrid(image) {
  const { data, width, height } = image;
  if (width < 32 || height < 32) {
    return unavailable("An 8×8 grid comparison requires at least 32 × 32 pixels.");
  }
  const gray = new Float32Array(width * height);
  for (let i = 0, p = 0; i < data.length; i += 4, p++) {
    gray[p] = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
  }
  const phases = blockGridPhases(gray, width, 0, 0, width, height, 1.25);
  const [offsetX, offsetY] = phases.map(({ phase }) => phase);
  const detected = phases.some(({ phase }) => phase !== null);
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext("2d");
  ctx.drawImage(image.canvas, 0, 0);
  let measured = 0, mismatched = 0;
  const size = 32;

  if (detected) {
    for (let y = 0; y < height - 15; y += size) {
      for (let x = 0; x < width - 15; x += size) {
        const stepX = Math.min(size, width - x), stepY = Math.min(size, height - y);
        const local = blockGridPhases(gray, width, x, y, x + stepX, y + stepY, 1.55);
        const measuredAxes = local.filter(({ phase }, axis) => phase !== null && phases[axis].phase !== null);
        if (!measuredAxes.length) continue;
        const differs = local.some(({ phase }, axis) => phase !== null && phases[axis].phase !== null && phase !== phases[axis].phase);
        measured++;
        if (differs) mismatched++;
        ctx.fillStyle = differs ? "rgba(244, 63, 94, 0.40)" : "rgba(16, 185, 129, 0.16)";
        ctx.fillRect(x, y, stepX, stepY);
      }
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
      strength: +Math.max(...phases.map(({ strength }) => strength)).toFixed(3),
      mismatched_blocks_pct: measured ? +(100 * mismatched / measured).toFixed(1) : null,
      measured_blocks: measured,
    },
  };
}

// ---------------------------------------------------------------------------
// 4. JPEG Ghost Sweep & Discrepancy Detection
// ---------------------------------------------------------------------------

async function generateJpegGhost(image, sourceQuality) {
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
  const size = 16;
  const columns = Math.floor(width / size), rows = Math.floor(height / size);
  const blocks = columns * rows;
  const levels = [10, 15, 20, 25, 30, 35, 40, 45, 50, 55, 60, 65, 70, 75, 80, 85, 90, 95, 100]
    .filter((quality) => quality < sourceQuality);
  levels.push(sourceQuality);
  const errors = [];
  const recompressed = new OffscreenCanvas(width, height);
  const rechrome = recompressed.getContext("2d", { willReadFrequently: true });

  for (const quality of levels) {
    const blob = await canvas.convertToBlob({ type: "image/jpeg", quality: quality / 100 });
    const bitmap = await createImageBitmap(blob);
    try {
      rechrome.drawImage(bitmap, 0, 0);
    } finally {
      bitmap.close();
    }
    const pixels = rechrome.getImageData(0, 0, width, height).data;
    const byBlock = new Float32Array(blocks);
    for (let by = 0; by < rows; by++) {
      for (let bx = 0; bx < columns; bx++) {
        let error = 0;
        for (let y = by * size; y < (by + 1) * size; y++) {
          for (let x = bx * size; x < (bx + 1) * size; x++) {
            const index = (y * width + x) * 4;
            error += (data[index] - pixels[index]) ** 2 +
              (data[index + 1] - pixels[index + 1]) ** 2 + (data[index + 2] - pixels[index + 2]) ** 2;
          }
        }
        byBlock[by * columns + bx] = error / (3 * size * size);
      }
    }
    errors.push(byBlock);
  }

  // Use neighborhood minima across the sweep. Coincident minima at different
  // quality levels must not accumulate into the same connected region.
  const dips = new Uint8Array(blocks);
  for (let block = 0; block < blocks; block++) {
    let bestDepth = 0.18;
    for (let index = 1; index < levels.length - 1 && levels[index] <= sourceQuality - 10; index++) {
      const nearby = Math.min(errors[index - 1][block], errors[index + 1][block]);
      if (nearby < 0.5) continue;
      const depth = (nearby - errors[index][block]) / nearby;
      if (depth <= bestDepth) continue;
      bestDepth = depth;
      dips[block] = levels[index];
    }
  }

  const visited = new Uint8Array(blocks);
  let largest = [];
  for (let block = 0; block < blocks; block++) {
    const quality = dips[block];
    if (!quality || visited[block]) continue;
    const region = [block];
    visited[block] = 1;
    for (let head = 0; head < region.length; head++) {
      const at = region[head], x = at % columns, y = Math.floor(at / columns);
      const neighbors = [x ? at - 1 : -1, x + 1 < columns ? at + 1 : -1,
        y ? at - columns : -1, y + 1 < rows ? at + columns : -1];
      for (const index of neighbors) {
        if (index < 0 || visited[index] || dips[index] !== quality) continue;
        visited[index] = 1;
        region.push(index);
      }
    }
    if (region.length > largest.length) largest = region;
  }

  const quality = dips[largest[0]] || null;
  const suggested = largest.length >= 8;
  let blob = null;
  if (suggested) {
    const output = new OffscreenCanvas(width, height);
    const ctx = output.getContext("2d");
    ctx.drawImage(canvas, 0, 0);
    ctx.fillStyle = "rgba(250, 155, 44, 0.6)";
    for (const index of largest) ctx.fillRect((index % columns) * size, Math.floor(index / columns) * size, size, size);
    blob = await output.convertToBlob({ type: "image/png" });
  }
  return {
    blob,
    metrics: {
      available: true,
      dominant_quality: sourceQuality,
      foreign_quality: quality,
      largest_cluster: largest.length,
      foreign_cluster_detected: suggested,
    },
  };
}

// ---------------------------------------------------------------------------
// 5. LSB Bit-Plane Extraction & Chi-Square (χ²/dof) Stego Analysis
// ---------------------------------------------------------------------------

async function generateLsbStego(image) {
  const { data, width, height } = image;
  if (hasTransparency(data)) {
    return unavailable("Decoded pixels with transparency can change during canvas processing, so their original RGB bit planes are unavailable.");
  }
  const n = width * height;
  const outCanvas = new OffscreenCanvas(width, height);
  const ctx = outCanvas.getContext("2d");
  const imgData = ctx.createImageData(width, height);
  const px = imgData.data;

  const hist = new Uint32Array(256);
  let blueOnes = 0;

  for (let i = 0, o = 0; i < n; i++, o += 4) {
    const rLsb = (data[o] & 1) * 255;
    const gLsb = (data[o + 1] & 1) * 255;
    const bLsb = (data[o + 2] & 1) * 255;

    px[o] = rLsb;
    px[o + 1] = gLsb;
    px[o + 2] = bLsb;
    px[o + 3] = 255;

    const bVal = data[o + 2];
    hist[bVal]++;
    blueOnes += bVal & 1;
  }
  ctx.putImageData(imgData, 0, 0);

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
    blob: await outCanvas.convertToBlob({ type: "image/png" }),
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

function rollingBlockHashes(gray, width, height, size) {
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
      hash = Math.imul(hash, rowBase) + Math.round(gray[start + x]);
      if (x >= size) hash -= Math.imul(Math.round(gray[start + x - size]), rowPower);
      hashes[start + x] = hash;
    }
  }
  for (let x = size - 1; x < width; x++) {
    let hash = 0;
    for (let y = height - 1; y >= 0; y--) {
      const index = y * width + x;
      hash = Math.imul(hash, columnBase) + hashes[index];
      if (y + size < height) hash -= Math.imul(hashes[index + size * width], columnPower);
      hashes[index - size + 1] = hash;
    }
  }
  return hashes;
}

function largestConnectedMatches(matches, width, height, step) {
  const pending = new Map(matches);
  let largest = [];
  for (const [position, pair] of pending) {
    pending.delete(position);
    const region = [pair];
    for (let index = 0; index < region.length; index++) {
      const { x, y } = region[index].source;
      for (let dy = -step * 2; dy <= step * 2; dy += step) {
        for (let dx = -step * 2; dx <= step * 2; dx += step) {
          if (x + dx < 0 || x + dx >= width || y + dy < 0 || y + dy >= height) continue;
          const next = (y + dy) * width + x + dx;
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
  const gray = new Float32Array(n);
  for (let i = 0, p = 0; i < data.length; i += 4, p++) {
    gray[p] = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
  }

  const size = 16, step = 4;
  const features = [];
  for (let y = 0; y + size <= height; y += step) {
    for (let x = 0; x + size <= width; x += step) {
      const signature = new Int16Array(16);
      const cells = new Float32Array(16);
      let sum = 0, squares = 0;
      for (let cy = 0; cy < 4; cy++) {
        for (let cx = 0; cx < 4; cx++) {
          let value = 0;
          for (let dy = 0; dy < 4; dy++) {
            for (let dx = 0; dx < 4; dx++) value += gray[(y + cy * 4 + dy) * width + x + cx * 4 + dx];
          }
          value /= 16;
          cells[cy * 4 + cx] = value;
          sum += value;
          squares += value * value;
        }
      }
      const mean = sum / 16;
      let blockSquares = 0;
      for (let i = 0; i < size; i++) {
        for (let j = 0; j < size; j++) blockSquares += (gray[(y + i) * width + x + j] - mean) ** 2;
      }
      if (blockSquares / (size * size) < settings.detail) continue;
      for (let k = 0; k < 16; k++) signature[k] = Math.round((cells[k] - mean) / 2);
      features.push({ x, y, signature, approximate: squares / 16 - mean * mean >= 20 });
    }
  }

  const groups = new Map();
  function recordMatch(first, second, exact) {
    const dx = second.x - first.x, dy = second.y - first.y;
    if (dx * dx + dy * dy < 28 ** 2) return;
    const reverse = dx < 0 || (dx === 0 && dy < 0);
    const source = reverse ? second : first, target = reverse ? first : second;
    const key = reverse ? `${-dx},${-dy}` : `${dx},${dy}`;
    const index = source.y * width + source.x;
    let matches = groups.get(key);
    if (matches?.has(index)) return;

    let distance = 0, bias = 0;
    if (!exact) {
      for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
        bias += gray[(source.y + y) * width + source.x + x] - gray[(target.y + y) * width + target.x + x];
      }
      bias /= size * size;
    }
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      const a = gray[(source.y + y) * width + source.x + x], b = gray[(target.y + y) * width + target.x + x];
      distance += Math.abs(a - b - bias);
    }
    if (distance / (size * size) > (exact ? 0.5 : settings.difference)) return;

    if (!matches) {
      matches = new Map();
      groups.set(key, matches);
    }
    matches.set(index, { source, target });
  }

  if (features.length) {
    // Search every pixel for matching anchors. Sampling both sides on the same
    // four-pixel grid would miss exact translations off that grid.
    const hashSize = 8;
    const hashes = rollingBlockHashes(gray, width, height, hashSize);
    const anchors = new Map();
    for (const feature of features) {
      const hash = hashes[feature.y * width + feature.x];
      const same = anchors.get(hash);
      if (!same) anchors.set(hash, [feature]);
      else if (same.length <= 12) same.push(feature);
    }
    for (let y = 0; y + size <= height; y++) {
      for (let x = 0; x + size <= width; x++) {
        const same = anchors.get(hashes[y * width + x]);
        if (!same || same.length > 12) continue;
        for (const anchor of same) recordMatch(anchor, { x, y }, true);
      }
    }

    const candidates = features.filter(({ approximate }) => approximate);
    candidates.sort((a, b) => {
      for (let k = 0; k < 16; k++) if (a.signature[k] !== b.signature[k]) return a.signature[k] - b.signature[k];
      return 0;
    });
    for (let i = 0; i < candidates.length; i++) {
      const a = candidates[i];
      for (let j = i + 1; j < Math.min(candidates.length, i + 8); j++) {
        const b = candidates[j];
        let difference = 0;
        for (let k = 0; k < 16 && difference <= 4; k++) difference += Math.abs(a.signature[k] - b.signature[k]);
        if (difference <= 4) recordMatch(a, b, false);
      }
    }
  }

  const clusters = [];
  for (const [key, matches] of groups) {
    if (matches.size < settings.cluster) continue;
    const pairs = largestConnectedMatches(matches, width, height, step);
    if (pairs.length < settings.cluster) continue;
    clusters.push({ key, pairs, coherence: pairs.length / matches.size });
  }
  clusters.sort((a, b) => b.pairs.length - a.pairs.length);
  const shown = clusters.slice(0, 6);
  let blob = null;
  if (shown.length) {
    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext("2d");
    context.drawImage(image.canvas, 0, 0);
    const colors = ["#f43f5e", "#0ea5e9", "#eab308", "#10b981", "#a855f7", "#f97316"];
    for (const [i, cluster] of shown.entries()) {
      const mask = new OffscreenCanvas(width, height);
      const maskContext = mask.getContext("2d");
      maskContext.fillStyle = colors[i];
      for (const { source, target } of cluster.pairs) {
        maskContext.fillRect(source.x, source.y, size, size);
        maskContext.fillRect(target.x, target.y, size, size);
      }
      context.globalAlpha = 0.48;
      context.drawImage(mask, 0, 0);
    }
    blob = await canvas.convertToBlob({ type: "image/png" });
  }

  return {
    blob,
    metrics: {
      analyzed_width: width,
      analyzed_height: height,
      resampled: width !== sourceWidth || height !== sourceHeight,
      clone_settings: settings,
      candidate_blocks: features.length,
      matched_pairs: shown.reduce((total, cluster) => total + cluster.pairs.length, 0),
      clusters_count: shown.length,
      clusters: shown.map((cluster) => ({
        displacement_px: cluster.key.split(",").map(Number),
        candidate_matches: cluster.pairs.length,
        spatial_coherence: +cluster.coherence.toFixed(2),
      })),
      coherent_candidate: (shown[0]?.pairs.length || 0) >= 30,
    },
  };
}

function unavailable(reason) {
  return { metrics: { available: false, reason }, blob: null };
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

self.addEventListener("message", async (event) => {
  const { id, key, file, references, metadata = {}, options } = event.data || {};
  try {
    if (key === "pca-preview") {
      const result = await generatePcaNoise(await loadPixels(file, 1600), options);
      self.postMessage({ id, type: "result", evidence: result.blob });
      return;
    }
    if (key === "statistical") {
      const image = await loadPixels(file, 1600);
      const basicStats = statistics(image);
      const jpeg = metadata.format === "JPEG";
      const truecolorPng = metadata.format === "PNG" && await pngHasSupportedBitDepth(file);
      const native = jpeg || truecolorPng ? await loadPixels(file, 1600, true) : null;
      const [fftResult, pcaResult, bagResult, ghostResult, lsbResult] = await Promise.all([
        generate2DFftSpectrum(image),
        generatePcaNoise(image),
        jpeg ? generateBlockArtifactGrid(native) : unavailable("JPEG block grid analysis requires a JPEG source."),
        jpeg ? generateJpegGhost(native, metadata.jpeg_structure?.estimated_quality) : unavailable("JPEG ghost analysis requires a JPEG source."),
        truecolorPng ? generateLsbStego(native) : unavailable("Exact RGB bit planes require an 8-bit truecolor PNG."),
      ]);
      const sample = native ? nativeSampleMetrics(native, metadata) : {};

      const combinedMetrics = {
        ...basicStats,
        resampled: image.width !== image.sourceWidth || image.height !== image.sourceHeight,
        fft: fftResult.metrics,
        pca: pcaResult.metrics,
        bag: { ...sample, ...bagResult.metrics },
        ghost: { ...sample, ...ghostResult.metrics },
        lsb: { ...sample, ...lsbResult.metrics },
      };

      const evidenceSpecs = [
        {
          name: "browser_2d_fft_spectrum.png", label: "2D FFT Frequency Spectrum",
          category: "Frequency Analysis", kind: "spectrum", comparable: false,
          description: "Global frequency spectrum. Periodic peaks mark structure in the scene and are not by themselves evidence of manipulation.",
          blob: fftResult.blob, reason: fftResult.metrics?.reason,
        },
        {
          name: "browser_pca_pc3.png", label: "Third Principal Color Component (PC3)",
          category: "Color Decomposition", kind: "map", comparable: true,
          description: "Third principal color component, isolating weaker color variation and noise that the first two components hide.",
          blob: pcaResult.blob, reason: pcaResult.metrics?.reason,
        },
        {
          name: "browser_block_grid_map.png", label: "JPEG 8×8 Block Grid",
          category: "Compression Grid", kind: "map", comparable: sample.comparable,
          description: "Block-phase mismatch map. Deviations can indicate recompression or splicing, but textured scene regions can also vary.",
          blob: bagResult.blob, reason: bagResult.metrics?.reason,
        },
        {
          name: "browser_jpeg_ghost_map.png", label: "Lower-Quality JPEG Recompression Minima",
          category: "Recompression Analysis", kind: "map", comparable: sample.comparable,
          description: "Regions minimizing at a different JPEG quality than the source tables. Scene detail can produce similar minima.",
          blob: ghostResult.blob, reason: ghostResult.metrics?.reason,
        },
        {
          name: "browser_lsb_bitplane0.png", label: "RGB Least-Significant Bit Planes",
          category: "Bit-Plane Analysis", kind: "bitplane", comparable: sample.comparable,
          description: "Least-significant-bit planes. Structure can suggest embedding, but lossy compression and resampling also alter these bits.",
          blob: lsbResult.blob, reason: lsbResult.metrics?.reason,
        },
      ];
      self.postMessage({
        id,
        type: "result",
        metrics: combinedMetrics,
        evidence_files: evidenceSpecs.map(({ reason, ...file }) => ({
          ...file,
          unavailableReason: file.blob ? undefined : (reason || "This check did not produce an output for the selected source."),
        })),
      });
    } else if (key === "keypoint") {
      const image = await loadPixels(file, 900);
      const result = await generateSpatialCopyMove(image, options);
      self.postMessage({ id, type: "result", metrics: result.metrics, evidence: result.blob });
    } else if (key === "ela") {
      const result = await ela(file, metadata);
      self.postMessage({ id, type: "result", metrics: result.metrics, evidence: result.evidence });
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
