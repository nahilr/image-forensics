import cvModule from "@techstark/opencv-js";

let cvPromise;
async function getCv() {
  if (!cvPromise) cvPromise = (async () => {
    if (cvModule instanceof Promise) return cvModule;
    if (cvModule.Mat) return cvModule;
    await new Promise((resolve) => { cvModule.onRuntimeInitialized = resolve; });
    return cvModule;
  })();
  return cvPromise;
}

function imageMat(cv, imageData) {
  const mat = new cv.Mat(imageData.height, imageData.width, cv.CV_8UC4);
  const gray = new cv.Mat();
  try {
    mat.data.set(imageData.data);
    cv.cvtColor(mat, gray, cv.COLOR_RGBA2GRAY);
    return gray;
  } catch (error) {
    gray.delete();
    throw error;
  } finally {
    mat.delete();
  }
}

async function decodePixels(file) {
  const bitmap = await createImageBitmap(file);
  try {
    const { width, height } = bitmap;
    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext("2d", { willReadFrequently: true });
    context.drawImage(bitmap, 0, 0, width, height);
    return { canvas, width, height, imageData: context.getImageData(0, 0, width, height) };
  } finally {
    bitmap.close();
  }
}

async function analyzePairwise(targetFile, referenceFile, targetName, referenceName) {
  const [cv, targetDecoded, refDecoded] = await Promise.all([
    getCv(),
    decodePixels(targetFile),
    decodePixels(referenceFile),
  ]);
  const target = { ...targetDecoded, gray: imageMat(cv, targetDecoded.imageData) };
  let reference;
  let keypointsTarget, keypointsReference, descriptorsTarget, descriptorsReference;
  let detector, matcher, maskTarget, maskReference, neighbors;
  try {
    reference = { ...refDecoded, gray: imageMat(cv, refDecoded.imageData) };
    detector = new cv.ORB(2500);
    keypointsTarget = new cv.KeyPointVector();
    keypointsReference = new cv.KeyPointVector();
    descriptorsTarget = new cv.Mat();
    descriptorsReference = new cv.Mat();
    maskTarget = new cv.Mat();
    maskReference = new cv.Mat();
    detector.detectAndCompute(target.gray, maskTarget, keypointsTarget, descriptorsTarget);
    detector.detectAndCompute(reference.gray, maskReference, keypointsReference, descriptorsReference);
    const candidates = new Map();
    if (!descriptorsTarget.empty() && !descriptorsReference.empty()) {
      matcher = new cv.BFMatcher(cv.NORM_HAMMING, false);
      neighbors = new cv.DMatchVectorVector();
      matcher.knnMatch(descriptorsTarget, descriptorsReference, neighbors, Math.min(2, descriptorsReference.rows));
      for (let i = 0; i < neighbors.size(); i++) {
        const row = neighbors.get(i);
        try {
          if (!row.size()) continue;
          const best = row.get(0), second = row.size() > 1 ? row.get(1) : null;
          const ratio = second?.distance ? best.distance / second.distance : 1;
          const previous = candidates.get(best.trainIdx);
          if (previous && previous.distance <= best.distance) continue;
          candidates.set(best.trainIdx, {
            target: keypointsTarget.get(best.queryIdx).pt,
            reference: keypointsReference.get(best.trainIdx).pt,
            distance: best.distance,
            ratio,
          });
        } finally {
          row.delete();
        }
      }
    }
    const pairs = [...candidates.values()].sort((a, b) => a.ratio - b.ratio || a.distance - b.distance);
    const geometry = {};
    const inliers = homographyInliers(cv, pairs, geometry);
    const hasFit = Boolean(inliers?.length);
    const fitted = new Set(inliers);
    const shownPairs = [...fitted, ...pairs.filter(pair => !fitted.has(pair))];
    const overlayKind = hasFit ? "homography_and_descriptors" : "descriptor_candidates";
    const metrics = {
      mode: "pairwise",
      analyzed_width: target.width,
      analyzed_height: target.height,
      reference_width: reference.width,
      reference_height: reference.height,
      target_keypoints: keypointsTarget.size(),
      reference_keypoints: keypointsReference.size(),
      matched_descriptors: pairs.length,
      geometric_inliers: inliers?.length ?? null,
      geometric_inlier_ratio: inliers ? inliers.length / pairs.length : null,
      geometry_status: inliers === null ? "insufficient_candidates" : hasFit ? "fitted" : "no_fit",
      geometry_model: "RANSAC homography",
      ...geometry,
      target_inlier_bbox_fraction: hasFit ? inlierBoundsFraction(inliers, "target", target.width, target.height) : null,
      reference_inlier_bbox_fraction: hasFit ? inlierBoundsFraction(inliers, "reference", reference.width, reference.height) : null,
      overlay_kind: pairs.length ? overlayKind : null,
      overlay_drawn_matches: Math.min(160, shownPairs.length),
      descriptor: "ORB (Hamming)",
    };

    const evidenceCanvas = new OffscreenCanvas(target.width + reference.width, Math.max(target.height, reference.height));
    const context = evidenceCanvas.getContext("2d");
    context.fillStyle = "#111114";
    context.fillRect(0, 0, evidenceCanvas.width, evidenceCanvas.height);
    context.drawImage(target.canvas, 0, 0);
    context.drawImage(reference.canvas, target.width, 0);
    context.fillStyle = "rgba(10, 10, 12, .78)";
    context.fillRect(0, 0, target.width, 46);
    context.fillRect(target.width, 0, reference.width, 26);
    context.fillStyle = "#f4f4f5";
    context.font = "12px sans-serif";
    context.fillText(`Target · ${targetName}`, 8, 17, Math.max(40, target.width - 16));
    context.fillText(`Reference · ${referenceName}`, target.width + 8, 17, Math.max(40, reference.width - 16));
    const overlayLabel = hasFit ? "Homography inliers and descriptor candidates" : "Descriptor candidates";
    context.fillText(`${overlayLabel} · showing ${metrics.overlay_drawn_matches} of ${shownPairs.length}`, 8, 39, Math.max(40, target.width - 16));
    for (const pair of shownPairs.slice(0, 160)) {
      context.strokeStyle = fitted.has(pair) ? "rgba(255, 181, 71, .8)" : "rgba(180, 190, 205, .28)";
      context.lineWidth = 1;
      context.beginPath();
      context.moveTo(pair.target.x, pair.target.y);
      context.lineTo(target.width + pair.reference.x, pair.reference.y);
      context.stroke();
      for (const point of [pair.target, { x: target.width + pair.reference.x, y: pair.reference.y }]) {
        context.fillStyle = "#f4f4f5";
        context.beginPath();
        context.arc(point.x, point.y, 2.5, 0, Math.PI * 2);
        context.fill();
      }
    }
    return {
      metrics,
      evidence: await evidenceCanvas.convertToBlob({ type: "image/png" }),
    };
  } finally {
    target.gray.delete();
    reference?.gray.delete();
    keypointsTarget?.delete(); keypointsReference?.delete();
    descriptorsTarget?.delete(); descriptorsReference?.delete();
    detector?.delete(); matcher?.delete(); maskTarget?.delete(); maskReference?.delete(); neighbors?.delete();
  }
}

