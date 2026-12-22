import { heatmapColors } from "./heatmap-palettes.js";

// Estimate black and white points from the visible luminance distribution.
export function autoToneLevels(bins) {
  const count = bins.reduce((sum, frequency) => sum + frequency, 0);
  const quantile = (fraction) => {
    const target = Math.ceil(count * fraction);
    let seen = 0;
    return bins.findIndex(frequency => (seen += frequency) >= target) / 255;
  };
  const low = quantile(0.01);
  const high = quantile(0.99);
  if (!count || high === low) return { brightness: 0, contrast: 1, gamma: 1 };

  // Match the limits of the Tone adjustments controls.
  const contrast = Math.min(3, 1 / (high - low));
  const brightness = Math.max(-100, Math.min(100, 100 * (0.5 - (low + high) / 2) * contrast));
  const midpoint = Math.max(0.05, Math.min(0.95, (quantile(0.5) - 0.5) * contrast + 0.5 + brightness / 100));
  const gamma = Math.max(0.1, Math.min(3, Math.log(midpoint) / Math.log(0.5)));
  return { brightness, contrast, gamma };
}

export function adjustTones({ data: source }, { data: output }, brightness, contrast, gamma) {
  const lookup = Uint8ClampedArray.from({ length: 256 }, (_, value) => {
    const adjusted = (value / 255 - 0.5) * contrast + 0.5 + brightness / 100;
    return Math.min(1, Math.max(0, adjusted)) ** (1 / gamma) * 255;
  });
  for (let index = 0; index < source.length; index += 4) {
    output[index] = lookup[source[index]];
    output[index + 1] = lookup[source[index + 1]];
    output[index + 2] = lookup[source[index + 2]];
    output[index + 3] = source[index + 3];
  }
}

// Display only. For chroma, hold Y and the other chroma component at 128.
export function channelPalette(channel) {
  const palette = new Uint8ClampedArray(256 * 3);
  const component = ["red", "green", "blue"].indexOf(channel);
  for (let value = 0; value < 256; value++) {
    const i = value * 3;
    const delta = value - 128;
    if (component >= 0) {
      palette[i + component] = value;
    } else if (channel === "cb") {
      palette[i] = 128;
      palette[i + 1] = 128 - 0.344136 * delta;
      palette[i + 2] = 128 + 1.772 * delta;
    } else if (channel === "cr") {
      palette[i] = 128 + 1.402 * delta;
      palette[i + 1] = 128 - 0.714136 * delta;
      palette[i + 2] = 128;
    } else {
      palette.fill(value, i, i + 3);
    }
  }
  return palette;
}

export function blendPixels(output, original, opacity) {
  if (opacity >= 1) return;
  const out = output.data;
  const src = original.data;
  if (opacity <= 0) {
    out.set(src);
    return;
  }
  const inv = 1 - opacity;
  const len = out.length;
  for (let i = 0; i < len; i += 4) {
    out[i] = src[i] * inv + out[i] * opacity;
    out[i + 1] = src[i + 1] * inv + out[i + 1] * opacity;
    out[i + 2] = src[i + 2] * inv + out[i + 2] * opacity;
  }
}

