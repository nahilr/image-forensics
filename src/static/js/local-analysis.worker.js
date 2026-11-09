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

self.addEventListener("message", async (event) => {
  const { id, key, file, references, metadata } = event.data || {};
  try {
    if (key === "statistical") {
      const image = await loadPixels(file);
      self.postMessage({ id, type: "result", metrics: statistics(image) });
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
