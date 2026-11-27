export const automaticKeys = ["metadata", "ela", "statistical", "keypoint", "shadow"];

export const moduleLabels = {
  metadata: "Exif & metadata",
  ela: "Error level analysis",
  statistical: "Image statistics",
  keypoint: "Spatial copy-move",
  "keypoint-pairwise": "Pairwise ORB matching",
  prnu: "Reference residuals",
  shadow: "Shadow & solar",
};

export const statusLabels = {
  complete: "Complete",
  unavailable: "Unavailable",
  error: "Failed",
};

export function matchingResidualReferences(target, images) {
  const dims = target?.inspection?.metadata?.dimensions;
  if (!dims) return [];
  const seen = new Set([target.inspection.metadata.hashes?.sha256]);
  return images.filter((image) => {
    const meta = image.inspection?.metadata;
    const hash = meta?.hashes?.sha256;
    if (image.role !== "prnu" || meta?.dimensions?.width !== dims.width ||
        meta.dimensions.height !== dims.height || (hash && seen.has(hash))) return false;
    if (hash) seen.add(hash);
    return true;
  }).slice(0, 6);
}

function imageBytes(image) {
  const mime = image.inspection?.metadata?.mime_type;
  return mime ? image.file.slice(0, image.file.size, mime) : image.file;
}

function runWorker(key, image, references, signal) {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const id = crypto.randomUUID();
    const pairwise = key === "keypoint-pairwise";
    const worker = pairwise || key === "keypoint-regions"
      ? new Worker(new URL("./local-keypoint.worker.js", import.meta.url), { type: "module" })
      : new Worker(new URL("./local-analysis.worker.js", import.meta.url), { type: "module" });
    const finish = (callback, value) => {
      clearTimeout(timeout);
      signal.removeEventListener("abort", abort);
      worker.terminate();
      callback(value);
    };
    const abort = () => finish(reject, signal.reason);
    const timeout = setTimeout(() => finish(reject, new Error("The analysis timed out. Try running this tool again.")), 90_000);
    signal.addEventListener("abort", abort, { once: true });
    worker.onmessage = ({ data }) => {
      if (data.id !== id) return;
      if (data.type === "result" || data.type === "unsupported") finish(resolve, data);
      if (data.type === "error") finish(reject, new Error(data.message));
    };
    worker.onerror = (event) => finish(reject, new Error(event.message || "The analysis worker could not run."));
    worker.onmessageerror = () => finish(reject, new Error("The analysis worker returned unreadable data."));
    try {
      worker.postMessage({
        id,
        key: pairwise ? "keypoint" : key,
        file: imageBytes(image),
        metadata: image.inspection?.metadata || {},
        references: pairwise ? [] : references.map(imageBytes),
        referenceFile: pairwise ? imageBytes(references[0]) : null,
      });
    } catch (error) {
      finish(reject, error);
    }
  });
}

function evidence(name, blob, label, comparable = false, category) {
  return { name, url: URL.createObjectURL(blob), label, comparable, category };
}

export function releaseEvidence(result) {
  for (const { url } of result?.evidence_files || []) URL.revokeObjectURL(url);
}

function observation(result, id, label, description) {
  result.observations.push({ id, label, description });
}

function thumbnailCanvas(source, angle, mirror, w, h) {
  const canvas = new OffscreenCanvas(w, h);
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.translate(w / 2, h / 2);
  ctx.scale(mirror ? -1 : 1, 1);
  ctx.rotate(angle * Math.PI / 180);
  const swap = angle % 180 !== 0;
  const width = swap ? h : w;
  const height = swap ? w : h;
  ctx.drawImage(source, -width / 2, -height / 2, width, height);
  return canvas;
}

function compareLuminance(a, b) {
  const count = a.length / 4;
  let sumA = 0, sumB = 0, squareA = 0, squareB = 0, products = 0, delta = 0;
  for (let i = 0; i < a.length; i += 4) {
    const x = 0.299 * a[i] + 0.587 * a[i + 1] + 0.114 * a[i + 2];
    const y = 0.299 * b[i] + 0.587 * b[i + 1] + 0.114 * b[i + 2];
    sumA += x;
    sumB += y;
    squareA += x * x;
    squareB += y * y;
    products += x * y;
    delta += Math.abs(x - y);
  }
  const varianceA = Math.max(0, squareA / count - (sumA / count) ** 2);
  const varianceB = Math.max(0, squareB / count - (sumB / count) ** 2);
  const correlation = varianceA >= 4 && varianceB >= 4
    ? Math.max(-1, Math.min(1, (products / count - sumA * sumB / count ** 2) / Math.sqrt(varianceA * varianceB)))
    : null;
  return { correlation, mean_difference: delta / count };
}

