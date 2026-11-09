function loadPixels(file, maxSide = 1800) {
  return createImageBitmap(file).then((bitmap) => {
    const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext("2d", { willReadFrequently: true });
    context.drawImage(bitmap, 0, 0, width, height);
    bitmap.close();
    return { canvas, context, width, height, data: context.getImageData(0, 0, width, height).data };
  });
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
    return denominator ? covariance / denominator : 0;
  });
  const lumaValues = hist[3];
  const p95Rank = Math.ceil(pixels * 0.95);
  let cumulative = 0, p95 = 255;
  for (let i = 0; i < 256; i++) { cumulative += lumaValues[i]; if (cumulative >= p95Rank) { p95 = i; break; } }
  let edgeDifference = 0, edgeSamples = 0;
  const step = Math.max(1, Math.floor(Math.min(width, height) / 512));
  for (let y = step; y < height; y += step) for (let x = step; x < width; x += step) {
    const index = (y * width + x) * 4;
    const leftIndex = (y * width + (x - step)) * 4;
    const upIndex = ((y - step) * width + x) * 4;
    const current = 0.2126 * data[index] + 0.7152 * data[index + 1] + 0.0722 * data[index + 2];
    const left = 0.2126 * data[leftIndex] + 0.7152 * data[leftIndex + 1] + 0.0722 * data[leftIndex + 2];
    const up = 0.2126 * data[upIndex] + 0.7152 * data[upIndex + 1] + 0.0722 * data[upIndex + 2];
    edgeDifference += (Math.abs(current - left) + Math.abs(current - up)) / 2;
    edgeSamples++;
  }
  return {
    analyzed_width: width,
    analyzed_height: height,
    analyzed_pixels: pixels,
    entropy_bits: { red: entropy(hist[0]), green: entropy(hist[1]), blue: entropy(hist[2]), luminance: entropy(hist[3]) },
    channel_means: { red: means[0], green: means[1], blue: means[2] },
    channel_stddev: { red: Math.sqrt(variances[0]), green: Math.sqrt(variances[1]), blue: Math.sqrt(variances[2]) },
    channel_correlations: { red_green: correlations[0], red_blue: correlations[1], green_blue: correlations[2] },
    luminance_p95: p95,
    mean_neighbor_difference: edgeSamples ? edgeDifference / edgeSamples : 0,
    note: "Descriptive image statistics only; these measurements do not classify authenticity.",
  };
}

async function ela(file, quality = 0.9) {
  const { canvas, width, height, data: original } = await loadPixels(file);
  const encoded = await canvas.convertToBlob({ type: "image/jpeg", quality });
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
    const delta = Math.round((Math.abs(original[i] - changed[i]) + Math.abs(original[i + 1] - changed[i + 1]) + Math.abs(original[i + 2] - changed[i + 2])) / 3);
    values[p] = delta;
    histogram[delta]++;
    total += delta;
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
    metrics: { analyzed_width: width, analyzed_height: height, jpeg_quality: quality, mean_difference: total / values.length, p95_difference: p95 },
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
  return va && vb ? cov / Math.sqrt(va * vb) : 0;
}

