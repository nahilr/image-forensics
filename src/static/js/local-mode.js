function runWorkerModule(key, file, references = [], metadata = {}, referenceFile = null) {
  return new Promise((resolve, reject) => {
    const worker = key === "keypoint"
      ? new Worker(new URL("./local-keypoint.worker.js", import.meta.url), { type: "module" })
      : new Worker(new URL("./local-analysis.worker.js", import.meta.url), { type: "module" });
    const id = crypto.randomUUID();
    const finish = () => worker.terminate();
    worker.addEventListener("message", (event) => {
      if (event.data.id !== id) return;
      if (["result", "unsupported"].includes(event.data.type)) { finish(); resolve(event.data); }
      if (event.data.type === "error") { finish(); reject(new Error(event.data.message)); }
    });
    worker.addEventListener("error", (event) => { finish(); reject(new Error(event.message || "Analysis worker failed.")); }, { once: true });
    worker.postMessage({ id, key, file, references, metadata, referenceFile });
  });
}

async function analyzeModule(key, image) {
  const startedAt = performance.now();
  const meta = image.inspection?.metadata || {};
  const result = {
    key,
    label: ({ metadata: "Metadata Analysis", ela: "Error Level Analysis", statistical: "Statistical Analysis", keypoint: "Keypoint Matching", prnu: "Experimental Reference Residuals", shadow: "Shadow & Solar" })[key] || key,
    verdict: "INCONCLUSIVE",
    confidence: "low",
    findings: [],
    limitations: [],
    evidence_files: [],
    seconds: 0,
    is_positive: false,
    status: "descriptive",
  };

  if (key === "metadata") {
    const tags = Object.keys(meta.raw_tags || {});
    result.findings = [
      `SHA-256 of original bytes: ${meta.hashes?.sha256 || "unavailable"}`,
      `Parsed ${tags.length} metadata fields.`,
      meta.camera ? `Camera tag: ${meta.camera}` : "No camera make/model is recorded in the parsed metadata.",
      meta.software ? `Software tag: ${meta.software}` : "No software tag is recorded in the parsed metadata.",
    ];
    result.limitations = ["Metadata can be edited or removed; its presence or absence does not establish authenticity."];
  } else if (["ela", "statistical", "keypoint", "prnu", "shadow"].includes(key)) {
    const references = key === "prnu"
      ? (window.state?.sessionImages || []).filter((item) => item.role === "prnu").map((item) => item.file)
      : [];
    const keypointMode = document.getElementById("keypoint-mode")?.value || "copy-move";
    const keypointReference = key === "keypoint" && keypointMode === "pairwise"
      ? (window.state?.sessionImages || []).find((item) => item.id === window.state?.keypointReferenceId && item.role === "compare")
      : null;
    if (key === "keypoint" && keypointMode === "pairwise" && !keypointReference) {
      result.status = "needs_input";
      result.findings = ["Add a comparison image in this panel to run pairwise matching."];
      result.limitations = ["Pairwise mode is optional; switch to within-image copy-move search if you do not have a second image."];
      result.seconds = Math.max(0.01, (performance.now() - startedAt) / 1000).toFixed(2);
      return result;
    }
    const output = await runWorkerModule(key, image.file, references, meta, keypointReference?.file || null);
    if (output.type === "result") {
      result.metrics = output.metrics;
      if (key === "ela") {
        const url = URL.createObjectURL(output.evidence);
        result.evidence_files.push({ name: "browser_ela_preview.png", url, local: true });
        result.findings = [
          `Generated an exploratory JPEG recompression difference preview at quality ${output.metrics.jpeg_quality}.`,
          `Mean RGB difference: ${output.metrics.mean_difference.toFixed(3)}; 95th percentile: ${output.metrics.p95_difference}.`,
        ];
        result.limitations = ["Browser canvas JPEG encoding differs across browsers; this preview is not calibrated and does not issue a tampering verdict."];
      } else if (key === "statistical") {
        result.findings = [
          `Analyzed ${output.metrics.analyzed_width} × ${output.metrics.analyzed_height} pixels (${output.metrics.analyzed_pixels.toLocaleString()} samples).`,
          `Luminance entropy: ${output.metrics.entropy_bits.luminance.toFixed(3)} bits; mean neighbor difference: ${output.metrics.mean_neighbor_difference.toFixed(3)}.`,
          "Channel distributions and correlations are included in the JSON report.",
        ];
        result.limitations = ["These descriptive statistics overlap between authentic and edited images and are not a detector by themselves."];
      } else if (key === "keypoint") {
        if (output.evidence) result.evidence_files.push({ name: output.metrics.mode === "pairwise" ? "browser_pairwise_matches.png" : "browser_keypoint_matches.png", url: URL.createObjectURL(output.evidence), local: true });
        if (output.metrics.mode === "pairwise") {
          result.label = "Pairwise ORB Image Matching";
          result.findings = [
            `Compared ${output.metrics.target_keypoints} target and ${output.metrics.reference_keypoints} reference keypoints.`,
            `ORB descriptor filtering retained ${output.metrics.matched_descriptors} candidate matches.`,
          ];
          result.limitations = ["Pairwise descriptor matches are exploratory. This view does not geometrically verify a shared scene, localize edits, or establish that either image is authentic."];
        } else {
          result.findings = [
            `OpenCV.js ORB found ${output.metrics.keypoints} keypoints and ${output.metrics.candidate_pairs} filtered self-match candidates.`,
            output.metrics.clusters?.length
              ? `Top displacement candidate: ${output.metrics.clusters[0].displacement_px.join(", ")} px with ${output.metrics.clusters[0].candidate_matches} matches.`
              : "No displacement cluster met the exploratory reporting threshold.",
          ];
          result.limitations = ["ORB displacement clusters are exploratory copy-move candidates, not a calibrated tampering verdict. Repeated textures create false matches; rotated, scaled, or low-texture clones may be missed."];
        }
      } else if (key === "prnu" || key === "shadow") {
        if (output.evidence) result.evidence_files.push({ name: `browser_${key}_evidence.png`, url: URL.createObjectURL(output.evidence), local: true });
        result.findings = output.metrics.findings || [];
        result.limitations = output.metrics.limitations || [];
      }
    }
  }
  result.seconds = Math.max(0.01, (performance.now() - startedAt) / 1000).toFixed(2);
  return result;
}

