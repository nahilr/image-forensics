import { readBaselineCoefficients } from "./jpeg-coefficients.js";

// Fridrich, Goljan & Du (2001), doi:10.1109/93.959097.
// Dumitrescu, Wu & Wang (2003), doi:10.1109/TSP.2003.812753.
// Use integer counts throughout. Common denominators cancel in both equations.
function estimate(a, b, c, rs) {
  const discriminant = b * b - 4 * a * c;
  if (discriminant < 0 || (!a && !b)) return "indeterminate";
  // The other root follows from their product, avoiding subtraction of
  // nearly equal values when one root is near zero.
  const q = -0.5 * (b + (b < 0 ? -1 : 1) * Math.sqrt(discriminant));
  const first = a ? q / a : -c / b;
  const second = a && q ? c / q : first;
  if (rs && first === -second && first !== 0) return "ambiguous";
  const root = rs ? (Math.abs(first) < Math.abs(second) ? first : second) : Math.min(first, second);
  const rate = rs ? root / (root - 0.5) : 2 * root;
  if (!Number.isFinite(rate) || rate < 0 || rate > 1) return "outside model";
  return rate.toFixed(6);
}

// Regular/singular groups use every complete overlapping 3×3 window.
// Only the four edges touching the flipped center change total variation.
// Negative flips deliberately allow -1 and 256 at sample boundaries.
function classify(counts, center, left, right, above, below) {
  const delta = (center & 1) ? -1 : 1;
  const up = (left > center) + (right > center) + (above > center) + (below > center);
  const down = (left < center) + (right < center) + (above < center) + (below < center);
  // The sign of each change contributes +1 (regular), −1 (singular) or 0.
  counts.positive += Math.sign(2 - (delta > 0 ? up : down));
  counts.negative += Math.sign(2 - (delta > 0 ? down : up));
}

export function pngStegStats({ data, width, height }) {
  if (!(data instanceof Uint8Array || data instanceof Uint8ClampedArray) ||
      !Number.isSafeInteger(width) || !Number.isSafeInteger(height) ||
      width < 1 || height < 1 || data.length !== width * height * 4) {
    throw new Error("Expected stored 8-bit RGB samples in an RGBA buffer.");
  }
  const stride = width * 4;
  const pairs = width * (height - 1);
  const windows = Math.max(0, width - 2) * Math.max(0, height - 2);
  const rows = [
    ["LSB replacement model", "RS and sample pair estimates are fractions of channel samples, not probabilities. Texture, processing and small samples can bias both. No result proves or rules out hidden data."],
    ["Coverage per channel", `${pairs} vertical pairs · ${windows} overlapping 3×3 windows · stored RGB including transparent pixels`],
  ];
  for (let channel = 0; channel < 3; channel++) {
    const name = "RGB"[channel];
    let x = 0, y = 0, k = 0, min = 255, max = 0;
    const original = { positive: 0, negative: 0 }, inverted = { positive: 0, negative: 0 };
    for (let row = 0; row < height; row++) {
      let i = row * stride + channel;
      const isInteriorRow = row > 0 && row < height - 1;
      for (let col = 0; col < width; col++, i += 4) {
        const s = data[i];
        if (s < min) min = s;
        if (s > max) max = s;
        if (row === 0) continue;
        const r = data[i - stride];
        if ((r >> 1) === (s >> 1)) k++;
        if (r !== s) {
          if ((s & 1) ? r > s : r < s) x++;
          else y++;
        }
        if (isInteriorRow && col > 0 && col < width - 1) {
          const left = data[i - 4], right = data[i + 4], below = data[i + stride];
          classify(original, s, left, right, r, below);
          classify(inverted, s ^ 1, left ^ 1, right ^ 1, r ^ 1, below ^ 1);
        }
      }
    }
    const { positive: d0, negative: negative0 } = original;
    const { positive: d1, negative: negative1 } = inverted;
    const spa = !pairs || min === max ? "indeterminate" : estimate(2 * k, 2 * (2 * x - pairs), y - x, false);
    const rs = !windows || min === max ? "indeterminate" :
      estimate(2 * (d1 + d0), negative0 - negative1 - d1 - 3 * d0, d0 - negative0, true);
    rows.push(
      [`${name} · sample pairs`, `${spa} · X ${x}, Y ${y}, equal upper 7 bits ${k}`],
      [`${name} · RS`, `${rs} · R−S (+/− masks) ${d0}/${negative0}, after LSB inversion ${d1}/${negative1}`],
    );
  }
  return rows;
}

export function jpegStegStats(bytes) {
  const components = [];
  readBaselineCoefficients(bytes, null, (block, index) => {
    const counts = components[index] ??= { blocks: 0, zero: 0, positiveOne: 0, negativeOne: 0, odd: 0, even: 0 };
    counts.blocks++;
    for (let i = 1; i < 64; i++) {
      const value = block[i];
      if (value === 0) counts.zero++;
      else if (value === 1) counts.positiveOne++;
      else if (value === -1) counts.negativeOne++;
      else if (value & 1) counts.odd++;
      else counts.even++;
    }
  });
  const rows = [
    ["Stored JPEG coefficients", "All components in frame order · quantized AC values only"],
  ];
  for (const [index, counts] of components.entries()) {
    const { blocks, negativeOne, zero, positiveOne, even, odd } = counts;
    rows.push(
      [`Component ${index + 1} · ${blocks} blocks`, `${blocks * 63} AC values · −1: ${negativeOne} · 0: ${zero} · +1: ${positiveOne}`],
      [`Component ${index + 1} · |AC| ≥ 2`, `Even: ${even} · odd: ${odd}`],
    );
  }
  rows.push(["Interpretation", "Image texture and JPEG quantization affect these counts. Parity alone cannot identify embedding or exclude a payload."]);
  return rows;
}