function inlierBoundsFraction(pairs, side, width, height) {
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const pair of pairs) {
    const { x, y } = pair[side];
    left = Math.min(left, x);
    right = Math.max(right, x);
    top = Math.min(top, y);
    bottom = Math.max(bottom, y);
  }
  return (right - left) * (bottom - top) / (width * height);
}

function homographyInliers(cv, pairs, geometry) {
  if (pairs.length < 4) return null;
  return fittedInliers(cv, pairs, (target, reference, mask) =>
    cv.findHomography(target, reference, cv.RANSAC, 4, mask, 2000, 0.995), geometry);
}

function fittedInliers(cv, pairs, fit, geometry) {
  let target, reference, mask, transform;
  try {
    const n = pairs.length;
    const tArr = new Float32Array(n * 2);
    const rArr = new Float32Array(n * 2);
    for (let i = 0, j = 0; i < n; i++, j += 2) {
      const p = pairs[i];
      tArr[j] = p.target.x;
      tArr[j + 1] = p.target.y;
      rArr[j] = p.reference.x;
      rArr[j + 1] = p.reference.y;
    }
    target = cv.matFromArray(n, 1, cv.CV_32FC2, tArr);
    reference = cv.matFromArray(n, 1, cv.CV_32FC2, rArr);
    mask = new cv.Mat();
    transform = fit(target, reference, mask);
    if (geometry && !transform.empty()) geometry.homography = Array.from(transform.data64F);
    const flags = mask.data;
    return transform.empty() || flags.length !== n ? [] : pairs.filter((_, index) => flags[index]);
  } finally {
    target?.delete(); reference?.delete(); mask?.delete(); transform?.delete();
  }
}