async function executeModules(keys) {
  const state = window.state;
  if (!state?.currentImage) {
    window.showToast?.("Choose a target image first.", "warning");
    return;
  }
  const progress = document.getElementById("ribbon-progress-container");
  const percent = document.getElementById("ribbon-progress-pct");
  const status = document.getElementById("system-status-text");
  const runButton = document.getElementById("btn-run-all");
  const analyses = state.analysisResults?.analyses || {};
  const runToken = crypto.randomUUID();
  const imageId = state.currentImage.id;
  const image = state.currentImage;
  const moduleLabels = {
    metadata: "metadata",
    ela: "error level analysis",
    statistical: "image statistics",
    keypoint: document.getElementById("keypoint-mode")?.value === "pairwise" ? "pairwise matching" : "copy-move detection",
    prnu: "reference residual comparison",
    shadow: "shadow and solar analysis",
  };
  state.localAnalysisRunToken = runToken;
  progress?.classList.remove("hidden");
  if (runButton) runButton.disabled = true;

  try {
    for (let index = 0; index < keys.length; index++) {
      const key = keys[index];
      if (state.localAnalysisRunToken !== runToken || state.currentImage?.id !== imageId) return;
      if (status) status.textContent = `Running ${moduleLabels[key] || key} locally (${index + 1}/${keys.length})…`;
      if (percent) percent.textContent = `${Math.round(index / keys.length * 100)}%`;
      for (const evidence of analyses[key]?.evidence_files || []) {
        if (evidence.local && evidence.url) URL.revokeObjectURL(evidence.url);
      }
      analyses[key] = await analyzeModule(key, image);
      if (state.localAnalysisRunToken !== runToken || state.currentImage?.id !== imageId) return;
      window.updateLeftSidebarAlerts?.(analyses);
      window.renderDeepDiveModules?.(analyses);
      window.renderSelectedTechniqueFindings?.(state.activeTab);
      if (percent) percent.textContent = `${Math.round((index + 1) / keys.length * 100)}%`;
    }

    if (state.localAnalysisRunToken !== runToken || state.currentImage?.id !== imageId) return;
    const imageName = state.currentImage.filename;
    const summary = [
      `# Browser image analysis: ${imageName}`, "",
      `Original SHA-256: ${state.currentImage.inspection?.metadata?.hashes?.sha256 || "unavailable"}`, "",
      "Analysis ran locally in this browser. INCONCLUSIVE is not a clean bill of health.", "",
      ...Object.values(analyses).flatMap((entry) => [
        `## ${entry.label}: ${entry.verdict}`,
        ...entry.findings.map((finding) => `- ${finding}`),
        ...entry.limitations.map((limitation) => `- Limitation: ${limitation}`), "",
      ]),
    ].join("\n");
    const report = {
      image_name: imageName,
      generated_at: new Date().toISOString(),
      hashes: state.currentImage.inspection?.metadata?.hashes || {},
      analyses,
    };
    state.analysisResults = { analyses, image_name: imageName, summary_md: summary, report };
    window.renderExportTab?.(state.analysisResults);
    window.renderSelectedTechniqueFindings?.(state.activeTab);
    if (status) status.textContent = "Local inspection complete";
    const liveStatus = document.getElementById("task-status");
    if (liveStatus) liveStatus.textContent = "Analysis complete. All supported calculations ran on this device.";
  } catch (error) {
    if (state.localAnalysisRunToken === runToken) {
      if (status) status.textContent = "Local analysis failed";
      window.showToast?.("Local analysis error: " + (error.message || String(error)));
    }
  } finally {
    if (state.localAnalysisRunToken === runToken) {
      progress?.classList.add("hidden");
      if (runButton) runButton.disabled = false;
    }
  }
}

