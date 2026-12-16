// Restrict simultaneous full-resolution canvas sets, especially on mobile.
// Each lane needs source pixels, source + shifted + decoded canvases, a bitmap
// and readback storage. Budget ~32 bytes/pixel including codec scratch space.
export function ghostLaneCount(pixels, { hardwareConcurrency = 1, deviceMemory } = {}) {
  if (pixels < 65536) return 1;
  const budgetMiB = deviceMemory <= 2 ? 32 : deviceMemory >= 8 ? 160 : 96;
  return Math.max(1, Math.min(4, hardwareConcurrency - 1, Math.floor(budgetMiB * 1024 ** 2 / (32 * pixels))));
}

export function strongestGhost(best, candidate) {
  if (!candidate) return best;
  if (!best || candidate.region.length > best.region.length) return candidate;
  // Serial traversal keeps the earliest grid offset on a tie.
  if (candidate.region.length === best.region.length && candidate.index < best.index) return candidate;
  return best;
}

// Browser-produced JPEGs are opaque. Copy packed sRGB samples directly when
// available, without requesting any pixel format or color space conversion.
// Keep the original canvas path for other formats, APIs and browser policies.
function createReadback(width, height) {
  let direct = typeof VideoFrame === "function";
  let buffer, context;
  return async (bitmap, w, h) => {
    if (direct) {
      let frame;
      try {
        frame = new VideoFrame(bitmap, { timestamp: 0 });
        const { format, colorSpace: color } = frame;
        const packed = format === "RGBX" || format === "BGRX" || format === "RGBA" || format === "BGRA";
        if (packed && frame.visibleRect.x === 0 && frame.visibleRect.y === 0 && color.fullRange && color.matrix === "rgb" && color.primaries === "bt709" &&
            color.transfer === "iec61966-2-1" && frame.visibleRect.width === bitmap.width &&
            frame.visibleRect.height === bitmap.height && !frame.rotation && !frame.flip) {
          buffer ??= new Uint8Array(width * height * 4);
          const [plane] = await frame.copyTo(buffer, { rect: { x: 0, y: 0, width: w, height: h } });
          if (plane.offset === 0 && plane.stride === w * 4) {
            return { pixels: buffer, red: format[0] === "B" ? 2 : 0 };
          }
        }
      } catch {
        // A browser may expose VideoFrame but reject a particular bitmap.
      } finally {
        frame?.close();
      }
      direct = false;
      buffer = null;
    }
    context ??= new OffscreenCanvas(width, height).getContext("2d", { willReadFrequently: true });
    context.drawImage(bitmap, 0, 0);
    return { pixels: context.getImageData(0, 0, w, h).data, red: 0 };
  };
}

export async function scanGhostLane({ canvas, data, width, height, levels, sourceQuality, size, offsets, lane, count, onQualityMap }, onProgress) {
  const shifted = new OffscreenCanvas(1, 1);
  const shiftedContext = shifted.getContext("2d");
  const readback = createReadback(width, height);
  let largest = null;
  const phases = offsets ?? Array.from({ length: 64 }, (_, i) => [i % 8, Math.floor(i / 8)]);
  for (let index = lane; index < phases.length; index += count) {
    const [x, y] = phases[index];
    const phaseWidth = width - x, phaseHeight = height - y;
    const columns = Math.floor(phaseWidth / size), rows = Math.floor(phaseHeight / size);
    if (shifted.width !== phaseWidth) shifted.width = phaseWidth;
    if (shifted.height !== phaseHeight) shifted.height = phaseHeight;
    shiftedContext.drawImage(canvas, -x, -y);
    const phase = await ghostPhase({ shifted, readback, data, width, x, y, columns, rows, size, levels, sourceQuality, onProgress, onQualityMap });
    if (phase) largest = strongestGhost(largest, { ...phase, index, x, y, columns });
  }
  return largest;
}

