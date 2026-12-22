import { readBaselineCoefficients } from "./jpeg-coefficients.js";

const luma = (data, i) => 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];

export function regionBounds(width, height, point, size) {
  const w = Math.min(width, size), h = Math.min(height, size);
  const x = Math.max(0, Math.min(width - w, Math.round(point[0] * width - w / 2)));
  const y = Math.max(0, Math.min(height - h, Math.round(point[1] * height - h / 2)));
  return { x, y, width: w, height: h };
}

export function coefficientHistogram(bytes, band, point, size) {
  const whole = new Map(), selected = new Map();
  let bounds, wholeCount = 0, regionCount = 0;
  const add = (histogram, value) => histogram.set(value, (histogram.get(value) ?? 0) + 1);
  readBaselineCoefficients(bytes, (block, _quant, bx, by, width, height) => {
    bounds ??= regionBounds(width, height, point, size);
    const x = bx * 8, y = by * 8;
    if (x + 8 > width || y + 8 > height) return;
    const value = block[band];
    add(whole, value);
    wholeCount++;
    if (x + 4 >= bounds.x && x + 4 < bounds.x + bounds.width &&
        y + 4 >= bounds.y && y + 4 < bounds.y + bounds.height) {
      add(selected, value);
      regionCount++;
    }
  });
  if (!wholeCount || !regionCount) throw new Error("The image and selection must contain complete JPEG blocks.");
  const low = Math.min(...whole.keys()), high = Math.max(...whole.keys());
  const points = Array.from({ length: high - low + 1 }, (_, i) => i + low);
  return {
    title: `Stored DCT coefficients · zigzag band ${band}`,
    summary: `Whole image: ${wholeCount} blocks. Region: ${regionCount} blocks. Region origin: (${bounds.x}, ${bounds.y}), size ${bounds.width} × ${bounds.height} pixels. Zero coefficients are included.`,
    charts: [{
      xLabel: "Signed quantized coefficient", yLabel: "Share of blocks (%)", bars: true, x: points,
      series: [
        { label: "Whole image", values: points.map(value => 100 * (whole.get(value) ?? 0) / wholeCount) },
        { label: "Region", values: points.map(value => 100 * (selected.get(value) ?? 0) / regionCount) },
      ],
    }],
  };
}

export async function regionalGhostCurves(image, points, size, offset, levels) {
  const { width, height, canvas, data } = image;
  const [dx, dy] = offset;
  const shifted = new OffscreenCanvas(width - dx, height - dy);
  shifted.getContext("2d").drawImage(canvas, -dx, -dy);
  const readback = new OffscreenCanvas(1, 1);
  const ctx = readback.getContext("2d", { willReadFrequently: true });
  const regions = points.map(point => regionBounds(width - dx, height - dy, [
    (point[0] * width - dx) / (width - dx), (point[1] * height - dy) / (height - dy),
  ], size));
  const series = [{ label: "Candidate", values: [] }, { label: "Reference", values: [] }];
  for (const quality of levels) {
    const jpeg = await shifted.convertToBlob({ type: "image/jpeg", quality: quality / 100 });
    if (jpeg.type !== "image/jpeg") throw new Error("This browser cannot encode the JPEG quality sweep.");
    const bitmap = await createImageBitmap(jpeg);
    try {
      regions.forEach(({ x, y, width: w, height: h }, index) => {
        if (readback.width !== w) readback.width = w;
        if (readback.height !== h) readback.height = h;
        ctx.drawImage(bitmap, x, y, w, h, 0, 0, w, h);
        const decoded = ctx.getImageData(0, 0, w, h).data;
        let error = 0;
        for (let row = 0; row < h; row++) {
          for (let col = 0; col < w; col++) {
            const source = ((row + y + dy) * width + col + x + dx) * 4;
            const sample = (row * w + col) * 4;
            for (let channel = 0; channel < 3; channel++) {
              error += (data[source + channel] - decoded[sample + channel]) ** 2;
            }
          }
        }
        series[index].values.push(error / (w * h * 3));
      });
    } finally {
      bitmap.close();
    }
  }
  const minima = series.map(({ label, values }) => {
    const dips = values.map((value, i) => i > 0 && i < values.length - 1 &&
      value < values[i - 1] && value < values[i + 1] ? levels[i] : null).filter(Boolean);
    return `${label} local minima: ${dips.length ? dips.map(quality => `Q${quality}`).join(", ") : "none"}.`;
  });
  return {
    title: `Regional recompression curves · grid offset (${dx}, ${dy})`,
    summary: `${minima.join(" ")} Both curves measure mean squared RGB error on the same encoding grid. Region origins: ${regions.map(({ x, y }) => `(${x + dx}, ${y + dy})`).join(" and ")}.`,
    charts: [{ x: levels, xLabel: "Browser JPEG quality", yLabel: "Mean squared RGB error", series }],
  };
}

