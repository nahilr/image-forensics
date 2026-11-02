/**
 * forensic_canvas.js
 * Client-Side Digital Image Forensics Algorithms Engine.
 * Reverse-engineered & enhanced from 29a.ch Forensically & Sherloq.
 * 
 * Includes:
 * 1. Forensic Magnifier (with HistEq, AutoContrast, AutoContrastChannel, Laplacian Edges, Invert)
 * 2. Level Sweep (Mouse-wheel luminance histogram slicer)
 * 3. Luminance Gradient (BT.709 surface normal illumination mapping)
 * 4. Noise Analysis (Separable 1D median filter noise residual extractor)
 * 5. Fast Client-Side ELA (Canvas JPEG recompression differential)
 */

class ForensicCanvasEngine {
  constructor() {
    this.histBuffer = new Uint32Array(256);
    this.lutBuffer = new Uint8Array(256);
  }

  // -------------------------------------------------------------------------
  // 1. Histogram Equalization & Contrast Enhancements
  // -------------------------------------------------------------------------

  /**
   * Cumulative distribution function (CDF) histogram equalization over RGBA buffer.
   * channel: 0=R, 1=G, 2=B; stride: 4
   */
  equalizeChannel(data, channelOffset = 0, stride = 4) {
    const hist = new Uint32Array(256);
    const totalPixels = Math.floor((data.length - channelOffset) / stride);
    if (totalPixels === 0) return;

    for (let i = channelOffset; i < data.length; i += stride) {
      hist[data[i]]++;
    }

    let cdfMin = 0;
    for (let i = 0; i < 256; i++) {
      if (hist[i] > 0) {
        cdfMin = hist[i];
        break;
      }
    }

    const lut = new Uint8Array(256);
    let cum = 0;
    const denominator = Math.max(1, totalPixels - cdfMin);
    for (let i = 0; i < 256; i++) {
      cum += hist[i];
      lut[i] = Math.min(255, Math.max(0, Math.round(((cum - cdfMin) / denominator) * 255)));
    }

    for (let i = channelOffset; i < data.length; i += stride) {
      data[i] = lut[data[i]];
    }
  }

  equalizeRGB(imageData) {
    const d = imageData.data;
    this.equalizeChannel(d, 0, 4);
    this.equalizeChannel(d, 1, 4);
    this.equalizeChannel(d, 2, 4);
  }

  autoContrast(imageData) {
    const d = imageData.data;
    let minVal = 255;
    let maxVal = 0;

    for (let i = 0; i < d.length; i += 4) {
      minVal = Math.min(minVal, d[i], d[i + 1], d[i + 2]);
      maxVal = Math.max(maxVal, d[i], d[i + 1], d[i + 2]);
    }

    if (maxVal === minVal) maxVal++;
    const factor = 255 / (maxVal - minVal);

    for (let i = 0; i < d.length; i += 4) {
      d[i] = Math.min(255, Math.max(0, (d[i] - minVal) * factor));
      d[i + 1] = Math.min(255, Math.max(0, (d[i + 1] - minVal) * factor));
      d[i + 2] = Math.min(255, Math.max(0, (d[i + 2] - minVal) * factor));
    }
  }

  autoContrastByChannel(imageData) {
    const d = imageData.data;
    let minR = 255, maxR = 0;
    let minG = 255, maxG = 0;
    let minB = 255, maxB = 0;

    for (let i = 0; i < d.length; i += 4) {
      minR = Math.min(minR, d[i]); maxR = Math.max(maxR, d[i]);
      minG = Math.min(minG, d[i + 1]); maxG = Math.max(maxG, d[i + 1]);
      minB = Math.min(minB, d[i + 2]); maxB = Math.max(maxB, d[i + 2]);
    }

    if (maxR === minR) maxR++;
    if (maxG === minG) maxG++;
    if (maxB === minB) maxB++;

    const scaleR = 255 / (maxR - minR);
    const scaleG = 255 / (maxG - minG);
    const scaleB = 255 / (maxB - minB);

    for (let i = 0; i < d.length; i += 4) {
      d[i] = Math.min(255, Math.max(0, (d[i] - minR) * scaleR));
      d[i + 1] = Math.min(255, Math.max(0, (d[i + 1] - minG) * scaleG));
      d[i + 2] = Math.min(255, Math.max(0, (d[i + 2] - minB) * scaleB));
    }
  }

