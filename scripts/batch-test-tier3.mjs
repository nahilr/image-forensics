// batch-test-tier3.mjs
import { execSync } from "child_process";
import fs from "fs";
import path from "path";

const sampleImages = [
  "img1.png",
  "img2.jpg",
  "img3.jpg",
  "img4.jpg",
  "IMG5.JPG",
  "IMG6.jpg",
  "img7.jpeg",
  "img8.jpg",
  "img9.jpg",
  "img10.jpg",
  "img11.jpeg"
];

const results = {};

for (const imgName of sampleImages) {
  console.log(`\nTesting ${imgName}...`);
  const evalCode = `(async () => {
    const res = await fetch('/sample-images/${imgName}');
    const blob = await res.blob();
    const file = new File([blob], '${imgName}', { type: blob.type || 'image/jpeg' });
    await window.handleUpload(file, 'suspect');
    
    // Wait for analysis results
    for (let i = 0; i < 40; i++) {
      await new Promise(r => setTimeout(r, 500));
      const res = window.state.analysisResults;
      if (res && res.analyses && res.analyses.statistical && res.analyses.keypoint && res.image_name === '${imgName}') break;
    }

    const state = window.state;
    const meta = state.currentImage?.inspection?.metadata || {};
    const analyses = state.analysisResults?.analyses || {};
    const triage = state.analysisResults?.triage || {};

    return {
      filename: '${imgName}',
      metaSummary: {
        camera: meta.camera,
        software: meta.software,
        trailing_bytes: meta.trailing_bytes || 0,
        trailing_type: meta.trailing_payload_type || null,
        dqt_quality: meta.jpeg_structure?.estimated_quality || null,
        ai_provenance: meta.ai_provenance || []
      },
      triage: {
        verdict: triage.verdict,
        badgeText: triage.badgeText,
        score: triage.score,
        criticalCount: triage.criticalCount,
        warningCount: triage.warningCount,
        anomalies: triage.anomalies || []
      },
      statistical: {
        verdict: analyses.statistical?.verdict,
        fft_spikes: analyses.statistical?.metrics?.fft?.spike_count ?? 0,
        bag_mismatch_pct: analyses.statistical?.metrics?.bag?.mismatched_blocks_pct ?? 0,
        ghost_foreign: analyses.statistical?.metrics?.ghost?.foreign_cluster_detected ?? false,
        ghost_cluster: analyses.statistical?.metrics?.ghost?.largest_cluster ?? 0,
        lsb_chi_per_dof: analyses.statistical?.metrics?.lsb?.chi_per_dof ?? null,
        lsb_stego_anomaly: analyses.statistical?.metrics?.lsb?.stego_anomaly ?? false,
        evidence_count: analyses.statistical?.evidence_files?.length ?? 0
      },
      keypoint: {
        verdict: analyses.keypoint?.verdict,
        matched_pairs: analyses.keypoint?.metrics?.matched_pairs ?? analyses.keypoint?.metrics?.candidate_pairs ?? 0,
        clone_detected: analyses.keypoint?.metrics?.clone_detected ?? false,
        evidence_count: analyses.keypoint?.evidence_files?.length ?? 0
      }
    };
  })()`;

  try {
    const b64 = Buffer.from(evalCode, "utf-8").toString("base64");
    const raw = execSync(`agent-browser eval -b "${b64}"`, { encoding: "utf-8", timeout: 60000 });
    const parsed = JSON.parse(raw.trim());
    results[imgName] = parsed;
    console.log(`-> ${imgName}: Triage ${parsed.triage.badgeText} (${parsed.triage.score}%), Anomalies: ${parsed.triage.anomalies.map(a => a.label).join(", ") || "None"}`);
    console.log(`   LSB chi/dof: ${parsed.statistical.lsb_chi_per_dof}, Ghost: ${parsed.statistical.ghost_foreign ? "DETECTED" : "Clean"}, CopyMove: ${parsed.keypoint.clone_detected ? "DETECTED" : "None"}`);
  } catch (err) {
    console.error(`Error on ${imgName}:`, err.message);
  }
}

fs.writeFileSync("docs/tier3-sample-images-report.json", JSON.stringify(results, null, 2));
console.log("\nWrote report to docs/tier3-sample-images-report.json");
