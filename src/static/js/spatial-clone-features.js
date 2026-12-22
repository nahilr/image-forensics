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
  const coefficients = size > 2 ? null : new Float64Array(4);
  const isLarge = size >= 4;
  const half = size >> 1;
  const quarter = size >> 2;
  const sHalf = half * stride;
  const sQ = quarter * stride;
  const s3Q = 3 * sQ;
  const sFull = size * stride;
  const xQ = quarter, xH = half, x3Q = 3 * quarter, xF = size;
  const scaleFull = 1 / (size * size);
  const scaleHalf = 1 / (half * half);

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
    const yOff = y * stride;
    for (let x = 0; x + size <= width; x += step) {
      let primary = 0;
      let secondary = 0;
      if (isLarge) {
        // Read the 5×5 corner grid once (25 reads) instead of 5 × 9 = 45 reads.
        const r0 = yOff + x;
        const r1 = r0 + sQ;
        const r2 = r0 + sHalf;
        const r3 = r0 + s3Q;
        const r4 = r0 + sFull;

        const g00 = sums[r0], g01 = sums[r0 + xQ], g02 = sums[r0 + xH], g03 = sums[r0 + x3Q], g04 = sums[r0 + xF];
        const g10 = sums[r1], g11 = sums[r1 + xQ], g12 = sums[r1 + xH], g13 = sums[r1 + x3Q], g14 = sums[r1 + xF];
        const g20 = sums[r2], g21 = sums[r2 + xQ], g22 = sums[r2 + xH], g23 = sums[r2 + x3Q], g24 = sums[r2 + xF];
        const g30 = sums[r3], g31 = sums[r3 + xQ], g32 = sums[r3 + xH], g33 = sums[r3 + x3Q], g34 = sums[r3 + xF];
        const g40 = sums[r4], g41 = sums[r4 + xQ], g42 = sums[r4 + xH], g43 = sums[r4 + x3Q], g44 = sums[r4 + xF];

        const tl = g22 - g20 - g02 + g00;
        const tr = g24 - g22 - g04 + g02;
        const bl = g42 - g40 - g22 + g20;
        const br = g44 - g42 - g24 + g22;

        let v;
        v = Math.round(((tl + tr + bl + br) * scaleFull) * INV_QUANTIZATION);
        primary = Math.imul(primary ^ v, 16777619); secondary = (Math.imul(secondary, 31) + v) | 0;
        v = Math.round(((tl - tr + bl - br) * scaleFull) * INV_QUANTIZATION);
        primary = Math.imul(primary ^ v, 16777619); secondary = (Math.imul(secondary, 31) + v) | 0;
        v = Math.round(((tl + tr - bl - br) * scaleFull) * INV_QUANTIZATION);
        primary = Math.imul(primary ^ v, 16777619); secondary = (Math.imul(secondary, 31) + v) | 0;
        v = Math.round(((tl - tr - bl + br) * scaleFull) * INV_QUANTIZATION);
        primary = Math.imul(primary ^ v, 16777619); secondary = (Math.imul(secondary, 31) + v) | 0;

        // Top-left quadrant
        let q0 = g11 - g10 - g01 + g00, q1 = g12 - g11 - g02 + g01, q2 = g21 - g20 - g11 + g10, q3 = g22 - g21 - g12 + g11;
        v = Math.round(((q0 - q1 + q2 - q3) * scaleHalf) * INV_QUANTIZATION);
        primary = Math.imul(primary ^ v, 16777619); secondary = (Math.imul(secondary, 31) + v) | 0;
        v = Math.round(((q0 + q1 - q2 - q3) * scaleHalf) * INV_QUANTIZATION);
        primary = Math.imul(primary ^ v, 16777619); secondary = (Math.imul(secondary, 31) + v) | 0;
        v = Math.round(((q0 - q1 - q2 + q3) * scaleHalf) * INV_QUANTIZATION);
        primary = Math.imul(primary ^ v, 16777619); secondary = (Math.imul(secondary, 31) + v) | 0;

        // Top-right quadrant
        q0 = g13 - g12 - g03 + g02; q1 = g14 - g13 - g04 + g03; q2 = g23 - g22 - g13 + g12; q3 = g24 - g23 - g14 + g13;
        v = Math.round(((q0 - q1 + q2 - q3) * scaleHalf) * INV_QUANTIZATION);
        primary = Math.imul(primary ^ v, 16777619); secondary = (Math.imul(secondary, 31) + v) | 0;
        v = Math.round(((q0 + q1 - q2 - q3) * scaleHalf) * INV_QUANTIZATION);
        primary = Math.imul(primary ^ v, 16777619); secondary = (Math.imul(secondary, 31) + v) | 0;
        v = Math.round(((q0 - q1 - q2 + q3) * scaleHalf) * INV_QUANTIZATION);
        primary = Math.imul(primary ^ v, 16777619); secondary = (Math.imul(secondary, 31) + v) | 0;

        // Bottom-left quadrant
        q0 = g31 - g30 - g21 + g20; q1 = g32 - g31 - g22 + g21; q2 = g41 - g40 - g31 + g30; q3 = g42 - g41 - g32 + g31;
        v = Math.round(((q0 - q1 + q2 - q3) * scaleHalf) * INV_QUANTIZATION);
        primary = Math.imul(primary ^ v, 16777619); secondary = (Math.imul(secondary, 31) + v) | 0;
        v = Math.round(((q0 + q1 - q2 - q3) * scaleHalf) * INV_QUANTIZATION);
        primary = Math.imul(primary ^ v, 16777619); secondary = (Math.imul(secondary, 31) + v) | 0;
        v = Math.round(((q0 - q1 - q2 + q3) * scaleHalf) * INV_QUANTIZATION);
        primary = Math.imul(primary ^ v, 16777619); secondary = (Math.imul(secondary, 31) + v) | 0;

        // Bottom-right quadrant
        q0 = g33 - g32 - g23 + g22; q1 = g34 - g33 - g24 + g23; q2 = g43 - g42 - g33 + g32; q3 = g44 - g43 - g34 + g33;
        v = Math.round(((q0 - q1 + q2 - q3) * scaleHalf) * INV_QUANTIZATION);
        primary = Math.imul(primary ^ v, 16777619); secondary = (Math.imul(secondary, 31) + v) | 0;
        v = Math.round(((q0 + q1 - q2 - q3) * scaleHalf) * INV_QUANTIZATION);
        primary = Math.imul(primary ^ v, 16777619); secondary = (Math.imul(secondary, 31) + v) | 0;
        v = Math.round(((q0 - q1 - q2 + q3) * scaleHalf) * INV_QUANTIZATION);
        primary = Math.imul(primary ^ v, 16777619); secondary = (Math.imul(secondary, 31) + v) | 0;
      } else {
        quantizeBlock(sums, stride, x, y, size, coefficients);
        for (let c = 0; c < coeffLen; c++) {
          const value = coefficients[c];
          primary = Math.imul(primary ^ value, 16777619);
          secondary = (Math.imul(secondary, 31) + value) | 0;
        }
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