async function compareThumbnail(image, signal) {
  const thumbnail = await createImageBitmap(image.inspection.thumbnailBlob);
  let primary;
  try {
    signal.throwIfAborted();
    primary = await createImageBitmap(imageBytes(image));
    signal.throwIfAborted();
    const aspect = primary.width / primary.height;
    let best;
    for (const angle of [0, 90, 180, 270]) {
      const swap = angle % 180 !== 0;
      const width = swap ? thumbnail.height : thumbnail.width;
      const height = swap ? thumbnail.width : thumbnail.height;
      if (Math.abs(Math.log((width / height) / aspect)) > Math.log(1.08)) continue;
      const scale = Math.min(1, 256 / Math.max(width, height));
      const w = Math.max(1, Math.round(width * scale));
      const h = Math.max(1, Math.round(height * scale));
      const main = thumbnailCanvas(primary, 0, false, w, h);
      const pixels = main.getContext("2d").getImageData(0, 0, w, h).data;
      for (const mirrored of [false, true]) {
        const thumb = thumbnailCanvas(thumbnail, angle, mirrored, w, h);
        const metrics = compareLuminance(thumb.getContext("2d").getImageData(0, 0, w, h).data, pixels);
        if (!best || (metrics.correlation ?? -2) > (best.metrics.correlation ?? -2)) {
          best = { thumbnail: thumb, primary: main, metrics: { ...metrics, rotation_degrees: angle, mirrored } };
        }
      }
    }
    if (!best) return { reason: "Thumbnail comparison skipped because the aspect ratios differ." };
    const { width, height } = best.thumbnail;
    const proof = new OffscreenCanvas(width * 2 + 8, height);
    const ctx = proof.getContext("2d");
    ctx.drawImage(best.thumbnail, 0, 0);
    ctx.drawImage(best.primary, width + 8, 0);
    return { metrics: best.metrics, blob: await proof.convertToBlob({ type: "image/png" }) };
  } finally {
    thumbnail.close();
    primary?.close();
  }
}

async function inspectMetadata(result, image, signal) {
  const meta = image.inspection?.metadata || {};
  result.findings.push(
    `Parsed ${Object.keys(meta.raw_tags || {}).length} metadata fields.`,
    `SHA-256 of original bytes: ${meta.hashes?.sha256 || "unavailable"}.`
  );
  if (meta.camera) result.findings.push(`Camera tag: ${meta.camera}.`);
  if (meta.software) result.findings.push(`Software tag: ${meta.software}.`);
  const jpeg = meta.jpeg_structure;
  if (meta.parser_warning) result.findings.push(meta.parser_warning);
  if (jpeg?.estimated_quality != null) {
    result.findings.push(`JPEG quantization tables match IJG quality ~${jpeg.estimated_quality}${jpeg.estimated_quality_chroma != null ? ` (chroma ~${jpeg.estimated_quality_chroma})` : ""}.`);
  }
  if (meta.structure_warning || jpeg?.structure_warning) {
    result.findings.push(meta.structure_warning || jpeg.structure_warning);
  }
  if (meta.trailing_bytes > 0) {
    const explanation = jpeg?.mpf_present ? "The JPEG includes an MPF index for auxiliary images." : "Some formats and camera workflows append auxiliary data.";
    const description = `${meta.trailing_bytes.toLocaleString()} bytes follow the primary image terminator${meta.trailing_payload_type ? ` (${meta.trailing_payload_type})` : ""}. ${explanation}`;
    result.findings.push(description);
    observation(result, "trailing_data", "Bytes after image terminator", description);
  } else if (meta.image_end_found === true) {
    result.findings.push("No bytes follow the primary image terminator.");
  }
  for (const marker of meta.ai_provenance || []) {
    result.findings.push(`Metadata mentions ${marker.label} in ${marker.source} (“${marker.evidence}”).`);
  }
  if (meta.ai_provenance?.length) {
    observation(result, "metadata_provenance", "Generation-related metadata", "The file contains metadata associated with a declared source or an editing workflow. Metadata can be rewritten.");
  }
  if (meta.c2pa_present) result.findings.push("C2PA manifest store found. Signature and claims are unverified.");
  if (image.inspection?.thumbnailBlob) {
    try {
      const comparison = await compareThumbnail(image, signal);
      signal.throwIfAborted();
      if (comparison.reason) {
        result.findings.push(comparison.reason);
      } else {
        result.metrics = { thumbnail: comparison.metrics };
        const { correlation } = comparison.metrics;
        result.evidence_files.push(evidence("thumbnail_vs_primary.png", comparison.blob, "Embedded thumbnail (left) and primary image (right)"));
        if (correlation === null) {
          result.findings.push("Thumbnail correlation is undefined for this low-contrast content.");
        } else {
          result.findings.push(`Thumbnail-to-primary luminance correlation: ${correlation.toFixed(3)}.`);
          if (correlation < 0.75) observation(result, "thumbnail_difference", "Low thumbnail similarity", "The embedded thumbnail and primary image differ. Cropping, camera previews and edited metadata can affect this comparison.");
        }
      }
    } catch (error) {
      signal.throwIfAborted();
      result.findings.push(`The embedded thumbnail could not be compared: ${error.message}.`);
    }
  }
  result.limitations.push("Metadata records declarations and file structure. It does not establish authenticity.");
}

