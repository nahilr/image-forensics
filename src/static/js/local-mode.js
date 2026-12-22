import { alignThumbnailProof } from "./forensic_canvas.js";
import { displayImageBytes } from "./local-inspector.js";
import { isDirectPairwiseMode } from "./pairwise.js";

export const automaticKeys = ["metadata", "ela", "statistical", "jpeg-compression", "keypoint", "shadow"];
export const suiteKeys = ["metadata", "ela", "statistical", "jpeg-compression", "keypoint", "shadow"];

export const moduleLabels = {
  metadata: "Metadata",
  ela: "Error level analysis",
  statistical: "Frequency analysis",
  "jpeg-compression": "JPEG compression analysis",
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

// Canonical display order for grouped evidence. Tools that emit several maps
// read top-to-bottom in the order their checks were run.
export const evidenceCategoryOrder = [
  "Frequency Analysis",
  "Color Decomposition",
  "Compression Grid",
  "Recompression Analysis",
  "Bit-Plane Analysis",
  "Metadata comparison",
  "Recompression",
  "Copy-move",
  "Feature matching",
  "Reference residuals",
  "Shadow geometry",
  "Evidence",
];

const evidenceCategoryRank = new Map(evidenceCategoryOrder.map((name, index) => [name, index]));

// Group evidence by category for the gallery, sidebar and report. Available
// outputs come before unavailable ones inside a group, and groups follow the
// canonical order above.
export function groupEvidenceFiles(files = [], isUnavailable = (file) => Boolean(file.unavailableReason)) {
  const groups = new Map();
  for (const file of files) {
    const category = file.category || "Evidence";
    if (!groups.has(category)) groups.set(category, []);
    groups.get(category).push(file);
  }
  return [...groups.entries()]
    .map(([category, items]) => ({
      category,
      files: items.slice().sort((a, b) =>
        Number(isUnavailable(a)) - Number(isUnavailable(b)) ||
        String(a.label || a.name || "").localeCompare(String(b.label || b.name || ""))
      ),
    }))
    .sort((a, b) =>
      (evidenceCategoryRank.get(a.category) ?? evidenceCategoryOrder.length) -
      (evidenceCategoryRank.get(b.category) ?? evidenceCategoryOrder.length) ||
      a.category.localeCompare(b.category)
    );
}

export function targetReferences(target, images) {
  if (!target?.id) return [];
  return images.filter(item => item.role !== "suspect" && item.targetId === target.id);
}

export function residualReferencePlan(target, images) {
  const dims = target?.inspection?.metadata?.dimensions;
  const targetHash = target?.inspection?.metadata?.hashes?.sha256;
  const seen = new Set();
  let index = 0;
  return targetReferences(target, images).filter(item => item.role === "prnu").map(item => {
    const meta = item.inspection?.metadata;
    const hash = meta?.hashes?.sha256;
    if (!dims) return { item, reason: "Choose a target" };
    if (hash && hash === targetHash) return { item, reason: "Identical to target" };
    if (meta?.dimensions?.width !== dims.width || meta.dimensions.height !== dims.height)
      return { item, reason: `Requires ${dims.width} × ${dims.height}` };
    if (hash && seen.has(hash)) return { item, reason: "Duplicate reference" };
    if (index >= 6) return { item, reason: "Six-reference limit" };
    if (hash) seen.add(hash);
    return { item, index: index++ };
  });
}

export function matchingResidualReferences(target, images) {
  return residualReferencePlan(target, images).filter(entry => !entry.reason).map(entry => entry.item);
}

function runWorker(key, image, references, signal, options, extra = {}, onProgress) {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const id = crypto.randomUUID();
    const pairwise = key === "keypoint-pairwise";
    const directPairwise = pairwise && isDirectPairwiseMode(options?.mode);
    const worker = pairwise && (options?.matrix || directPairwise)
      ? new Worker(new URL("./pairwise.worker.js", import.meta.url), { type: "module" })
      : pairwise || key === "keypoint-regions"
      ? new Worker(new URL("./local-keypoint.worker.js", import.meta.url), { type: "module" })
      : new Worker(new URL("./local-analysis.worker.js", import.meta.url), { type: "module" });
    const finish = (callback, value) => {
      clearTimeout(timeout);
      signal.removeEventListener("abort", abort);
      worker.terminate();
      callback(value);
    };
    const abort = () => finish(reject, signal.reason);
    const startTimeout = () => setTimeout(() => finish(reject, new Error("The analysis timed out. Try running this tool again.")), 300_000);
    let timeout = startTimeout();
    signal.addEventListener("abort", abort, { once: true });
    worker.onmessage = ({ data }) => {
      if (data.id !== id) return;
      if (data.type === "progress") {
        if (data.output || data.file || data.sweep) onProgress?.(data);
        clearTimeout(timeout);
        timeout = startTimeout();
      }
      if (data.type === "result" || data.type === "unsupported") finish(resolve, data);
      if (data.type === "error") finish(reject, new Error(data.message));
    };
    worker.onerror = (event) => finish(reject, new Error(event.message || "The analysis worker could not run."));
    worker.onmessageerror = () => finish(reject, new Error("The analysis worker returned unreadable data."));
    try {
      // Avoid cloning full EXIF, XMP, ICC and container records per worker.
      const { format, dimensions, orientation, jpeg_structure, gps, capture_time_utc } = image.inspection?.metadata || {};
      worker.postMessage({
        id,
        key: pairwise ? "keypoint" : key,
        file: displayImageBytes(image),
        metadata: {
          format, dimensions, orientation, gps, capture_time_utc,
          jpeg_structure: { estimated_quality: jpeg_structure?.estimated_quality },
        },
        options,
        references: pairwise ? [] : references.map(displayImageBytes),
        referenceFile: pairwise ? displayImageBytes(references[0]) : null,
        ...(pairwise ? { targetName: image.filename, referenceName: references[0].filename } : {}),
        ...extra,
      });
    } catch (error) {
      finish(reject, error);
    }
  });
}

