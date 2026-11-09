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

    // 1. JPEG Quantization (DQT) and Estimated Quality
    if (meta.jpeg_structure) {
      const qLuma = meta.jpeg_structure.estimated_quality;
      const qChroma = meta.jpeg_structure.estimated_quality_chroma;
      const numTables = meta.jpeg_structure.quantization_tables?.length || 0;
      if (qLuma != null) {
        result.findings.push(`JPEG Quantization: Inverted IJG estimated save quality ~${qLuma}${qChroma ? ` (chroma ~${qChroma})` : ""} from ${numTables} DQT table${numTables === 1 ? "" : "s"}.`);
      }
    }

    // 2. Trailing Data After EOI
    if (meta.trailing_bytes > 0) {
      result.is_positive = true;
      result.verdict = "TRAILING_DATA";
      result.confidence = "high";
      const payloadDesc = meta.trailing_payload_type ? ` [${meta.trailing_payload_type}]` : "";
      result.findings.push(`Discrepancy: ${meta.trailing_bytes.toLocaleString()} extraneous bytes detected after image end marker${payloadDesc}. Indicates appended payload, polyglot container, or steganography.`);
    }

    // 3. AI Provenance & Generative Software Markers
    if (meta.ai_provenance && meta.ai_provenance.length > 0) {
      result.is_positive = true;
      result.verdict = "AI_GENERATED_MARKER";
      result.confidence = "high";
      meta.ai_provenance.forEach((ai) => {
        result.findings.push(`AI Provenance Alert: ${ai.label} detected in ${ai.source} ("${ai.evidence}").`);
      });
    }

    // 4. C2PA / Content Credentials
    if (meta.c2pa_present) {
      const c2 = meta.c2pa_details || {};
      result.findings.push(`C2PA / Content Credentials manifest present (${c2.segments || 1} segment${c2.segments > 1 ? "s" : ""}, ${c2.bytes ? Math.round(c2.bytes / 1024) + " KB" : ""}). Verify signature at contentcredentials.org/verify.`);
    }

    // 5. Embedded Thumbnail vs Primary Pixels Cross-Correlation
    const thumbBlob = image.inspection?.thumbnailBlob;
    if (thumbBlob) {
      try {
        const thumbBmp = await createImageBitmap(thumbBlob, { imageOrientation: "none" }).catch(() => createImageBitmap(thumbBlob));
        const mainBmp = await createImageBitmap(image.file, { imageOrientation: "none" }).catch(() => createImageBitmap(image.file));
        const tw = thumbBmp.width;
        const th = thumbBmp.height;

        const baseThumbCanvas = new OffscreenCanvas(tw, th);
        const btCtx = baseThumbCanvas.getContext("2d", { willReadFrequently: true });
        btCtx.drawImage(thumbBmp, 0, 0, tw, th);
        thumbBmp.close();

        // Test 4 orientations (0, 90, 180, 270) to account for camera EXIF orientation differences
        let bestCorr = -1;
        let bestMeanDiff = 255;
        let bestRotation = 0;
        let bestThumbCanvas = baseThumbCanvas;
        let bestMainCanvas = null;

        const angles = [0, 90, 180, 270];
        for (const angle of angles) {
          const isSwap = (angle === 90 || angle === 270);
          const curW = isSwap ? th : tw;
          const curH = isSwap ? tw : th;

          const tRotCanvas = new OffscreenCanvas(curW, curH);
          const trCtx = tRotCanvas.getContext("2d", { willReadFrequently: true });
          trCtx.translate(curW / 2, curH / 2);
          trCtx.rotate((angle * Math.PI) / 180);
          trCtx.drawImage(baseThumbCanvas, -tw / 2, -th / 2);
          const curTData = trCtx.getImageData(0, 0, curW, curH).data;

          const mResCanvas = new OffscreenCanvas(curW, curH);
          const mrCtx = mResCanvas.getContext("2d", { willReadFrequently: true });
          mrCtx.drawImage(mainBmp, 0, 0, curW, curH);
          const curMData = mrCtx.getImageData(0, 0, curW, curH).data;

          const curN = curW * curH;
          const curGa = new Float32Array(curN);
          const curGb = new Float32Array(curN);
          let curMa = 0, curMb = 0;
          for (let i = 0, p = 0; p < curN; p++, i += 4) {
            curGa[p] = 0.299 * curTData[i] + 0.587 * curTData[i + 1] + 0.114 * curTData[i + 2];
            curGb[p] = 0.299 * curMData[i] + 0.587 * curMData[i + 1] + 0.114 * curMData[i + 2];
            curMa += curGa[p];
            curMb += curGb[p];
          }
          curMa /= curN;
          curMb /= curN;

          let curNum = 0, curDa = 0, curDb = 0, curMad = 0;
          for (let p = 0; p < curN; p++) {
            const x = curGa[p] - curMa;
            const y = curGb[p] - curMb;
            curNum += x * y;
            curDa += x * x;
            curDb += y * y;
            curMad += Math.abs(curGa[p] - curGb[p]);
          }
          const curDenom = Math.sqrt(curDa * curDb || 1);
          const curCorr = Math.max(-1, Math.min(1, curNum / curDenom));
          const curDiff = curMad / curN;

          if (curCorr > bestCorr) {
            bestCorr = curCorr;
            bestMeanDiff = curDiff;
            bestRotation = angle;
            bestThumbCanvas = tRotCanvas;
            bestMainCanvas = mResCanvas;
          }
        }

        const corr = bestCorr;
        const meanDiff = bestMeanDiff;

        // Render side-by-side evidence proof
        const sideW = bestThumbCanvas.width;
        const sideH = bestThumbCanvas.height;
        const sideCanvas = new OffscreenCanvas(sideW * 2 + 8, sideH);
        const sCtx = sideCanvas.getContext("2d");
        sCtx.drawImage(bestThumbCanvas, 0, 0);
        sCtx.drawImage(bestMainCanvas, sideW + 8, 0);
        const sideBlob = await sideCanvas.convertToBlob({ type: "image/png" });
        const sideUrl = URL.createObjectURL(sideBlob);
        result.evidence_files.push({
          name: "thumbnail_vs_primary_proof.png",
          url: sideUrl,
          local: true,
          label: `Thumbnail vs Main (r=${corr.toFixed(3)}${bestRotation ? `, rot ${bestRotation}°` : ""})`,
        });

        if (corr < 0.75) {
          result.is_positive = true;
          result.verdict = "THUMBNAIL_MISMATCH";
          result.confidence = "high";
          result.findings.push(`Notable Discrepancy: Embedded hardware thumbnail does not match primary image pixels (correlation ${corr.toFixed(3)}, mean diff ${meanDiff.toFixed(1)}). Strong indicator of post-capture cropping or transplanted metadata.`);
        } else if (corr < 0.90) {
          result.findings.push(`Thumbnail Comparison: Thumbnail and image differ slightly (correlation ${corr.toFixed(3)}, mean diff ${meanDiff.toFixed(1)}). Common after aspect-ratio adjustments, rotation, or minor color grading.`);
        } else {
          result.findings.push(`Thumbnail Comparison: Embedded EXIF thumbnail matches primary image (correlation ${corr.toFixed(3)}, resolution ${tw}×${th} px).`);
        }
      } catch (err) {
        console.warn("Thumbnail correlation error:", err);
      }
    }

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
        if (output.evidence_files && Array.isArray(output.evidence_files)) {
          output.evidence_files.forEach((ef) => {
            const url = URL.createObjectURL(ef.blob);
            result.evidence_files.push({
              name: ef.name,
              url,
              label: ef.label,
              category: ef.category,
              local: true,
            });
          });
        }

        result.findings = [
          `Analyzed ${output.metrics.analyzed_width} × ${output.metrics.analyzed_height} pixels (${output.metrics.analyzed_pixels.toLocaleString()} samples).`,
          `Luminance entropy: ${output.metrics.entropy_bits.luminance.toFixed(3)} bits; mean neighbor difference: ${output.metrics.mean_neighbor_difference.toFixed(3)}.`,
        ];

        // 1. 2D FFT Frequency Analysis
        if (output.metrics.fft) {
          const fft = output.metrics.fft;
          if (fft.periodic_peaks_detected) {
            result.is_positive = true;
            result.verdict = "PERIODIC_RESAMPLING_DETECTED";
            result.confidence = "high";
            result.findings.push(`2D FFT Frequency Spectrum: Periodic frequency spikes detected (${fft.spike_count} harmonic peaks). Strong indicator of spatial resampling, resizing, or generative model lattice artifacts.`);
          } else {
            result.findings.push(`2D FFT Frequency Spectrum: Continuous radial power decay (${fft.radial_decay}). No periodic resampling lattice or interpolation spikes.`);
          }
        }

        // 2. PCA Color-Space Eigensolver
        if (output.metrics.pca) {
          const pca = output.metrics.pca;
          result.findings.push(`PCA Color Eigensolver: PC1 (luminance) ${pca.variance_pct[0].toFixed(1)}%, PC2 (chrominance) ${pca.variance_pct[1].toFixed(1)}%, PC3 (orthogonal noise floor) ${pca.variance_pct[2].toFixed(2)}% explained variance. Isolates sensor noise plane from dominant image colors.`);
        }

        // 3. JPEG 8x8 Block Artifact Grid (BAG)
        if (output.metrics.bag) {
          const bag = output.metrics.bag;
          if (bag.grid_detected) {
            if (bag.mismatched_blocks_pct > 15) {
              result.is_positive = true;
              result.verdict = "GRID_PHASE_MISMATCH";
              result.confidence = "high";
              result.findings.push(`JPEG 8×8 Block Artifact Grid: Dominant grid offset (${bag.offset_x}, ${bag.offset_y}) detected (periodicity strength ${bag.strength.toFixed(2)}). Discrepancy: ${bag.mismatched_blocks_pct.toFixed(1)}% of textured macroblocks deviate from global phase, suggesting spliced unaligned elements or non-grid crops.`);
            } else {
              result.findings.push(`JPEG 8×8 Block Artifact Grid: Dominant 8×8 grid detected at offset (${bag.offset_x}, ${bag.offset_y}) with ${bag.conforming_blocks_pct.toFixed(1)}% phase alignment across textured macroblocks.`);
            }
          } else {
            result.findings.push("JPEG 8×8 Block Artifact Grid: No dominant 8×8 block boundary periodicity detected (lossless source, heavy smoothing, or non-JPEG encoding).");
          }
        }

        // 4. JPEG Ghost Detection
        if (output.metrics.ghost) {
          const ghost = output.metrics.ghost;
          if (ghost.foreign_cluster_detected) {
            result.is_positive = true;
            result.verdict = "JPEG_GHOST_CLUSTER";
            result.confidence = "high";
            result.findings.push(`JPEG Ghost Discrepancy: Dominant save quality ~Q${ghost.dominant_quality}. Contiguous cluster of ${ghost.largest_cluster} macroblocks minimizes at foreign quality ~Q${ghost.foreign_quality}. Strong indicator of an inserted element saved at a different compression level.`);
          } else if (ghost.dominant_quality) {
            result.findings.push(`JPEG Ghost Analysis: Uniform recompression minimum observed at quality ~Q${ghost.dominant_quality}. No foreign quality clusters detected.`);
          }
        }

        // 5. LSB Bit-Plane & Chi-Square Stego
        if (output.metrics.lsb) {
          const lsb = output.metrics.lsb;
          if (lsb.stego_anomaly) {
            result.is_positive = true;
            result.verdict = "LSB_STEGO_EQUALIZATION";
            result.confidence = "high";
            result.findings.push(`LSB Steganography: Pairs-of-values chi²/dof = ${lsb.chi_per_dof.toFixed(2)} (dof ${lsb.dof}). Adjacent intensity pairs are abnormally equalised across the image, consistent with sequential pseudorandom LSB embedding.`);
          } else if (lsb.stego_suspicious) {
            result.findings.push(`LSB Steganography: Pairs-of-values chi²/dof = ${lsb.chi_per_dof.toFixed(2)}. Weak signal of LSB equalization; examine lossless PNG/TIFF bitplanes.`);
          } else {
            result.findings.push(`LSB Steganography: Natural sensor noise entropy (chi²/dof = ${lsb.chi_per_dof.toFixed(2)}, bit bias ${(lsb.lsb_bias * 100).toFixed(2)}%). No sequential LSB embedding detected.`);
          }
        }

        result.limitations = [
          "2D FFT, PCA noise floor, 8×8 Block Grid, Ghost maps, and LSB planes are exploratory analytical instruments. Heavy recompression, resizing, or downsampling can attenuate block grids or alter frequency spectra."
        ];
      } else if (key === "keypoint") {
        if (output.evidence) {
          result.evidence_files.push({
            name: output.metrics.mode === "pairwise" ? "browser_pairwise_matches.png" : "browser_spatial_copymove.png",
            url: URL.createObjectURL(output.evidence),
            label: output.metrics.mode === "pairwise" ? "Pairwise ORB Matches" : "Spatial Block-Matching Clone Map",
            category: "Copy-Move Detection",
            local: true,
          });
        }
        if (output.metrics.mode === "pairwise") {
          result.label = "Pairwise ORB Image Matching";
          result.findings = [
            `Compared ${output.metrics.target_keypoints} target and ${output.metrics.reference_keypoints} reference keypoints.`,
            `ORB descriptor filtering retained ${output.metrics.matched_descriptors} candidate matches.`,
          ];
          result.limitations = ["Pairwise descriptor matches are exploratory. This view does not geometrically verify a shared scene, localize edits, or establish that either image is authentic."];
        } else {
          result.label = "Spatial Block-Matching Copy-Move";
          if (output.metrics.clone_detected) {
            result.is_positive = true;
            result.verdict = "COPY_MOVE_CLONE_DETECTED";
            result.confidence = "high";
            result.findings = [
              `Spatial Block Matcher detected ${output.metrics.matched_pairs} duplicated block pairs across ${output.metrics.clusters_count} displacement clusters.`,
              `Top displacement vector: (${output.metrics.clusters[0].displacement_px.join(", ")}) px with ${output.metrics.clusters[0].candidate_matches} matching blocks (spatial coherence ${output.metrics.clusters[0].spatial_coherence}).`,
              "Strong indicator of localized clone-stamp or healing-brush manipulation."
            ];
          } else if (output.metrics.clusters?.length) {
            result.findings = [
              `Spatial Block Matcher evaluated ${output.metrics.candidate_blocks || 0} candidate blocks; top candidate displacement (${output.metrics.clusters[0].displacement_px.join(", ")}) px with ${output.metrics.clusters[0].candidate_matches} matches below cluster threshold.`,
              "Likely natural repetitive scene texture (leaves, grass, brick, or fabric)."
            ];
          } else {
            result.findings = [
              `Spatial Block Matcher evaluated ${output.metrics.candidate_blocks || 0} candidate blocks. No coherent duplicated block clusters detected.`,
              "No clone-stamp or spatial copy-move duplication identified."
            ];
          }
          result.limitations = ["Spatial block matching detects translation clones. Scaled, rotated, or heavily warped clones require full affine keypoint matching."];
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

function computeForensicTriageMatrix(analyses = {}, metadata = {}) {
  const anomalies = [];
  const cleanSignals = [];

  // 1. Metadata: Trailing Data
  if (metadata.trailing_bytes > 0) {
    anomalies.push({
      id: "trailing_data",
      label: "Trailing Data Past EOI",
      severity: "critical",
      engine: "Metadata & Container",
      description: `${metadata.trailing_bytes.toLocaleString()} bytes appended after image end marker (${metadata.trailing_payload_type || "payload"}).`,
    });
  } else if (metadata.jpeg_structure?.is_jpeg) {
    cleanSignals.push({ id: "trailing_data", label: "Clean Container EOI", engine: "Metadata & Container" });
  }

  // 2. Metadata: Thumbnail Cross-Correlation Mismatch
  const metaAnalysis = analyses.metadata;
  if (metaAnalysis?.verdict === "THUMBNAIL_MISMATCH") {
    anomalies.push({
      id: "thumbnail_mismatch",
      label: "Thumbnail Correlation Mismatch",
      severity: "critical",
      engine: "EXIF Integrity",
      description: "Embedded hardware thumbnail pixels do not correlate with primary image. Indicates crop or metadata transplant.",
    });
  }

  // 3. Metadata: AI Provenance
  if (metadata.ai_provenance?.length > 0) {
    anomalies.push({
      id: "ai_provenance",
      label: "Generative AI Provenance Marker",
      severity: "critical",
      engine: "Provenance Audit",
      description: metadata.ai_provenance.map((a) => `${a.label} (${a.evidence})`).join("; "),
    });
  }

  // 4. Statistical: 2D FFT Spikes
  const statAnalysis = analyses.statistical;
  if (statAnalysis?.metrics?.fft?.periodic_peaks_detected) {
    anomalies.push({
      id: "fft_spikes",
      label: "Periodic Resampling Lattice",
      severity: "warning",
      engine: "2D FFT Spectrum",
      description: `${statAnalysis.metrics.fft.spike_count} harmonic frequency spikes detected in Fourier log-magnitude spectrum.`,
    });
  }

  // 5. Statistical: 8x8 BAG Grid Phase Deviation
  if (statAnalysis?.metrics?.bag?.grid_detected && statAnalysis.metrics.bag.mismatched_blocks_pct > 15) {
    anomalies.push({
      id: "grid_mismatch",
      label: "8×8 Block Grid Phase Deviation",
      severity: "warning",
      engine: "Block Artifact Grid",
      description: `${statAnalysis.metrics.bag.mismatched_blocks_pct.toFixed(1)}% of textured macroblocks deviate from dominant JPEG grid offset.`,
    });
  }

  // 6. Statistical: JPEG Ghost Foreign Cluster
  if (statAnalysis?.metrics?.ghost?.foreign_cluster_detected) {
    anomalies.push({
      id: "jpeg_ghost",
      label: "JPEG Ghost Foreign Compression",
      severity: "critical",
      engine: "Recompression Sweep",
      description: `Contiguous cluster of ${statAnalysis.metrics.ghost.largest_cluster} macroblocks minimizes at foreign quality ~Q${statAnalysis.metrics.ghost.foreign_quality}.`,
    });
  }

  // 7. Statistical: LSB Stego
  if (statAnalysis?.metrics?.lsb?.stego_anomaly) {
    anomalies.push({
      id: "lsb_stego",
      label: "LSB Steganographic Equalization",
      severity: "critical",
      engine: "Bit-Plane & χ² Test",
      description: `Pairs-of-values chi²/dof = ${statAnalysis.metrics.lsb.chi_per_dof.toFixed(2)} (< 0.35 threshold).`,
    });
  }

  // 8. Keypoint: Spatial Copy-Move
  const kpAnalysis = analyses.keypoint;
  if (kpAnalysis?.metrics?.clone_detected || (kpAnalysis?.metrics?.clusters?.length > 0 && kpAnalysis?.metrics?.matched_pairs >= 30)) {
    anomalies.push({
      id: "copy_move",
      label: "Cloned Duplication Cluster",
      severity: "critical",
      engine: "Copy-Move Matcher",
      description: `${kpAnalysis.metrics.matched_pairs || 0} duplicated block pairs clustered along common spatial displacement vector.`,
    });
  }

  let verdict = "CONSISTENT_NATURAL";
  let badgeText = "Consistent / Natural";
  let badgeColor = "border-emerald-500/30 bg-emerald-500/10 text-emerald-300";
  let score = 15;

  const criticalCount = anomalies.filter((a) => a.severity === "critical").length;
  const warningCount = anomalies.filter((a) => a.severity === "warning").length;

  if (criticalCount >= 2 || (criticalCount >= 1 && warningCount >= 1)) {
    verdict = "CRITICAL_TAMPERING_SUSPECTED";
    badgeText = "Critical Anomalies Detected";
    badgeColor = "border-rose-500/40 bg-rose-500/15 text-rose-300";
    score = Math.min(98, 70 + criticalCount * 12 + warningCount * 6);
  } else if (criticalCount === 1) {
    verdict = "NOTABLE_DISCREPANCY";
    badgeText = "Notable Discrepancy";
    badgeColor = "border-amber-500/40 bg-amber-500/15 text-amber-300";
    score = 65 + warningCount * 8;
  } else if (warningCount >= 1) {
    verdict = "SUSPICIOUS_SIGNALS";
    badgeText = "Suspicious Signals";
    badgeColor = "border-amber-500/30 bg-amber-500/10 text-amber-400";
    score = 40 + warningCount * 12;
  }

  return {
    verdict,
    badgeText,
    badgeColor,
    score,
    criticalCount,
    warningCount,
    anomalies,
    cleanSignals,
    analyzedEnginesCount: Object.keys(analyses).length,
    timestamp: new Date().toISOString(),
  };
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
    const metadata = state.currentImage.inspection?.metadata || {};
    const triage = computeForensicTriageMatrix(analyses, metadata);

    const summary = [
      `# Forensic Dossier: ${imageName}`, "",
      `Generated: ${triage.timestamp}`,
      `Original SHA-256: ${metadata.hashes?.sha256 || "unavailable"}`,
      `Overall Forensic Triage: **${triage.badgeText.toUpperCase()}** (Score: ${triage.score}%)`, "",
      "## Executive Summary & Discrepancy Matrix",
      triage.anomalies.length > 0
        ? triage.anomalies.map((a) => `- [${a.severity.toUpperCase()}] **${a.label}** (${a.engine}): ${a.description}`).join("\n")
        : "- No structural tampering or discrepancy signals detected across active engines.", "",
      "Analysis ran locally in this browser. INCONCLUSIVE is not a clean bill of health.", "",
      ...Object.values(analyses).flatMap((entry) => [
        `## ${entry.label}: ${entry.verdict}`,
        ...entry.findings.map((finding) => `- ${finding}`),
        ...entry.limitations.map((limitation) => `- Limitation: ${limitation}`), "",
      ]),
    ].join("\n");
    const report = {
      image_name: imageName,
      generated_at: triage.timestamp,
      triage,
      hashes: metadata.hashes || {},
      analyses,
    };
    state.analysisResults = { analyses, image_name: imageName, summary_md: summary, report, triage };
    window.renderExecutiveTriage?.(triage, analyses);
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

window.runAnalysisSuiteLocal = async (key = "all") => {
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
window.runAnalysisSuite = window.runAnalysisSuiteLocal;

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