  applyLaplacianEdges(srcData, dstData, w, h) {
    const src = srcData.data;
    const dst = dstData.data;
    // 3x3 Laplacian kernel: [0, -1, 0; -1, 4, -1; 0, -1, 0]
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        const idx = (y * w + x) * 4;
        for (let c = 0; c < 3; c++) {
          const center = src[idx + c];
          const top = src[((y - 1) * w + x) * 4 + c];
          const bottom = src[((y + 1) * w + x) * 4 + c];
          const left = src[(y * w + (x - 1)) * 4 + c];
          const right = src[(y * w + (x + 1)) * 4 + c];
          const val = Math.abs(4 * center - top - bottom - left - right) * 2.5;
          dst[idx + c] = Math.min(255, val);
        }
        dst[idx + 3] = 255;
      }
    }
  }

  invertColors(imageData) {
    const d = imageData.data;
    for (let i = 0; i < d.length; i += 4) {
      d[i] = 255 - d[i];
      d[i + 1] = 255 - d[i + 1];
      d[i + 2] = 255 - d[i + 2];
    }
  }

  // -------------------------------------------------------------------------
  // 2. Level Sweep Algorithm (29a.ch Style)
  // -------------------------------------------------------------------------

  /**
   * Computes 256-bin luminance histogram from RGBA image data.
   */
  computeLuminanceHistogram(srcData) {
    const src = srcData.data;
    const hist = new Uint32Array(256);
    let maxCount = 0;
    for (let i = 0; i < src.length; i += 4) {
      const y = Math.min(255, Math.max(0, Math.round(src[i] * 0.2126 + src[i + 1] * 0.7152 + src[i + 2] * 0.0722)));
      hist[y]++;
      if (hist[y] > maxCount) maxCount = hist[y];
    }
    return { hist, maxCount };
  }

  /**
   * Renders interactive visual histogram with glowing sweep band indicator.
   */
  renderHistogramPreview(canvas, histData, position, width) {
    if (!canvas || !histData) return;
    const ctx = canvas.getContext("2d");
    const cw = canvas.width;
    const ch = canvas.height;
    ctx.clearRect(0, 0, cw, ch);

    // Dark grid background
    ctx.fillStyle = "#030712";
    ctx.fillRect(0, 0, cw, ch);

    const { hist, maxCount } = histData;
    if (maxCount === 0) return;

    // Draw background histogram curve/bars
    const barW = cw / 256;
    ctx.fillStyle = "#334155";
    for (let i = 0; i < 256; i++) {
      const h = (hist[i] / maxCount) * (ch - 6);
      ctx.fillRect(i * barW, ch - h, Math.max(1, barW), h);
    }

    // Highlight sweep slice [y0, y0 + width]
    const y0 = position * (255 - width);
    const x0 = (y0 / 255) * cw;
    const sliceW = Math.max(2, (width / 255) * cw);

    // Clean monochrome overlay
    ctx.fillStyle = "rgba(255, 255, 255, 0.25)";
    ctx.fillRect(x0, 0, sliceW, ch);

    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = 1.5;
    ctx.strokeRect(x0, 0, sliceW, ch);
  }

  /**
   * Slices the intensity histogram to amplify contrast within a narrow luminance range.
   * position: 0.0 to 1.0 (default 0.5)
   * width: 8 to 128 (default 32)
   */
  processLevelSweep(srcData, dstData, position, width) {
    const src = srcData.data;
    const dst = dstData.data;
    const y0 = position * (255 - width);
    const scale = 256 / Math.max(1, width);

    for (let i = 0; i < src.length; i += 4) {
      dst[i] = Math.min(255, Math.max(0, (src[i] - y0) * scale));
      dst[i + 1] = Math.min(255, Math.max(0, (src[i + 1] - y0) * scale));
      dst[i + 2] = Math.min(255, Math.max(0, (src[i + 2] - y0) * scale));
      dst[i + 3] = 255;
    }
  }

  // -------------------------------------------------------------------------
  // 3. Luminance Gradient Algorithm (29a.ch Style)
  // -------------------------------------------------------------------------

  /**
   * Computes surface illumination gradients and encodes surface normal vectors as RGB.
   * Reveals lighting inconsistencies and copy-paste seams.
   */
  processLuminanceGradient(srcData, dstData, w, h, intensity = 2.0, normalize = true) {
    if (typeof w !== "number" || typeof h !== "number" || isNaN(w) || isNaN(h)) {
      intensity = typeof w === "number" ? w : 2.0;
      w = srcData.width || 800;
      h = srcData.height || 600;
    }

    const src = srcData.data;
    const dst = dstData.data;

    // Pre-fill destination with default neutral surface normal (128, 128, 255) and opaque alpha
    for (let i = 0; i < dst.length; i += 4) {
      dst[i] = 128;
      dst[i + 1] = 128;
      dst[i + 2] = 255;
      dst[i + 3] = 255;
    }

    // Convert to BT.709 Luminance
    const luma = new Float32Array(w * h);
    for (let i = 0; i < src.length; i += 4) {
      luma[i >> 2] = src[i] * 0.2126 + src[i + 1] * 0.7152 + src[i + 2] * 0.0722;
    }

    const gain = Math.max(0.1, intensity || 2.0);

    for (let y = 1; y < h - 1; y++) {
      const rowIdx = y * w;
      for (let x = 1; x < w - 1; x++) {
        const idx = rowIdx + x;
        // Central differences: dL/dx and dL/dy scaled to [-1, 1] range
        const dx = ((luma[idx + 1] - luma[idx - 1]) / 255.0) * gain;
        const dy = ((luma[idx + w] - luma[idx - w]) / 255.0) * gain;

        let nx = -dx;
        let ny = -dy;
        let nz = 1.0;

        if (normalize) {
          const invLen = 1.0 / Math.sqrt(nx * nx + ny * ny + nz * nz);
          nx *= invLen;
          ny *= invLen;
          nz *= invLen;
        }

        const outIdx = idx * 4;
        dst[outIdx] = Math.min(255, Math.max(0, Math.round(128 + nx * 127)));
        dst[outIdx + 1] = Math.min(255, Math.max(0, Math.round(128 + ny * 127)));
        dst[outIdx + 2] = Math.min(255, Math.max(0, Math.round(128 + nz * 127)));
        dst[outIdx + 3] = 255;
      }
    }
  }

  // -------------------------------------------------------------------------
  // 4. Separable Median Noise Extractor (29a.ch Style)
  // -------------------------------------------------------------------------

  /**
   * Separable 1D horizontal & vertical 3-tap median filter to subtract scene content
   * and isolate high-frequency sensor noise.
   */
  processNoiseAnalysis(srcData, dstData, w, h, amplitude = 5.0, equalize = true) {
    if (typeof w !== "number" || typeof h !== "number" || isNaN(w) || isNaN(h)) {
      amplitude = typeof w === "number" ? w : 5.0;
      equalize = typeof h === "boolean" ? h : true;
      w = srcData.width || 800;
      h = srcData.height || 600;
    }

    const src = srcData.data;
    const dst = dstData.data;
    const temp = new Uint8ClampedArray(src.length);

    // Fast median-of-3
    const med3 = (a, b, c) => {
      if ((a <= b && b <= c) || (c <= b && b <= a)) return b;
      if ((b <= a && a <= c) || (c <= a && a <= b)) return a;
      return c;
    };

    // 1. Horizontal 1D median pass
    for (let y = 0; y < h; y++) {
      const rowOffset = y * w * 4;
      for (let c = 0; c < 4; c++) temp[rowOffset + c] = src[rowOffset + c];

      for (let x = 1; x < w - 1; x++) {
        const idx = rowOffset + x * 4;
        temp[idx] = med3(src[idx - 4], src[idx], src[idx + 4]);
        temp[idx + 1] = med3(src[idx - 3], src[idx + 1], src[idx + 5]);
        temp[idx + 2] = med3(src[idx - 2], src[idx + 2], src[idx + 6]);
        temp[idx + 3] = 255;
      }

      const lastIdx = rowOffset + (w - 1) * 4;
      for (let c = 0; c < 4; c++) temp[lastIdx + c] = src[lastIdx + c];
    }

    // 2. Vertical 1D median pass on temp -> compute residual from src
    const stride = w * 4;
    const amp = Math.max(1, amplitude || 5.0);

    for (let y = 1; y < h - 1; y++) {
      const rowOffset = y * stride;
      for (let x = 1; x < w - 1; x++) {
        const idx = rowOffset + x * 4;
        for (let c = 0; c < 3; c++) {
          const smooth = med3(temp[idx - stride + c], temp[idx + c], temp[idx + stride + c]);
          const diff = Math.abs(src[idx + c] - smooth) * amp;
          dst[idx + c] = Math.min(255, Math.max(0, Math.round(diff)));
        }
        dst[idx + 3] = 255;
      }
    }

    // Pre-fill boundary pixels with opaque alpha
    for (let x = 0; x < w; x++) {
      dst[x * 4 + 3] = 255;
      dst[((h - 1) * w + x) * 4 + 3] = 255;
    }
    for (let y = 0; y < h; y++) {
      dst[(y * w) * 4 + 3] = 255;
      dst[(y * w + w - 1) * 4 + 3] = 255;
    }

    if (equalize) {
      this.equalizeRGB(dstData);
    }
  }

  /**
   * Contrast lookup table (Sherloq create_lut).
   */
  createLUT(low, high) {
    const p1 = low >= 0 ? [low, 0] : [0, -low];
    const p2 = high >= 0 ? [255 - high, 255] : [255, 255 + high];
    const lut = new Uint8Array(256);
    if (p1[0] === p2[0]) {
      lut.fill(255);
      return lut;
    }
    const denom = p1[0] - p2[0];
    for (let x = 0; x < 256; x++) {
      const val = (x * (p1[1] - p2[1]) + p1[0] * p2[1] - p1[1] * p2[0]) / denom;
      lut[x] = Math.min(255, Math.max(0, Math.round(val)));
    }
    return lut;
  }

  /**
   * Sherloq Luminance Gradient Algorithm.
   * blueMode: 0=None, 1=Flat, 2=Abs (|dx|+|dy|), 3=Norm (sqrt(dx^2+dy^2))
   */
  processSherloqGradient(srcData, dstData, w, h, blueMode = 2, intensity = 95, equalize = false) {
    const src = srcData.data;
    const dst = dstData.data;

    const gray = new Float32Array(w * h);
    for (let i = 0; i < src.length; i += 4) {
      gray[i >> 2] = src[i] * 0.299 + src[i + 1] * 0.587 + src[i + 2] * 0.114;
    }

    const dx = new Float32Array(w * h);
    const dy = new Float32Array(w * h);
    let maxDx = 1e-5;
    let maxDy = 1e-5;

    for (let y = 1; y < h - 1; y++) {
      const row = y * w;
      const top = (y - 1) * w;
      const btm = (y + 1) * w;
      for (let x = 1; x < w - 1; x++) {
        const idx = row + x;
        const gx = (gray[top + x + 1] + 2 * gray[row + x + 1] + gray[btm + x + 1]) -
                   (gray[top + x - 1] + 2 * gray[row + x - 1] + gray[btm + x - 1]);
        const gy = (gray[btm + x - 1] + 2 * gray[btm + x] + gray[btm + x + 1]) -
                   (gray[top + x - 1] + 2 * gray[top + x] + gray[top + x + 1]);
        dx[idx] = gx;
        dy[idx] = gy;
        const ax = Math.abs(gx);
        const ay = Math.abs(gy);
        if (ax > maxDx) maxDx = ax;
        if (ay > maxDy) maxDy = ay;
      }
    }

    const lut = intensity > 0 && !equalize ? this.createLUT(Math.round(intensity * 1.27), Math.round(intensity * 1.27)) : null;

    for (let y = 0; y < h; y++) {
      const row = y * w;
      for (let x = 0; x < w; x++) {
        const idx = row + x;
        const outIdx = idx * 4;
        const rVal = Math.min(255, Math.max(0, Math.round((dx[idx] / maxDx) * 127 + 127)));
        const gVal = Math.min(255, Math.max(0, Math.round((dy[idx] / maxDy) * 127 + 127)));
        let bVal = 0;
        if (blueMode === 1) {
          bVal = 255;
        } else if (blueMode === 2) {
          const absMag = Math.abs(dx[idx]) + Math.abs(dy[idx]);
          bVal = Math.min(255, Math.max(0, Math.round((absMag / (maxDx + maxDy)) * 255)));
        } else if (blueMode === 3) {
          const normMag = Math.sqrt(dx[idx] * dx[idx] + dy[idx] * dy[idx]);
          bVal = Math.min(255, Math.max(0, Math.round((normMag / Math.sqrt(maxDx * maxDx + maxDy * maxDy)) * 255)));
        }

        dst[outIdx] = lut ? lut[rVal] : rVal;
        dst[outIdx + 1] = lut ? lut[gVal] : gVal;
        dst[outIdx + 2] = lut ? lut[bVal] : bVal;
        dst[outIdx + 3] = 255;
      }
    }

    if (equalize) {
      this.equalizeRGB(dstData);
    }
  }

  // -------------------------------------------------------------------------
  // 5. Fast Client-Side ELA (Canvas JPEG Recompression)
  // -------------------------------------------------------------------------

  /**
   * Recompresses canvas image to JPEG in-memory, subtracts from original, and scales.
   * Supports both Sherloq non-linear square-root scaling and linear mode.
   */
  async processFastELA(sourceCanvas, quality = 90, scale = 20, nonLinear = true, contrast = 20) {
    const w = sourceCanvas.width;
    const h = sourceCanvas.height;

    // Convert source to JPEG blob at specified quality
    const blob = await new Promise((resolve) =>
      sourceCanvas.toBlob(resolve, "image/jpeg", quality / 100)
    );

    const recompressedImg = new Image();
    const url = URL.createObjectURL(blob);

    await new Promise((resolve, reject) => {
      recompressedImg.onload = resolve;
      recompressedImg.onerror = reject;
      recompressedImg.src = url;
    });

    const offscreen = document.createElement("canvas");
    offscreen.width = w;
    offscreen.height = h;
    const offCtx = offscreen.getContext("2d", { willReadFrequently: true });
    offCtx.drawImage(recompressedImg, 0, 0, w, h);
    URL.revokeObjectURL(url);

    const origCtx = sourceCanvas.getContext("2d", { willReadFrequently: true });
    const origData = origCtx.getImageData(0, 0, w, h);
    const recompData = offCtx.getImageData(0, 0, w, h);

    const outData = offCtx.createImageData(w, h);
    const o = origData.data;
    const r = recompData.data;
    const out = outData.data;

    const lut = contrast > 0 ? this.createLUT(contrast, contrast) : null;
    const scaleFactor = nonLinear ? (scale / 20) : scale;

    for (let i = 0; i < o.length; i += 4) {
      for (let c = 0; c < 3; c++) {
        let diff;
        if (nonLinear) {
          const normDiff = Math.abs(o[i + c] - r[i + c]) / 255.0;
          diff = Math.min(255, Math.round(Math.sqrt(normDiff) * 255.0 * scaleFactor));
        } else {
          diff = Math.min(255, Math.abs(o[i + c] - r[i + c]) * scaleFactor);
        }
        out[i + c] = lut ? lut[diff] : diff;
      }
      out[i + 3] = 255;
    }

    offCtx.putImageData(outData, 0, 0);
    return offscreen;
  }
}

// Global engine instance
window.ForensicEngine = new ForensicCanvasEngine();