export function pixelLuma(red, green, blue) {
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

export function hasTransparency({ data }) {
  for (let index = 3; index < data.length; index += 4) {
    if (data[index] !== 255) return true;
  }
  return false;
}

const IDENTITY_LUT = Uint8ClampedArray.from({ length: 256 }, (_, i) => i);

function buildEqLookup(histogram, visiblePixels) {
  let first = 0;
  for (let i = 0; i < 256; i++) {
    if (histogram[i] > 0) { first = histogram[i]; break; }
  }
  if (first === visiblePixels) return null;
  const lookup = new Uint8ClampedArray(256);
  const scale = 255 / (visiblePixels - first);
  let cumulative = 0;
  for (let i = 0; i < 256; i++) {
    cumulative += histogram[i];
    lookup[i] = (cumulative - first) * scale;
  }
  return lookup;
}

function median5(p0, p1, p2, p3, p4) {
  let t;
  if (p0 > p1) { t = p0; p0 = p1; p1 = t; }
  if (p2 > p3) { t = p2; p2 = p3; p3 = t; }
  if (p0 > p2) { t = p0; p0 = p2; p2 = t; t = p1; p1 = p3; p3 = t; }
  if (p1 > p4) { t = p1; p1 = p4; p4 = t; }
  if (p1 > p2) return p1 < p3 ? p1 : p3;
  return p2 < p4 ? p2 : p4;
}

function median7(p0, p1, p2, p3, p4, p5, p6) {
  let t;
  if (p0 > p5) { t = p0; p0 = p5; p5 = t; }
  if (p0 > p3) { t = p0; p0 = p3; p3 = t; }
  if (p1 > p6) { t = p1; p1 = p6; p6 = t; }
  if (p2 > p4) { t = p2; p2 = p4; p4 = t; }
  if (p0 > p1) { t = p0; p0 = p1; p1 = t; }
  if (p3 > p5) { t = p3; p3 = p5; p5 = t; }
  if (p2 > p6) { t = p2; p2 = p6; p6 = t; }
  if (p2 > p3) { t = p2; p2 = p3; p3 = t; }
  if (p3 > p6) { t = p3; p3 = p6; p6 = t; }
  if (p4 > p5) { t = p4; p4 = p5; p5 = t; }
  if (p1 > p4) { t = p1; p1 = p4; p4 = t; }
  if (p1 > p3) { t = p1; p1 = p3; p3 = t; }
  if (p3 > p4) { t = p3; p3 = p4; p4 = t; }
  return p3;
}

// Center the first sweep on the brighter tones actually present in this image.
export function initialSweepPosition(bins, width) {
  const target = Math.ceil(bins.reduce((sum, count) => sum + count, 0) * 0.85);
  let seen = 0;
  for (let shade = 0; target && shade < bins.length; shade++) {
    seen += bins[shade];
    if (seen >= target) {
      return Math.max(0, Math.min(1, (shade - width / 2) / (255 - width)));
    }
  }
  return 0.5;
}

// Use one gain for all channels and leave room for strong residuals.
export function initialElaGain(differences) {
  const bins = new Uint32Array(256);
  const stride = 4 * Math.max(1, Math.floor(differences.length / (4 * 65536)));
  let count = 0;
  for (let i = 0; i < differences.length; i += stride) {
    bins[Math.max(differences[i], differences[i + 1], differences[i + 2])]++;
    count++;
  }
  const target = Math.ceil(count * 0.95);
  const highlight = Math.ceil(count * 0.99);
  let seen = 0;
  let gain = 20;
  for (let value = 0; value < bins.length; value++) {
    if (seen < target && seen + bins[value] >= target && value) gain = Math.round(160 / value);
    seen += bins[value];
    if (seen >= highlight) return Math.max(1, Math.min(100, gain, Math.floor(254 / Math.max(1, value))));
  }
  return gain;
}

// Work in the stored JPEG raster so EXIF rotation does not move the 8 × 8 grid.
export function jpegRecompressionFrame(canvas, orientation, createCanvas) {
  const swap = orientation >= 5 && orientation <= 8;
  const width = swap ? canvas.height : canvas.width;
  const height = swap ? canvas.width : canvas.height;
  const matrix = {
    2: [-1, 0, 0, 1, width, 0],
    3: [-1, 0, 0, -1, width, height],
    4: [1, 0, 0, -1, 0, height],
    5: [0, 1, 1, 0, 0, 0],
    6: [0, 1, -1, 0, height, 0],
    7: [0, -1, -1, 0, height, width],
    8: [0, -1, 1, 0, 0, width],
  }[orientation];
  if (!matrix) return { canvas, draw: (context, image) => context.drawImage(image, 0, 0) };

  const stored = createCanvas(width, height);
  const transform = new DOMMatrix(matrix);
  const context = stored.getContext("2d");
  context.setTransform(transform.inverse());
  context.drawImage(canvas, 0, 0);
  return {
    canvas: stored,
    draw(context, image) {
      context.setTransform(transform);
      context.drawImage(image, 0, 0);
      context.resetTransform();
    },
  };
}

export class ForensicCanvasEngine {
  constructor() {
    this._lapBuf = null;
    this._noiseHoriz = null;
    this._elaStoredCanvas = null;
    this._elaDecodeCanvas = null;
    this._elaDecodeCtx = null;
    this._ghostLut = new Float32Array(766 * 3);
  }

  _hasAlpha(source) {
    const { data } = source;
    if (source._hasAlphaData === data) return source._hasAlphaFlag;
    const flag = hasTransparency(source);
    source._hasAlphaData = data;
    source._hasAlphaFlag = flag;
    return flag;
  }

  _getLuma(source) {
    const { data } = source;
    const count = data.length >>> 2;
    if (source._luma && source._lumaData === data && source._luma.length === count) {
      return source._luma;
    }
    const luma = new Float32Array(count);
    for (let p = 0, i = 0; i < data.length; p++, i += 4) {
      luma[p] = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
    }
    source._luma = luma;
    source._lumaData = data;
    return luma;
  }

  equalizeRGB({ data }) {
    const h0 = new Uint32Array(256);
    const h1 = new Uint32Array(256);
    const h2 = new Uint32Array(256);
    let visiblePixels = 0;
    const len = data.length;
    const totalPixels = len >>> 2;
    for (let i = 0; i < len; i += 4) {
      if (!data[i + 3]) continue;
      h0[data[i]]++;
      h1[data[i + 1]]++;
      h2[data[i + 2]]++;
      visiblePixels++;
    }

    const l0 = buildEqLookup(h0, visiblePixels);
    const l1 = buildEqLookup(h1, visiblePixels);
    const l2 = buildEqLookup(h2, visiblePixels);
    if (!l0 && !l1 && !l2) return;

    const rMap = l0 || IDENTITY_LUT;
    const gMap = l1 || IDENTITY_LUT;
    const bMap = l2 || IDENTITY_LUT;
    if (visiblePixels === totalPixels) {
      for (let i = 0; i < len; i += 4) {
        data[i] = rMap[data[i]];
        data[i + 1] = gMap[data[i + 1]];
        data[i + 2] = bMap[data[i + 2]];
      }
      return;
    }
    for (let i = 0; i < len; i += 4) {
      if (!data[i + 3]) continue;
      data[i] = rMap[data[i]];
      data[i + 1] = gMap[data[i + 1]];
      data[i + 2] = bMap[data[i + 2]];
    }
  }

  autoContrast({ data }, perChannel = false) {
    let min0 = 255, min1 = 255, min2 = 255;
    let max0 = 0, max1 = 0, max2 = 0;
    const len = data.length;
    for (let i = 0; i < len; i += 4) {
      if (!data[i + 3]) continue;
      const r = data[i], g = data[i + 1], b = data[i + 2];
      if (r < min0) min0 = r; if (r > max0) max0 = r;
      if (g < min1) min1 = g; if (g > max1) max1 = g;
      if (b < min2) min2 = b; if (b > max2) max2 = b;
    }

    if (!perChannel) {
      const gMin = Math.min(min0, min1, min2);
      const gMax = Math.max(max0, max1, max2);
      min0 = min1 = min2 = gMin;
      max0 = max1 = max2 = gMax;
    }
    const f0 = max0 > min0 ? 255 / (max0 - min0) : 0;
    const f1 = max1 > min1 ? 255 / (max1 - min1) : 0;
    const f2 = max2 > min2 ? 255 / (max2 - min2) : 0;
    if (!f0 && !f1 && !f2) return;

    for (let i = 0; i < len; i += 4) {
      if (!data[i + 3]) continue;
      if (f0) data[i] = (data[i] - min0) * f0;
      if (f1) data[i + 1] = (data[i + 1] - min1) * f1;
      if (f2) data[i + 2] = (data[i + 2] - min2) * f2;
    }
  }

  laplacianEdges({ data, width, height }) {
    const len = data.length;
    if (!this._lapBuf || this._lapBuf.length < len) this._lapBuf = new Uint8ClampedArray(len);
    const source = this._lapBuf;
    source.set(data);
    const stride = width * 4;
    for (let y = 0; y < height; y++) {
      const row = y * stride;
      const aboveOff = y > 0 ? -stride : 0;
      const belowOff = y + 1 < height ? stride : 0;
      for (let x = 0; x < width; x++) {
        const index = row + x * 4;
        if (!source[index + 3]) continue;
        const left = x > 0 ? index - 4 : index;
        const right = x + 1 < width ? index + 4 : index;
        const above = index + aboveOff;
        const below = index + belowOff;
        const al = source[left + 3] !== 0;
        const ar = source[right + 3] !== 0;
        const aa = source[above + 3] !== 0;
        const ab = source[below + 3] !== 0;

        const c0 = source[index];
        const s0 = (al ? source[left] : c0) + (ar ? source[right] : c0) + (aa ? source[above] : c0) + (ab ? source[below] : c0);
        data[index] = Math.abs(4 * c0 - s0) * 2.5;

        const c1 = source[index + 1];
        const s1 = (al ? source[left + 1] : c1) + (ar ? source[right + 1] : c1) + (aa ? source[above + 1] : c1) + (ab ? source[below + 1] : c1);
        data[index + 1] = Math.abs(4 * c1 - s1) * 2.5;

        const c2 = source[index + 2];
        const s2 = (al ? source[left + 2] : c2) + (ar ? source[right + 2] : c2) + (aa ? source[above + 2] : c2) + (ab ? source[below + 2] : c2);
        data[index + 2] = Math.abs(4 * c2 - s2) * 2.5;
      }
    }
  }

  invertColors({ data }) {
    for (let index = 0; index < data.length; index += 4) {
      if (!data[index + 3]) continue;
      data[index] = 255 - data[index];
      data[index + 1] = 255 - data[index + 1];
      data[index + 2] = 255 - data[index + 2];
    }
  }

  enhancePixels(pixels, enhancement) {
    switch (enhancement) {
      case "histeq": this.equalizeRGB(pixels); break;
      case "contrast": this.autoContrast(pixels); break;
      case "contrast-channel": this.autoContrast(pixels, true); break;
      case "edges": this.laplacianEdges(pixels); break;
      case "invert": this.invertColors(pixels); break;
    }
  }

  computeLumaHistogram(source) {
    const { data } = source;
    const lumaBuf = this._getLuma(source);
    const bins = new Uint32Array(256);
    let peak = 0;
    for (let p = 0, index = 0; index < data.length; p++, index += 4) {
      if (!data[index + 3]) continue;
      const luma = Math.round(lumaBuf[p]);
      const c = ++bins[luma];
      if (c > peak) peak = c;
    }
    return { bins, peak };
  }

  drawSweepHistogram(canvas, { bins, peak }, position, width) {
    const context = canvas.getContext("2d");
    const { width: plotWidth, height: plotHeight } = canvas;
    context.clearRect(0, 0, plotWidth, plotHeight);

    if (peak) {
      const barWidth = plotWidth / bins.length;
      const scale = (plotHeight - 2) / peak;
      context.fillStyle = "#a1a1aa";
      for (let index = 0; index < bins.length; index++) {
        const height = bins[index] * scale;
        context.fillRect(index * barWidth, plotHeight - height, barWidth, height);
      }
    }

    const lower = position * (255 - width);
    const sliceLeft = lower / 255 * plotWidth;
    const sliceWidth = width / 255 * plotWidth;
    context.fillStyle = "rgba(255, 255, 255, 0.28)";
    context.fillRect(sliceLeft, 0, sliceWidth, plotHeight);
    context.strokeStyle = "#ffffff";
    context.strokeRect(sliceLeft, 0.5, sliceWidth, plotHeight - 1);
  }

  processLevelSweep(sourceObj, { data: output }, position, width, channels = "luma") {
    const source = sourceObj.data;
    const lower = position * (255 - width);
    const gain = 255 / width;
    const len = source.length;
    if (channels === "luma") {
      const luma = this._getLuma(sourceObj);
      for (let p = 0, index = 0; index < len; p++, index += 4) {
        const v = (luma[p] - lower) * gain;
        output[index] = v;
        output[index + 1] = v;
        output[index + 2] = v;
        output[index + 3] = source[index + 3];
      }
      return;
    }
    const lut = new Uint8ClampedArray(256);
    for (let v = 0; v < 256; v++) lut[v] = (v - lower) * gain;
    for (let index = 0; index < len; index += 4) {
      output[index] = lut[source[index]];
      output[index + 1] = lut[source[index + 1]];
      output[index + 2] = lut[source[index + 2]];
      output[index + 3] = source[index + 3];
    }
  }

  _boxBlurFloat(src, width, height, radius, sourceRgba = null) {
    const r = Math.max(0, Math.round(radius));
    if (r === 0 || width <= 1 || height <= 1) return src;
    const count = width * height;
    const temp = new Float32Array(count);
    const tempW = sourceRgba ? new Float32Array(count) : null;
    const out = new Float32Array(count);
    for (let y = 0; y < height; y++) {
      const row = y * width;
      let sum = 0;
      let wSum = 0;
      for (let x = -r; x <= r; x++) {
        const idx = row + Math.max(0, Math.min(width - 1, x));
        const w = !sourceRgba || sourceRgba[idx * 4 + 3] ? 1 : 0;
        sum += src[idx] * w;
        wSum += w;
      }
      temp[row] = wSum ? sum / wSum : src[row];
      if (tempW) tempW[row] = wSum;
      for (let x = 1; x < width; x++) {
        const addIdx = row + Math.min(width - 1, x + r);
        const subIdx = row + Math.max(0, x - r - 1);
        const addW = !sourceRgba || sourceRgba[addIdx * 4 + 3] ? 1 : 0;
        const subW = !sourceRgba || sourceRgba[subIdx * 4 + 3] ? 1 : 0;
        sum += src[addIdx] * addW - src[subIdx] * subW;
        wSum += addW - subW;
        temp[row + x] = wSum ? sum / wSum : src[row + x];
        if (tempW) tempW[row + x] = wSum;
      }
    }
    for (let x = 0; x < width; x++) {
      let sum = 0;
      let wSum = 0;
      for (let y = -r; y <= r; y++) {
        const idx = Math.max(0, Math.min(height - 1, y)) * width + x;
        const w = !tempW || tempW[idx] > 0 ? 1 : 0;
        sum += temp[idx] * w;
        wSum += w;
      }
      out[x] = wSum ? sum / wSum : src[x];
      for (let y = 1; y < height; y++) {
        const addIdx = Math.min(height - 1, y + r) * width + x;
        const subIdx = Math.max(0, y - r - 1) * width + x;
        const addW = !tempW || tempW[addIdx] > 0 ? 1 : 0;
        const subW = !tempW || tempW[subIdx] > 0 ? 1 : 0;
        sum += temp[addIdx] * addW - temp[subIdx] * subW;
        wSum += addW - subW;
        out[y * width + x] = wSum ? sum / wSum : src[y * width + x];
      }
    }
    return out;
  }

  _writeGradientPixel(output, index, dx, dy, gain, normalize, mode, cosA, sinA, alpha) {
    if (mode === "relief") {
      const slope = (cosA * dx + sinA * dy) * gain;
      const v = 128 + 127 * (normalize ? slope / Math.sqrt(dx * dx * gain * gain + dy * dy * gain * gain + 1) : slope);
      output[index] = output[index + 1] = output[index + 2] = v;
      output[index + 3] = alpha;
      return;
    }
    if (mode === "angle") {
      const mag = Math.sqrt(dx * dx + dy * dy) * gain;
      const val = normalize ? (mag > 1e-5 ? 1 : 0) : Math.min(1, mag);
      const sat = Math.min(1, mag * 2);
      const hue = (Math.atan2(dy, dx) * 180 / Math.PI + 360) % 360;
      const c = val * sat;
      const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
      const m = val - c;
      let r = 0, g = 0, b = 0;
      if (hue < 60) { r = c; g = x; }
      else if (hue < 120) { r = x; g = c; }
      else if (hue < 180) { g = c; b = x; }
      else if (hue < 240) { g = x; b = c; }
      else if (hue < 300) { r = x; b = c; }
      else { r = c; b = x; }
      output[index] = (r + m) * 255;
      output[index + 1] = (g + m) * 255;
      output[index + 2] = (b + m) * 255;
      output[index + 3] = alpha;
      return;
    }
    const gdx = dx * gain;
    const gdy = dy * gain;
    const invNormal = normalize ? 1 / Math.sqrt(gdx * gdx + gdy * gdy + 1) : 1;
    output[index] = 128 - 127 * gdx * invNormal;
    output[index + 1] = 128 - 127 * gdy * invNormal;
    output[index + 2] = normalize ? 128 + 127 * invNormal : 128;
    output[index + 3] = alpha;
  }

  processLuminanceGradient(sourceObj, destination, gain, normalize = true, equalize = false, options = {}) {
    const output = destination.data;
    const { data: source, width, height } = sourceObj;
    const rawLuma = this._getLuma(sourceObj);
    const smoothRadius = Number.isFinite(options.smoothRadius) ? Math.max(0, Math.min(60, Math.round(options.smoothRadius))) : 0;
    const mode = options.mode === "relief" || options.mode === "angle" ? options.mode : "normal";
    const angleRad = ((Number.isFinite(options.lightAngle) ? options.lightAngle : 45) * Math.PI) / 180;
    const cosA = Math.cos(angleRad);
    const sinA = Math.sin(angleRad);
    const hasAlpha = this._hasAlpha(sourceObj);
    const luma = smoothRadius > 0 ? this._boxBlurFloat(rawLuma, width, height, smoothRadius, hasAlpha ? source : null) : rawLuma;
    const inv255 = 1 / 255;
    const inv255Gain = gain * inv255;

    if (!hasAlpha && width > 2 && height > 2 && mode === "normal" && smoothRadius === 0) {
      for (let y = 1; y < height - 1; y++) {
        const row = y * width;
        if (normalize) {
          for (let x = 1; x < width - 1; x++) {
            const p = row + x;
            const dx = (luma[p + 1] - luma[p - 1]) * inv255Gain;
            const dy = (luma[p + width] - luma[p - width]) * inv255Gain;
            const invNormal = 1 / Math.sqrt(dx * dx + dy * dy + 1);
            const index = p * 4;
            output[index] = 128 - 127 * dx * invNormal;
            output[index + 1] = 128 - 127 * dy * invNormal;
            output[index + 2] = 128 + 127 * invNormal;
            output[index + 3] = source[index + 3];
          }
        } else {
          for (let x = 1; x < width - 1; x++) {
            const p = row + x;
            const dx = (luma[p + 1] - luma[p - 1]) * inv255Gain;
            const dy = (luma[p + width] - luma[p - width]) * inv255Gain;
            const index = p * 4;
            output[index] = 128 - 127 * dx;
            output[index + 1] = 128 - 127 * dy;
            output[index + 2] = 128;
            output[index + 3] = source[index + 3];
          }
        }
      }
      // Borders only
      for (let y = 0; y < height; y++) {
        const xStep = y === 0 || y === height - 1 ? 1 : width - 1;
        const row = y * width;
        const aboveRow = y > 0 ? row - width : row;
        const belowRow = y + 1 < height ? row + width : row;
        for (let x = 0; x < width; x += xStep) {
          const p = row + x;
          const dx = (luma[x + 1 < width ? p + 1 : p] - luma[x > 0 ? p - 1 : p]) * inv255Gain;
          const dy = (luma[belowRow + x] - luma[aboveRow + x]) * inv255Gain;
          const invNormal = normalize ? 1 / Math.sqrt(dx * dx + dy * dy + 1) : 1;
          const index = p * 4;
          output[index] = 128 - 127 * dx * invNormal;
          output[index + 1] = 128 - 127 * dy * invNormal;
          output[index + 2] = normalize ? 128 + 127 * invNormal : 128;
          output[index + 3] = source[index + 3];
        }
      }
      if (equalize) this.equalizeRGB(destination);
      return;
    }

    for (let y = 0; y < height; y++) {
      const row = y * width;
      const hasAbove = y > 0;
      const hasBelow = y + 1 < height;
      for (let x = 0; x < width; x++) {
        const pixel = row + x;
        const center = luma[pixel];
        const left = x > 0 ? pixel - 1 : pixel;
        const right = x + 1 < width ? pixel + 1 : pixel;
        const above = hasAbove ? pixel - width : pixel;
        const below = hasBelow ? pixel + width : pixel;
        const lRight = hasAlpha && !source[right * 4 + 3] ? center : luma[right];
        const lLeft = hasAlpha && !source[left * 4 + 3] ? center : luma[left];
        const lBelow = hasAlpha && !source[below * 4 + 3] ? center : luma[below];
        const lAbove = hasAlpha && !source[above * 4 + 3] ? center : luma[above];
        const dx = (lRight - lLeft) * inv255;
        const dy = (lBelow - lAbove) * inv255;
        const index = pixel * 4;
        this._writeGradientPixel(output, index, dx, dy, gain, normalize, mode, cosA, sinA, source[index + 3]);
      }
    }
    if (equalize) this.equalizeRGB(destination);
  }

  processEdgeStrength(sourceObj, destination, options = {}) {
    const output = destination.data;
    const { data: source, width, height } = sourceObj;
    const radius = Number.isFinite(options.radius) ? Math.max(0, Math.min(60, Math.round(options.radius))) : 1;
    const smoothRadius = Number.isFinite(options.smoothRadius) ? Math.max(0, Math.min(60, Math.round(options.smoothRadius))) : 0;
    const gain = Number.isFinite(options.gain) ? Math.max(1, Math.min(100, options.gain)) : 3;
    const palette = heatmapColors(options.palette || "inferno");
    const hasAlpha = this._hasAlpha(sourceObj);

    const rawLuma = this._getLuma(sourceObj);
    const alphaMask = hasAlpha ? source : null;
    const luma = smoothRadius > 0 ? this._boxBlurFloat(rawLuma, width, height, smoothRadius, alphaMask) : rawLuma;
    const count = width * height;
    const gradSq = new Float32Array(count);

    for (let y = 0; y < height; y++) {
      const row = y * width;
      const aboveRow = y > 0 ? row - width : row;
      const belowRow = y + 1 < height ? row + width : row;
      for (let x = 0; x < width; x++) {
        const p = row + x;
        if (hasAlpha && !source[p * 4 + 3]) continue;
        const center = luma[p];
        const right = x + 1 < width ? p + 1 : p;
        const left = x > 0 ? p - 1 : p;
        const below = belowRow + x;
        const above = aboveRow + x;
        const lRight = hasAlpha && !source[right * 4 + 3] ? center : luma[right];
        const lLeft = hasAlpha && !source[left * 4 + 3] ? center : luma[left];
        const lBelow = hasAlpha && !source[below * 4 + 3] ? center : luma[below];
        const lAbove = hasAlpha && !source[above * 4 + 3] ? center : luma[above];
        const dx = (lRight - lLeft) * 0.5;
        const dy = (lBelow - lAbove) * 0.5;
        gradSq[p] = dx * dx + dy * dy;
      }
    }

    const smoothedSq = radius > 0 ? this._boxBlurFloat(gradSq, width, height, radius, alphaMask) : gradSq;
    const magnitude = new Float32Array(count);
    let sum = 0, sumSq = 0, max = 0, visible = 0;
    const hist = new Uint32Array(256);

    for (let p = 0, i = 0; p < count; p++, i += 4) {
      const alpha = source[i + 3];
      output[i + 3] = alpha;
      if (!alpha) {
        output[i] = output[i + 1] = output[i + 2] = 0;
        continue;
      }
      const mag = Math.sqrt(Math.max(0, smoothedSq[p]));
      magnitude[p] = mag;
      sum += mag;
      sumSq += mag * mag;
      if (mag > max) max = mag;
      hist[Math.min(255, Math.round(mag))]++;
      visible++;

      const idx = Math.min(255, Math.round(mag * gain * 2));
      const color = palette[idx];
      output[i] = color[0];
      output[i + 1] = color[1];
      output[i + 2] = color[2];
    }

    let p95 = 0;
    if (visible) {
      const target = Math.ceil(visible * 0.95);
      let seen = 0;
      for (let b = 0; b < 256; b++) {
        seen += hist[b];
        if (seen >= target) { p95 = b; break; }
      }
    }

    let regionStats = null;
    const region = options.region;
    if (region && region.width > 0 && region.height > 0) {
      const x0 = Math.max(0, region.x);
      const y0 = Math.max(0, region.y);
      const x1 = Math.min(width, region.x + region.width);
      const y1 = Math.min(height, region.y + region.height);
      let rSum = 0, rSumSq = 0, rMax = 0, rCount = 0;
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const p = y * width + x;
          if (!source[p * 4 + 3]) continue;
          const v = magnitude[p];
          rSum += v;
          rSumSq += v * v;
          if (v > rMax) rMax = v;
          rCount++;
        }
      }
      if (rCount) {
        regionStats = {
          count: rCount,
          mean: rSum / rCount,
          rms: Math.sqrt(rSumSq / rCount),
          max: rMax,
        };
      }
    }

    return {
      count: visible,
      mean: visible ? sum / visible : 0,
      rms: visible ? Math.sqrt(sumSq / visible) : 0,
      p95,
      max,
      regionStats,
    };
  }

  _wideMedianResidual(sourceObj, { data: output }, kernel, amplitude) {
    const { data: source, width, height } = sourceObj;
    if (!this._noiseHoriz || this._noiseHoriz.length < source.length) {
      this._noiseHoriz = new Uint8Array(source.length);
    }
    const horizontal = this._noiseHoriz;
    const radius = kernel >> 1;
    const stride = width * 4;
    const hasAlpha = this._hasAlpha(sourceObj);

    if (!hasAlpha && (kernel === 5 || kernel === 7)) {
      const maxX = width - 1;
      const maxY = height - 1;
      if (kernel === 5) {
        // Horizontal pass
        for (let y = 0; y < height; y++) {
          const row = y * stride;
          for (let x = 0; x < 2 && x < width; x++) {
            const index = row + x * 4;
            const i0 = row, i1 = row + (x < 1 ? 0 : x - 1) * 4, i3 = row + (x + 1 > maxX ? maxX : x + 1) * 4, i4 = row + (x + 2 > maxX ? maxX : x + 2) * 4;
            horizontal[index] = median5(source[i0], source[i1], source[index], source[i3], source[i4]);
            horizontal[index + 1] = median5(source[i0 + 1], source[i1 + 1], source[index + 1], source[i3 + 1], source[i4 + 1]);
            horizontal[index + 2] = median5(source[i0 + 2], source[i1 + 2], source[index + 2], source[i3 + 2], source[i4 + 2]);
          }
          const intEnd = row + (width - 2) * 4;
          for (let index = row + 8; index < intEnd; index += 4) {
            horizontal[index] = median5(source[index - 8], source[index - 4], source[index], source[index + 4], source[index + 8]);
            horizontal[index + 1] = median5(source[index - 7], source[index - 3], source[index + 1], source[index + 5], source[index + 9]);
            horizontal[index + 2] = median5(source[index - 6], source[index - 2], source[index + 2], source[index + 6], source[index + 10]);
          }
          for (let x = Math.max(2, width - 2); x < width; x++) {
            const index = row + x * 4;
            const i0 = row + (x - 2) * 4, i1 = row + (x - 1) * 4, i3 = row + (x + 1 > maxX ? maxX : x + 1) * 4, i4 = row + maxX * 4;
            horizontal[index] = median5(source[i0], source[i1], source[index], source[i3], source[i4]);
            horizontal[index + 1] = median5(source[i0 + 1], source[i1 + 1], source[index + 1], source[i3 + 1], source[i4 + 1]);
            horizontal[index + 2] = median5(source[i0 + 2], source[i1 + 2], source[index + 2], source[i3 + 2], source[i4 + 2]);
          }
        }
        // Vertical pass (strip-tiled for L1 cache locality)
        const s2 = stride * 2;
        const tileW = 64 * 4;
        for (let bx = 0; bx < stride; bx += tileW) {
          const bxEnd = bx + tileW < stride ? bx + tileW : stride;
          for (let y = 0; y < height; y++) {
            const row = y * stride;
            if (y >= 2 && y + 2 <= maxY) {
              for (let index = row + bx, end = row + bxEnd; index < end; index += 4) {
                const s0 = source[index] - median5(horizontal[index - s2], horizontal[index - stride], horizontal[index], horizontal[index + stride], horizontal[index + s2]);
                const s1 = source[index + 1] - median5(horizontal[index - s2 + 1], horizontal[index - stride + 1], horizontal[index + 1], horizontal[index + stride + 1], horizontal[index + s2 + 1]);
                const s2v = source[index + 2] - median5(horizontal[index - s2 + 2], horizontal[index - stride + 2], horizontal[index + 2], horizontal[index + stride + 2], horizontal[index + s2 + 2]);
                output[index] = (s0 < 0 ? -s0 : s0) * amplitude;
                output[index + 1] = (s1 < 0 ? -s1 : s1) * amplitude;
                output[index + 2] = (s2v < 0 ? -s2v : s2v) * amplitude;
                output[index + 3] = 255;
              }
            } else {
              const off0 = (y >= 2 ? y - 2 : 0) * stride;
              const off1 = (y >= 1 ? y - 1 : 0) * stride;
              const off3 = (y + 1 <= maxY ? y + 1 : maxY) * stride;
              const off4 = (y + 2 <= maxY ? y + 2 : maxY) * stride;
              for (let xOff = bx; xOff < bxEnd; xOff += 4) {
                const index = row + xOff;
                const s0 = source[index] - median5(horizontal[off0 + xOff], horizontal[off1 + xOff], horizontal[index], horizontal[off3 + xOff], horizontal[off4 + xOff]);
                const s1 = source[index + 1] - median5(horizontal[off0 + xOff + 1], horizontal[off1 + xOff + 1], horizontal[index + 1], horizontal[off3 + xOff + 1], horizontal[off4 + xOff + 1]);
                const s2v = source[index + 2] - median5(horizontal[off0 + xOff + 2], horizontal[off1 + xOff + 2], horizontal[index + 2], horizontal[off3 + xOff + 2], horizontal[off4 + xOff + 2]);
                output[index] = (s0 < 0 ? -s0 : s0) * amplitude;
                output[index + 1] = (s1 < 0 ? -s1 : s1) * amplitude;
                output[index + 2] = (s2v < 0 ? -s2v : s2v) * amplitude;
                output[index + 3] = 255;
              }
            }
          }
        }
        return;
      }
      // kernel === 7
      for (let y = 0; y < height; y++) {
        const row = y * stride;
        for (let x = 0; x < 3 && x < width; x++) {
          const index = row + x * 4;
          const i0 = row, i1 = row + (x < 2 ? 0 : x - 2) * 4, i2 = row + (x < 1 ? 0 : x - 1) * 4;
          const i4 = row + (x + 1 > maxX ? maxX : x + 1) * 4, i5 = row + (x + 2 > maxX ? maxX : x + 2) * 4, i6 = row + (x + 3 > maxX ? maxX : x + 3) * 4;
          horizontal[index] = median7(source[i0], source[i1], source[i2], source[index], source[i4], source[i5], source[i6]);
          horizontal[index + 1] = median7(source[i0 + 1], source[i1 + 1], source[i2 + 1], source[index + 1], source[i4 + 1], source[i5 + 1], source[i6 + 1]);
          horizontal[index + 2] = median7(source[i0 + 2], source[i1 + 2], source[i2 + 2], source[index + 2], source[i4 + 2], source[i5 + 2], source[i6 + 2]);
        }
        const intEnd = row + (width - 3) * 4;
        for (let index = row + 12; index < intEnd; index += 4) {
          horizontal[index] = median7(source[index - 12], source[index - 8], source[index - 4], source[index], source[index + 4], source[index + 8], source[index + 12]);
          horizontal[index + 1] = median7(source[index - 11], source[index - 7], source[index - 3], source[index + 1], source[index + 5], source[index + 9], source[index + 13]);
          horizontal[index + 2] = median7(source[index - 10], source[index - 6], source[index - 2], source[index + 2], source[index + 6], source[index + 10], source[index + 14]);
        }
        for (let x = Math.max(3, width - 3); x < width; x++) {
          const index = row + x * 4;
          const i0 = row + (x - 3) * 4, i1 = row + (x - 2) * 4, i2 = row + (x - 1) * 4;
          const i4 = row + (x + 1 > maxX ? maxX : x + 1) * 4, i5 = row + (x + 2 > maxX ? maxX : x + 2) * 4, i6 = row + maxX * 4;
          horizontal[index] = median7(source[i0], source[i1], source[i2], source[index], source[i4], source[i5], source[i6]);
          horizontal[index + 1] = median7(source[i0 + 1], source[i1 + 1], source[i2 + 1], source[index + 1], source[i4 + 1], source[i5 + 1], source[i6 + 1]);
          horizontal[index + 2] = median7(source[i0 + 2], source[i1 + 2], source[i2 + 2], source[index + 2], source[i4 + 2], source[i5 + 2], source[i6 + 2]);
        }
      }
      const s2 = stride * 2;
      const s3 = stride * 3;
      const tileW = 64 * 4;
      for (let bx = 0; bx < stride; bx += tileW) {
        const bxEnd = bx + tileW < stride ? bx + tileW : stride;
        for (let y = 0; y < height; y++) {
          const row = y * stride;
          if (y >= 3 && y + 3 <= maxY) {
            for (let index = row + bx, end = row + bxEnd; index < end; index += 4) {
              const s0 = source[index] - median7(horizontal[index - s3], horizontal[index - s2], horizontal[index - stride], horizontal[index], horizontal[index + stride], horizontal[index + s2], horizontal[index + s3]);
              const s1 = source[index + 1] - median7(horizontal[index - s3 + 1], horizontal[index - s2 + 1], horizontal[index - stride + 1], horizontal[index + 1], horizontal[index + stride + 1], horizontal[index + s2 + 1], horizontal[index + s3 + 1]);
              const s2v = source[index + 2] - median7(horizontal[index - s3 + 2], horizontal[index - s2 + 2], horizontal[index - stride + 2], horizontal[index + 2], horizontal[index + stride + 2], horizontal[index + s2 + 2], horizontal[index + s3 + 2]);
              output[index] = (s0 < 0 ? -s0 : s0) * amplitude;
              output[index + 1] = (s1 < 0 ? -s1 : s1) * amplitude;
              output[index + 2] = (s2v < 0 ? -s2v : s2v) * amplitude;
              output[index + 3] = 255;
            }
          } else {
            const off0 = (y >= 3 ? y - 3 : 0) * stride;
            const off1 = (y >= 2 ? y - 2 : 0) * stride;
            const off2 = (y >= 1 ? y - 1 : 0) * stride;
            const off4 = (y + 1 <= maxY ? y + 1 : maxY) * stride;
            const off5 = (y + 2 <= maxY ? y + 2 : maxY) * stride;
            const off6 = (y + 3 <= maxY ? y + 3 : maxY) * stride;
            for (let xOff = bx; xOff < bxEnd; xOff += 4) {
              const index = row + xOff;
              const s0 = source[index] - median7(horizontal[off0 + xOff], horizontal[off1 + xOff], horizontal[off2 + xOff], horizontal[index], horizontal[off4 + xOff], horizontal[off5 + xOff], horizontal[off6 + xOff]);
              const s1 = source[index + 1] - median7(horizontal[off0 + xOff + 1], horizontal[off1 + xOff + 1], horizontal[off2 + xOff + 1], horizontal[index + 1], horizontal[off4 + xOff + 1], horizontal[off5 + xOff + 1], horizontal[off6 + xOff + 1]);
              const s2v = source[index + 2] - median7(horizontal[off0 + xOff + 2], horizontal[off1 + xOff + 2], horizontal[off2 + xOff + 2], horizontal[index + 2], horizontal[off4 + xOff + 2], horizontal[off5 + xOff + 2], horizontal[off6 + xOff + 2]);
              output[index] = (s0 < 0 ? -s0 : s0) * amplitude;
              output[index + 1] = (s1 < 0 ? -s1 : s1) * amplitude;
              output[index + 2] = (s2v < 0 ? -s2v : s2v) * amplitude;
              output[index + 3] = 255;
            }
          }
        }
      }
      return;
    }

    const samples = new Uint8Array(kernel);
    for (const vertical of [false, true]) {
      const input = vertical ? horizontal : source;
      const target = vertical ? output : horizontal;
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const index = (y * width + x) * 4;
          target[index + 3] = source[index + 3];
          if (!source[index + 3]) continue;
          for (let channel = 0; channel < 3; channel++) {
            for (let sample = 0; sample < kernel; sample++) {
              const sx = vertical ? x : Math.max(0, Math.min(width - 1, x + sample - radius));
              const sy = vertical ? Math.max(0, Math.min(height - 1, y + sample - radius)) : y;
              const position = (sy * width + sx) * 4;
              samples[sample] = input[(source[position + 3] ? position : index) + channel];
            }
            const median = kernel === 5
              ? median5(samples[0], samples[1], samples[2], samples[3], samples[4])
              : kernel === 7
                ? median7(samples[0], samples[1], samples[2], samples[3], samples[4], samples[5], samples[6])
                : (samples.sort(), samples[radius]);
            target[index + channel] = vertical ? Math.abs(source[index + channel] - median) * amplitude : median;
          }
        }
      }
    }
  }

  processNoiseAnalysis(image, destination, amplitude, equalize, mode = "median", { kernel = 3, window = 32, onRegion } = {}) {
    const { data: source, width, height } = image;
    if (mode === "residual-variance") {
      this.processNoiseAnalysis(image, destination, 1, false, "median", { kernel });
      const { data } = destination;
      for (let top = 0; top < height; top += window) {
        for (let left = 0; left < width; left += window) {
          const bottom = Math.min(height, top + window);
          const right = Math.min(width, left + window);
          let sum = 0, squares = 0, count = 0;
          for (let y = top; y < bottom; y++) {
            for (let x = left; x < right; x++) {
              const index = (y * width + x) * 4;
              if (!data[index + 3]) continue;
              const value = pixelLuma(data[index], data[index + 1], data[index + 2]);
              sum += value;
              squares += value * value;
              count++;
            }
          }
          if (!count) continue;
          const mean = sum / count;
          const variance = Math.max(0, squares / count - mean * mean);
          onRegion?.({ x: left, y: top, width: right - left, height: bottom - top, value: variance });
          const spread = Math.sqrt(variance) * amplitude;
          for (let y = top; y < bottom; y++) {
            for (let x = left; x < right; x++) {
              const index = (y * width + x) * 4;
              data[index] = data[index + 1] = data[index + 2] = spread;
            }
          }
        }
      }
      if (equalize) this.equalizeRGB(destination);
      return;
    }

    if (mode === "median" && (kernel === 5 || kernel === 7)) {
      this._wideMedianResidual(image, destination, kernel, amplitude);
      if (equalize) this.equalizeRGB(destination);
      return;
    }
    const output = destination.data;
    const len = source.length;
    const stride = width * 4;

    if (mode === "median") {
      if (!this._noiseHoriz || this._noiseHoriz.length < len) {
        this._noiseHoriz = new Uint8Array(len);
      }
      const horizontal = this._noiseHoriz;
      const hasAlpha = this._hasAlpha(image);

      if (!hasAlpha && width > 2 && height > 2) {
        for (let y = 0; y < height; y++) {
          const row = y * stride;
          horizontal[row] = source[row];
          horizontal[row + 1] = source[row + 1];
          horizontal[row + 2] = source[row + 2];

          let r0 = source[row], g0 = source[row + 1], b0 = source[row + 2];
          let r1 = source[row + 4], g1 = source[row + 5], b1 = source[row + 6];
          const rowEnd = row + (width - 1) * 4;
          for (let index = row + 4; index < rowEnd; index += 4) {
            const r2 = source[index + 4], g2 = source[index + 5], b2 = source[index + 6];
            let mn = r0 < r1 ? r0 : r1, mx = r0 > r1 ? r0 : r1;
            horizontal[index] = r2 < mn ? mn : r2 > mx ? mx : r2;
            mn = g0 < g1 ? g0 : g1; mx = g0 > g1 ? g0 : g1;
            horizontal[index + 1] = g2 < mn ? mn : g2 > mx ? mx : g2;
            mn = b0 < b1 ? b0 : b1; mx = b0 > b1 ? b0 : b1;
            horizontal[index + 2] = b2 < mn ? mn : b2 > mx ? mx : b2;
            r0 = r1; g0 = g1; b0 = b1;
            r1 = r2; g1 = g2; b1 = b2;
          }
          horizontal[rowEnd] = source[rowEnd];
          horizontal[rowEnd + 1] = source[rowEnd + 1];
          horizontal[rowEnd + 2] = source[rowEnd + 2];
        }

        // Top row y = 0
        for (let index = 0; index < stride; index += 4) {
          const d0 = source[index] - horizontal[index];
          const d1 = source[index + 1] - horizontal[index + 1];
          const d2 = source[index + 2] - horizontal[index + 2];
          output[index] = (d0 < 0 ? -d0 : d0) * amplitude;
          output[index + 1] = (d1 < 0 ? -d1 : d1) * amplitude;
          output[index + 2] = (d2 < 0 ? -d2 : d2) * amplitude;
          output[index + 3] = 255;
        }
        const lastRow = (height - 1) * stride;
        const tileW = 64 * 4;
        for (let bx = 0; bx < stride; bx += tileW) {
          const bxEnd = bx + tileW < stride ? bx + tileW : stride;
          for (let y = 1; y < height - 1; y++) {
            const row = y * stride;
            for (let index = row + bx, end = row + bxEnd; index < end; index += 4) {
              let a = horizontal[index - stride], b = horizontal[index], c = horizontal[index + stride];
              let mn = a < b ? a : b, mx = a > b ? a : b;
              let d = source[index] - (c < mn ? mn : c > mx ? mx : c);
              output[index] = (d < 0 ? -d : d) * amplitude;

              a = horizontal[index - stride + 1]; b = horizontal[index + 1]; c = horizontal[index + stride + 1];
              mn = a < b ? a : b; mx = a > b ? a : b;
              d = source[index + 1] - (c < mn ? mn : c > mx ? mx : c);
              output[index + 1] = (d < 0 ? -d : d) * amplitude;

              a = horizontal[index - stride + 2]; b = horizontal[index + 2]; c = horizontal[index + stride + 2];
              mn = a < b ? a : b; mx = a > b ? a : b;
              d = source[index + 2] - (c < mn ? mn : c > mx ? mx : c);
              output[index + 2] = (d < 0 ? -d : d) * amplitude;
              output[index + 3] = 255;
            }
          }
        }
        for (let index = lastRow; index < len; index += 4) {
          const d0 = source[index] - horizontal[index];
          const d1 = source[index + 1] - horizontal[index + 1];
          const d2 = source[index + 2] - horizontal[index + 2];
          output[index] = (d0 < 0 ? -d0 : d0) * amplitude;
          output[index + 1] = (d1 < 0 ? -d1 : d1) * amplitude;
          output[index + 2] = (d2 < 0 ? -d2 : d2) * amplitude;
          output[index + 3] = 255;
        }
      } else {
        for (let y = 0; y < height; y++) {
          const row = y * stride;
          for (let x = 0; x < width; x++) {
            const index = row + x * 4;
            if (!source[index + 3]) continue;
            const left = x > 0 && source[index - 1] ? index - 4 : index;
            const right = x + 1 < width && source[index + 7] ? index + 4 : index;

            let a = source[left], b = source[index], c = source[right];
            horizontal[index] = a > b ? (b > c ? b : a > c ? c : a) : (a > c ? a : b > c ? c : b);

            a = source[left + 1]; b = source[index + 1]; c = source[right + 1];
            horizontal[index + 1] = a > b ? (b > c ? b : a > c ? c : a) : (a > c ? a : b > c ? c : b);

            a = source[left + 2]; b = source[index + 2]; c = source[right + 2];
            horizontal[index + 2] = a > b ? (b > c ? b : a > c ? c : a) : (a > c ? a : b > c ? c : b);
          }
        }

        for (let y = 0; y < height; y++) {
          const row = y * stride;
          const hasAbove = y > 0;
          const hasBelow = y + 1 < height;
          for (let x = 0; x < width; x++) {
            const index = row + x * 4;
            const alpha = source[index + 3];
            output[index + 3] = alpha;
            if (!alpha) continue;
            const above = hasAbove && source[index - stride + 3] ? index - stride : index;
            const below = hasBelow && source[index + stride + 3] ? index + stride : index;

            let a = horizontal[above], b = horizontal[index], c = horizontal[below];
            let smooth = a > b ? (b > c ? b : a > c ? c : a) : (a > c ? a : b > c ? c : b);
            output[index] = Math.abs(source[index] - smooth) * amplitude;

            a = horizontal[above + 1]; b = horizontal[index + 1]; c = horizontal[below + 1];
            smooth = a > b ? (b > c ? b : a > c ? c : a) : (a > c ? a : b > c ? c : b);
            output[index + 1] = Math.abs(source[index + 1] - smooth) * amplitude;

            a = horizontal[above + 2]; b = horizontal[index + 2]; c = horizontal[below + 2];
            smooth = a > b ? (b > c ? b : a > c ? c : a) : (a > c ? a : b > c ? c : b);
            output[index + 2] = Math.abs(source[index + 2] - smooth) * amplitude;
          }
        }
      }
    } else if (mode === "laplacian") {
      const hasAlpha = this._hasAlpha(image);
      const factor = amplitude * 0.5;
      if (!hasAlpha && width > 2 && height > 2) {
        for (let y = 1; y < height - 1; y++) {
          const row = y * stride;
          const rowEnd = row + (width - 1) * 4;
          for (let index = row + 4; index < rowEnd; index += 4) {
            output[index] = Math.abs(4 * source[index] - (source[index - 4] + source[index + 4] + source[index - stride] + source[index + stride])) * factor;
            output[index + 1] = Math.abs(4 * source[index + 1] - (source[index - 3] + source[index + 5] + source[index - stride + 1] + source[index + stride + 1])) * factor;
            output[index + 2] = Math.abs(4 * source[index + 2] - (source[index - 2] + source[index + 6] + source[index - stride + 2] + source[index + stride + 2])) * factor;
            output[index + 3] = 255;
          }
        }
        for (let y = 0; y < height; y++) {
          const xStep = y === 0 || y === height - 1 ? 1 : width - 1;
          const row = y * stride;
          const aboveOff = y > 0 ? -stride : 0;
          const belowOff = y + 1 < height ? stride : 0;
          for (let x = 0; x < width; x += xStep) {
            const index = row + x * 4;
            const left = x > 0 ? index - 4 : index;
            const right = x + 1 < width ? index + 4 : index;
            const above = index + aboveOff;
            const below = index + belowOff;
            output[index] = Math.abs(4 * source[index] - (source[left] + source[right] + source[above] + source[below])) * factor;
            output[index + 1] = Math.abs(4 * source[index + 1] - (source[left + 1] + source[right + 1] + source[above + 1] + source[below + 1])) * factor;
            output[index + 2] = Math.abs(4 * source[index + 2] - (source[left + 2] + source[right + 2] + source[above + 2] + source[below + 2])) * factor;
            output[index + 3] = 255;
          }
        }
      } else {
        for (let y = 0; y < height; y++) {
          const row = y * stride;
          const aboveOff = y > 0 ? -stride : 0;
          const belowOff = y + 1 < height ? stride : 0;
          for (let x = 0; x < width; x++) {
            const index = row + x * 4;
            const alpha = source[index + 3];
            output[index + 3] = alpha;
            if (!alpha) continue;
            const left = x > 0 && source[index - 1] ? index - 4 : index;
            const right = x + 1 < width && source[index + 7] ? index + 4 : index;
            const above = source[index + aboveOff + 3] ? index + aboveOff : index;
            const below = source[index + belowOff + 3] ? index + belowOff : index;
            output[index] = Math.abs(4 * source[index] - (source[left] + source[right] + source[above] + source[below])) * factor;
            output[index + 1] = Math.abs(4 * source[index + 1] - (source[left + 1] + source[right + 1] + source[above + 1] + source[below + 1])) * factor;
            output[index + 2] = Math.abs(4 * source[index + 2] - (source[left + 2] + source[right + 2] + source[above + 2] + source[below + 2])) * factor;
          }
        }
      }
    } else if (mode === "variance") {
      const luma = this._getLuma({ data: source, width, height });
      const inv9 = 1 / 9;
      for (let y = 0; y < height; y++) {
        if (y > 0 && y + 1 < height && width > 2) {
          const r0 = (y - 1) * width;
          const r1 = y * width;
          const r2 = (y + 1) * width;
          // Border columns x = 0 and x = width - 1
          for (const bx of [0, width - 1]) {
            const x0 = bx > 0 ? bx - 1 : 0;
            const x1 = bx + 1 < width ? bx + 1 : width - 1;
            const index = (r1 + bx) * 4;
            const alpha = source[index + 3];
            output[index + 3] = alpha;
            if (!alpha) continue;
            let sum = 0, sq = 0, cnt = 0;
            for (let ny = y - 1; ny <= y + 1; ny++) {
              const nRow = ny * width;
              for (let nx = x0; nx <= x1; nx++) {
                const v = luma[nRow + nx];
                sum += v; sq += v * v; cnt++;
              }
            }
            const mean = sum / cnt;
            const std = Math.sqrt(Math.max(0, sq / cnt - mean * mean)) * amplitude;
            output[index] = output[index + 1] = output[index + 2] = std;
          }
          // Fast unrolled 3x3 interior without bounds checks or nested loops
          for (let x = 1; x < width - 1; x++) {
            const index = (r1 + x) * 4;
            const alpha = source[index + 3];
            output[index + 3] = alpha;
            if (!alpha) continue;
            const p00 = luma[r0 + x - 1], p01 = luma[r0 + x], p02 = luma[r0 + x + 1];
            const p10 = luma[r1 + x - 1], p11 = luma[r1 + x], p12 = luma[r1 + x + 1];
            const p20 = luma[r2 + x - 1], p21 = luma[r2 + x], p22 = luma[r2 + x + 1];
            const sum = p00 + p01 + p02 + p10 + p11 + p12 + p20 + p21 + p22;
            const sq = p00 * p00 + p01 * p01 + p02 * p02 + p10 * p10 + p11 * p11 + p12 * p12 + p20 * p20 + p21 * p21 + p22 * p22;
            const mean = sum * inv9;
            const std = Math.sqrt(Math.max(0, sq * inv9 - mean * mean)) * amplitude;
            output[index] = output[index + 1] = output[index + 2] = std;
          }
          continue;
        }
        const y0 = y > 0 ? y - 1 : 0;
        const y1 = y + 1 < height ? y + 1 : height - 1;
        for (let x = 0; x < width; x++) {
          const x0 = x > 0 ? x - 1 : 0;
          const x1 = x + 1 < width ? x + 1 : width - 1;
          const index = (y * width + x) * 4;
          const alpha = source[index + 3];
          output[index + 3] = alpha;
          if (!alpha) continue;
          let sum = 0, sq = 0, cnt = 0;
          for (let ny = y0; ny <= y1; ny++) {
            const nRow = ny * width;
            for (let nx = x0; nx <= x1; nx++) {
              const v = luma[nRow + nx];
              sum += v; sq += v * v; cnt++;
            }
          }
          const mean = sum / cnt;
          const std = Math.sqrt(Math.max(0, sq / cnt - mean * mean)) * amplitude;
          output[index] = std;
          output[index + 1] = std;
          output[index + 2] = std;
        }
      }
    } else {
      for (let i = 0; i < len; i += 4) {
        const alpha = source[i + 3];
        output[i + 3] = alpha;
        if (!alpha) continue;
        const r = source[i], g = source[i + 1], b = source[i + 2];
        if (mode === "luma") {
          const y = 0.299 * r + 0.587 * g + 0.114 * b;
          output[i] = y; output[i + 1] = y; output[i + 2] = y;
        } else if (mode === "cb") {
          const cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b;
          output[i] = cb; output[i + 1] = cb; output[i + 2] = cb;
        } else if (mode === "cr") {
          const cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;
          output[i] = cr; output[i + 1] = cr; output[i + 2] = cr;
        } else if (mode === "red") {
          output[i] = r; output[i + 1] = r; output[i + 2] = r;
        } else if (mode === "green") {
          output[i] = g; output[i + 1] = g; output[i + 2] = g;
        } else if (mode === "blue") {
          output[i] = b; output[i + 1] = b; output[i + 2] = b;
        }
      }
    }

    if (equalize) this.equalizeRGB(destination);
  }

  async processFastELA(sourceCanvas, original, quality, orientation) {
    const { width, height } = sourceCanvas;
    const frame = jpegRecompressionFrame(sourceCanvas, orientation, (w, h) => {
      const canvas = typeof document !== "undefined"
        ? (this._elaStoredCanvas ??= document.createElement("canvas"))
        : new OffscreenCanvas(w, h);
      if (canvas.width !== w) canvas.width = w;
      if (canvas.height !== h) canvas.height = h;
      return canvas;
    });
    const blob = await new Promise((resolve) => frame.canvas.toBlob(resolve, "image/jpeg", quality / 100));
    if (blob?.type !== "image/jpeg") throw new Error("The browser could not encode a JPEG preview.");

    const recompressed = await createImageBitmap(blob);
    try {
      const canvas = typeof document !== "undefined"
        ? (this._elaDecodeCanvas ??= document.createElement("canvas"))
        : new OffscreenCanvas(width, height);
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
        this._elaDecodeCtx = null;
      }
      const context = (this._elaDecodeCtx ??= canvas.getContext("2d", { willReadFrequently: true }));
      frame.draw(context, recompressed);
      const { data } = context.getImageData(0, 0, width, height);
      const orig = original.data;
      const len = data.length;
      for (let index = 0; index < len; index += 4) {
        data[index] = Math.abs(data[index] - orig[index]);
        data[index + 1] = Math.abs(data[index + 1] - orig[index + 1]);
        data[index + 2] = Math.abs(data[index + 2] - orig[index + 2]);
      }
      return data;
    } finally {
      recompressed.close();
    }
  }

  drawELAPreview(context, differences, width, height, gain, targetImageData = null, options = {}) {
    const result = targetImageData || context.createImageData(width, height);
    const out = result.data;
    const len = out.length;
    const threshold = Number.isFinite(options.threshold) ? Math.max(0, Math.min(100, options.threshold)) : 0;
    const display = options.display || "rgb";
    const palette = display === "heat" ? heatmapColors("inferno")
      : display === "gray" ? heatmapColors("grayscale")
      : display === "cyan" ? heatmapColors("cyan")
      : null;
    for (let index = 0; index < len; index += 4) {
      const dr = differences[index], dg = differences[index + 1], db = differences[index + 2];
      const maxD = dr >= dg ? (dr >= db ? dr : db) : (dg >= db ? dg : db);
      if (maxD <= threshold) {
        out[index] = out[index + 1] = out[index + 2] = 0;
        out[index + 3] = 255;
        continue;
      }
      if (palette) {
        const idx = Math.min(255, Math.round(maxD * gain));
        const color = palette[idx];
        out[index] = color[0];
        out[index + 1] = color[1];
        out[index + 2] = color[2];
      } else {
        out[index] = dr * gain;
        out[index + 1] = dg * gain;
        out[index + 2] = db * gain;
      }
      out[index + 3] = 255;
    }
    if (options.commit !== false) context.putImageData(result, 0, 0);
    return result;
  }

  drawGhostHeatmap(context, differences, width, height, gain, original, opacity, targetImageData = null, palette = "default") {
    const result = targetImageData || context.createImageData(width, height);
    const out = result.data;
    const orig = original.data;
    const len = out.length;
    const scale = gain / 765;
    const colors = palette === "default" ? null : heatmapColors(palette);
    const lut = this._ghostLut;
    for (let sum = 0; sum < 766; sum++) {
      let t = sum * scale;
      if (t > 1) t = 1;
      const off = sum * 3;
      if (colors) {
        const entry = colors[Math.round(t * 255)];
        lut[off] = entry[0];
        lut[off + 1] = entry[1];
        lut[off + 2] = entry[2];
      } else if (t < 0.25) {
        const k = t * 4;
        lut[off] = 12;
        lut[off + 1] = 28 + k * 140;
        lut[off + 2] = 70 + k * 185;
      } else if (t < 0.6) {
        const k = (t - 0.25) / 0.35;
        lut[off] = 12 + k * 238;
        lut[off + 1] = 168 + k * 60;
        lut[off + 2] = 255 - k * 200;
      } else {
        const k = (t - 0.6) / 0.4;
        lut[off] = 250 + k * 5;
        lut[off + 1] = 228 - k * 165;
        lut[off + 2] = 55 - k * 35;
      }
    }
    if (opacity >= 1) {
      for (let i = 0; i < len; i += 4) {
        const idx = (differences[i] + differences[i + 1] + differences[i + 2]) * 3;
        out[i] = lut[idx];
        out[i + 1] = lut[idx + 1];
        out[i + 2] = lut[idx + 2];
        out[i + 3] = 255;
      }
    } else if (opacity <= 0) {
      for (let i = 0; i < len; i += 4) {
        out[i] = orig[i];
        out[i + 1] = orig[i + 1];
        out[i + 2] = orig[i + 2];
        out[i + 3] = 255;
      }
    } else {
      const inv = 1 - opacity;
      for (let i = 0; i < len; i += 4) {
        const idx = (differences[i] + differences[i + 1] + differences[i + 2]) * 3;
        out[i] = orig[i] * inv + lut[idx] * opacity;
        out[i + 1] = orig[i + 1] * inv + lut[idx + 1] * opacity;
        out[i + 2] = orig[i + 2] * inv + lut[idx + 2] * opacity;
        out[i + 3] = 255;
      }
    }
    context.putImageData(result, 0, 0);
    return result;
  }

  drawQualityCurve(canvas, curve, activeQuality) {
    const ctx = canvas.getContext("2d");
    const { width: w, height: h } = canvas;
    ctx.clearRect(0, 0, w, h);
    if (!curve?.length) return;
    const maxMse = Math.max(...curve.map((p) => p.mse), 0.1);
    const padX = 8, padY = 8;
    const innerW = w - padX * 2, innerH = h - padY * 2;

    ctx.strokeStyle = "rgba(255, 255, 255, 0.12)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(padX, padY + innerH);
    ctx.lineTo(padX + innerW, padY + innerH);
    ctx.stroke();

    ctx.strokeStyle = "#e4e4e7";
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    curve.forEach((pt, idx) => {
      const x = padX + ((pt.quality - 15) / 85) * innerW;
      const y = padY + innerH - (pt.mse / maxMse) * innerH;
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    for (const pt of curve) {
      const x = padX + ((pt.quality - 15) / 85) * innerW;
      const y = padY + innerH - (pt.mse / maxMse) * innerH;
      const isSelected = pt.quality === activeQuality;
      ctx.fillStyle = isSelected ? "#f59e0b" : "#a1a1aa";
      ctx.beginPath();
      ctx.arc(x, y, isSelected ? 4 : 2.2, 0, Math.PI * 2);
      ctx.fill();
    }
  }
}

export function compareThumbnailLuminance(a, b) {
  const count = a.length >>> 2;
  let variesA = false, variesB = false, firstA, firstB;
  let sumA = 0, sumB = 0, squareA = 0, squareB = 0, products = 0, delta = 0;
  const threshold = 16;
  let maximum = 0, aboveThreshold = 0;
  for (let i = 0; i < a.length; i += 4) {
    const x = 0.299 * a[i] + 0.587 * a[i + 1] + 0.114 * a[i + 2];
    const y = 0.299 * b[i] + 0.587 * b[i + 1] + 0.114 * b[i + 2];
    if (i === 0) { firstA = x; firstB = y; }
    variesA ||= x !== firstA;
    variesB ||= y !== firstB;
    sumA += x;
    sumB += y;
    squareA += x * x;
    squareB += y * y;
    products += x * y;
    const difference = Math.abs(x - y);
    delta += difference;
    maximum = Math.max(maximum, difference);
    if (difference > threshold) aboveThreshold++;
  }
  const inv = 1 / count;
  const ma = sumA * inv, mb = sumB * inv;
  const varianceA = Math.max(0, squareA * inv - ma * ma);
  const varianceB = Math.max(0, squareB * inv - mb * mb);
  const correlation = variesA && variesB && varianceA > 0 && varianceB > 0
    ? Math.max(-1, Math.min(1, (products * inv - ma * mb) / Math.sqrt(varianceA * varianceB)))
    : null;
  return { correlation, mean_difference: delta * inv, max_difference: maximum,
    difference_threshold: threshold, above_threshold_pct: aboveThreshold * inv * 100 };
}

function drawThumbnailFrame(source, angle, mirror, width, height, cover = false) {
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.translate(width / 2, height / 2);
  ctx.scale(mirror ? -1 : 1, 1);
  ctx.rotate(angle * Math.PI / 180);
  const swap = angle % 180 !== 0;
  const targetWidth = swap ? height : width;
  const targetHeight = swap ? width : height;
  if (cover) {
    const scale = Math.max(targetWidth / source.width, targetHeight / source.height);
    const scaledWidth = source.width * scale;
    const scaledHeight = source.height * scale;
    ctx.drawImage(source, -scaledWidth / 2, -scaledHeight / 2, scaledWidth, scaledHeight);
  } else {
    ctx.drawImage(source, -targetWidth / 2, -targetHeight / 2, targetWidth, targetHeight);
  }
  return canvas;
}

export async function alignThumbnailProof(thumbnail, primary, beforeOrientation = () => {}) {
  const aspect = primary.width / primary.height;
  const primaryCache = new Map();
  let best;
  for (const angle of [0, 90, 180, 270]) {
    beforeOrientation();
    const swap = angle % 180 !== 0;
    const width = swap ? thumbnail.height : thumbnail.width;
    const height = swap ? thumbnail.width : thumbnail.height;
    const aspectDistance = Math.abs(Math.log((width / height) / aspect));
    const scale = Math.min(1, 256 / Math.max(width, height));
    const w = Math.max(1, Math.round(width * scale));
    const h = Math.max(1, Math.round(height * scale));
    const dimKey = `${w}x${h}`;
    let mainEntry = primaryCache.get(dimKey);
    if (!mainEntry) {
      const main = drawThumbnailFrame(primary, 0, false, w, h, true);
      const pixels = main.getContext("2d").getImageData(0, 0, w, h).data;
      mainEntry = { main, pixels };
      primaryCache.set(dimKey, mainEntry);
    }
    for (const mirrored of [false, true]) {
      const thumb = drawThumbnailFrame(thumbnail, angle, mirrored, w, h);
      const thumbImg = thumb.getContext("2d").getImageData(0, 0, w, h);
      const metrics = compareThumbnailLuminance(thumbImg.data, mainEntry.pixels);
      if (!best || aspectDistance < best.aspectDistance ||
          (aspectDistance === best.aspectDistance && (metrics.correlation ?? -2) > (best.metrics.correlation ?? -2))) {
        best = {
          aspectDistance,
          thumbnail: thumb,
          primary: mainEntry.main,
          metrics: { ...metrics, thumbnail_width: width, thumbnail_height: height, primary_width: primary.width, primary_height: primary.height, rotation_degrees: angle, mirrored, thumbnail_aspect_ratio: width / height, primary_aspect_ratio: aspect },
        };
      }
    }
  }
  const { width, height } = best.thumbnail;
  const proof = new OffscreenCanvas(width * 2 + 8, height);
  const ctx = proof.getContext("2d");
  ctx.drawImage(best.thumbnail, 0, 0);
  ctx.drawImage(best.primary, width + 8, 0);
  return { metrics: best.metrics, blob: await proof.convertToBlob({ type: "image/png" }) };
}

function drawThumbnailReference(ctx, image, width, height, referenceImage) {
  if (!referenceImage) {
    ctx.drawImage(image, width + 8, 0, width, height, 0, 0, width, height);
    return;
  }
  const refWidth = referenceImage.naturalWidth || referenceImage.width || 0;
  const refHeight = referenceImage.naturalHeight || referenceImage.height || 0;
  if (refWidth <= 0 || refHeight <= 0) {
    ctx.drawImage(image, width + 8, 0, width, height, 0, 0, width, height);
    return;
  }
  const scale = Math.min(width / refWidth, height / refHeight);
  const drawWidth = refWidth * scale;
  const drawHeight = refHeight * scale;
  const dx = (width - drawWidth) / 2;
  const dy = (height - drawHeight) / 2;
  ctx.drawImage(referenceImage, 0, 0, refWidth, refHeight, dx, dy, drawWidth, drawHeight);
}

export function renderThumbnailProofOverlay(canvas, image, opacityPct = 50, mode = "blend", referenceImage = null) {
  if (!canvas || !image || image.complete === false) return false;
  const srcWidth = image.naturalWidth || image.width || 0;
  const srcHeight = image.naturalHeight || image.height || 0;
  const width = Math.floor((srcWidth - 8) / 2);
  const height = srcHeight;
  if (width <= 0 || height <= 0) return false;

  const pct = Number.isFinite(Number(opacityPct)) ? Number(opacityPct) : 50;
  const alpha = Math.max(0, Math.min(1, pct / 100));
  const refWidth = referenceImage ? (referenceImage.naturalWidth || referenceImage.width || 0) : 0;
  const refHeight = referenceImage ? (referenceImage.naturalHeight || referenceImage.height || 0) : 0;
  const hasRef = refWidth > 0 && refHeight > 0;

  if (mode === "side-by-side") {
    const rightWidth = hasRef ? Math.max(1, Math.round(height * (refWidth / refHeight))) : width;
    const totalWidth = hasRef ? width + 8 + rightWidth : srcWidth;
    if (canvas.width !== totalWidth) canvas.width = totalWidth;
    if (canvas.height !== height) canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) return false;
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = "source-over";
    ctx.clearRect(0, 0, totalWidth, height);
    if (hasRef) {
      ctx.drawImage(image, 0, 0, width, height, 0, 0, width, height);
      ctx.drawImage(referenceImage, 0, 0, refWidth, refHeight, width + 8, 0, rightWidth, height);
    } else {
      ctx.drawImage(image, 0, 0, srcWidth, height);
    }
    return true;
  }

  if (mode === "primary") {
    const targetWidth = hasRef ? refWidth : width;
    const targetHeight = hasRef ? refHeight : height;
    if (canvas.width !== targetWidth) canvas.width = targetWidth;
    if (canvas.height !== targetHeight) canvas.height = targetHeight;
    const ctx = canvas.getContext("2d");
    if (!ctx) return false;
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = "source-over";
    ctx.clearRect(0, 0, targetWidth, targetHeight);
    if (hasRef) {
      ctx.drawImage(referenceImage, 0, 0, refWidth, refHeight, 0, 0, refWidth, refHeight);
    } else {
      ctx.drawImage(image, width + 8, 0, width, height, 0, 0, width, height);
    }
    return true;
  }

  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;

  const ctx = canvas.getContext("2d");
  if (!ctx) return false;

  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = "source-over";
  ctx.clearRect(0, 0, width, height);

  if (mode === "thumbnail") {
    ctx.drawImage(image, 0, 0, width, height, 0, 0, width, height);
    return true;
  }

  if (mode === "split") {
    drawThumbnailReference(ctx, image, width, height, hasRef ? referenceImage : null);
    const splitX = Math.round(width * alpha);
    if (splitX > 0) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, splitX, height);
      ctx.clip();
      ctx.drawImage(image, 0, 0, width, height, 0, 0, width, height);
      ctx.restore();
    }
    if (splitX > 0 && splitX < width) {
      ctx.strokeStyle = "rgba(250, 250, 250, 0.85)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(splitX + 0.5, 0);
      ctx.lineTo(splitX + 0.5, height);
      ctx.stroke();
    }
    return true;
  }

  if ((mode === "diff" || mode === "diff-raw") && typeof ctx.getImageData === "function") {
    const gain = mode === "diff" ? 6 : 1;
    drawThumbnailReference(ctx, image, width, height, hasRef ? referenceImage : null);
    const primaryData = ctx.getImageData(0, 0, width, height);
    ctx.clearRect(0, 0, width, height);
    ctx.drawImage(image, 0, 0, width, height, 0, 0, width, height);
    const thumbData = ctx.getImageData(0, 0, width, height);
    const p = primaryData.data;
    const t = thumbData.data;
    const inv = 1 - alpha;
    for (let i = 0; i < p.length; i += 4) {
      const dR = Math.min(255, Math.abs(t[i] - p[i]) * gain);
      const dG = Math.min(255, Math.abs(t[i + 1] - p[i + 1]) * gain);
      const dB = Math.min(255, Math.abs(t[i + 2] - p[i + 2]) * gain);
      p[i] = Math.round(p[i] * inv + dR * alpha);
      p[i + 1] = Math.round(p[i + 1] * inv + dG * alpha);
      p[i + 2] = Math.round(p[i + 2] * inv + dB * alpha);
      p[i + 3] = 255;
    }
    ctx.putImageData(primaryData, 0, 0);
    return true;
  }

  drawThumbnailReference(ctx, image, width, height, hasRef ? referenceImage : null);
  if (alpha > 0) {
    ctx.globalAlpha = alpha;
    ctx.drawImage(image, 0, 0, width, height, 0, 0, width, height);
    ctx.globalAlpha = 1;
  }
  return true;
}