function nearbyDisplacements(pairs) {
  const groups = [];
  for (const pair of pairs) {
    let nearest = null, distance = 15;
    for (const group of groups) {
      const difference = Math.hypot(group.x - pair.dx, group.y - pair.dy);
      if (difference >= distance) continue;
      nearest = group;
      distance = difference;
    }
    if (nearest) {
      nearest.pairs.push(pair);
      nearest.x += (pair.dx - nearest.x) / nearest.pairs.length;
      nearest.y += (pair.dy - nearest.y) / nearest.pairs.length;
    } else groups.push({ x: pair.dx, y: pair.dy, pairs: [pair] });
  }
  return groups.sort((a, b) => b.pairs.length - a.pairs.length).slice(0, 6);
}

function matchedFootprint(pairs, width, height) {
  let aL = Infinity, aT = Infinity, aR = -Infinity, aB = -Infinity;
  let bL = Infinity, bT = Infinity, bR = -Infinity, bB = -Infinity;
  for (let i = 0; i < pairs.length; i++) {
    const { target: t, reference: r } = pairs[i];
    if (t.x < aL) aL = t.x; if (t.x > aR) aR = t.x;
    if (t.y < aT) aT = t.y; if (t.y > aB) aB = t.y;
    if (r.x < bL) bL = r.x; if (r.x > bR) bR = r.x;
    if (r.y < bT) bT = r.y; if (r.y > bB) bB = r.y;
  }
  const areaA = Math.max(0, aR - aL) * Math.max(0, aB - aT);
  const areaB = Math.max(0, bR - bL) * Math.max(0, bB - bT);
  const areaI = Math.max(0, Math.min(aR, bR) - Math.max(aL, bL)) * Math.max(0, Math.min(aB, bB) - Math.max(aT, bT));
  return (areaA + areaB - areaI) / (width * height);
}

