import { heatmapColors } from "./heatmap-palettes.js";
import { metadataGroups } from "./metadata-sources.js";
import { hammingDistance, perceptualSimilarity } from "./perceptual-hash.js";

export const pairwiseTabs = [
  { id: "side-by-side", label: "Side by side" },
  { id: "difference", label: "Difference", fileName: "pairwise_difference.png", category: "Difference", pixels: true },
  { id: "aligned", label: "Aligned view", fileName: "pairwise_aligned.png", category: "Registration", pixels: true },
  { id: "matches", label: "Matches", fileName: "pairwise_orb_matches.png", category: "Feature matching" },
  { id: "details", label: "Details" },
];

const INFERNO_COLORS = heatmapColors("inferno");

// Use support and spatial spread as safeguards against extrapolating a chance fit.
export function registration(metrics) {
  const h = metrics?.homography;
  if (h?.length === 9 && h.every(Number.isFinite) && metrics.geometric_inliers >= 12 &&
      metrics.geometric_inlier_ratio >= 0.1 && metrics.target_inlier_bbox_fraction >= 0.05 &&
      metrics.reference_inlier_bbox_fraction >= 0.05) {
    const w = metrics.analyzed_width - 1, height = metrics.analyzed_height - 1;
    const denominators = [0, w].flatMap(x => [0, height].map(y => h[6] * x + h[7] * y + h[8]));
    if (denominators.every(v => v > 1e-8) || denominators.every(v => v < -1e-8)) {
      return { matrix: h, method: "RANSAC homography" };
    }
  }
  if (metrics?.analyzed_width && metrics.analyzed_width === metrics.reference_width &&
      metrics.analyzed_height === metrics.reference_height) {
    return { matrix: [1,0,0,0,1,0,0,0,1], method: "Original grid (no alignment)" };
  }
  return null;
}

export function isDirectPairwiseMode(mode) {
  return mode === "direct-grid" || mode === "direct-resize";
}

export function directMatrix(targetWidth, targetHeight, refWidth, refHeight, mode = "direct-grid") {
  if (mode === "direct-resize") {
    const sx = targetWidth > 1 ? (refWidth - 1) / (targetWidth - 1) : 0;
    const sy = targetHeight > 1 ? (refHeight - 1) / (targetHeight - 1) : 0;
    const tx = targetWidth > 1 ? 0 : (refWidth - 1) / 2;
    const ty = targetHeight > 1 ? 0 : (refHeight - 1) / 2;
    return { matrix: [sx, 0, tx, 0, sy, ty, 0, 0, 1], method: "Direct resize to target grid" };
  }
  return { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], method: "Direct original grid (1:1)" };
}

export function invertHomography(h) {
  if (h?.length !== 9 || !h.every(Number.isFinite)) return null;
  const maxAbs = Math.max(...h.map(Math.abs));
  if (maxAbs === 0) return null;
  const [a, b, c, d, e, f, g, hh, i] = h.map(v => v / maxAbs);
  const c00 = e * i - f * hh;
  const c01 = -(d * i - f * g);
  const c02 = d * hh - e * g;
  const det = a * c00 + b * c01 + c * c02;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-12) return null;
  const inv = 1 / det;
  const out = [
    c00 * inv,
    -(b * i - c * hh) * inv,
    (b * f - c * e) * inv,
    c01 * inv,
    (a * i - c * g) * inv,
    -(a * f - c * d) * inv,
    c02 * inv,
    -(a * hh - b * g) * inv,
    (a * e - b * d) * inv,
  ];
  const outMax = Math.max(...out.map(Math.abs));
  const scale = Math.abs(out[8]) > 1e-6 * outMax ? out[8] : outMax;
  return out.map(v => {
    const n = v / scale;
    return n === 0 ? 0 : n;
  });
}

// A numerically fitted identity can put border pixels just outside the image.
function snapPixel(value) {
  const nearest = Math.round(value);
  return Math.abs(nearest - value) < 1e-7 ? nearest : value;
}