window.runAnalysisSuite = async (key = "all") => {
  const automaticKeys = ["metadata", "ela", "statistical", "keypoint", "shadow"];
  const keys = key === "single" ? automaticKeys : key === "all"
    ? [...automaticKeys, ...((window.state?.sessionImages || []).some((item) => item.role === "prnu") ? ["prnu"] : [])]
    : [key];
  if (key === "single" || key === "all") {
    const mode = document.getElementById("keypoint-mode");
    if (mode) mode.value = "copy-move";
    window.state && (window.state.keypointReferenceId = null);
    window.refreshAdvancedInputControls?.();
  }
  await executeModules(keys);
};

window.runSingleTechnique = async (key, event) => {
  event?.stopPropagation?.();
  const aliases = { "keypoint-copy-move": ["keypoint", "copy-move"], "keypoint-pairwise": ["keypoint", "pairwise"] };
  const [moduleKey, mode] = aliases[key] || [key, null];
  const tabMap = { metadata: "tab-metadata", ela: "tab-ela", keypoint: "tab-keypoint", prnu: "tab-prnu", shadow: "tab-shadow", statistical: "tab-statistical" };
  if (mode) {
    const modeSelect = document.getElementById("keypoint-mode");
    if (modeSelect) modeSelect.value = mode;
    window.refreshAdvancedInputControls?.();
  }
  if (tabMap[moduleKey]) window.switchTab?.(tabMap[moduleKey]);
  await executeModules([moduleKey]);
};

window.runSingleImageAnalyses = async () => {
  const mode = document.getElementById("keypoint-mode");
  if (mode) mode.value = "copy-move";
  window.refreshAdvancedInputControls?.();
  await executeModules(["metadata", "ela", "statistical", "keypoint", "shadow"]);
};