async function analyzeRepeatedRegions(file) {
  const [cv, decoded] = await Promise.all([getCv(), decodePixels(file)]);
  const { canvas, width, height, imageData } = decoded;
  const gray = imageMat(cv, imageData);
  let detector, keypoints, descriptors, mask, matcher, neighbors;
  try {
    detector = new cv.ORB(5000);
    keypoints = new cv.KeyPointVector();
    descriptors = new cv.Mat();
    mask = new cv.Mat();
    detector.detectAndCompute(gray, mask, keypoints, descriptors);
    const pairs = [];
    if (descriptors.rows >= 2) {
      const seen = new Set();
      const kpCount = keypoints.size();
      matcher = new cv.BFMatcher(cv.NORM_HAMMING, false);
      neighbors = new cv.DMatchVectorVector();
      matcher.knnMatch(descriptors, descriptors, neighbors, Math.min(3, descriptors.rows));
      for (let i = 0; i < neighbors.size(); i++) {
        const row = neighbors.get(i);
        try {
          let best = null, next = null;
          const rowSize = row.size();
          for (let j = 0; j < rowSize; j++) {
            const match = row.get(j);
            if (match.queryIdx !== match.trainIdx) {
              if (!best) best = match;
              else { next = match; break; }
            }
          }
          if (!best) continue;
          const a = best.queryIdx < best.trainIdx ? best.queryIdx : best.trainIdx;
          const b = best.queryIdx < best.trainIdx ? best.trainIdx : best.queryIdx;
          const key = a * kpCount + b;
          if (seen.has(key)) continue;
          seen.add(key);
          const query = keypoints.get(best.queryIdx), train = keypoints.get(best.trainIdx);
          let target = query.pt, reference = train.pt;
          let dx = reference.x - target.x, dy = reference.y - target.y;
          if (!dx && !dy) continue;
          // ORB records the diameter of the neighborhood around each keypoint.
          const overlaps = Math.hypot(dx, dy) < (query.size + train.size) / 2;
          if (dx < 0 || (dx === 0 && dy < 0)) {
            [target, reference] = [reference, target];
            dx = -dx;
            dy = -dy;
          }
          pairs.push({ target, reference, dx, dy, overlaps, distance: best.distance, ratio: next?.distance ? best.distance / next.distance : 1 });
        } finally {
          row.delete();
        }
      }
    }

    pairs.sort((a, b) => a.ratio - b.ratio || a.distance - b.distance);
    const separated = pairs.filter(pair => !pair.overlaps);
    const local = pairs.filter(pair => pair.overlaps);
    function leadingFit(candidates) {
      return nearbyDisplacements(candidates).map((group) => {
        const inliers = group.pairs.length < 3 ? [] : fittedInliers(cv, group.pairs, (target, reference, matched) =>
          cv.estimateAffine2D(target, reference, matched, cv.RANSAC, 3, 2000, 0.995, 10));
        const fraction = inliers.length ? matchedFootprint(inliers, width, height) : 0;
        const ratio = inliers.length / group.pairs.length;
        return { inliers, fraction, ratio };
      }).sort((a, b) => b.inliers.length - a.inliers.length || b.ratio - a.ratio || b.fraction - a.fraction)[0];
    }
    const separatedFit = leadingFit(separated);
    const best = separatedFit?.inliers.length ? separatedFit : leadingFit(local) ?? separatedFit;
    const inliers = best?.inliers || [];
    const displacement = inliers.length ? ["dx", "dy"].map((axis) => {
      const offsets = inliers.map((pair) => pair[axis]).sort((a, b) => a - b);
      return +((offsets[Math.floor((offsets.length - 1) / 2)] + offsets[Math.floor(offsets.length / 2)]) / 2).toFixed(1);
    }) : null;
    const fitted = new Set(inliers);
    const shownPairs = [...fitted, ...pairs.filter(pair => !fitted.has(pair))].slice(0, 160);
    const metrics = { regions: {
      analyzed_width: width,
      analyzed_height: height,
      keypoints: keypoints.size(),
      candidate_pairs: pairs.length,
      overlapping_pairs: local.length,
      affine_fit_scope: inliers.length ? (best === separatedFit ? "Separate neighborhoods" : "Overlapping neighborhoods") : null,
      geometric_inliers: best ? inliers.length : null,
      geometric_inlier_ratio: best?.ratio ?? null,
      displacement_px: displacement,
      footprint_ratio: best?.fraction ?? null,
      overlay_drawn_matches: shownPairs.length,
    } };
    const ctx = canvas.getContext("2d");
    ctx.strokeStyle = "rgba(180, 190, 205, .28)";
    ctx.beginPath();
    for (const pair of shownPairs) {
      if (!fitted.has(pair)) {
        ctx.moveTo(pair.target.x, pair.target.y);
        ctx.lineTo(pair.reference.x, pair.reference.y);
      }
    }
    ctx.stroke();
    if (inliers.length) {
      ctx.strokeStyle = "rgba(255, 172, 69, .74)";
      ctx.beginPath();
      for (const pair of shownPairs) {
        if (fitted.has(pair)) {
          ctx.moveTo(pair.target.x, pair.target.y);
          ctx.lineTo(pair.reference.x, pair.reference.y);
        }
      }
      ctx.stroke();
    }
    ctx.fillStyle = "#ffe7bf";
    ctx.beginPath();
    for (const { target, reference } of shownPairs) {
      ctx.moveTo(target.x + 2, target.y);
      ctx.arc(target.x, target.y, 2, 0, Math.PI * 2);
      ctx.moveTo(reference.x + 2, reference.y);
      ctx.arc(reference.x, reference.y, 2, 0, Math.PI * 2);
    }
    ctx.fill();
    return { metrics, evidence: await canvas.convertToBlob({ type: "image/png" }) };
  } finally {
    gray.delete();
    detector?.delete(); keypoints?.delete(); descriptors?.delete(); mask?.delete(); matcher?.delete(); neighbors?.delete();
  }
}

self.addEventListener("message", async ({ data }) => {
  const { id, key, file, referenceFile } = data || {};
  try {
    const result = key === "keypoint-regions" ? await analyzeRepeatedRegions(file) : await analyzePairwise(file, referenceFile, data.targetName, data.referenceName);
    self.postMessage({ id, type: "result", ...result });
  }
  catch (error) { self.postMessage({ id, type: "error", message: error instanceof Error ? error.message : String(error) }); }
});