function describeStatistics(result, output) {
  const m = output.metrics;
  result.findings.push(
    `Analyzed ${m.analyzed_width} × ${m.analyzed_height} pixels.`,
    `Luminance entropy: ${m.entropy_bits.luminance.toFixed(3)} bits. Mean neighbor difference: ${m.mean_neighbor_difference.toFixed(3)}.`
  );
  if (m.includes_transparent_pixels) result.findings.push("RGB statistics include the browser-decoded color values of transparent pixels.");
  if (m.fft) {
    result.findings.push(`Fourier spectrum: ${m.fft.spike_count} peaks met the heuristic threshold.`);
  }
  if (m.pca) result.findings.push(`RGB principal components explain ${m.pca.variance_pct.map((value) => value.toFixed(2) + "%").join(", ")} of color variance.`);
  for (const [label, metric] of [["JPEG block grid", m.bag], ["JPEG recompression sweep", m.ghost], ["LSB pair test", m.lsb]]) {
    if (metric?.available === false) result.findings.push(`${label}: ${metric.reason || "unavailable for this source"}`);
  }
  if (m.bag?.grid_detected) {
    if (Number.isFinite(m.bag.mismatched_blocks_pct)) {
      const description = `${m.bag.mismatched_blocks_pct.toFixed(1)}% of evaluated textured regions differ from the dominant grid phase.`;
      result.findings.push(description);
      if (m.bag.mismatched_blocks_pct > 15) observation(result, "grid_variation", "Block-grid phase variation", description);
    } else {
      result.findings.push("A dominant 8×8 phase was found, with too few measurable regions for a local phase comparison.");
    }
  } else if (m.bag?.available) {
    result.findings.push("No dominant 8×8 phase met the grid test threshold in the sampled pixels.");
  }
  if (m.ghost?.foreign_cluster_detected) {
    const description = `A ${m.ghost.largest_cluster}-block cluster minimizes at browser quality Q${m.ghost.foreign_quality}. Scene detail and codec behavior can create similar clusters.`;
    result.findings.push(description);
    observation(result, "recompression_cluster", "Recompression minimum cluster", description);
  } else if (m.ghost?.dominant_quality != null) {
    result.findings.push(`The source quantization tables estimate Q${m.ghost.dominant_quality}. No lower-quality region met the sweep threshold.`);
  }
  if (m.lsb?.available && Number.isFinite(m.lsb.chi_per_dof)) {
    result.findings.push(`LSB pairs-of-values statistic: χ²/dof ${m.lsb.chi_per_dof.toFixed(2)}.`);
  }
  for (const item of output.evidence_files || []) {
    result.evidence_files.push(evidence(item.name, item.blob, item.label, item.comparable === true, item.category));
  }
  result.limitations.push("Statistics and thresholds describe the analyzed pixels. Use individual maps and their inputs to investigate possible explanations.");
}