async function ghostPhase({ shifted, readback, data, width, x, y, columns, rows, size, levels, sourceQuality, onProgress, onQualityMap }) {
  const blocks = columns * rows;
  const errors = Array.from({ length: 3 }, () => new Float64Array(blocks));
  const dips = new Uint8Array(blocks);
  const depths = new Float64Array(blocks);
  const rowBlockErr = new Float64Array(columns);
  const invBlockDenom = 1 / (3 * size * size);

  for (let li = 0; li < levels.length; li++) {
    const blob = await shifted.convertToBlob({ type: "image/jpeg", quality: levels[li] / 100 });
    if (blob.type !== "image/jpeg") throw new Error("The browser did not produce a JPEG for the quality sweep.");
    const bitmap = await createImageBitmap(blob);
    let sample;
    try {
      sample = await readback(bitmap, columns * size, rows * size);
    } finally {
      bitmap.close();
    }
    const { pixels, red } = sample;
    const blue = 2 - red;
    const current = errors[li % 3];
    const rowStep = columns * size * 4;
    if (red === 0 && blue === 2) {
      for (let by = 0; by < rows; by++) {
        rowBlockErr.fill(0);
        const byBase = by * size;
        for (let dy = 0; dy < size; dy++) {
          const row = byBase + dy;
          let original = ((row + y) * width + x) * 4;
          let encoded = row * rowStep;
          for (let bx = 0; bx < columns; bx++) {
            let error = 0;
            for (let dx = 0; dx < size; dx++, original += 4, encoded += 4) {
              const dr = data[original] - pixels[encoded];
              const dg = data[original + 1] - pixels[encoded + 1];
              const db = data[original + 2] - pixels[encoded + 2];
              error += dr * dr + dg * dg + db * db;
            }
            rowBlockErr[bx] += error;
          }
        }
        const blockBase = by * columns;
        for (let bx = 0; bx < columns; bx++) current[blockBase + bx] = rowBlockErr[bx] * invBlockDenom;
      }
    } else {
      for (let by = 0; by < rows; by++) {
        rowBlockErr.fill(0);
        const byBase = by * size;
        for (let dy = 0; dy < size; dy++) {
          const row = byBase + dy;
          let original = ((row + y) * width + x) * 4;
          let encoded = row * rowStep;
          for (let bx = 0; bx < columns; bx++) {
            let error = 0;
            for (let dx = 0; dx < size; dx++, original += 4, encoded += 4) {
              const dr = data[original] - pixels[encoded + red];
              const dg = data[original + 1] - pixels[encoded + 1];
              const db = data[original + 2] - pixels[encoded + blue];
              error += dr * dr + dg * dg + db * db;
            }
            rowBlockErr[bx] += error;
          }
        }
        const blockBase = by * columns;
        for (let bx = 0; bx < columns; bx++) current[blockBase + bx] = rowBlockErr[bx] * invBlockDenom;
      }
    }
    onProgress();

    // Compare a quality only once both of its neighbors are available.
    if (li < 2 || (sourceQuality != null && levels[li - 1] >= sourceQuality)) continue;
    const before = errors[(li - 2) % 3], middle = errors[(li - 1) % 3];
    for (let block = 0; block < blocks; block++) {
      const nearby = Math.min(before[block], current[block]);
      if (!nearby) continue;
      const depth = (nearby - middle[block]) / nearby;
      if (depth <= depths[block]) continue;
      depths[block] = depth;
      dips[block] = levels[li - 1];
    }
  }

  if (onQualityMap) {
    onQualityMap(dips, columns);
    return null;
  }

  // Components are kept separate across both quality settings and grid phases.
  const visited = new Uint8Array(blocks);
  const queue = new Uint32Array(blocks);
  let largest = null;
  for (let block = 0; block < blocks; block++) {
    const quality = dips[block];
    if (!quality || visited[block]) continue;
    queue[0] = block;
    visited[block] = 1;
    let tail = 1;
    for (let head = 0; head < tail; head++) {
      const at = queue[head], col = at % columns;
      if (col > 0) {
        const left = at - 1;
        if (!visited[left] && dips[left] === quality) { visited[left] = 1; queue[tail++] = left; }
      }
      if (col + 1 < columns) {
        const right = at + 1;
        if (!visited[right] && dips[right] === quality) { visited[right] = 1; queue[tail++] = right; }
      }
      if (at >= columns) {
        const up = at - columns;
        if (!visited[up] && dips[up] === quality) { visited[up] = 1; queue[tail++] = up; }
      }
      const down = at + columns;
      if (down < blocks && !visited[down] && dips[down] === quality) {
        visited[down] = 1; queue[tail++] = down;
      }
    }
    if (!largest || tail > largest.region.length) {
      let depth = 0;
      for (let i = 0; i < tail; i++) depth += depths[queue[i]];
      largest = { quality, region: queue.slice(0, tail), meanDepth: depth / tail };
    }
  }
  return largest;
}