export async function renderPortablePreviews(image, analyses, signal) {
  const proof = analyses?.metadata?.evidence_files?.find(file => file.name === "thumbnail_vs_primary.png");
  const pca = Boolean(analyses?.statistical?.metrics?.pca);
  const lsb = Boolean(analyses?.statistical?.metrics?.lsb?.available);
  const ela = Boolean(analyses?.ela?.metrics?.available);
  if (!proof?.url && !pca && !lsb && !ela) return [];
  const unavailablePreviews = [];
  let thumbnailProof;
  if (proof?.url) {
    try {
      const response = await fetch(proof.url, { signal });
      if (!response.ok) throw new Error("Thumbnail proof is unavailable.");
      thumbnailProof = await response.blob();
    } catch (error) {
      signal.throwIfAborted();
      unavailablePreviews.push({
        label: "Thumbnail RGB difference",
        name: "thumbnail_rgb_difference.png",
        tool: "Metadata",
        category: "Metadata comparison",
        kind: "difference",
        unavailableReason: error.message,
      });
    }
  }
  if (!thumbnailProof && !pca && !lsb && !ela) return unavailablePreviews;
  const result = await runWorker("portable-previews", image, [], signal, { thumbnailProof, pca, lsb, ela });
  return [...unavailablePreviews, ...result.previews];
}

function evidence(name, blob, label, comparable = false, category = "Evidence", details = {}) {
  const file = {
    id: details.id || name,
    name,
    url: blob ? URL.createObjectURL(blob) : null,
    label,
    comparable,
    category,
    kind: details.kind || "map",
    description: details.description || "",
  };
  if (!blob) file.unavailableReason = details.unavailableReason || "No output was produced for this source.";
  return file;
}

export function releaseEvidence(result) {
  for (const { url } of result?.evidence_files || []) {
    if (url) URL.revokeObjectURL(url);
  }
}

function observation(result, id, label, description) {
  result.observations.push({ id, label, description });
}

