export const pairwiseTabs = [
  { id: "matches", label: "Matches", fileName: "pairwise_orb_matches.png", category: "Feature matching" },
  { id: "aligned", label: "Aligned view", fileName: "pairwise_aligned.png", category: "Registration", pixels: true },
  { id: "difference", label: "Difference", fileName: "pairwise_difference.png", category: "Difference", pixels: true },
  { id: "details", label: "File details" },
];

// Use support and spatial spread as safeguards against extrapolating a chance fit.
export function registration(metrics) {
  const h = metrics.homography;
  if (h?.length === 9 && h.every(Number.isFinite) && metrics.geometric_inliers >= 12 &&
      metrics.geometric_inlier_ratio >= 0.1 && metrics.target_inlier_bbox_fraction >= 0.05 &&
      metrics.reference_inlier_bbox_fraction >= 0.05) {
    const w = metrics.analyzed_width - 1, height = metrics.analyzed_height - 1;
    const denominators = [0, w].flatMap(x => [0, height].map(y => h[6] * x + h[7] * y + h[8]));
    if (denominators.every(v => v > 1e-8) || denominators.every(v => v < -1e-8)) {
      return { matrix: h, method: "RANSAC homography" };
    }
  }
  if (metrics.analyzed_width === metrics.reference_width && metrics.analyzed_height === metrics.reference_height) {
    return { matrix: [1,0,0,0,1,0,0,0,1], method: "Original grid (no alignment)" };
  }
  return null;
}

// A numerically fitted identity can put border pixels just outside the image.
function snapPixel(value) {
  const nearest = Math.round(value);
  return Math.abs(nearest - value) < 1e-7 ? nearest : value;
}

// The fitted matrix maps target pixel centers to reference coordinates.
// Write into the target buffer to avoid allocating another full-resolution frame.
export function comparePixels(target, reference, matrix, difference) {
  const { width, height, data } = target;
  const { width: rw, height: rh, data: ref } = reference;
  const [a,b,c,d,e,f,g,h,i] = matrix;
  let count = 0, sum = 0, squared = 0, peak = 0;
  for (let y = 0, p = 0; y < height; y++) {
    for (let x = 0; x < width; x++, p += 4) {
      const z = g*x + h*y + i;
      const u = snapPixel((a*x + b*y + c) / z), v = snapPixel((d*x + e*y + f) / z);
      if (!(u >= 0 && v >= 0 && u <= rw - 1 && v <= rh - 1) || data[p+3] !== 255) {
        data.fill(0, p, p+4);
        continue;
      }
      const left = Math.floor(u), top = Math.floor(v);
      const dx = u - left, dy = v - top;
      const tl = (top * rw + left) * 4, tr = tl + (dx ? 4 : 0);
      const bl = tl + (dy ? rw * 4 : 0), br = bl + (dx ? 4 : 0);
      if (ref[tl+3] !== 255 || ref[tr+3] !== 255 || ref[bl+3] !== 255 || ref[br+3] !== 255) {
        data.fill(0, p, p+4);
        continue;
      }
      count++;
      for (let k = 0; k < 3; k++) {
        const value = Math.round((1-dy) * ((1-dx)*ref[tl+k] + dx*ref[tr+k]) +
          dy * ((1-dx)*ref[bl+k] + dx*ref[br+k]));
        const delta = Math.abs(data[p+k] - value);
        sum += delta;
        squared += delta * delta;
        peak = Math.max(peak, delta);
        data[p+k] = difference ? delta * 4 : value;
      }
    }
  }
  if (!count) throw new Error("No opaque pixels overlap in this projection.");
  return {
    overlap_pixels: count, target_overlap_percent: 100 * count / (width * height),
    mean_absolute_rgb_error: sum / (3 * count), rgb_rmse: Math.sqrt(squared / (3 * count)),
    maximum_channel_error: peak,
  };
}

export function fileRows(target, reference) {
  const fields = [
    ["Filename", (_, item) => item.filename],
    ["Format", m => m.format],
    ["Dimensions", m => m.dimensions && `${m.dimensions.width} × ${m.dimensions.height}`],
    ["Bytes", (_, item) => item.file.size.toLocaleString()],
    ["Camera", m => m.camera],
    ["Software", m => m.software],
    ["Captured", m => m.date_original],
    ["Modified", m => m.date_modified],
    ["Estimated JPEG quality", m => m.jpeg_structure?.estimated_quality],
    ["SHA-256", m => m.hashes?.sha256],
  ];
  return fields.map(([label, read]) => [label, ...[target, reference].map(item =>
    read(item.inspection.metadata, item) ?? "—")]);
}