export async function detailMap(image) {
  const { width, height, data } = image;
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext("2d");
  const out = ctx.createImageData(width, height);
  const outData = out.data;
  const lum = new Float64Array(width * height);
  for (let p = 0, i = 0; p < lum.length; p++, i += 4) {
    lum[p] = luma(data, i);
  }
  const maxX = width - 1, maxY = height - 1;
  for (let y = 0; y < height; y++) {
    const row = y * width;
    const y8u = (y > 8 ? y - 8 : 0) * width;
    const y8d = (y + 8 < maxY ? y + 8 : maxY) * width;
    const y4u = (y > 4 ? y - 4 : 0) * width;
    const y4d = (y + 4 < maxY ? y + 4 : maxY) * width;
    const y1u = (y > 1 ? y - 1 : 0) * width;
    const y1d = (y + 1 < maxY ? y + 1 : maxY) * width;
    for (let x = 0; x < width; x++) {
      const center = lum[row + x];
      const index = (row + x) * 4;
      const m8 = (lum[row + (x > 8 ? x - 8 : 0)] + lum[row + (x + 8 < maxX ? x + 8 : maxX)] + lum[y8u + x] + lum[y8d + x]) * 0.25;
      const m4 = (lum[row + (x > 4 ? x - 4 : 0)] + lum[row + (x + 4 < maxX ? x + 4 : maxX)] + lum[y4u + x] + lum[y4d + x]) * 0.25;
      const m1 = (lum[row + (x > 1 ? x - 1 : 0)] + lum[row + (x + 1 < maxX ? x + 1 : maxX)] + lum[y1u + x] + lum[y1d + x]) * 0.25;
      const d8 = Math.abs(center - m8);
      const d4 = Math.abs(center - m4);
      const d1 = Math.abs(center - m1);
      outData[index] = d8 >= 64 ? 255 : 255 * Math.sqrt(d8 * 0.015625);
      outData[index + 1] = d4 >= 64 ? 255 : 255 * Math.sqrt(d4 * 0.015625);
      outData[index + 2] = d1 >= 64 ? 255 : 255 * Math.sqrt(d1 * 0.015625);
      outData[index + 3] = 255;
    }
  }
  ctx.putImageData(out, 0, 0);
  return {
    title: "Multiscale detail map",
    summary: `Red: 8 pixels. Green: 4 pixels. Blue: 1 pixel. The colors show the strength of local luminance differences at each radius on the ${width} × ${height} analysis image.`,
    images: [{ label: "Detail response by scale", blob: await canvas.convertToBlob() }],
  };
}

function strongestPeriod(profile) {
  const n = profile.length;
  let sum = 0;
  for (let i = 0; i < n; i++) sum += profile[i];
  const mean = sum / n;
  const centered = new Float64Array(n);
  let energy = 0;
  for (let i = 0; i < n; i++) {
    const v = profile[i] - mean;
    centered[i] = v;
    energy += v * v;
  }
  let best = { score: 0, period: null };
  if (energy < 1e-6) return best;
  const invNorm = 2 / (n * energy);
  const twoPiOverN = 2 * Math.PI / n;
  const halfN = n / 2;
  for (let k = Math.ceil(n / 16); k <= halfN; k++) {
    const step = twoPiOverN * k;
    const cosStep = Math.cos(step);
    const sinStep = Math.sin(step);
    let c = 1, s = 0;
    let real = 0, imaginary = 0;
    for (let i = 0; i < n; i++) {
      const v = centered[i];
      real += v * c;
      imaginary += v * s;
      const nc = c * cosStep - s * sinStep;
      s = s * cosStep + c * sinStep;
      c = nc;
      if ((i & 63) === 63) {
        const inv = 1 / Math.hypot(c, s);
        c *= inv;
        s *= inv;
      }
    }
    const score = Math.min(1, (real * real + imaginary * imaginary) * invNorm);
    if (score > best.score) best = { score, period: n / k };
  }
  return best;
}

