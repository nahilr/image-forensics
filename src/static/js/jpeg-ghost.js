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

export async function scanGhostLane({ canvas, data, width, height, levels, sourceQuality, size, lane, count }, onProgress) {
  const shifted = new OffscreenCanvas(1, 1);
  const shiftedContext = shifted.getContext("2d");
  const recompressed = new OffscreenCanvas(1, 1);
  const decodeContext = recompressed.getContext("2d", { willReadFrequently: true });
  let largest = null;
  for (let index = lane; index < 64; index += count) {
    const x = index % 8, y = Math.floor(index / 8);
    const phaseWidth = width - x, phaseHeight = height - y;
    const columns = Math.floor(phaseWidth / size), rows = Math.floor(phaseHeight / size);
    shifted.width = recompressed.width = phaseWidth;
    shifted.height = recompressed.height = phaseHeight;
    shiftedContext.drawImage(canvas, -x, -y);
    const phase = await ghostPhase({ shifted, decodeContext, data, width, x, y, columns, rows, size, levels, sourceQuality, onProgress });
    if (phase) largest = strongestGhost(largest, { ...phase, index, x, y, columns });
  }
  return largest;
}

async function ghostPhase({ shifted, decodeContext, data, width, x, y, columns, rows, size, levels, sourceQuality, onProgress }) {
  const blocks = columns * rows;
  const errors = Array.from({ length: 3 }, () => new Float64Array(blocks));
  const dips = new Uint8Array(blocks);
  const depths = new Float64Array(blocks).fill(0.18);
  const rowBlockErr = new Float64Array(columns);
  const invBlockDenom = 1 / (3 * size * size);

  for (let li = 0; li < levels.length; li++) {
    const blob = await shifted.convertToBlob({ type: "image/jpeg", quality: levels[li] / 100 });
    if (blob.type !== "image/jpeg") throw new Error("The browser did not produce a JPEG for the quality sweep.");
    const bitmap = await createImageBitmap(blob);
    try {
      decodeContext.drawImage(bitmap, 0, 0);
    } finally {
      bitmap.close();
    }
    const pixels = decodeContext.getImageData(0, 0, columns * size, rows * size).data;
    const current = errors[li % 3];
    for (let by = 0; by < rows; by++) {
      rowBlockErr.fill(0);
      for (let dy = 0; dy < size; dy++) {
        const row = by * size + dy;
        let original = ((row + y) * width + x) * 4;
        let encoded = row * columns * size * 4;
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
      for (let bx = 0; bx < columns; bx++) current[by * columns + bx] = rowBlockErr[bx] * invBlockDenom;
    }
    onProgress();

    // Compare a quality only once both of its neighbors are available.
    if (li < 2 || levels[li - 1] > sourceQuality - 10) continue;
    const before = errors[(li - 2) % 3], middle = errors[(li - 1) % 3];
    for (let block = 0; block < blocks; block++) {
      const nearby = Math.min(before[block], current[block]);
      if (nearby < 0.5) continue;
      const depth = (nearby - middle[block]) / nearby;
      if (depth <= depths[block]) continue;
      depths[block] = depth;
      dips[block] = levels[li - 1];
    }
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
      const neighbors = [col ? at - 1 : -1, col + 1 < columns ? at + 1 : -1,
        at >= columns ? at - columns : -1, at + columns < blocks ? at + columns : -1];
      for (const index of neighbors) {
        if (index < 0 || visited[index] || dips[index] !== quality) continue;
        visited[index] = 1;
        queue[tail++] = index;
      }
    }
    if (!largest || tail > largest.region.length) largest = { quality, region: queue.slice(0, tail) };
  }
  return largest;
}
