export function blendPixels(output, original, opacity) {
  if (opacity >= 1) return;
  const out = output.data;
  const src = original.data;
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

export class ForensicCanvasEngine {
  constructor() {
    this._lapBuf = null;
    this._noiseHoriz = null;
  }

  _getLuma(source) {
    const { data, width, height } = source;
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

    for (let i = 0; i < len; i += 4) {
      if (!data[i + 3]) continue;
      if (l0) data[i] = l0[data[i]];
      if (l1) data[i + 1] = l1[data[i + 1]];
      if (l2) data[i + 2] = l2[data[i + 2]];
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

  processLevelSweep(sourceObj, { data: output }, position, width) {
    const source = sourceObj.data;
    const luma = this._getLuma(sourceObj);
    const lower = position * (255 - width);
    const gain = 255 / width;
    const len = source.length;
    for (let p = 0, index = 0; index < len; p++, index += 4) {
      const shade = (luma[p] - lower) * gain;
      output[index] = shade;
      output[index + 1] = shade;
      output[index + 2] = shade;
      output[index + 3] = source[index + 3];
    }
  }

  processLuminanceGradient(sourceObj, { data: output }, gain) {
    const { data: source, width, height } = sourceObj;
    const luma = this._getLuma(sourceObj);
    const inv255Gain = gain / 255;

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
        const lRight = source[right * 4 + 3] ? luma[right] : center;
        const lLeft = source[left * 4 + 3] ? luma[left] : center;
        const lBelow = source[below * 4 + 3] ? luma[below] : center;
        const lAbove = source[above * 4 + 3] ? luma[above] : center;
        const dx = (lRight - lLeft) * inv255Gain;
        const dy = (lBelow - lAbove) * inv255Gain;
        const invNormal = 1 / Math.sqrt(dx * dx + dy * dy + 1);
        const index = pixel * 4;
        output[index] = 128 - 127 * dx * invNormal;
        output[index + 1] = 128 - 127 * dy * invNormal;
        output[index + 2] = 128 + 127 * invNormal;
        output[index + 3] = source[index + 3];
      }
    }
  }

  processNoiseAnalysis({ data: source, width, height }, destination, amplitude, equalize) {
    const output = destination.data;
    const len = source.length;
    if (!this._noiseHoriz || this._noiseHoriz.length < len) {
      this._noiseHoriz = new Uint8ClampedArray(len);
    }
    const horizontal = this._noiseHoriz;
    const stride = width * 4;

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

    if (equalize) this.equalizeRGB(destination);
  }

  async processFastELA(sourceCanvas, original, quality) {
    const { width, height } = sourceCanvas;
    const blob = await new Promise((resolve) => sourceCanvas.toBlob(resolve, "image/jpeg", quality / 100));
    if (blob?.type !== "image/jpeg") throw new Error("The browser could not encode a JPEG preview.");

    const recompressed = await createImageBitmap(blob);
    try {
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext("2d", { willReadFrequently: true });
      context.drawImage(recompressed, 0, 0);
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

  drawELAPreview(context, differences, width, height, gain, targetImageData = null) {
    const result = targetImageData || context.createImageData(width, height);
    const out = result.data;
    const len = out.length;
    for (let index = 0; index < len; index += 4) {
      out[index] = differences[index] * gain;
      out[index + 1] = differences[index + 1] * gain;
      out[index + 2] = differences[index + 2] * gain;
      out[index + 3] = 255;
    }
    context.putImageData(result, 0, 0);
    return result;
  }
}