export function residualPeriodicity(image, x, y, w, h) {
  const row = new Float64Array(h - 2), col = new Float64Array(w - 2);
  const stride = image.width * 4;
  const { data } = image;
  for (let dy = 1; dy < h - 1; dy++) {
    let i = (y + dy) * stride + (x + 1) * 4;
    let rowSum = 0;
    for (let dx = 1; dx < w - 1; dx++, i += 4) {
      const center = luma(data, i);
      col[dx - 1] += Math.log1p(Math.abs(center - (luma(data, i - 4) + luma(data, i + 4)) * 0.5));
      rowSum += Math.log1p(Math.abs(center - (luma(data, i - stride) + luma(data, i + stride)) * 0.5));
    }
    row[dy - 1] = rowSum;
  }
  const horizontal = strongestPeriod(col), vertical = strongestPeriod(row);
  return horizontal.score >= vertical.score ? { ...horizontal, axis: "horizontal" } : { ...vertical, axis: "vertical" };
}

const firstAc = Float64Array.from({ length: 8 }, (_, i) => Math.cos(Math.PI * (2 * i + 1) / 16) / Math.sqrt(32));

const LATTICE_STEPS = [3, 4, 5, 6, 8, 10, 12, 16, 20, 24, 32];
const TWO_PI_32 = 2 * Math.PI / 32;
const TWO_PI_24 = 2 * Math.PI / 24;
const TWO_PI_20 = 2 * Math.PI / 20;

// Compute all 11 lattice strengths in one pass using exact double-angle
// identities (cos(2θ) = 2cos²θ − 1): only 3 Math.cos() calls per coefficient.
function latticeStrengthsAll(coefficients, length, out) {
  let r0 = 0, r1 = 0, r2 = 0, r3 = 0, r4 = 0, r5 = 0, r6 = 0, r7 = 0, r8 = 0, r9 = 0, r10 = 0;
  let c0 = 0, c1 = 0, c2 = 0, c3 = 0, c4 = 0, c5 = 0, c6 = 0, c7 = 0, c8 = 0, c9 = 0, c10 = 0;
  for (let i = 0; i < length; i++) {
    const value = coefficients[i];
    const av = value < 0 ? -value : value;
    if (av < 1.5) continue;

    // 24 -> 12 -> 6 -> 3
    const a24 = Math.cos(TWO_PI_24 * value);
    const a12 = 2 * a24 * a24 - 1;
    const a6 = 2 * a12 * a12 - 1;
    const a3 = 2 * a6 * a6 - 1;
    r0 += a3; c0++;
    if (av >= 3) { r3 += a6; c3++; }
    if (av >= 6) { r6 += a12; c6++; }
    if (av >= 12) { r9 += a24; c9++; }
    // 32 -> 16 -> 8 -> 4
    if (av >= 2) {
      const a32 = Math.cos(TWO_PI_32 * value);
      const a16 = 2 * a32 * a32 - 1;
      const a8 = 2 * a16 * a16 - 1;
      const a4 = 2 * a8 * a8 - 1;
      r1 += a4; c1++;
      if (av >= 4) { r4 += a8; c4++; }
      if (av >= 8) { r7 += a16; c7++; }
      if (av >= 16) { r10 += a32; c10++; }
    }
    // 20 -> 10 -> 5
    if (av >= 2.5) {
      const a20 = Math.cos(TWO_PI_20 * value);
      const a10 = 2 * a20 * a20 - 1;
      const a5 = 2 * a10 * a10 - 1;
      r2 += a5; c2++;
      if (av >= 5) { r5 += a10; c5++; }
      if (av >= 10) { r8 += a20; c8++; }
    }
  }
  out[0] = c0 >= 16 ? Math.max(0, r0 / c0 - 2 / Math.sqrt(c0)) : 0;
  out[1] = c1 >= 16 ? Math.max(0, r1 / c1 - 2 / Math.sqrt(c1)) : 0;
  out[2] = c2 >= 16 ? Math.max(0, r2 / c2 - 2 / Math.sqrt(c2)) : 0;
  out[3] = c3 >= 16 ? Math.max(0, r3 / c3 - 2 / Math.sqrt(c3)) : 0;
  out[4] = c4 >= 16 ? Math.max(0, r4 / c4 - 2 / Math.sqrt(c4)) : 0;
  out[5] = c5 >= 16 ? Math.max(0, r5 / c5 - 2 / Math.sqrt(c5)) : 0;
  out[6] = c6 >= 16 ? Math.max(0, r6 / c6 - 2 / Math.sqrt(c6)) : 0;
  out[7] = c7 >= 16 ? Math.max(0, r7 / c7 - 2 / Math.sqrt(c7)) : 0;
  out[8] = c8 >= 16 ? Math.max(0, r8 / c8 - 2 / Math.sqrt(c8)) : 0;
  out[9] = c9 >= 16 ? Math.max(0, r9 / c9 - 2 / Math.sqrt(c9)) : 0;
  out[10] = c10 >= 16 ? Math.max(0, r10 / c10 - 2 / Math.sqrt(c10)) : 0;
}