function describeWorkerResult(result, output) {
  const m = output.metrics || {};
  result.metrics = m;
  if (output.type === "unsupported" || m.available === false) {
    result.status = "unavailable";
    result.findings.push(...(m.findings?.length ? m.findings : [
      output.reason || m.reason || "This tool could not analyze the selected inputs.",
    ]));
    return;
  }
  if (result.key === "ela") {
    result.findings.push(
      `Browser JPEG recompression at Q${Math.round(m.jpeg_quality * 100)}. Mean RGB difference: ${m.mean_difference.toFixed(3)}. 95th percentile: ${m.p95_difference}.`,
      m.resampled ? `Recompression used a downscaled ${m.analyzed_width} × ${m.analyzed_height} px image.` : "Recompression used the decoded image dimensions."
    );
    if (output.evidence) result.evidence_files.push(evidence("jpeg_recompression_difference.png", output.evidence, "JPEG recompression difference", true));
    result.limitations.push("The browser encoder, image detail and scaling affect pixel differences. On a non-JPEG source this is a JPEG conversion preview.");
  } else if (result.key === "statistical") {
    describeStatistics(result, output);
  } else if (result.key === "keypoint") {
    const top = m.clusters?.[0];
    result.findings.push(`Evaluated ${m.candidate_blocks || 0} sampled blocks. Retained ${m.matched_pairs || 0} candidate pairs across ${m.clusters_count || 0} displacement clusters.`);
    if (top) result.findings.push(`Leading displacement: (${top.displacement_px.join(", ")}) px in the analysis image, with ${top.candidate_matches} block matches.`);
    if (m.coherent_candidate) observation(result, "repeated_regions", "Repeated-region candidate", "Blocks with similar appearance share a displacement. Genuine repeated patterns can also match.");
    if (output.evidence) result.evidence_files.push(evidence("spatial_copy_move_candidates.png", output.evidence, "Spatial copy-move candidates", true));
    result.limitations.push("Block matching tests translations. Scene repetition and downscaling affect which regions match.");
  } else if (result.key === "keypoint-pairwise") {
    result.findings.push(`Compared ${m.target_keypoints} target and ${m.reference_keypoints} reference keypoints. ORB descriptor filtering retained ${m.matched_descriptors} candidates.`);
    if (m.geometric_inliers != null) {
      result.findings.push(`${m.geometric_inliers} candidates fit a common homography in the analysis images.`);
    } else {
      result.findings.push("Too few unique candidates for a homography fit.");
    }
    if (output.evidence) result.evidence_files.push(evidence("pairwise_orb_matches.png", output.evidence, "Pairwise ORB descriptor matches"));
    result.limitations.push("A homography is a geometric model for planar correspondence. Repeated patterns and coincidental matches can fit this model.");
  } else {
    result.findings.push(...(m.findings || []));
    result.limitations.push(...(m.limitations || []));
    if (output.evidence) {
      const isResidual = result.key === "prnu";
      result.evidence_files.push(evidence(isResidual ? "reference_residual_map.png" : "shadow_candidate_map.png", output.evidence,
        isResidual ? "High-pass reference residual map" : "Shadow candidate vectors", true));
    }
  }
}

async function addRegionFeatureCheck(result, image, signal) {
  try {
    const output = await runWorker("keypoint-regions", image, [], signal);
    signal.throwIfAborted();
    const regions = output.metrics.regions;
    result.metrics.regions = regions;
    const { analyzed_width: width, analyzed_height: height } = regions;
    result.findings.push(`ORB examined ${regions.keypoints} features in a ${width} × ${height} px analysis image and retained ${regions.candidate_pairs} candidate pairs.`);
    if (!regions.coherent_candidate) {
      result.findings.push("No candidate region pair met the affine consistency and coverage thresholds.");
      return;
    }
    const description = `${regions.geometric_inliers} candidate matches fit a common affine transform within the image. Genuine repeated objects can produce this pattern.`;
    result.findings.push(description);
    observation(result, "repeated_features", "Geometrically consistent repeated features", description);
    if (output.evidence) result.evidence_files.unshift(evidence("repeated_region_feature_matches.png", output.evidence, "Geometrically consistent feature matches", true));
    result.limitations.push("The matched features indicate corresponding image locations. They do not identify which, if either, region was edited.");
  } catch (error) {
    signal.throwIfAborted();
    result.metrics.regions = { available: false, reason: error.message };
    result.findings.push(`The ORB region check could not run: ${error.message}.`);
  }
}

