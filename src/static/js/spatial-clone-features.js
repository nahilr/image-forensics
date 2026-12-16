const QUANTIZATION = 7;
const INV_QUANTIZATION = 1 / QUANTIZATION;

// Integral-image sums keep the Haar averages cheap enough to compare overlapping blocks.
function writeHaarBand(sums, stride, left, top, width, coefficients, index, includeMean, area) {
  const half = width >> 1;
  const mid = left + half;
  const right = left + width;
  const a = top * stride;
  const b = (top + half) * stride;
  const c = (top + width) * stride;
  const saLeft = sums[a + left], saMid = sums[a + mid], saRight = sums[a + right];
  const sbLeft = sums[b + left], sbMid = sums[b + mid], sbRight = sums[b + right];
  const scLeft = sums[c + left], scMid = sums[c + mid], scRight = sums[c + right];
  const topLeft = sbMid - sbLeft - saMid + saLeft;
  const topRight = sbRight - sbMid - saRight + saMid;
  const bottomLeft = scMid - scLeft - sbMid + sbLeft;
  const bottomRight = scRight - scMid - sbRight + sbMid;
  if (includeMean) {
    coefficients[index++] = (topLeft + topRight + bottomLeft + bottomRight) / area;
  }
  const scale = 1 / (width * width);
  coefficients[index++] = (topLeft - topRight + bottomLeft - bottomRight) * scale;
  coefficients[index++] = (topLeft + topRight - bottomLeft - bottomRight) * scale;
  coefficients[index++] = (topLeft - topRight - bottomLeft + bottomRight) * scale;
  return index;
}

function quantizeBlock(sums, stride, x, y, size, coefficients) {
  const area = size * size;
  let index = writeHaarBand(sums, stride, x, y, size, coefficients, 0, true, area);
  if (size > 2) {
    const half = size >> 1;
    index = writeHaarBand(sums, stride, x, y, half, coefficients, index, false, area);
    index = writeHaarBand(sums, stride, x + half, y, half, coefficients, index, false, area);
    index = writeHaarBand(sums, stride, x, y + half, half, coefficients, index, false, area);
    writeHaarBand(sums, stride, x + half, y + half, half, coefficients, index, false, area);
  }
  const n = coefficients.length;
  for (let i = 0; i < n; i++) {
    coefficients[i] = Math.round(coefficients[i] * INV_QUANTIZATION);
  }
}

export function paintQuantizedCloneBlock(data, width, sums, x, y, size, coefficients) {
  quantizeBlock(sums, width + 1, x, y, size, coefficients);

  const half = size / 2;
  const cell = Math.max(1, size / 4);
  for (let row = 0; row < size; row += cell) {
    const upper = row < half;
    for (let col = 0; col < size; col += cell) {
      const left = col < half;
      const horizontal = left ? 1 : -1;
      const vertical = upper ? 1 : -1;
      let value = coefficients[0] + horizontal * coefficients[1] + vertical * coefficients[2]
        + horizontal * vertical * coefficients[3];
      if (size > 2) {
        const band = 4 + 3 * ((upper ? 0 : 2) + (left ? 0 : 1));
        const h = col % half < cell ? 1 : -1;
        const v = row % half < cell ? 1 : -1;
        value += h * coefficients[band] + v * coefficients[band + 1] + h * v * coefficients[band + 2];
      }
      value *= QUANTIZATION;
      for (let py = y + row; py < y + row + cell; py++) {
        for (let px = x + col; px < x + col + cell; px++) {
          const i = 4 * (py * width + px);
          data[i] = data[i + 1] = data[i + 2] = value;
        }
      }
    }
  }
}

export function findApproximateClonePairs({ sums, width, height, size }, match) {
  if (size > width || size > height) return 0;

  const stride = width + 1;
  const step = Math.ceil(Math.sqrt(width * height / 1600000));
  const coeffLen = size > 2 ? 16 : 4;
  const coefficients = new Float64Array(coeffLen);

  const gridCols = Math.floor((width - size) / step) + 1;
  const gridRows = Math.floor((height - size) / step) + 1;
  const totalBlocks = gridCols > 0 && gridRows > 0 ? gridCols * gridRows : 0;
  if (!totalBlocks) return 0;

  let cap = 1024;
  while (cap < totalBlocks * 2) cap <<= 1;
  const mask = cap - 1;
  const bHash = new Int32Array(cap);
  const bCheck = new Int32Array(cap);
  const bHead = new Int32Array(cap).fill(-1);
  const bTail = new Int32Array(cap).fill(-1);
  const bCount = new Int32Array(cap);
  const bPix = new Int32Array(totalBlocks);
  const bNext = new Int32Array(totalBlocks).fill(-1);
  const duplicateSlots = [];
  let end = 0;

  for (let y = 0; y + size <= height; y += step) {
    const rowPixel = y * width;
    for (let x = 0; x + size <= width; x += step) {
      quantizeBlock(sums, stride, x, y, size, coefficients);
      let primary = 0;
      let secondary = 0;
      for (let c = 0; c < coeffLen; c++) {
        const value = coefficients[c];
        primary = Math.imul(primary ^ value, 16777619);
        secondary = (Math.imul(secondary, 31) + value) | 0;
      }
      let slot = ((primary ^ secondary) ^ ((primary ^ secondary) >>> 16)) & mask;
      while (bCount[slot] && (bHash[slot] !== primary || bCheck[slot] !== secondary)) {
        slot = (slot + 1) & mask;
      }
      const idx = end;
      bPix[idx] = rowPixel + x;
      if (!bCount[slot]) {
        bHash[slot] = primary;
        bCheck[slot] = secondary;
        bHead[slot] = idx;
        bTail[slot] = idx;
        bCount[slot] = 1;
      } else {
        if (bCount[slot] === 1) duplicateSlots.push(slot);
        bNext[bTail[slot]] = idx;
        bTail[slot] = idx;
        bCount[slot]++;
      }
      end++;
    }
  }

  for (let s = 0; s < duplicateSlots.length; s++) {
    const slot = duplicateSlots[s];
    const occurrences = bCount[slot];
    const samples = occurrences < 6 ? occurrences : 6;
    if (occurrences <= 6) {
      const pts = [];
      for (let cur = bHead[slot]; cur !== -1; cur = bNext[cur]) pts.push(bPix[cur]);
      for (let a = 0; a + 1 < samples; a++) {
        const pa = pts[a];
        for (let b = a + 1; b < samples; b++) {
          match(pa, pts[b], occurrences);
        }
      }
    } else {
      // Collect only the up to 6 spread sample indices in a single pass along the chain.
      const targets = new Int32Array(samples);
      for (let k = 0; k < samples; k++) targets[k] = Math.round(k * (occurrences - 1) / (samples - 1));
      const pts = new Int32Array(samples);
      let rank = 0;
      let nextTarget = 0;
      for (let cur = bHead[slot]; cur !== -1; cur = bNext[cur]) {
        while (nextTarget < samples && rank === targets[nextTarget]) {
          pts[nextTarget++] = bPix[cur];
        }
        if (nextTarget === samples) break;
        rank++;
      }
      for (let a = 0; a + 1 < samples; a++) {
        const pa = pts[a];
        for (let b = a + 1; b < samples; b++) {
          match(pa, pts[b], occurrences);
        }
      }
    }
  }
  return end;
}