export function shiftedGridPeriodicity(image, x, y, w, h) {
  if (w < 8 || h < 8) return { score: 0, offset: null, steps: null };
  const { data, width } = image;
  const stepX = Math.max(8, Math.floor((w - 7) / 64) * 8);
  const stepY = Math.max(8, Math.floor((h - 7) / 64) * 8);
  const steps = LATTICE_STEPS;
  const ac0 = firstAc[0], ac1 = firstAc[1], ac2 = firstAc[2], ac3 = firstAc[3];
  const ac4 = firstAc[4], ac5 = firstAc[5], ac6 = firstAc[6], ac7 = firstAc[7];

  // Precompute tile luma and separable 8-tap projections once for all 64 offsets.
  const tileLuma = new Float64Array(w * h);
  for (let dy = 0; dy < h; dy++) {
    const srcBase = ((y + dy) * width + x) * 4;
    const dstBase = dy * w;
    for (let dx = 0; dx < w; dx++) {
      tileLuma[dstBase + dx] = luma(data, srcBase + dx * 4);
    }
  }
  const w8 = w - 7;
  const h8 = h - 7;
  const rowAc = new Float64Array(h * w8);
  for (let r = 0; r < h; r++) {
    const lRow = r * w;
    const oRow = r * w8;
    for (let bx = 0; bx < w8; bx++) {
      const p = lRow + bx;
      rowAc[oRow + bx] = tileLuma[p] * ac0 + tileLuma[p + 1] * ac1 + tileLuma[p + 2] * ac2 + tileLuma[p + 3] * ac3
        + tileLuma[p + 4] * ac4 + tileLuma[p + 5] * ac5 + tileLuma[p + 6] * ac6 + tileLuma[p + 7] * ac7;
    }
  }
  const colAc = new Float64Array(h8 * w);
  const w2 = w * 2, w3 = w * 3, w4 = w * 4, w5 = w * 5, w6 = w * 6, w7 = w * 7;
  for (let by = 0; by < h8; by++) {
    const lRow = by * w;
    const oRow = by * w;
    for (let c = 0; c < w; c++) {
      const p = lRow + c;
      colAc[oRow + c] = tileLuma[p] * ac0 + tileLuma[p + w] * ac1 + tileLuma[p + w2] * ac2 + tileLuma[p + w3] * ac3
        + tileLuma[p + w4] * ac4 + tileLuma[p + w5] * ac5 + tileLuma[p + w6] * ac6 + tileLuma[p + w7] * ac7;
    }
  }

  const maxCount = Math.ceil(h8 / stepY) * Math.ceil(w8 / stepX);
  const acX = new Float64Array(maxCount);
  const acY = new Float64Array(maxCount);
  const alignedX = new Float64Array(steps.length);
  const alignedY = new Float64Array(steps.length);
  const curX = new Float64Array(steps.length);
  const curY = new Float64Array(steps.length);
  const w8_2 = w8 * 2, w8_3 = w8 * 3, w8_4 = w8 * 4, w8_5 = w8 * 5, w8_6 = w8 * 6, w8_7 = w8 * 7;
  let best = { score: 0, offset: null, steps: null };

  for (let oy = 0; oy < 8; oy++) {
    for (let ox = 0; ox < 8; ox++) {
      let count = 0;
      for (let by = oy; by < h8; by += stepY) {
        const rBase = by * w8;
        const cBase = by * w;
        for (let bx = ox; bx < w8; bx += stepX) {
          const rp = rBase + bx;
          acX[count] = rowAc[rp] + rowAc[rp + w8] + rowAc[rp + w8_2] + rowAc[rp + w8_3]
            + rowAc[rp + w8_4] + rowAc[rp + w8_5] + rowAc[rp + w8_6] + rowAc[rp + w8_7];
          const cp = cBase + bx;
          acY[count] = colAc[cp] + colAc[cp + 1] + colAc[cp + 2] + colAc[cp + 3]
            + colAc[cp + 4] + colAc[cp + 5] + colAc[cp + 6] + colAc[cp + 7];
          count++;
        }
      }
      if (!ox && !oy) {
        latticeStrengthsAll(acX, count, alignedX);
        latticeStrengthsAll(acY, count, alignedY);
      } else {
        latticeStrengthsAll(acX, count, curX);
        latticeStrengthsAll(acY, count, curY);
        let peakX = 0, stepPeakX = null;
        let peakY = 0, stepPeakY = null;
        for (let si = 0; si < steps.length; si++) {
          const impX = curX[si] - alignedX[si];
          if (impX > peakX) { peakX = impX; stepPeakX = steps[si]; }
          const impY = curY[si] - alignedY[si];
          if (impY > peakY) { peakY = impY; stepPeakY = steps[si]; }
        }
        const score = (peakX + peakY) * 0.5;
        if (score > best.score) best = { score, offset: [ox, oy], steps: [stepPeakX, stepPeakY] };
      }
    }
  }
  return best;
}