export async function analyzeModule(key, image, references, signal) {
  const start = performance.now();
  const result = {
    key,
    label: moduleLabels[key],
    status: "complete",
    findings: [],
    limitations: [],
    observations: [],
    evidence_files: [],
    references: references.map((reference) => ({
      id: reference.id,
      filename: reference.filename,
      sha256: reference.inspection?.metadata?.hashes?.sha256,
    })),
  };
  try {
    if (key === "metadata") {
      await inspectMetadata(result, image, signal);
    } else if (["prnu", "keypoint-pairwise"].includes(key) && !references.length) {
      result.status = "unavailable";
      result.findings.push("Select an eligible reference image to run this tool.");
    } else {
      const output = await runWorker(key, image, references, signal);
      signal.throwIfAborted();
      describeWorkerResult(result, output);
      if (key === "keypoint" && result.status === "complete" && !result.metrics.coherent_candidate) {
        await addRegionFeatureCheck(result, image, signal);
      }
    }
  } catch (error) {
    releaseEvidence(result);
    signal.throwIfAborted();
    result.status = "error";
    result.findings = [error.message || String(error)];
    result.evidence_files = [];
  }
  result.seconds = Number(((performance.now() - start) / 1000).toFixed(2));
  return result;
}

export function buildReport(image, analyses) {
  const entries = Object.values(analyses);
  const format = image.inspection?.metadata?.format;
  const hashes = image.inspection?.metadata?.hashes || {};
  const generatedAt = new Date().toISOString();
  const observations = entries.flatMap((entry) =>
    entry.status === "complete" ? entry.observations.map((item) => ({ ...item, tool: entry.label })) : []
  );
  const triage = {
    observations,
    completed: entries.filter((entry) => entry.status === "complete").length,
    unavailable: entries.filter((entry) => entry.status === "unavailable").length,
    failed: entries.filter((entry) => entry.status === "error").length,
  };
  const report = {
    image_name: image.filename,
    format,
    generated_at: generatedAt,
    hashes,
    triage,
    analyses: Object.fromEntries(entries.map((entry) => [entry.key, {
      ...entry,
      evidence_files: entry.evidence_files.map(({ name, label }) => ({ name, label })),
    }])),
  };
  const markdown = (value) => String(value).replace(/[\r\n]+/g, " ").replace(/[\\`*_{}[\]<>()#!|]/g, "\\$&");
  const summary = [
    `# Image inspection report: ${markdown(image.filename)}`, "",
    `Generated: ${generatedAt}`,
    `Original SHA-256: ${markdown(hashes.sha256 || "unavailable")}`, "",
    "## Review observations", "",
    `${triage.completed} completed, ${triage.unavailable} unavailable, ${triage.failed} failed.`,
    "These measurements support manual review. They do not provide an authenticity verdict.", "",
    ...(observations.length ? observations.map(({ label, description }) => `- **${markdown(label)}**: ${markdown(description)}`) : ["- Completed tools reported no review flags."]), "",
    ...entries.flatMap((entry) => [
      `## ${entry.label} — ${statusLabels[entry.status]}`,
      ...entry.references.map(({ filename, sha256 }) => `- Reference: ${markdown(filename)} (${markdown(sha256 || "SHA-256 unavailable")})`),
      ...entry.findings.map((finding) => `- ${markdown(finding)}`),
      ...entry.limitations.map((limitation) => `- Limit: ${markdown(limitation)}`),
      ...entry.evidence_files.map(({ name }) => `- Downloadable in the workspace: ${markdown(name)}`), "",
    ]),
  ].join("\n");
  return { analyses, image_name: image.filename, report, summary_md: summary, triage };
}