// The fitted matrix maps target pixel centers to reference coordinates.
// Write into the target buffer to avoid allocating another full-resolution frame.
export function comparePixels(target, reference, matrix, difference, options = {}) {
  const { width, height, data } = target;
  const { width: rw, height: rh, data: ref } = reference;
  const [a,b,c,d,e,f,g,h,i] = matrix;
  const gain = Number.isFinite(options.gain) ? Math.max(1, Math.min(100, options.gain)) : 4;
  const threshold = Number.isFinite(options.threshold) ? Math.max(0, Math.min(255, Math.round(options.threshold))) : 0;
  const viz = ["rgb", "heatmap", "mask", "signed"].includes(options.visualization) ? options.visualization : "rgb";

  let count = 0, sum = 0, squared = 0, peak = 0, changed = 0;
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
      const refR = Math.round((1-dy) * ((1-dx)*ref[tl] + dx*ref[tr]) + dy * ((1-dx)*ref[bl] + dx*ref[br]));
      const refG = Math.round((1-dy) * ((1-dx)*ref[tl+1] + dx*ref[tr+1]) + dy * ((1-dx)*ref[bl+1] + dx*ref[br+1]));
      const refB = Math.round((1-dy) * ((1-dx)*ref[tl+2] + dx*ref[tr+2]) + dy * ((1-dx)*ref[bl+2] + dx*ref[br+2]));

      const tgtR = data[p], tgtG = data[p+1], tgtB = data[p+2];
      const dR = Math.abs(tgtR - refR);
      const dG = Math.abs(tgtG - refG);
      const dB = Math.abs(tgtB - refB);
      const maxDelta = dR >= dG ? (dR >= dB ? dR : dB) : (dG >= dB ? dG : dB);

      sum += dR + dG + dB;
      squared += dR * dR + dG * dG + dB * dB;
      if (maxDelta > peak) peak = maxDelta;
      if (maxDelta > threshold) changed++;

      if (!difference) {
        data[p] = refR;
        data[p+1] = refG;
        data[p+2] = refB;
        continue;
      }

      if (viz === "rgb") {
        if (maxDelta <= threshold) {
          data[p] = 0; data[p+1] = 0; data[p+2] = 0;
        } else {
          data[p] = dR * gain;
          data[p+1] = dG * gain;
          data[p+2] = dB * gain;
        }
      } else if (viz === "heatmap") {
        if (maxDelta <= threshold) {
          data[p] = 0; data[p+1] = 0; data[p+2] = 0;
        } else {
          const idx = Math.min(255, Math.round(maxDelta * gain));
          const color = INFERNO_COLORS[idx];
          data[p] = color[0];
          data[p+1] = color[1];
          data[p+2] = color[2];
        }
      } else if (viz === "mask") {
        const gray = Math.round((0.299 * tgtR + 0.587 * tgtG + 0.114 * tgtB) * 0.25);
        if (maxDelta <= threshold) {
          data[p] = gray; data[p+1] = gray; data[p+2] = gray;
        } else {
          data[p] = 255; data[p+1] = 64; data[p+2] = 160;
        }
      } else if (viz === "signed") {
        if (maxDelta <= threshold) {
          data[p] = 16; data[p+1] = 20; data[p+2] = 28;
        } else {
          const lumaT = 0.299 * tgtR + 0.587 * tgtG + 0.114 * tgtB;
          const lumaR = 0.299 * refR + 0.587 * refG + 0.114 * refB;
          const signed = (lumaT - lumaR) * gain;
          if (signed >= 0) {
            const amp = Math.min(255, Math.round(signed));
            data[p] = amp;
            data[p+1] = Math.round(amp * 0.28);
            data[p+2] = Math.round(amp * 0.28);
          } else {
            const amp = Math.min(255, Math.round(-signed));
            data[p] = Math.round(amp * 0.22);
            data[p+1] = Math.round(amp * 0.88);
            data[p+2] = Math.round(amp * 0.94);
          }
        }
      }
    }
  }
  if (!count) throw new Error("No opaque pixels overlap in this projection.");
  const rmse = Math.sqrt(squared / (3 * count));
  const psnr = rmse === 0 ? Infinity : 20 * Math.log10(255 / rmse);
  return {
    overlap_pixels: count,
    target_overlap_percent: 100 * count / (width * height),
    mean_absolute_rgb_error: sum / (3 * count),
    rgb_rmse: rmse,
    psnr_db: psnr,
    maximum_channel_error: peak,
    changed_pixels: changed,
    changed_pixels_percent: 100 * changed / count,
    ignore_threshold: threshold,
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

export function perceptualHashRows(target, reference) {
  const targetHashes = target?.inspection?.metadata?.perceptual_hashes ?? target?.inspection?.metadata?.hashes ?? {};
  const refHashes = reference?.inspection?.metadata?.perceptual_hashes ?? reference?.inspection?.metadata?.hashes ?? {};
  const defs = [
    ["aHash (average)", "ahash"],
    ["dHash (difference)", "dhash"],
    ["pHash (DCT)", "phash"],
  ];
  return defs.map(([label, key]) => {
    const a = targetHashes[key] ?? null;
    const b = refHashes[key] ?? null;
    const distance = hammingDistance(a, b);
    const similarity = perceptualSimilarity(distance);
    return {
      label,
      key,
      targetHash: a,
      referenceHash: b,
      distance,
      similarity,
    };
  });
}

function flattenMetadataGroups(rawTags = {}, options = {}) {
  const map = new Map();
  for (const group of metadataGroups(rawTags, options)) {
    for (const category of group.categories) {
      for (const [path, value] of category.entries) {
        map.set(path, { source: group.title, category: category.title, path, value });
      }
    }
  }
  return map;
}

export function filterMetadataComparisonRows(rows, diffOnly = false, query = "", group = "") {
  const needle = query.trim().toLowerCase();
  return rows.filter(row => {
    if (group && row.source !== group) return false;
    if (diffOnly && row.status === "same") return false;
    if (!needle) return true;
    return `${row.source} ${row.category} ${row.path} ${row.targetValue ?? ""} ${row.referenceValue ?? ""}`.toLowerCase().includes(needle);
  });
}

// Rows use left/right (A/B) order as supplied by the caller; status labels "target-only"/"reference-only" refer to left/right.
export function metadataComparisonRows(target, reference, options = {}) {
  const left = flattenMetadataGroups(target?.inspection?.metadata?.raw_tags || {}, options);
  const right = flattenMetadataGroups(reference?.inspection?.metadata?.raw_tags || {}, options);
  const allPaths = [...new Set([...left.keys(), ...right.keys()])].sort((a, b) => a.localeCompare(b));

  let changed = 0, targetOnly = 0, referenceOnly = 0;
  const rows = allPaths.map((path) => {
    const a = left.get(path);
    const b = right.get(path);
    let status = "same";
    if (a && !b) {
      status = "target-only";
      targetOnly++;
    } else if (!a && b) {
      status = "reference-only";
      referenceOnly++;
    } else if (a.value !== b.value) {
      status = "changed";
      changed++;
    }
    return {
      source: a?.source ?? b.source,
      category: a?.category ?? b.category,
      path,
      targetValue: a?.value ?? null,
      referenceValue: b?.value ?? null,
      status,
    };
  });
  return {
    rows,
    counts: { total: rows.length, changed, targetOnly, referenceOnly, same: rows.length - changed - targetOnly - referenceOnly },
  };
}
