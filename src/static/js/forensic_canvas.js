export function blendPixels(output, original, opacity) {
  for (let i = 0; i < output.data.length; i += 4) {
    for (let channel = 0; channel < 3; channel++) {
      output.data[i + channel] = original.data[i + channel] * (1 - opacity) + output.data[i + channel] * opacity;
    }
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

export class ForensicCanvasEngine {
  equalizeRGB({ data }) {
    const histograms = Array.from({ length: 3 }, () => new Uint32Array(256));
    let visiblePixels = 0;
    for (let index = 0; index < data.length; index += 4) {
      if (!data[index + 3]) continue;
      for (let channel = 0; channel < 3; channel++) histograms[channel][data[index + channel]]++;
      visiblePixels++;
    }

    const lookups = histograms.map((histogram) => {
      const first = histogram.find((count) => count > 0) || 0;
      if (first === visiblePixels) return null;
      let cumulative = 0;
      return Uint8ClampedArray.from(histogram, (count) => {
        cumulative += count;
        return (cumulative - first) * 255 / (visiblePixels - first);
      });
    });

    for (let index = 0; index < data.length; index += 4) {
      if (!data[index + 3]) continue;
      for (let channel = 0; channel < 3; channel++) {
        const lookup = lookups[channel];
        if (lookup) data[index + channel] = lookup[data[index + channel]];
      }
    }
  }

  autoContrast({ data }, perChannel = false) {
    const minimum = [255, 255, 255];
    const maximum = [0, 0, 0];
    for (let index = 0; index < data.length; index += 4) {
      if (!data[index + 3]) continue;
      for (let channel = 0; channel < 3; channel++) {
        const value = data[index + channel];
        minimum[channel] = Math.min(minimum[channel], value);
        maximum[channel] = Math.max(maximum[channel], value);
      }
    }

    if (!perChannel) {
      minimum.fill(Math.min(...minimum));
      maximum.fill(Math.max(...maximum));
    }
    const factors = maximum.map((value, channel) =>
      value > minimum[channel] ? 255 / (value - minimum[channel]) : 0
    );

    for (let index = 0; index < data.length; index += 4) {
      if (!data[index + 3]) continue;
      for (let channel = 0; channel < 3; channel++) {
        if (factors[channel]) data[index + channel] = (data[index + channel] - minimum[channel]) * factors[channel];
      }
    }
  }

  laplacianEdges({ data, width, height }) {
    const source = data.slice();
    const stride = width * 4;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const index = y * stride + x * 4;
        if (!source[index + 3]) continue;
        const left = x > 0 ? index - 4 : index;
        const right = x + 1 < width ? index + 4 : index;
        const above = y > 0 ? index - stride : index;
        const below = y + 1 < height ? index + stride : index;
        for (let channel = 0; channel < 3; channel++) {
          const center = source[index + channel];
          const sum = (source[left + 3] ? source[left + channel] : center) +
            (source[right + 3] ? source[right + channel] : center) +
            (source[above + 3] ? source[above + channel] : center) +
            (source[below + 3] ? source[below + channel] : center);
          data[index + channel] = Math.abs(4 * center - sum) * 2.5;
        }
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

  computeLumaHistogram({ data }) {
    const bins = new Uint32Array(256);
    let peak = 0;
    for (let index = 0; index < data.length; index += 4) {
      if (!data[index + 3]) continue;
      const luma = Math.round(pixelLuma(data[index], data[index + 1], data[index + 2]));
      peak = Math.max(peak, ++bins[luma]);
    }
    return { bins, peak };
  }

  drawSweepHistogram(canvas, { bins, peak }, position, width) {
    const context = canvas.getContext("2d");
    const { width: plotWidth, height: plotHeight } = canvas;
    context.clearRect(0, 0, plotWidth, plotHeight);

    if (peak) {
      const barWidth = plotWidth / bins.length;
      context.fillStyle = "#a1a1aa";
      for (let index = 0; index < bins.length; index++) {
        const height = (bins[index] / peak) * (plotHeight - 2);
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

  processLevelSweep({ data: source }, { data: output }, position, width) {
    const lower = position * (255 - width);
    const gain = 255 / width;
    for (let index = 0; index < source.length; index += 4) {
      const luma = pixelLuma(source[index], source[index + 1], source[index + 2]);
      const shade = (luma - lower) * gain;
      output[index] = shade;
      output[index + 1] = shade;
      output[index + 2] = shade;
      output[index + 3] = source[index + 3];
    }
  }

  processLuminanceGradient({ data: source, width, height }, { data: output }, gain) {
    const luma = new Float32Array(width * height);
    for (let pixel = 0, index = 0; index < source.length; pixel++, index += 4) {
      luma[pixel] = pixelLuma(source[index], source[index + 1], source[index + 2]);
    }

    const brightness = (neighbor, fallback) => source[neighbor * 4 + 3] ? luma[neighbor] : fallback;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const pixel = y * width + x;
        const center = luma[pixel];
        const left = x > 0 ? pixel - 1 : pixel;
        const right = x + 1 < width ? pixel + 1 : pixel;
        const above = y > 0 ? pixel - width : pixel;
        const below = y + 1 < height ? pixel + width : pixel;
        const dx = (brightness(right, center) - brightness(left, center)) * gain / 255;
        const dy = (brightness(below, center) - brightness(above, center)) * gain / 255;
        const normal = Math.hypot(dx, dy, 1);
        const index = pixel * 4;
        output[index] = 128 - 127 * dx / normal;
        output[index + 1] = 128 - 127 * dy / normal;
        output[index + 2] = 128 + 127 / normal;
        output[index + 3] = source[index + 3];
      }
    }
  }

  processNoiseAnalysis({ data: source, width, height }, destination, amplitude, equalize) {
    const output = destination.data;
    const horizontal = new Uint8ClampedArray(source.length);
    const stride = width * 4;
    const median = (left, center, right) => Math.max(Math.min(left, center), Math.min(Math.max(left, center), right));

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const index = y * stride + x * 4;
        if (!source[index + 3]) continue;
        const left = x > 0 && source[index - 1] ? index - 4 : index;
        const right = x + 1 < width && source[index + 7] ? index + 4 : index;
        for (let channel = 0; channel < 3; channel++) {
          horizontal[index + channel] = median(source[left + channel], source[index + channel], source[right + channel]);
        }
      }
    }

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const index = y * stride + x * 4;
        output[index + 3] = source[index + 3];
        if (!output[index + 3]) continue;
        const above = y > 0 && source[index - stride + 3] ? index - stride : index;
        const below = y + 1 < height && source[index + stride + 3] ? index + stride : index;
        for (let channel = 0; channel < 3; channel++) {
          const smooth = median(horizontal[above + channel], horizontal[index + channel], horizontal[below + channel]);
          output[index + channel] = Math.abs(source[index + channel] - smooth) * amplitude;
        }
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
      for (let index = 0; index < data.length; index += 4) {
        for (let channel = 0; channel < 3; channel++) {
          data[index + channel] = Math.abs(data[index + channel] - original.data[index + channel]);
        }
      }
      return data;
    } finally {
      recompressed.close();
    }
  }

  drawELAPreview(context, differences, width, height, gain) {
    const result = context.createImageData(width, height);
    for (let index = 0; index < result.data.length; index += 4) {
      for (let channel = 0; channel < 3; channel++) {
        result.data[index + channel] = differences[index + channel] * gain;
      }
      result.data[index + 3] = 255;
    }
    context.putImageData(result, 0, 0);
  }
}