async function compareThumbnail(image, signal) {
  if (typeof Worker !== "undefined") {
    const output = await runWorker("compare-thumbnail", image, [], signal, undefined, {
      thumbnailBlob: image.inspection.thumbnailBlob,
    });
    return output.comparison;
  }
  const [thumbnail, primary] = await Promise.all([
    createImageBitmap(image.inspection.thumbnailBlob),
    createImageBitmap(displayImageBytes(image)),
  ]);
  try {
    return await alignThumbnailProof(thumbnail, primary, () => signal.throwIfAborted());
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
  if (jpeg?.coding_mode || jpeg?.subsampling) {
    result.findings.push(`JPEG stream: ${[jpeg.coding_mode, jpeg.subsampling ? `subsampling ${jpeg.subsampling}` : null, jpeg.scan_count ? `${jpeg.scan_count} scan${jpeg.scan_count === 1 ? "" : "s"}` : null].filter(Boolean).join(", ")}.`);
  }
  if (jpeg?.estimated_quality != null) {
    result.findings.push(`JPEG quantization tables match IJG quality ~${jpeg.estimated_quality}${jpeg.estimated_quality_chroma != null ? ` (chroma ~${jpeg.estimated_quality_chroma})` : ""}.`);
  }
  if (meta.service_info?.candidates?.length) {
    result.findings.push(`Service / encoder compatibility heuristics: ${meta.service_info.candidates.join("; ")}. (Heuristics are not attribution.)`);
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
        result.evidence_files.push(evidence(
          "thumbnail_vs_primary.png", comparison.blob,
          "Embedded thumbnail (left) and primary image (right)",
          false, "Metadata comparison",
          {
            kind: "comparison",
            description: "Luminance correlation between the embedded preview and the decoded image, center-cropped to the preview’s aspect ratio. Cropping, camera previews and editing can all affect it.",
          },
        ));
        if (correlation === null) {
          result.findings.push("Thumbnail correlation is undefined when either image has constant luminance.");
        } else {
          result.findings.push(`Thumbnail-to-primary luminance correlation: ${correlation.toFixed(3)}.`);
          if (correlation < 0.75) observation(result, "thumbnail_difference", "Low thumbnail similarity", "The aligned preview and primary image have low luminance correlation. Cropping and camera previews can affect this measurement.");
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
  if (m.entropy_bits) result.findings.push(
    `Analyzed ${m.analyzed_width} × ${m.analyzed_height} pixels.`,
    `Luminance entropy: ${m.entropy_bits.luminance.toFixed(3)} bits. Mean neighbor difference: ${m.mean_neighbor_difference.toFixed(3)}.`
  );
  if (m.includes_transparent_pixels) result.findings.push("RGB statistics include the browser-decoded color values of transparent pixels.");
  if (m.fft?.available === false) {
    result.findings.push(`Fourier spectrum: ${m.fft.reason || "unavailable for this source"}`);
  } else if (m.fft) {
    result.findings.push(`Fourier spectrum: ${m.fft.peak_count ?? m.fft.spike_count} local peaks.`);
    if (Number.isFinite(m.fft.jpeg_grid_strength_horizontal) || Number.isFinite(m.fft.jpeg_grid_strength_vertical)) {
      const format = value => Number.isFinite(value) ? `${value.toPrecision(3)}×` : "unavailable";
      result.findings.push(`Fourier spectrum: JPEG-grid harmonic power relative to nearby frequencies is ${format(m.fft.jpeg_grid_strength_horizontal)} horizontally and ${format(m.fft.jpeg_grid_strength_vertical)} vertically. Repeated scene patterns can also raise these ratios.`);
    }
  }
  if (m.pca) result.findings.push(`RGB principal components explain ${m.pca.variance_pct.map((value) => value.toFixed(2) + "%").join(", ")} of color variance.`);
  for (const [label, metric] of [["JPEG block grid", m.bag], ["8×8 DCT periodicity", m.dct], ["JPEG recompression sweep", m.ghost], ["LSB pair test", m.lsb]]) {
    if (metric?.available === false) result.findings.push(`${label}: ${metric.reason || "unavailable for this source"}`);
  }
  if (m.dct?.available) {
    const period = m.dct.leading_period ?? m.dct.detected_period;
    result.findings.push(period == null
      ? "No populated AC coefficient bands were available to compare for periodicity."
      : `Stored JPEG AC coefficients show their highest periodicity score at period ${period} (${m.dct.periodicity_ratio}× across ${m.dct.periodicity_bands_eligible} populated bands).`);
  }
  const periodicCandidate = m.dct?.periodicity_scores?.find(score => score.supporting_bands >= 3);
  if (periodicCandidate) {
    observation(result, "double_jpeg_periodicity", "DCT quantization periodicity", `Stored coefficients show periodic spacing at period ${periodicCandidate.period} across ${periodicCandidate.supporting_bands} bands. Scene tones and recompression can both contribute.`);
  }
  if (m.bag?.available) {
    result.findings.push(Number.isFinite(m.bag.mismatched_blocks_pct)
      ? `${m.bag.mismatched_blocks_pct.toFixed(1)}% of measured regions differ from the strongest overall ${m.bag.grid_spacing ?? 8} px grid phase.`
      : "The block grid map has no measurable local phase comparison.");
    if (m.bag.strength >= 1.25 && m.bag.mismatched_blocks_pct > 15) {
      observation(result, "grid_variation", "Block-grid phase variation", `${m.bag.mismatched_blocks_pct.toFixed(1)}% of measured regions differ from the strongest overall grid phase.`);
    }
  }
  if (m.ghost?.status === "not_run") result.findings.push(`JPEG ghost sweep: Not run. ${m.ghost.reason}`);
  if (m.ghost?.tested_grid_offsets) {
    result.findings.push(`JPEG ghost sweep tested ${m.ghost.tested_grid_offsets.length} grid offsets and measured ${m.ghost.measured_blocks} complete blocks across those offsets.`);
    result.findings.push(m.ghost.dominant_quality == null
      ? "The JPEG recompression sweep used all planned qualities because the source save quality could not be estimated."
      : `The source quantization tables estimate Q${m.ghost.dominant_quality}.`);
    if (m.ghost.largest_cluster) {
      const depth = Number.isFinite(m.ghost.mean_dip_depth) ? ` Mean dip depth: ${(100 * m.ghost.mean_dip_depth).toFixed(1)}%.` : "";
      result.findings.push(`The largest recompression minimum covers ${m.ghost.largest_cluster} block(s) at browser Q${m.ghost.foreign_quality}, starting from grid offset (${m.ghost.candidate_grid_offset.join(", ")}).${depth}`);
      if (m.ghost.dominant_quality != null && m.ghost.foreign_quality < m.ghost.dominant_quality &&
          m.ghost.largest_cluster >= 8 && m.ghost.mean_dip_depth >= 0.18) {
        observation(result, "recompression_cluster", "Recompression minimum cluster", `A ${m.ghost.largest_cluster}-block region shows a lower-quality recompression minimum.${depth}`);
      }
    } else {
      result.findings.push("The JPEG recompression sweep measured no local minimum in the inspected quality range.");
    }
  }
  if (m.ghostQuality?.available) {
    const { blocks_with_minima: minima, measured_blocks: blocks } = m.ghostQuality;
    result.findings.push(`JPEG Ghost quality map shows ${minima} of ${blocks} blocks with a local minimum. Dimmed blocks have no measured minimum.`);
  } else if (m.ghostQuality?.available === false) {
    result.findings.push(`JPEG Ghost quality map: ${m.ghostQuality.reason}`);
  }
  if (m.lsb?.available && Number.isFinite(m.lsb.chi_per_dof)) {
    result.findings.push(`LSB pairs-of-values statistic: χ²/dof ${m.lsb.chi_per_dof.toFixed(2)}.`);
  }
  for (const item of output.evidence_files || []) {
    // Keep streamed object URLs alive for open viewers when the final report arrives.
    if (result.evidence_files.some(file => file.name === item.name)) continue;
    result.evidence_files.push(evidence(item.name, item.blob, item.label, item.comparable === true, item.category, {
      kind: item.kind,
      description: item.description,
      unavailableReason: item.unavailableReason,
    }));
  }
  result.limitations.push("Displayed statistics describe the analyzed pixels. Scene structure and the codec can create similar measurements.");
}

function describeWorkerResult(result, output) {
  const m = output.metrics || {};
  result.metrics = m;
  if (output.type === "unsupported" || m.available === false) {
    result.status = "unavailable";
    const reason = output.reason || m.reason || "This tool could not analyze the selected inputs.";
    result.findings.push(...(m.findings?.length ? m.findings : [reason]));
    return;
  }
  if (result.key === "ela") {
    result.findings.push(
      `Browser JPEG recompression at Q${Math.round(m.jpeg_quality * 100)}. Mean RGB difference: ${m.mean_difference.toFixed(3)}. 95th percentile: ${m.p95_difference.toFixed(3)}.`,
      ...(m.max_difference == null ? [] : [
        `Maximum RGB difference: ${m.max_difference.toFixed(3)}. Standard deviation: ${m.stddev_difference.toFixed(3)}.`,
      ]),
      m.resampled ? `Recompression used a downscaled ${m.analyzed_width} × ${m.analyzed_height} px image.` : "Recompression used the decoded image dimensions."
    );
    result.limitations.push("The browser encoder and image detail affect pixel differences. A non-JPEG source is measured after conversion to JPEG.");
  } else if (["statistical", "jpeg-compression"].includes(result.key)) {
    describeStatistics(result, output);
  } else if (result.key === "keypoint") {
    if (m.quantized_preview) {
      result.findings.push(`Displayed ${m.candidate_blocks} quantized luminance blocks.`);
      result.evidence_files.push(evidence(
        "spatial_copy_move_candidates.png", output.evidence, "Quantized copy-move blocks", false, "Copy-move",
        { kind: "map", description: "Quantized luminance cells used to inspect spatial block descriptors." },
      ));
      return;
    }
    const top = m.clusters?.[0];
    if (m.repeated_region_signal ?? m.clusters?.some(cluster => cluster.match_type === "exact" && cluster.candidate_matches >= 8 ||
        cluster.match_type === "approximate" && cluster.candidate_matches >= 30 && cluster.mean_luma_difference <= 3)) {
      observation(result, "repeated_regions", "Repeated-region candidate", "Separated regions share similar blocks at a consistent displacement. Genuine repetition can also produce matches.");
    }
    if (m.clone_settings) {
      const size = 2 ** (m.clone_settings.blockExponent ?? 4);
      result.findings.push(`Compared ${size} × ${size} px blocks.`);
    }
    result.findings.push(`Evaluated ${m.candidate_blocks || 0} exact search blocks and ${m.approximate_blocks || 0} approximate search blocks. Displayed ${m.clusters_count || 0} of ${m.candidate_clusters ?? m.clusters_count ?? 0} ranked displacement groups.`);
    if (m.display_truncated) {
      result.findings.push(`The display shows ${m.matched_pairs} match pairs after applying its display limits.`);
    }
    if (m.overlapping_clusters) result.findings.push("Gray areas show overlapping blocks with local repetition.");
    if (top) result.findings.push(`Leading displacement: (${top.displacement_px.join(", ")}) px in the analysis image, with ${top.candidate_matches} ${top.match_type || "candidate"} block matches.`);
    result.evidence_files.push(evidence(
      "spatial_copy_move_candidates.png", output.evidence, "Spatial copy-move candidates",
      Boolean(output.evidence), "Copy-move",
      {
        kind: "overlay",
        description: "Colored areas show separated regions with matching blocks. Gray areas show local repetition in overlapping blocks. Repeated scene patterns can also match.",
        unavailableReason: "No matching blocks were found in the analysis image.",
      },
    ));
    result.limitations.push("Block matching tests translations. Scene repetition and the selected block size affect which regions match.");
  } else if (result.key === "keypoint-pairwise") {
    result.findings.push(`Compared ${m.target_keypoints} target and ${m.reference_keypoints} reference keypoints. ORB nearest-neighbor matching returned ${m.matched_descriptors} candidates.`);
    const fitted = m.geometry_status === "fitted" || m.geometry_status === "supported";
    if (fitted) {
      const targetPercent = (100 * m.target_inlier_bbox_fraction).toFixed(1);
      const referencePercent = (100 * m.reference_inlier_bbox_fraction).toFixed(1);
      result.findings.push(
        `${m.geometric_inliers} candidates fit a common homography in the analysis images.`,
        `The inlier bounding rectangles cover ${targetPercent}% of the target and ${referencePercent}% of the reference. These rectangles measure the spread of the matches.`,
      );
    } else if (m.geometry_status === "insufficient_candidates") {
      result.findings.push("Too few unique candidates for a homography fit.");
    } else {
      result.findings.push("No homography could be fitted to the candidate correspondences.");
    }
    if (output.evidence) {
      result.evidence_files.push(evidence(
        "pairwise_orb_matches.png", output.evidence,
        fitted ? "Pairwise ORB homography inliers and descriptor candidates" : "Pairwise ORB descriptor candidates",
        false, "Feature matching",
        {
          kind: "overlay",
          description: `Showing ${m.overlay_drawn_matches} of ${m.matched_descriptors} descriptor candidates. Amber lines indicate homography inliers.`,
        },
      ));
    }
    result.limitations.push("A homography is a geometric model for planar correspondence. Repeated patterns and coincidental matches can fit this model.");
  } else {
    result.findings.push(...(m.findings || []));
    result.limitations.push(...(m.limitations || []));
    if (output.evidence) {
      const isResidual = result.key === "prnu";
      result.evidence_files.push(evidence(
        isResidual ? "reference_residual_map.png" : "shadow_candidate_map.png", output.evidence,
        isResidual ? "High-pass reference residual map" : "Shadow candidate vectors",
        true, isResidual ? "Reference residuals" : "Shadow geometry",
        {
          kind: "overlay",
          description: isResidual
            ? "Per-tile correlation against the reference residual pattern. Orange is negative, blue is positive; references must already be aligned."
            : "Heuristic shadow-vector candidates drawn in the image frame. They cannot be compared with world-space solar azimuth without camera pose.",
        },
      ));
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
    const scope = regions.affine_fit_scope?.toLowerCase();
    result.findings.push(regions.geometric_inliers
      ? `${regions.geometric_inliers} candidate matches fit the leading affine transform${scope ? ` between ${scope}` : ""}.`
      : "No affine transform could be fitted to the candidate correspondences.");
    if (scope === "separate neighborhoods" && regions.geometric_inliers >= 26 &&
        regions.geometric_inlier_ratio >= 0.6 && regions.footprint_ratio >= 0.03) {
      observation(result, "repeated_features", "Geometrically consistent repeated features", `${regions.geometric_inliers} feature matches between separate neighborhoods fit a common affine transform.`);
    }
    if (output.evidence) {
      result.evidence_files.push(evidence(
        "repeated_region_feature_matches.png", output.evidence, "ORB regional feature matches",
        true, "Feature matching",
        {
          kind: "overlay",
          description: `Showing ${regions.overlay_drawn_matches ?? 0} of ${regions.candidate_pairs} descriptor candidates. Amber lines indicate affine inliers.`,
        },
      ));
    }
    result.limitations.push(regionFeatureLimitation);
  } catch (error) {
    signal.throwIfAborted();
    result.metrics.regions = { available: false, reason: error.message };
    result.findings.push(`The ORB region check could not run: ${error.message}.`);
  }
}

export async function runAdvancedAnalysis(image, signal, options) {
  const output = await runWorker("advanced-analysis", image, [], signal, options);
  return output.result;
}

const regionFeatureLimitation = "The matched features indicate corresponding image locations. They do not identify which, if either, region was edited.";

export function isRegionFeatureFinding(text) {
  return /ORB examined|affine transform|ORB region check/i.test(text);
}

export function mergeAnalysisOutput(previous, result, outputName) {
  if (!previous || previous.status === "error") return result;
  const evidenceFiles = previous.evidence_files.filter(file => file.name !== outputName);
  const evidence_files = [...evidenceFiles, ...result.evidence_files];
  const metrics = { ...previous.metrics, ...result.metrics };
  if (result.key === "keypoint-pairwise") {
    for (const file of result.evidence_files) file.seconds = result.seconds;
    return { ...previous, metrics, evidence_files };
  }
  if (result.key !== "keypoint") {
    const combined = { ...result, metrics, evidence_files, findings: [], limitations: [], observations: [] };
    describeStatistics(combined, { metrics });
    return combined;
  }
  const regions = outputName === "repeated_region_feature_matches.png";
  if (!regions && previous.metrics?.regions) metrics.regions = previous.metrics.regions;
  const observationId = regions ? "repeated_features" : "repeated_regions";
  return {
    ...result, metrics, evidence_files,
    findings: [
      ...previous.findings.filter(text => isRegionFeatureFinding(text) !== regions),
      ...result.findings,
    ],
    observations: [...previous.observations.filter(item => item.id !== observationId), ...result.observations],
    limitations: [...new Set([
      ...previous.limitations.filter(text => (text === regionFeatureLimitation) !== regions),
      ...result.limitations,
    ])],
  };
}

export async function analyzeModule(key, image, references, signal, options, onOutput, onSweep) {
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
    } else if (key === "keypoint" && options?.outputName === "repeated_region_feature_matches.png") {
      result.metrics = {};
      await addRegionFeatureCheck(result, image, signal);
    } else {
      if (key === "keypoint") onOutput?.("spatial_copy_move_candidates.png");
      const output = await runWorker(key, image, references, signal, options, {}, (progress) => {
        if (progress.sweep) return onSweep?.(progress.sweep);
        if (!onOutput) return;
        if (progress.output) return onOutput(progress.output);
        if (options?.outputName) return;
        const partial = { ...result, metrics: progress.metrics, findings: [], limitations: [], observations: [] };
        describeStatistics(partial, { metrics: progress.metrics, evidence_files: [progress.file] });
        onOutput(null, partial);
      });
      signal.throwIfAborted();
      const directPairwise = isDirectPairwiseMode(options?.mode);
      if (key === "keypoint-pairwise" && (options?.matrix || directPairwise)) {
        const diff = options.view === "difference";
        const { method: resolvedMethod, ...comparisonMetrics } = output.metrics;
        const thresholdNote = options.threshold ? ` (> ${options.threshold})` : "";
        const vizLabels = {
          rgb: `Absolute RGB difference · ${options.gain ?? 4}×${thresholdNote}`,
          heatmap: `Difference heat map · ${options.gain ?? 4}×${thresholdNote}`,
          mask: `Changed-pixel mask${thresholdNote}`,
          signed: `Signed luminance difference · ${options.gain ?? 4}×${thresholdNote}`,
        };
        const method = resolvedMethod || options.method;
        const swapNote = output.metrics.swapped ? " · A/B swapped" : "";
        const label = diff
          ? `${vizLabels[options.visualization] ?? vizLabels.rgb}${swapNote}`
          : `Reference in target coordinates${swapNote}`;
        result.metrics = { comparison: { registration: method, ...comparisonMetrics } };
        result.evidence_files.push(evidence(options.outputName, output.evidence,
          label,
          true, diff ? "Difference" : "Registration", {
            kind: diff ? "difference" : "comparison",
            description: `${method}${swapNote}. ${diff
              ? `Error metrics (MAE, RMSE, PSNR) use unscaled 0–255 values${options.threshold ? `; ignore threshold ${options.threshold} applies to the preview and changed-pixel count` : ""}.`
              : "Use Compare to slide between images or Overlay to blend them."} Transparent pixels are excluded.`,
          }));
      } else describeWorkerResult(result, output);
      if (key === "keypoint" && result.status === "complete" && !result.metrics?.quantized_preview && !options?.outputName) {
        onOutput?.("repeated_region_feature_matches.png", result);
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
  // Worker completion order must not change the ordering of findings or exports.
  const order = Object.keys(moduleLabels);
  const entries = Object.values(analyses).sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key));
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
    ...(image.stego ? {steganography:structuredClone(image.stego)} : {}),
    hashes,
    triage,
    analyses: Object.fromEntries(entries.map((entry) => [entry.key, {
      ...entry,
      evidence_files: groupEvidenceFiles(entry.evidence_files)
        .flatMap(({ files }) => files)
        .map(({ name, label, category, kind, description, unavailableReason }) => ({
          name,
          label,
          ...(category ? { category } : {}),
          ...(kind ? { kind } : {}),
          ...(description ? { description } : {}),
          ...(unavailableReason ? { unavailableReason } : {}),
        })),
    }])),
  };
  const markdown = (value) => String(value).replace(/[\r\n]+/g, " ").replace(/[\\`*_{}[\]<>()#!|]/g, "\\$&");
  const evidenceSection = (entry) => {
    const groups = groupEvidenceFiles(entry.evidence_files);
    if (!groups.length) return [];
    return [
      "#### Outputs",
      ...groups.flatMap(({ category, files }) => [
        `- ${markdown(category)}:`,
        ...files.map(({ name, label, description, unavailableReason }) => unavailableReason
          ? `  - ${markdown(label)} (${markdown(name)}) — unavailable: ${markdown(unavailableReason)}`
          : `  - ${markdown(label)} (${markdown(name)})${description ? `: ${markdown(description)}` : ""}`),
      ]),
    ];
  };
  const summary = [
    `# Image inspection report: ${markdown(image.filename)}`, "",
    `Generated: ${generatedAt}`,
    `Original SHA-256: ${markdown(hashes.sha256 || "unavailable")}`, "",
    "## Review observations", "",
    `${triage.completed} completed, ${triage.unavailable} unavailable, ${triage.failed} failed.`,
    "These measurements support manual review. They do not provide an authenticity verdict.", "",
    ...(observations.length ? observations.map(({ label, description }) => `- **${markdown(label)}**: ${markdown(description)}`) : ["- Completed tools reported no review flags. Edits can leave no signal these checks detect."]), "",
    ...(image.stego ? [
      "## Steganography inspection", "",
      "Signature matches and statistical indicators are inconclusive. Latest successful extraction per method is listed.",
      "Container trailing bytes: " + (image.stego.structure.trailing ?? "unknown"),
      ...image.stego.structure.warnings.map(value => "- " + markdown(value)),
      ...image.stego.stats.map(([key,value]) => "- " + markdown(key) + ": " + markdown(value)),
      ...Object.values(image.stego.extractions).map(record => {
        const settings = record.settings;
        const method = record.action === "range" ? "Original range at offset " + record.offset
          : record.action === "plane" ? settings.channels + " bit " + settings.bit + ", " + settings.order +
            " traversal, " + settings.packing + " first, " + record.discardedBits + " final bits omitted"
          : "Steghide, " + record.encryption + (record.compressed ? ", compressed" : ", uncompressed") +
            (record.checksumVerified ? ", CRC verified" : ", no checksum supplied");
        return "- " + markdown(method) + " — " + record.size + " bytes, SHA-256 " + markdown(record.sha256);
      }), "",
    ] : []),
    ...entries.flatMap((entry) => [
      `## ${entry.label} — ${statusLabels[entry.status]}`,
      ...entry.references.map(({ filename, sha256 }) => `- Reference: ${markdown(filename)} (${markdown(sha256 || "SHA-256 unavailable")})`),
      ...entry.findings.map((finding) => `- ${markdown(finding)}`),
      ...entry.limitations.map((limitation) => `- Limit: ${markdown(limitation)}`),
      ...evidenceSection(entry), "",
    ]),
  ].join("\n");
  const summaryText = [
    `Image inspection report — ${image.filename}`,
    `Generated: ${generatedAt}`,
    `Original SHA-256: ${hashes.sha256 || "unavailable"}`, "",
    `${triage.completed} completed, ${triage.unavailable} unavailable, ${triage.failed} failed.`,
    "These measurements support manual review. They do not provide an authenticity verdict.",
    ...observations.map(({ label, description }) => `${label}: ${description}`), "",
    ...entries.flatMap(entry => [
      `${entry.label} — ${statusLabels[entry.status]}`,
      ...entry.findings,
      ...entry.limitations.map(limitation => `Limit: ${limitation}`), "",
    ]),
  ].join("\n");
  return { analyses, image_name: image.filename, report, summary_md: summary, summary_txt: summaryText, triage };
}