async function prnu(file, references = []) {
  const suspect = await loadPixels(file, 1000);
  if (!references.length) return { metrics: { findings: ["PRNU is a reference comparison; add one or more same-camera reference frames to run it."], limitations: ["A single image cannot establish a camera sensor fingerprint."] } };
  const usable = [];
  for (const ref of references.slice(0, 6)) {
    const image = await loadPixels(ref, 1000);
    if (image.width === suspect.width && image.height === suspect.height) usable.push(grayResidual(image));
  }
  if (!usable.length) return { metrics: { findings: ["No reference image has the target's analyzed dimensions; local browser mode does not register/crop references."], limitations: ["PRNU comparisons require aligned, same-camera reference images. No comparison score was produced."] } };
  const noise = grayResidual(suspect);
  const pattern = new Float32Array(noise.length);
  for (const residual of usable) for (let p = 0; p < pattern.length; p++) pattern[p] += residual[p] / usable.length;
  const global = correlation(noise, pattern, suspect.width, suspect.height);
  const tile = 128, nx = Math.floor(suspect.width / tile), ny = Math.floor(suspect.height / tile);
  const values = [];
  for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) values.push({ x, y, value: correlation(noise, pattern, suspect.width, suspect.height, x * tile, y * tile, (x + 1) * tile, (y + 1) * tile) });
  const sorted = values.map((v) => v.value).sort((a, b) => a - b);
  const median = sorted.length ? sorted[Math.floor(sorted.length / 2)] : 0;
  const evidence = new OffscreenCanvas(suspect.width, suspect.height);
  const ctx = evidence.getContext("2d"); ctx.drawImage(suspect.canvas, 0, 0);
  if (values.length) {
    const low = sorted[0], high = sorted[sorted.length - 1];
    for (const value of values) {
      const t = high > low ? (value.value - low) / (high - low) : 0.5;
      ctx.fillStyle = `rgba(${Math.round(255 * (1 - t))}, ${Math.round(80 + 120 * t)}, ${Math.round(255 * t)}, 0.42)`;
      ctx.fillRect(value.x * tile, value.y * tile, tile, tile);
    }
  }
  return {
    metrics: {
      findings: [`Compared ${usable.length} dimension-matched reference frame(s) using a simple 3×3 high-pass residual; global correlation ${global.toFixed(4)}.`, values.length ? `Tile correlation median ${median.toFixed(4)} across ${values.length} tiles; heatmap is relative to this image's own correlation range.` : "Image is too small for 128 px tiles; only global correlation was calculated."],
      limitations: ["Exploratory PRNU-like comparison only: references are not geometrically aligned, residuals are not sensor-calibrated, and no source/tampering verdict is issued."]
    },
    evidence: await evidence.convertToBlob({ type: "image/png" }),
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
  const dateValue = metadata.date_original;
  const date = dateValue ? new Date(dateValue) : null;
  const findings = [];
  if (gps?.latitude != null && gps?.longitude != null && date && Number.isFinite(date.getTime())) {
    const sun = solarPosition(Number(gps.latitude), Number(gps.longitude), date);
    findings.push(`NOAA solar-position estimate from embedded GPS and capture time: azimuth ${sun.azimuth}° from north, elevation ${sun.elevation}°.`);
    findings.push("The capture-time timezone/offset is not validated; EXIF wall-clock time may differ from UTC, shifting the estimated sun position.");
  } else findings.push("Solar position unavailable: embedded GPS coordinates and a parseable capture time are both required.");
  const image = await loadPixels(file, 900);
  const { data, width, height } = image;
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
  const mask = new Uint8Array(gray.length); for (let p = 0; p < mask.length; p++) mask[p] = darker[p] > darknessThreshold ? 1 : 0;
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
  return { metrics: { findings, limitations: ["Shadow segmentation is heuristic and can confuse dark scene regions with cast shadows. Directions are exploratory and are not a physical consistency verdict; the recorded camera heading is unknown."], candidate_vectors: vectors.length }, evidence: await evidence.convertToBlob({ type: "image/png" }) };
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
    const wy = 0.5 * (1 - Math.cos((2 * Math.PI * y) / (cropH - 1 || 1)));
    for (let x = 0; x < cropW; x++) {
      const wx = 0.5 * (1 - Math.cos((2 * Math.PI * x) / (cropW - 1 || 1)));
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
  let minMag = Infinity, maxMag = -Infinity;
  const magList = [];

  for (let y = 0; y < N; y++) {
    const sy = (y + halfN) % N;
    for (let x = 0; x < N; x++) {
      const sx = (x + halfN) % N;
      const idx = y * N + x;
      const m = Math.log(1.0 + Math.sqrt(re[idx] * re[idx] + im[idx] * im[idx]));
      shiftedMag[sy * N + sx] = m;
      if (m < minMag) minMag = m;
      if (m > maxMag) maxMag = m;
      magList.push(m);
    }
  }

  magList.sort((a, b) => a - b);
  const pLow = magList[Math.floor(magList.length * 0.01)] || minMag;
  const pHigh = magList[Math.floor(magList.length * 0.999)] || maxMag;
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
      if (r >= Math.floor(N / 6) && r < halfN - 5) {
        const baseline = radialMean[r];
        if (shiftedMag[y * N + x] > baseline * 1.55 + 1.2) {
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
  ctx.arc(halfN, halfN, Math.floor(N / 4), 0, Math.PI * 2);
  ctx.arc(halfN, halfN, Math.floor(N / 2) - 2, 0, Math.PI * 2);
  ctx.stroke();

  return outCanvas.convertToBlob({ type: "image/png" }).then(blob => ({
    blob,
    metrics: {
      fft_size: `${N}×${N}`,
      spike_count: spikeCount,
      periodic_peaks_detected: spikeCount >= 12,
      radial_decay: spikeCount < 12 ? "Natural 1/f power law decay" : "Harmonic spikes detected",
      dynamic_range_db: (20 * Math.log10((maxMag || 1) / (minMag || 1))).toFixed(1),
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

function generatePcaNoise(image) {
  const { data, width, height } = image;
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

  // PC3 eigenvector (smallest variance, orthogonal noise floor)
  const [vr, vg, vb] = eig[2].vector;
  const pc3Vals = new Float32Array(n);
  const R = 255 * Math.sqrt(3);
  const NB = 4096;
  const BW = (2 * R) / NB;
  const hst = new Uint32Array(NB);

  for (let o = 0, p = 0; o < data.length; o += 4, p++) {
    const pv = (data[o] - mr) * vr + (data[o + 1] - mg) * vg + (data[o + 2] - mb) * vb;
    pc3Vals[p] = pv;
    const b = Math.floor((pv + R) / BW);
    hst[b < 0 ? 0 : b < NB ? b : NB - 1]++;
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
  const sc = 255 / Math.max(hi - lo, 1e-3);

  const outCanvas = new OffscreenCanvas(width, height);
  const ctx = outCanvas.getContext("2d");
  const imgData = ctx.createImageData(width, height);
  const px = imgData.data;

  for (let p = 0, o = 0; p < n; p++, o += 4) {
    const v = Math.max(0, Math.min(255, Math.round((pc3Vals[p] - lo) * sc)));
    px[o] = v;
    px[o + 1] = v;
    px[o + 2] = v;
    px[o + 3] = 255;
  }
  ctx.putImageData(imgData, 0, 0);

  return outCanvas.convertToBlob({ type: "image/png" }).then(blob => ({
    blob,
    metrics: {
      eigenvalues: eig.map(e => +e.value.toFixed(2)),
      variance_pct: varPct,
      eigenvectors: eig.map(e => e.vector.map(v => +v.toFixed(4))),
      mean_rgb: [mr, mg, mb].map(v => +v.toFixed(1)),
    }
  }));
}

// ---------------------------------------------------------------------------
// 3. JPEG 8x8 Block Artifact Grid (BAG)
// ---------------------------------------------------------------------------

function generateBlockArtifactGrid(image) {
  const { data, width, height } = image;
  const g = new Float32Array(width * height);
  for (let i = 0, p = 0; i < data.length; i += 4, p++) {
    g[p] = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
  }

  const sumDx = new Float64Array(8);
  const countDx = new Float64Array(8);
  const sumDy = new Float64Array(8);
  const countDy = new Float64Array(8);

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width - 1; x++) {
      const phaseX = x % 8;
      const d = Math.abs(g[y * width + (x + 1)] - g[y * width + x]);
      sumDx[phaseX] += d;
      countDx[phaseX]++;
    }
  }

  for (let y = 0; y < height - 1; y++) {
    const phaseY = y % 8;
    for (let x = 0; x < width; x++) {
      const d = Math.abs(g[(y + 1) * width + x] - g[y * width + x]);
      sumDy[phaseY] += d;
      countDy[phaseY]++;
    }
  }

  let bestX = 0, maxX = 0, totX = 0;
  for (let p = 0; p < 8; p++) {
    const avg = sumDx[p] / (countDx[p] || 1);
    totX += avg;
    if (avg > maxX) { maxX = avg; bestX = p; }
  }
  let bestY = 0, maxY = 0, totY = 0;
  for (let p = 0; p < 8; p++) {
    const avg = sumDy[p] / (countDy[p] || 1);
    totY += avg;
    if (avg > maxY) { maxY = avg; bestY = p; }
  }
  const strengthX = maxX / ((totX / 8) || 1);
  const strengthY = maxY / ((totY / 8) || 1);
  const overallStrength = (strengthX + strengthY) / 2;
  const gridDetected = overallStrength >= 1.05;

  const bs = 32;
  const bw = Math.ceil(width / bs);
  const bh = Math.ceil(height / bs);
  let conformingCount = 0;
  let mismatchedCount = 0;
  let texturedCount = 0;
  const blockStatus = new Int8Array(bw * bh);

  for (let by = 0; by < bh; by++) {
    for (let bx = 0; bx < bw; bx++) {
      const x0 = bx * bs, x1 = Math.min(width, x0 + bs);
      const y0 = by * bs, y1 = Math.min(height, y0 + bs);
      if (x1 - x0 < 16 || y1 - y0 < 16) continue;

      const locDx = new Float64Array(8);
      const locCnt = new Float64Array(8);
      let localVar = 0, localMean = 0, np = 0;

      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1 - 1; x++) {
          const d = Math.abs(g[y * width + (x + 1)] - g[y * width + x]);
          locDx[x % 8] += d;
          locCnt[x % 8]++;
          localMean += g[y * width + x];
          np++;
        }
      }
      localMean /= np || 1;
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const diff = g[y * width + x] - localMean;
          localVar += diff * diff;
        }
      }
      localVar /= np || 1;

      if (localVar > 25) {
        texturedCount++;
        let locBest = 0, locMax = 0;
        for (let p = 0; p < 8; p++) {
          const avg = locDx[p] / (locCnt[p] || 1);
          if (avg > locMax) { locMax = avg; locBest = p; }
        }
        if (locBest === bestX) {
          conformingCount++;
          blockStatus[by * bw + bx] = 1;
        } else {
          mismatchedCount++;
          blockStatus[by * bw + bx] = -1;
        }
      }
    }
  }

  const conformingPct = texturedCount ? (100 * conformingCount / texturedCount) : 100;
  const mismatchedPct = texturedCount ? (100 * mismatchedCount / texturedCount) : 0;

  const outCanvas = new OffscreenCanvas(width, height);
  const ctx = outCanvas.getContext("2d");
  ctx.drawImage(image.canvas, 0, 0);

  for (let by = 0; by < bh; by++) {
    for (let bx = 0; bx < bw; bx++) {
      const st = blockStatus[by * bw + bx];
      const x0 = bx * bs, y0 = by * bs;
      const w = Math.min(width - x0, bs), h = Math.min(height - y0, bs);
      if (st === -1) {
        ctx.fillStyle = "rgba(244, 63, 94, 0.40)";
        ctx.fillRect(x0, y0, w, h);
      } else if (st === 1) {
        ctx.fillStyle = "rgba(16, 185, 129, 0.12)";
        ctx.fillRect(x0, y0, w, h);
      }
    }
  }

  if (gridDetected) {
    ctx.strokeStyle = "rgba(255, 255, 255, 0.22)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = bestX + 1; x < width; x += 8) {
      ctx.moveTo(x, 0); ctx.lineTo(x, height);
    }
    for (let y = bestY + 1; y < height; y += 8) {
      ctx.moveTo(0, y); ctx.lineTo(width, y);
    }
    ctx.stroke();
  }

  return outCanvas.convertToBlob({ type: "image/png" }).then(blob => ({
    blob,
    metrics: {
      grid_detected: gridDetected,
      offset_x: bestX,
      offset_y: bestY,
      strength: +overallStrength.toFixed(3),
      conforming_blocks_pct: +conformingPct.toFixed(1),
      mismatched_blocks_pct: +mismatchedPct.toFixed(1),
      textured_blocks: texturedCount,
    }
  }));
}

// ---------------------------------------------------------------------------
// 4. JPEG Ghost Sweep & Discrepancy Detection
// ---------------------------------------------------------------------------

async function generateJpegGhost(image, knownQuality = null) {
  const { canvas, width, height, data: srcData } = image;
  const bs = 16;
  const bw = Math.ceil(width / bs);
  const bh = Math.ceil(height / bs);
  const nb = bw * bh;

  const qs = [45, 55, 65, 75, 82, 88, 93, 98];
  const errQ = [];

  for (let qi = 0; qi < qs.length; qi++) {
    const q = qs[qi] / 100;
    const blob = await canvas.convertToBlob({ type: "image/jpeg", quality: q });
    const bmp = await createImageBitmap(blob);
    const recCanvas = new OffscreenCanvas(width, height);
    const rCtx = recCanvas.getContext("2d", { willReadFrequently: true });
    rCtx.drawImage(bmp, 0, 0);
    bmp.close();
    const recData = rCtx.getImageData(0, 0, width, height).data;

    const acc = new Float32Array(nb);
    const cnt = new Float32Array(nb);
    for (let y = 0; y < height; y++) {
      const by = Math.floor(y / bs);
      for (let x = 0; x < width; x++) {
        const bx = Math.floor(x / bs);
        const b = by * bw + bx;
        const o = (y * width + x) * 4;
        const d = (Math.abs(srcData[o] - recData[o]) +
                   Math.abs(srcData[o + 1] - recData[o + 1]) +
                   Math.abs(srcData[o + 2] - recData[o + 2])) / 3;
        acc[b] += d;
        cnt[b]++;
      }
    }
    for (let b = 0; b < nb; b++) acc[b] /= cnt[b] || 1;
    errQ.push(acc);
  }

  const allDip = new Int16Array(nb).fill(-1);
  const allDepth = new Float32Array(nb);
  for (let b = 0; b < nb; b++) {
    let bestD = 0, bestQ = -1;
    for (let qi = 1; qi < qs.length - 1; qi++) {
      const e = errQ[qi][b], l = errQ[qi - 1][b], r = errQ[qi + 1][b];
      const ref = Math.min(l, r);
      if (e < l && e < r && ref > 0.05) {
        const d = (ref - e) / ref;
        if (d > bestD) { bestD = d; bestQ = qs[qi]; }
      }
    }
    if (bestQ > 0 && bestD >= (bestQ < 65 ? 0.20 : 0.10)) {
      allDip[b] = bestQ;
      allDepth[b] = bestD;
    }
  }

  const hist = {};
  for (let b = 0; b < nb; b++) {
    if (allDip[b] > 0) {
      hist[allDip[b]] = (hist[allDip[b]] || 0) + 1;
    }
  }
  const sortedQualities = Object.entries(hist).sort((a, b) => b[1] - a[1]);
  const dominantQ = (knownQuality && knownQuality > 0)
    ? knownQuality
    : (sortedQualities.length ? Number(sortedQualities[0][0]) : 85);

  const foreignMask = new Uint8Array(nb);
  let foreignBlocks = 0;
  let foreignQ = -1;

  for (let b = 0; b < nb; b++) {
    if (allDip[b] > 0 && Math.abs(allDip[b] - dominantQ) >= 12) {
      foreignMask[b] = 1;
      foreignBlocks++;
      if (foreignQ === -1 || hist[allDip[b]] > (hist[foreignQ] || 0)) {
        foreignQ = allDip[b];
      }
    }
  }

  let largestCluster = 0;
  const visited = new Uint8Array(nb);
  for (let b = 0; b < nb; b++) {
    if (!foreignMask[b] || visited[b]) continue;
    let size = 0;
    const q = [b];
    visited[b] = 1;
    while (q.length > 0) {
      const curr = q.pop();
      size++;
      const cx = curr % bw, cy = Math.floor(curr / bw);
      const neighbors = [
        cx > 0 ? curr - 1 : -1,
        cx < bw - 1 ? curr + 1 : -1,
        cy > 0 ? curr - bw : -1,
        cy < bh - 1 ? curr + bw : -1,
      ];
      for (const n of neighbors) {
        if (n >= 0 && foreignMask[n] && !visited[n]) {
          visited[n] = 1;
          q.push(n);
        }
      }
    }
    if (size > largestCluster) largestCluster = size;
  }

  const foreignClusterDetected = largestCluster >= 8;

  const outCanvas = new OffscreenCanvas(width, height);
  const ctx = outCanvas.getContext("2d");
  ctx.drawImage(image.canvas, 0, 0);

  for (let by = 0; by < bh; by++) {
    for (let bx = 0; bx < bw; bx++) {
      const b = by * bw + bx;
      const x0 = bx * bs, y0 = by * bs;
      const w = Math.min(width - x0, bs), h = Math.min(height - y0, bs);
      const dip = allDip[b];

      if (dip > 0 && Math.abs(dip - dominantQ) >= 12) {
        const t = Math.max(0, Math.min(1, (dip - 45) / 53));
        const r = Math.round(t < 0.5 ? 0 : (t - 0.5) * 510);
        const g = Math.round(t < 0.5 ? t * 510 : (1 - (t - 0.5) * 2) * 255);
        const bVal = Math.round(t < 0.5 ? (1 - t * 2) * 255 : 0);
        ctx.fillStyle = `rgba(${r}, ${g}, ${bVal}, 0.55)`;
        ctx.fillRect(x0, y0, w, h);
      }
    }
  }

  return outCanvas.convertToBlob({ type: "image/png" }).then(blob => ({
    blob,
    metrics: {
      dominant_quality: dominantQ,
      foreign_quality: foreignQ > 0 ? foreignQ : null,
      foreign_blocks: foreignBlocks,
      largest_cluster: largestCluster,
      foreign_cluster_detected: foreignClusterDetected,
    }
  }));
}

// ---------------------------------------------------------------------------
// 5. LSB Bit-Plane Extraction & Chi-Square (χ²/dof) Stego Analysis
// ---------------------------------------------------------------------------

function generateLsbStego(image) {
  const { data, width, height } = image;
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

  // Westfeld & Pfitzmann pairs-of-values chi-square test
  let chi = 0, dof = 0;
  for (let k = 0; k < 128; k++) {
    const a = hist[2 * k];
    const b = hist[2 * k + 1];
    const e = (a + b) / 2;
    if (e > 5) {
      chi += ((a - e) * (a - e)) / e;
      dof++;
    }
  }

  const chiPerDof = dof ? chi / dof : 1.0;
  const lsbOneRatio = n ? blueOnes / n : 0.5;
  const lsbBias = Math.abs(lsbOneRatio - 0.5);

  const stegoAnomaly = chiPerDof < 0.35 && dof > 40;
  const stegoSuspicious = chiPerDof < 0.70 && dof > 40;

  return outCanvas.convertToBlob({ type: "image/png" }).then((blob) => ({
    blob,
    metrics: {
      chi_per_dof: +chiPerDof.toFixed(3),
      dof,
      lsb_one_ratio: +lsbOneRatio.toFixed(4),
      lsb_bias: +lsbBias.toFixed(4),
      stego_anomaly: stegoAnomaly,
      stego_suspicious: stegoSuspicious,
    },
  }));
}

// ---------------------------------------------------------------------------
// 6. Pure-JS Spatial Block-Matching Copy-Move Engine
// ---------------------------------------------------------------------------

function generateSpatialCopyMove(image, options = {}) {
  const opts = Object.assign({ block: 16, step: 4, minShift: 28, minCluster: 16, tol: 4, minVariance: 45 }, options);
  const { data, width, height } = image;

  const n = width * height;
  const g = new Float32Array(n);
  for (let i = 0, p = 0; i < data.length; i += 4, p++) {
    g[p] = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
  }

  const B = opts.block, S = opts.step, feats = [];
  for (let y = 0; y + B <= height; y += S) {
    for (let x = 0; x + B <= width; x += S) {
      const f = new Float32Array(16);
      let mean = 0, sq = 0;
      for (let sy = 0; sy < 4; sy++) {
        for (let sx = 0; sx < 4; sx++) {
          let s = 0;
          for (let yy = 0; yy < B / 4; yy++) {
            for (let xx = 0; xx < B / 4; xx++) {
              s += g[(y + sy * (B / 4) + yy) * width + x + sx * (B / 4) + xx];
            }
          }
          s /= (B / 4) * (B / 4);
          f[sy * 4 + sx] = s;
          mean += s;
          sq += s * s;
        }
      }
      mean /= 16;
      const varc = sq / 16 - mean * mean;
      if (varc < opts.minVariance) continue;

      for (let k = 0; k < 16; k++) f[k] = Math.round((f[k] - mean) / 2);
      feats.push({ x, y, f, key: Array.from(f).join(",") });
    }
  }

  feats.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  const votes = new Map();
  const pairs = [];

  for (let i = 0; i < feats.length; i++) {
    for (let j = i + 1; j < Math.min(feats.length, i + 8); j++) {
      const a = feats[i], b = feats[j];
      let d = 0;
      for (let k = 0; k < 16 && d <= opts.tol; k++) d += Math.abs(a.f[k] - b.f[k]);
      if (d > opts.tol) break;

      const dx = b.x - a.x, dy = b.y - a.y;
      if (dx * dx + dy * dy < opts.minShift * opts.minShift) continue;

      const key = (dx < 0 || (dx === 0 && dy < 0)) ? `${-dx},${-dy}` : `${dx},${dy}`;
      votes.set(key, (votes.get(key) || 0) + 1);
      pairs.push({ a, b, key });
    }
  }

  const minCl = Math.max(opts.minCluster, Math.round(feats.length * 0.003));
  const clusters = Array.from(votes.entries())
    .filter(([, nVotes]) => nVotes >= minCl)
    .map(([key, nVotes]) => {
      const pts = pairs.filter((p) => p.key === key).map((p) => p.a);
      let near = 0;
      for (const p of pts) {
        if (pts.some((q) => q !== p && Math.abs(q.x - p.x) <= S * 2 && Math.abs(q.y - p.y) <= S * 2)) near++;
      }
      return { key, count: nVotes, coherence: pts.length ? near / pts.length : 0 };
    })
    .filter((c) => c.coherence >= 0.55)
    .sort((a, b) => b.count - a.count)
    .slice(0, 6);

  const outCanvas = new OffscreenCanvas(width, height);
  const ctx = outCanvas.getContext("2d");
  ctx.drawImage(image.canvas, 0, 0);

  ctx.fillStyle = "rgba(0, 0, 0, 0.45)";
  ctx.fillRect(0, 0, width, height);

  const cols = ["#f43f5e", "#0ea5e9", "#eab308", "#10b981", "#a855f7", "#f97316"];
  let matchedTotal = 0;

  clusters.forEach((cl, ci) => {
    ctx.fillStyle = cols[ci % cols.length] + "b0";
    for (const p of pairs) {
      if (p.key === cl.key) {
        matchedTotal++;
        ctx.fillRect(p.a.x, p.a.y, B, B);
        ctx.fillRect(p.b.x, p.b.y, B, B);
      }
    }
  });

  return outCanvas.convertToBlob({ type: "image/png" }).then((blob) => ({
    blob,
    metrics: {
      candidate_blocks: feats.length,
      matched_pairs: matchedTotal,
      clusters_count: clusters.length,
      clusters: clusters.map((c) => ({
        displacement_px: c.key.split(",").map(Number),
        candidate_matches: c.count,
        spatial_coherence: +c.coherence.toFixed(2),
      })),
      clone_detected: clusters.length > 0 && matchedTotal >= 30,
    },
  }));
}

self.addEventListener("message", async (event) => {
  const { id, key, file, references, metadata } = event.data || {};
  try {
    if (key === "statistical") {
      const image = await loadPixels(file, 1600);
      const basicStats = statistics(image);
      const fftResult = await generate2DFftSpectrum(image);
      const pcaResult = await generatePcaNoise(image);
      const bagResult = await generateBlockArtifactGrid(image);
      const ghostResult = await generateJpegGhost(image, metadata?.jpeg_structure?.estimated_quality);
      const lsbResult = await generateLsbStego(image);

      const combinedMetrics = {
        ...basicStats,
        fft: fftResult.metrics,
        pca: pcaResult.metrics,
        bag: bagResult.metrics,
        ghost: ghostResult.metrics,
        lsb: lsbResult.metrics,
      };

      self.postMessage({
        id,
        type: "result",
        metrics: combinedMetrics,
        evidence_files: [
          { name: "browser_2d_fft_spectrum.png", label: "2D FFT Frequency Spectrum", category: "Frequency Analysis", blob: fftResult.blob },
          { name: "browser_pca_pc3_noise.png", label: "PCA (PC3 Noise Floor)", category: "Color Decomposition", blob: pcaResult.blob },
          { name: "browser_block_grid_map.png", label: "8×8 Block Grid Map (BAG)", category: "Compression Grid", blob: bagResult.blob },
          { name: "browser_jpeg_ghost_map.png", label: "JPEG Ghost Discrepancy Map", category: "Recompression Analysis", blob: ghostResult.blob },
          { name: "browser_lsb_bitplane0.png", label: "LSB Bit-Plane 0 & χ² Stego Map", category: "Steganography Analysis", blob: lsbResult.blob },
        ]
      });
    } else if (key === "keypoint") {
      const image = await loadPixels(file, 900);
      const result = await generateSpatialCopyMove(image);
      self.postMessage({ id, type: "result", metrics: result.metrics, evidence: result.blob });
    } else if (key === "ela") {
      const calibratedQuality = (metadata?.jpeg_structure?.estimated_quality && metadata.jpeg_structure.estimated_quality > 0)
        ? metadata.jpeg_structure.estimated_quality / 100
        : 0.9;
      const result = await ela(file, calibratedQuality);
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
