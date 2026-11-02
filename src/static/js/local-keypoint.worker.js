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
  mat.data.set(imageData.data);
  const gray = new cv.Mat();
  cv.cvtColor(mat, gray, cv.COLOR_RGBA2GRAY);
  mat.delete();
  return gray;
}

async function decodeGray(cv, file) {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 1200 / Math.max(bitmap.width, bitmap.height));
  const width = Math.max(1, Math.round(bitmap.width * scale));
  const height = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext("2d", { willReadFrequently: true });
  context.drawImage(bitmap, 0, 0, width, height);
  bitmap.close();
  return { canvas, width, height, gray: imageMat(cv, context.getImageData(0, 0, width, height)) };
}

async function analyzePairwise(targetFile, referenceFile) {
  const cv = await getCv();
  const target = await decodeGray(cv, targetFile);
  const reference = await decodeGray(cv, referenceFile);
  let keypointsTarget, keypointsReference, descriptorsTarget, descriptorsReference;
  let detector, matcher, maskTarget, maskReference, neighbors;
  try {
    detector = new cv.ORB(2500);
    keypointsTarget = new cv.KeyPointVector();
    keypointsReference = new cv.KeyPointVector();
    descriptorsTarget = new cv.Mat();
    descriptorsReference = new cv.Mat();
    maskTarget = new cv.Mat();
    maskReference = new cv.Mat();
    detector.detectAndCompute(target.gray, maskTarget, keypointsTarget, descriptorsTarget);
    detector.detectAndCompute(reference.gray, maskReference, keypointsReference, descriptorsReference);
    if (descriptorsTarget.empty() || descriptorsReference.empty()) {
      return {
        metrics: { mode: "pairwise", target_keypoints: keypointsTarget.size(), reference_keypoints: keypointsReference.size(), matched_descriptors: 0 },
        evidence: null,
      };
    }
    matcher = new cv.BFMatcher(cv.NORM_HAMMING, false);
    neighbors = new cv.DMatchVectorVector();
    matcher.knnMatch(descriptorsTarget, descriptorsReference, neighbors, 2);
    const pairs = [];
    for (let i = 0; i < neighbors.size(); i++) {
      const row = neighbors.get(i);
      if (row.size() >= 2) {
        const best = row.get(0), second = row.get(1);
        if (second.distance > 0 && best.distance < 0.75 * second.distance) {
          pairs.push({
            target: keypointsTarget.get(best.queryIdx).pt,
            reference: keypointsReference.get(best.trainIdx).pt,
            distance: best.distance,
          });
        }
      }
      row.delete();
    }
    const evidenceCanvas = new OffscreenCanvas(target.width + reference.width, Math.max(target.height, reference.height));
    const context = evidenceCanvas.getContext("2d");
    context.fillStyle = "#111114";
    context.fillRect(0, 0, evidenceCanvas.width, evidenceCanvas.height);
    context.drawImage(target.canvas, 0, 0);
    context.drawImage(reference.canvas, target.width, 0);
    context.fillStyle = "rgba(10, 10, 12, .78)";
    context.fillRect(0, 0, target.width, 26);
    context.fillRect(target.width, 0, reference.width, 26);
    context.fillStyle = "#f4f4f5";
    context.font = "12px sans-serif";
    context.fillText(`Target · ${targetFile.name}`, 8, 17, Math.max(40, target.width - 16));
    context.fillText(`Reference · ${referenceFile.name}`, target.width + 8, 17, Math.max(40, reference.width - 16));
    for (const pair of pairs.slice(0, 160)) {
      context.strokeStyle = "rgba(255, 181, 71, .65)";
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
      metrics: {
        mode: "pairwise",
        analyzed_width: target.width,
        analyzed_height: target.height,
        reference_width: reference.width,
        reference_height: reference.height,
        target_keypoints: keypointsTarget.size(),
        reference_keypoints: keypointsReference.size(),
        matched_descriptors: pairs.length,
        descriptor: "ORB (Hamming), browser OpenCV.js",
      },
      evidence: await evidenceCanvas.convertToBlob({ type: "image/png" }),
    };
  } finally {
    target.gray.delete();
    reference.gray.delete();
    keypointsTarget?.delete(); keypointsReference?.delete();
    descriptorsTarget?.delete(); descriptorsReference?.delete();
    detector?.delete(); matcher?.delete(); maskTarget?.delete(); maskReference?.delete(); neighbors?.delete();
  }
}

