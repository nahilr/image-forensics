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
  const sample = (x, y) => luma(data, (y * width + x) * 4);
  const radii = [8, 4, 1];
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const center = sample(x, y);
    const index = (y * width + x) * 4;
    for (let channel = 0; channel < radii.length; channel++) {
      const radius = radii[channel];
      const mean = (sample(Math.max(0, x - radius), y) + sample(Math.min(width - 1, x + radius), y) +
        sample(x, Math.max(0, y - radius)) + sample(x, Math.min(height - 1, y + radius))) / 4;
      out.data[index + channel] = 255 * Math.min(1, Math.sqrt(Math.abs(center - mean) / 64));
    }
    out.data[index + 3] = 255;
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
  const mean = profile.reduce((sum, value) => sum + value, 0) / n;
  const centered = profile.map(value => value - mean);
  const energy = centered.reduce((sum, value) => sum + value ** 2, 0);
  let best = { score: 0, period: null };
  if (energy < 1e-6) return best;
  for (let k = Math.ceil(n / 16); k <= n / 2; k++) {
    let real = 0, imaginary = 0;
    for (let i = 0; i < n; i++) {
      const phase = 2 * Math.PI * k * i / n;
      real += centered[i] * Math.cos(phase);
      imaginary += centered[i] * Math.sin(phase);
    }
    const score = Math.min(1, (2 * (real ** 2 + imaginary ** 2)) / (n * energy));
    if (score > best.score) best = { score, period: n / k };
  }
  return best;
}

export function residualPeriodicity(image, x, y, w, h) {
  const row = new Float64Array(h - 2), col = new Float64Array(w - 2);
  const stride = image.width * 4;
  const { data } = image;
  for (let dy = 1; dy < h - 1; dy++) for (let dx = 1; dx < w - 1; dx++) {
    const i = (y + dy) * stride + (x + dx) * 4;
    const center = luma(data, i);
    col[dx - 1] += Math.log1p(Math.abs(center - (luma(data, i - 4) + luma(data, i + 4)) / 2));
    row[dy - 1] += Math.log1p(Math.abs(center - (luma(data, i - stride) + luma(data, i + stride)) / 2));
  }
  const horizontal = strongestPeriod(col), vertical = strongestPeriod(row);
  return horizontal.score >= vertical.score ? { ...horizontal, axis: "horizontal" } : { ...vertical, axis: "vertical" };
}

const firstAc = Float64Array.from({ length: 8 }, (_, i) => Math.cos(Math.PI * (2 * i + 1) / 16) / Math.sqrt(32));

function latticeStrength(coefficients, step) {
  let real = 0, count = 0;
  for (const value of coefficients) {
    if (Math.abs(value) < step / 2) continue;
    const phase = 2 * Math.PI * value / step;
    real += Math.cos(phase);
    count++;
  }
  return count >= 16 ? Math.max(0, real / count - 2 / Math.sqrt(count)) : 0;
}

export function shiftedGridPeriodicity(image, x, y, w, h) {
  const { data, width } = image;
  const stepX = Math.max(8, Math.floor((w - 7) / 64) * 8);
  const stepY = Math.max(8, Math.floor((h - 7) / 64) * 8);
  const steps = [3, 4, 5, 6, 8, 10, 12, 16, 20, 24, 32];
  let aligned = [], best = { score: 0, offset: null, steps: null };
  for (let oy = 0; oy < 8; oy++) for (let ox = 0; ox < 8; ox++) {
    const acX = [], acY = [];
    for (let by = oy; by + 8 <= h; by += stepY) for (let bx = ox; bx + 8 <= w; bx += stepX) {
      let horizontal = 0, vertical = 0;
      for (let dy = 0; dy < 8; dy++) for (let dx = 0; dx < 8; dx++) {
        const value = luma(data, ((y + by + dy) * width + x + bx + dx) * 4);
        horizontal += value * firstAc[dx];
        vertical += value * firstAc[dy];
      }
      acX.push(horizontal);
      acY.push(vertical);
    }
    const strengths = [acX, acY].map(coefficients => steps.map(step => latticeStrength(coefficients, step)));
    if (!ox && !oy) aligned = strengths;
    else {
      const bands = strengths.map((scores, band) => {
        const improvements = scores.map((score, i) => Math.max(0, score - aligned[band][i]));
        const peak = Math.max(...improvements);
        return { score: peak, step: peak > 0 ? steps[improvements.indexOf(peak)] : null };
      });
      const score = (bands[0].score + bands[1].score) / 2;
      if (score > best.score) best = { score, offset: [ox, oy], steps: bands.map(band => band.step) };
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