export async function periodicityMap(image, shifted) {
  const { width, height, canvas } = image;
  const minimum = shifted ? 48 : 32;
  if (width < minimum || height < minimum) throw new Error(`This scan needs at least ${minimum} × ${minimum} pixels.`);
  const tileSize = Math.max(128, Math.ceil(Math.max(width, height) / 12 / 8) * 8);
  const scale = Math.min(1, 1024 / Math.max(width, height));
  const map = new OffscreenCanvas(Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)));
  const ctx = map.getContext("2d");
  ctx.drawImage(canvas, 0, 0, map.width, map.height);
  let best = { score: 0 }, measured = 0;
  for (let y = 0; y < height; y += tileSize) for (let x = 0; x < width; x += tileSize) {
    const w = Math.min(width - x, tileSize), h = Math.min(height - y, tileSize);
    if (w < minimum || h < minimum) continue;
    measured++;
    const result = shifted ? shiftedGridPeriodicity(image, x, y, w, h) : residualPeriodicity(image, x, y, w, h);
    if (result.score > best.score) best = { ...result, x, y };
    ctx.fillStyle = `rgba(255, 146, 45, ${0.8 * result.score})`;
    ctx.fillRect(x * scale, y * scale, w * scale, h * scale);
  }
  const candidate = !best.score ? "No positive candidate was measured." : shifted
    ? `Strongest tile at (${best.x}, ${best.y}): offset (${best.offset.join(", ")}), candidate coefficient steps (horizontal/vertical) ${best.steps.map(step => step ?? "—").join("/")}, score ${best.score.toFixed(3)}.`
    : `Strongest tile at (${best.x}, ${best.y}): ${best.axis} period ${best.period.toFixed(2)} pixels, score ${best.score.toFixed(3)}.`;
  return {
    title: shifted ? "Shifted double-JPEG map" : "Resampling periodicity map",
    summary: `${measured} tiles measured. ${candidate} ${shifted
      ? "Tint shows how much stronger the low-frequency DCT lattice is on a shifted grid than on the current grid."
      : "Tint shows periodicity in the pixel prediction residual. Repeated texture and JPEG block structure can also respond."}`,
    images: [{ label: shifted ? "Shifted-grid candidates" : "Residual periodicity candidates", blob: await map.convertToBlob() }],
  };
}