async function analyze(file, referenceFile = null) {
  if (referenceFile) return analyzePairwise(file, referenceFile);
  const cv = await getCv();
  const { canvas, width, height, gray } = await decodeGray(cv, file);

  let keypoints, descriptors, detector, matcher, matches;
  try {
    detector = new cv.ORB(2500);
    keypoints = new cv.KeyPointVector();
    descriptors = new cv.Mat();
    detector.detectAndCompute(gray, new cv.Mat(), keypoints, descriptors);
    if (keypoints.size() < 60 || descriptors.empty()) {
      return { metrics: { keypoints: keypoints.size(), candidate_pairs: 0, clusters: [] }, evidence: null };
    }
    matcher = new cv.BFMatcher(cv.NORM_HAMMING, false);
    const neighbors = new cv.DMatchVectorVector();
    matcher.knnMatch(descriptors, descriptors, neighbors, 3);
    const minSep = 0.02 * Math.min(width, height);
    const pairs = [];
    for (let i = 0; i < neighbors.size(); i++) {
      const row = neighbors.get(i);
      const candidates = [];
      for (let j = 0; j < row.size(); j++) {
        const match = row.get(j);
        if (match.queryIdx !== match.trainIdx) candidates.push(match);
      }
      if (candidates.length < 2) continue;
      const first = candidates[0], second = candidates[1];
      if (second.distance > 0 && first.distance >= 0.75 * second.distance) continue;
      const p = keypoints.get(first.queryIdx).pt;
      const q = keypoints.get(first.trainIdx).pt;
      let dx = q.x - p.x, dy = q.y - p.y;
      if (Math.hypot(dx, dy) < minSep) continue;
      let source = p, target = q;
      if (dx < 0 || (dx === 0 && dy < 0)) {
        dx = -dx; dy = -dy; source = q; target = p;
      }
      pairs.push({ dx, dy, source, target, distance: first.distance });
      row.delete();
    }
    const groups = [];
    for (const pair of pairs) {
      let group = null, nearest = Infinity;
      for (const candidate of groups) {
        const distance = Math.hypot(candidate.dx - pair.dx, candidate.dy - pair.dy);
        if (distance <= 15 && distance < nearest) { group = candidate; nearest = distance; }
      }
      if (!group) groups.push({ dx: pair.dx, dy: pair.dy, members: [pair] });
      else {
        group.members.push(pair);
        group.dx = group.members.reduce((sum, p) => sum + p.dx, 0) / group.members.length;
        group.dy = group.members.reduce((sum, p) => sum + p.dy, 0) / group.members.length;
      }
    }
    groups.sort((a, b) => b.members.length - a.members.length);
    const clusters = groups.filter((group) => group.members.length >= 6).slice(0, 5).map((group) => ({
      displacement_px: [Number(group.dx.toFixed(1)), Number(group.dy.toFixed(1))],
      candidate_matches: group.members.length,
    }));
    const evidenceCanvas = new OffscreenCanvas(width, height);
    const evidenceContext = evidenceCanvas.getContext("2d");
    evidenceContext.drawImage(canvas, 0, 0);
    for (const group of groups.slice(0, 3)) for (const pair of group.members.slice(0, 100)) {
      evidenceContext.strokeStyle = "rgba(255, 70, 60, 0.78)";
      evidenceContext.beginPath(); evidenceContext.moveTo(pair.source.x, pair.source.y);
      evidenceContext.lineTo(pair.target.x, pair.target.y); evidenceContext.stroke();
      for (const point of [pair.source, pair.target]) {
        evidenceContext.fillStyle = "#ffcf33"; evidenceContext.beginPath();
        evidenceContext.arc(point.x, point.y, 3, 0, Math.PI * 2); evidenceContext.fill();
      }
    }
    return {
      metrics: { analyzed_width: width, analyzed_height: height, keypoints: keypoints.size(), candidate_pairs: pairs.length, clusters, descriptor: "ORB (Hamming), browser OpenCV.js" },
      evidence: await evidenceCanvas.convertToBlob({ type: "image/png" }),
    };
  } finally {
    gray.delete();
    keypoints?.delete(); descriptors?.delete(); detector?.delete(); matcher?.delete(); matches?.delete();
  }
}

self.addEventListener("message", async ({ data }) => {
  const { id, file, referenceFile } = data || {};
  try { const result = await analyze(file, referenceFile); self.postMessage({ id, type: "result", ...result }); }
  catch (error) { self.postMessage({ id, type: "error", message: error instanceof Error ? error.message : String(error) }); }
});
