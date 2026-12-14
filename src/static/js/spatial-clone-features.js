// Integral-image sums keep the Haar averages cheap enough to compare overlapping blocks.
function describeBlock(sums, stride, x, y, size, coefficients) {
  let index = 0;
  const area = size * size;
  function writeBand(left, top, width) {
    const half = width / 2;
    const mid = left + half;
    const right = left + width;
    const a = top * stride;
    const b = (top + half) * stride;
    const c = (top + width) * stride;
    const topLeft = sums[b + mid] - sums[b + left] - sums[a + mid] + sums[a + left];
    const topRight = sums[b + right] - sums[b + mid] - sums[a + right] + sums[a + mid];
    const bottomLeft = sums[c + mid] - sums[c + left] - sums[b + mid] + sums[b + left];
    const bottomRight = sums[c + right] - sums[c + mid] - sums[b + right] + sums[b + mid];
    if (index === 0) {
      coefficients[index++] = (topLeft + topRight + bottomLeft + bottomRight) / area;
    }
    const scale = 1 / (width * width);
    coefficients[index++] = (topLeft - topRight + bottomLeft - bottomRight) * scale;
    coefficients[index++] = (topLeft + topRight - bottomLeft - bottomRight) * scale;
    coefficients[index++] = (topLeft - topRight - bottomLeft + bottomRight) * scale;
  }

  writeBand(x, y, size);
  if (size > 2) {
    const half = size / 2;
    writeBand(x, y, half);
    writeBand(x + half, y, half);
    writeBand(x, y + half, half);
    writeBand(x + half, y + half, half);
  }
}

function quantizeBlock(sums, stride, x, y, size, coefficients, quantization) {
  describeBlock(sums, stride, x, y, size, coefficients);
  let highFrequency = 0;
  for (let i = 0; i < coefficients.length; i++) {
    coefficients[i] = Math.round(coefficients[i] / quantization);
    if (i > 3) highFrequency += Math.abs(coefficients[i]);
  }
  // Coarse gradients and plain edges yield too many interchangeable blocks.
  return coefficients.length === 4 || highFrequency > 0;
}

export function paintQuantizedCloneBlock(data, width, sums, x, y, size, coefficients, difference) {
  const quantization = Math.max(2, difference);
  if (!quantizeBlock(sums, width + 1, x, y, size, coefficients, quantization)) return false;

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
      value *= quantization;
      for (let py = y + row; py < y + row + cell; py++) {
        for (let px = x + col; px < x + col + cell; px++) {
          const i = 4 * (py * width + px);
          data[i] = data[i + 1] = data[i + 2] = value;
        }
      }
    }
  }
  return true;
}

export function findApproximateClonePairs({ sums, squares, width, height, size, detail, difference }, match) {
  if (size > width || size > height || difference === 0) return 0;

  const stride = width + 1;
  const area = size * size;
  const step = Math.ceil(Math.sqrt(width * height / 1600000));
  const columns = Math.ceil(width / step);
  const count = columns * Math.ceil(height / step);
  const hash = new Int32Array(count);
  const checksum = new Int32Array(count);
  const positions = new Int32Array(count);
  const coefficients = new Float64Array(size > 2 ? 16 : 4);
  const quantization = Math.max(2, difference);
  let end = 0;

  for (let y = 0; y + size <= height; y += step) {
    const row = y / step * columns;
    for (let x = 0; x + size <= width; x += step) {
      const a = y * stride + x;
      const b = a + size * stride;
      const mean = (sums[b + size] - sums[b] - sums[a + size] + sums[a]) / area;
      const variance = (squares[b + size] - squares[b] - squares[a + size] + squares[a]) / area - mean * mean;
      if (variance < detail) continue;
      if (!quantizeBlock(sums, stride, x, y, size, coefficients, quantization)) continue;
      let primary = 0;
      let secondary = 0;
      for (const value of coefficients) {
        primary = Math.imul(primary ^ value, 16777619);
        secondary = (Math.imul(secondary, 31) + value) | 0;
      }
      const position = row + x / step;
      hash[position] = primary;
      checksum[position] = secondary;
      positions[end++] = position;
    }
  }

  const sorted = positions.subarray(0, end);
  sorted.sort((a, b) => hash[a] - hash[b] || checksum[a] - checksum[b]);
  const pixelIndex = position => Math.floor(position / columns) * step * width + position % columns * step;
  let first = 0;
  while (first < end) {
    const position = sorted[first];
    let next = first + 1;
    while (next < end && hash[sorted[next]] === hash[position] && checksum[sorted[next]] === checksum[position]) next++;
    // A descriptor repeated across the image (text, bricks, stripes) is ambiguous.
    if (next - first > 1 && next - first <= 6) {
      for (let a = first; a < next; a++) {
        for (let b = a + 1; b < next; b++) match(pixelIndex(sorted[a]), pixelIndex(sorted[b]));
      }
    }
    first = next;
  }
  return end;
}
