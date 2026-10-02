/**
 * app.js - Digital Image Forensics Studio Main Client Orchestrator.
 * 
 * Features:
 * 1. Top Horizontal Session Image Ribbon (filmstrip of suspect, compare, and PRNU frames).
 * 2. Active Image Selection from Ribbon driving all forensic techniques.
 * 3. Exif & Metadata first in sidebar and default active workspace.
 * 4. Universal Toggleable Before/After Comparison Slider embedded inside every forensic tool.
 * 5. Client-Side Canvas Tools: Magnifier, Level Sweep, Luminance Gradient, Noise Analysis, and Fast ELA.
 * 6. Asynchronous Deep Forensic Suite Runner with Real-Time Findings Telemetry.
 */

const state = {
  sessionImages: [],         // Array of { session_id, filename, image_path, image_url, role, inspection }
  currentImage: null,        // Currently active selected image item
  currentTaskId: null,
  pollTimer: null,
  activeTab: "tab-metadata", // Exif & Metadata first & default!
  analysisResults: null,
  leafletMap: null,
  leafletMarker: null,
  activeSliders: {},         // toolKey -> ComparisonSlider instance
  comparingTools: new Set(), // Set of toolKey strings currently in comparison mode
  // Canvas tool parameters
  magnifierZoom: 4,
  magnifierEnhancement: "none",
  magnifierLocked: false,
  magnifierLockPos: null,
  levelSweepPos: 0.5,
  levelSweepWidth: 32,
  cachedHistogram: null,
  luminanceIntensity: 2.0,
  noiseAmplitude: 5.0,
  noiseEqualize: true,
  elaQuality: 90,
  elaScale: 20,
  rawTags: {},
  stringsData: null,
};

let sourceImgElement = null;

// ---------------------------------------------------------------------------
// 1. App Initialization
// ---------------------------------------------------------------------------

document.addEventListener("DOMContentLoaded", async () => {
  initTabs();
  initRibbonUploads();
  initCompareButtons();
  initClientToolControls();
  initSearchFilters();
  initLightbox();
  initKeyboardShortcuts();
  await checkHealth();
});

async function checkHealth() {
  try {
    const res = await fetch("/api/health");
    const data = await res.json();
    const badge = document.getElementById("health-badge");
    if (badge && data.status === "ok") {
      badge.innerHTML = `
        <span class="status-dot"></span>
        <span>OpenCV ${data.opencv_version} • ExifTool ${data.exiftool_available ? "Ready" : "Missing"}</span>
      `;
    }
  } catch (err) {
    console.warn("Health check error:", err);
  }
}

// ---------------------------------------------------------------------------
// 2. Tab Navigation
// ---------------------------------------------------------------------------

function initTabs() {
  const tabs = document.querySelectorAll(".nav-tab");
  tabs.forEach((tab) => {
    tab.addEventListener("click", () => {
      const targetId = tab.dataset.target;
      switchTab(targetId);
    });
  });
}

function switchTab(targetId) {
  state.activeTab = targetId;

  document.querySelectorAll(".nav-tab").forEach((t) => {
    t.classList.toggle("active", t.dataset.target === targetId);
  });

  document.querySelectorAll(".tab-content").forEach((c) => {
    c.classList.toggle("hidden", c.id !== targetId);
  });

  // Tab-specific redraw triggers
  if (targetId === "tab-level-sweep") {
    renderLevelSweep();
  } else if (targetId === "tab-luminance") {
    renderLuminanceGradient();
  } else if (targetId === "tab-noise") {
    renderNoiseAnalysis();
  } else if (targetId === "tab-ela") {
    renderFastELA();
  } else if (targetId === "tab-metadata" && state.currentImage?.inspection?.metadata?.has_gps) {
    setTimeout(renderGPSMap, 200);
  }

  // Update detailed findings in right sidebar for selected technique
  renderSelectedTechniqueFindings(targetId);
}

// ---------------------------------------------------------------------------
// 3. Ribbon Uploads & Session Filmstrip
// ---------------------------------------------------------------------------

function initRibbonUploads() {
  const suspectInput = document.getElementById("file-input");
  const compareInput = document.getElementById("compare-file-input");
  const prnuInput = document.getElementById("ref-files-input");

  if (suspectInput) {
    suspectInput.addEventListener("change", async () => {
      if (suspectInput.files && suspectInput.files.length > 0) {
        await handleUpload(suspectInput.files[0], "suspect");
        suspectInput.value = "";
      }
    });
  }

  if (compareInput) {
    compareInput.addEventListener("change", async () => {
      if (compareInput.files && compareInput.files.length > 0) {
        await handleUpload(compareInput.files[0], "compare");
        compareInput.value = "";
      }
    });
  }

  if (prnuInput) {
    prnuInput.addEventListener("change", async () => {
      if (prnuInput.files && prnuInput.files.length > 0) {
        await handleUploadBatch(Array.from(prnuInput.files), "prnu");
        prnuInput.value = "";
      }
    });
  }

  // Global window drag & drop
  window.addEventListener("dragover", (e) => e.preventDefault());
  window.addEventListener("drop", async (e) => {
    e.preventDefault();
    if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      const files = Array.from(e.dataTransfer.files);
      if (files.length === 1) {
        await handleUpload(files[0], "suspect");
      } else {
        await handleUploadBatch(files, "prnu");
      }
    }
  });
}

async function handleUpload(file, role = "suspect") {
  setLoadingState(true, `Uploading ${file.name} (${role})...`);
  const formData = new FormData();
  formData.append("file", file);
  formData.append("role", role);
  if (state.currentImage?.session_id) {
    formData.append("session_id", state.currentImage.session_id);
  }

  try {
    const res = await fetch("/api/upload", {
      method: "POST",
      body: formData,
    });
    if (!res.ok) throw new Error("Upload failed with status " + res.status);
    const data = await res.json();
    processUploadResponse(data, role);
  } catch (err) {
    alert("Upload error: " + err.message);
  } finally {
    setLoadingState(false);
  }
}

async function handleUploadBatch(files, role = "prnu") {
  setLoadingState(true, `Uploading ${files.length} reference frame(s)...`);
  const formData = new FormData();
  for (const f of files) {
    formData.append("files", f);
  }
  formData.append("role", role);
  if (state.currentImage?.session_id) {
    formData.append("session_id", state.currentImage.session_id);
  }

  try {
    const res = await fetch("/api/upload", {
      method: "POST",
      body: formData,
    });
    if (!res.ok) throw new Error("Batch upload failed with status " + res.status);
    const data = await res.json();
    processUploadResponse(data, role);
  } catch (err) {
    alert("Upload error: " + err.message);
  } finally {
    setLoadingState(false);
  }
}

function processUploadResponse(data, defaultRole) {
  const items = data.items || [{
    session_id: data.session_id,
    filename: data.filename,
    image_path: data.image_path,
    image_url: data.image_url,
    role: data.role || defaultRole,
    inspection: data.inspection,
  }];

  items.forEach((item) => {
    const exists = state.sessionImages.find(
      (img) => img.image_path === item.image_path || img.image_url === item.image_url
    );
    if (!exists) {
      state.sessionImages.push(item);
    }
  });

  const sessionDisp = document.getElementById("session-id-display");
  if (sessionDisp && data.session_id) {
    sessionDisp.textContent = data.session_id;
  }

  // If upload was suspect or no image is currently active, select it as target
  const suspectItem = items.find((i) => i.role === "suspect") || items[0];
  if (!state.currentImage || defaultRole === "suspect") {
    selectSessionImage(suspectItem);
  } else {
    renderRibbon();
  }
}

function selectSessionImage(item) {
  state.currentImage = item;
  state.analysisResults = null;
  state.cachedHistogram = null;
  state.magnifierLocked = false;
  state.magnifierLockPos = null;
  toggleMagnifierLock(false);

  // Close any active comparison views
  Array.from(state.comparingTools).forEach((toolKey) => {
    toggleToolComparison(toolKey);
  });

  renderRibbon();
  applyLoadedImage(item);
}

function renderRibbon() {
  const strip = document.getElementById("ribbon-filmstrip");
  const emptyHint = document.getElementById("ribbon-empty-hint");
  if (!strip) return;

  if (state.sessionImages.length === 0) {
    if (emptyHint) emptyHint.classList.remove("hidden");
    strip.innerHTML = "";
    if (emptyHint) strip.appendChild(emptyHint);
    return;
  }

  if (emptyHint) emptyHint.classList.add("hidden");
  strip.innerHTML = "";

  state.sessionImages.forEach((item) => {
    const card = document.createElement("div");
    const isActive = state.currentImage && state.currentImage.image_path === item.image_path;
    card.className = `ribbon-card ${isActive ? "active" : ""}`;
    card.title = `${item.filename} (${item.role})\nClick to set as active target image for analysis`;

    const meta = item.inspection?.metadata || {};
    const dimsStr = meta.dimensions ? `${meta.dimensions.width}×${meta.dimensions.height}` : (meta.format || "IMG");

    const roleBadgeClass = item.role === "suspect" ? "ribbon-badge-suspect" : (item.role === "compare" ? "ribbon-badge-compare" : "ribbon-badge-prnu");
    const roleLabel = item.role === "suspect" ? "Target" : (item.role === "compare" ? "Compare" : "PRNU");

    card.innerHTML = `
      <img src="${item.image_url}" alt="${escapeHtml(item.filename)}" class="ribbon-thumb" />
      <div class="ribbon-meta">
        <span class="ribbon-name">${escapeHtml(item.filename)}</span>
        <div class="ribbon-sub">
          <span class="ribbon-badge ${roleBadgeClass}">${roleLabel}</span>
          <span>${dimsStr}</span>
        </div>
      </div>
    `;

    card.addEventListener("click", () => {
      selectSessionImage(item);
    });

    strip.appendChild(card);
  });
}

function applyLoadedImage(item) {
  // Reveal metadata container, hide empty notice
  const notice = document.getElementById("metadata-empty-notice");
  const container = document.getElementById("metadata-content-container");
  if (notice) notice.classList.add("hidden");
  if (container) container.classList.remove("hidden");

  const meta = item.inspection?.metadata || {};

  // Render quick metadata table in Tab 1
  renderQuickMetadata(meta);

  // Render GPS Geolocation Map
  if (meta.has_gps) {
    renderGPSMap(meta.gps);
  } else {
    const mapDiv = document.getElementById("leaflet-map");
    if (mapDiv) {
      mapDiv.innerHTML = `<span class="text-zinc-500 font-mono text-xs">No GPS geotags embedded in ${escapeHtml(item.filename)}</span>`;
    }
  }

  // Render raw EXIF tag dump
  state.rawTags = meta.raw_tags || {};
  renderRawMetadataTable(state.rawTags);

  // Render Strings tab
  state.stringsData = item.inspection?.strings || {};
  renderStringsTab(state.stringsData);

  // Reset analysis results view & sidebar alerts
  resetResultsView();
  updateLeftSidebarAlerts({});
  renderSelectedTechniqueFindings(state.activeTab);

  // Load into client canvas tools
  setupClientCanvasTools(item.image_url);
}

// ---------------------------------------------------------------------------
// 4. Universal Toggleable Comparison Slider
// ---------------------------------------------------------------------------

function initCompareButtons() {
  const btns = document.querySelectorAll(".btn-toggle-compare");
  btns.forEach((btn) => {
    btn.addEventListener("click", () => {
      const toolKey = btn.dataset.tool;
      toggleToolComparison(toolKey);
    });
  });
}

async function toggleToolComparison(toolKey) {
  if (!state.currentImage) {
    alert("Please upload or select an image from the top ribbon first.");
    return;
  }

  const isComparing = state.comparingTools.has(toolKey);
  const btn = document.querySelector(`.btn-toggle-compare[data-tool="${toolKey}"]`);
  const toolContent = document.getElementById(`tool-content-${toolKey}`);
  const compareMount = document.getElementById(`compare-mount-${toolKey}`);
  if (!toolContent || !compareMount) return;

  if (!isComparing) {
    // Capture forensic layer visual
    let proofDataUrl = null;
    let label = "Forensic " + toolKey;

    if (toolKey === "magnifier") {
      const c = document.getElementById("magnifier-canvas");
      proofDataUrl = c ? c.toDataURL() : state.currentImage.image_url;
      label = "Magnifier Enhancement";
    } else if (toolKey === "level-sweep") {
      const c = document.getElementById("level-sweep-canvas");
      proofDataUrl = c ? c.toDataURL() : state.currentImage.image_url;
      label = `Level Sweep (${state.levelSweepPos})`;
    } else if (toolKey === "luminance") {
      const c = document.getElementById("luminance-canvas");
      proofDataUrl = c ? c.toDataURL() : state.currentImage.image_url;
      label = `Luminance Gradient (${state.luminanceIntensity}×)`;
    } else if (toolKey === "noise") {
      const c = document.getElementById("noise-canvas");
      proofDataUrl = c ? c.toDataURL() : state.currentImage.image_url;
      label = `Noise Residual (${state.noiseAmplitude}×)`;
    } else if (toolKey === "ela") {
      const c = document.getElementById("ela-canvas");
      proofDataUrl = c ? c.toDataURL() : state.currentImage.image_url;
      label = `ELA (Q${state.elaQuality})`;
    } else if (toolKey === "keypoint") {
      const proofImg = toolContent.querySelector("img");
      proofDataUrl = proofImg ? proofImg.src : state.currentImage.image_url;
      label = "SIFT Keypoint Homography";
    } else if (toolKey === "statistical") {
      const proofImg = toolContent.querySelector("img");
      proofDataUrl = proofImg ? proofImg.src : state.currentImage.image_url;
      label = "2D FFT Power Spectrum";
    } else if (toolKey === "metadata") {
      const proofImg = toolContent.querySelector("img");
      proofDataUrl = proofImg ? proofImg.src : state.currentImage.image_url;
      label = "Thumbnail vs Decoded Pixels";
    } else if (toolKey === "prnu") {
      const proofImg = toolContent.querySelector("img");
      proofDataUrl = proofImg ? proofImg.src : state.currentImage.image_url;
      label = "PRNU Sensor Fingerprint";
    } else if (toolKey === "shadow") {
      const proofImg = toolContent.querySelector("img");
      proofDataUrl = proofImg ? proofImg.src : state.currentImage.image_url;
      label = "Shadow & Solar Geometry";
    } else {
      const proofImg = toolContent.querySelector("img");
      proofDataUrl = proofImg ? proofImg.src : state.currentImage.image_url;
      label = "Forensic " + toolKey;
    }

    toolContent.classList.add("hidden");
    compareMount.classList.remove("hidden");

    let slider = state.activeSliders[toolKey];
    if (!slider) {
      slider = new ComparisonSlider(`compare-mount-${toolKey}`);
      state.activeSliders[toolKey] = slider;
    }
    slider.setImages(state.currentImage.image_url, proofDataUrl, label);
    slider.setPosition(50);

    state.comparingTools.add(toolKey);
    if (btn) {
      btn.classList.add("active");
      const span = btn.querySelector("span");
      if (span) span.textContent = "Exit Compare ✕";
    }
  } else {
    compareMount.classList.add("hidden");
    toolContent.classList.remove("hidden");
    state.comparingTools.delete(toolKey);
    if (btn) {
      btn.classList.remove("active");
      const span = btn.querySelector("span");
      if (span) span.textContent = "Compare ↔";
    }
  }
}

// ---------------------------------------------------------------------------
// 5. Client-Side Interactive Forensic Tools
// ---------------------------------------------------------------------------

function setupClientCanvasTools(imageUrl) {
  sourceImgElement = new Image();
  sourceImgElement.crossOrigin = "anonymous";
  sourceImgElement.onload = () => {
    initMagnifier();
    renderLevelSweep();
    renderLuminanceGradient();
    renderNoiseAnalysis();
    renderFastELA();
  };
  sourceImgElement.src = imageUrl;
}

// --- Magnifier & Loupe ---
function initMagnifier() {
  const canvas = document.getElementById("magnifier-canvas");
  const lens = document.getElementById("magnifier-lens");
  const lensCanvas = document.getElementById("lens-canvas");
  if (!canvas || !lens || !lensCanvas || !sourceImgElement) return;

  const w = Math.min(1000, sourceImgElement.naturalWidth);
  const scale = w / sourceImgElement.naturalWidth;
  const h = Math.round(sourceImgElement.naturalHeight * scale);

  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(sourceImgElement, 0, 0, w, h);

  const lensSize = 240;
  lens.style.width = `${lensSize}px`;
  lens.style.height = `${lensSize}px`;
  lensCanvas.width = lensSize;
  lensCanvas.height = lensSize;

  if (!state.magnifierLockPos) {
    state.magnifierLockPos = { mx: w / 2, my: h / 2 };
  }

  canvas.onmousemove = (e) => {
    const rect = canvas.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;

    if (!state.magnifierLocked) {
      state.magnifierLockPos = { mx, my };
      renderMagnifierLens(mx, my);
    } else {
      updateMagnifierHUD(mx, my);
    }
  };

  canvas.onmouseleave = () => {
    if (!state.magnifierLocked) {
      lens.classList.remove("active");
      const hud = document.getElementById("magnifier-hud");
      if (hud) hud.classList.add("hidden");
    }
  };

  canvas.onclick = (e) => {
    toggleMagnifierLock();
    const rect = canvas.getBoundingClientRect();
    state.magnifierLockPos = { mx: e.clientX - rect.left, my: e.clientY - rect.top };
    renderMagnifierLens(state.magnifierLockPos.mx, state.magnifierLockPos.my);
  };

  // Render initial center state
  renderMagnifierLens(state.magnifierLockPos.mx, state.magnifierLockPos.my);
}

function renderMagnifierLens(mx, my) {
  const canvas = document.getElementById("magnifier-canvas");
  const lens = document.getElementById("magnifier-lens");
  const lensCanvas = document.getElementById("lens-canvas");
  if (!canvas || !lens || !lensCanvas || !sourceImgElement) return;

  lens.classList.add("active");
  lens.style.left = `${mx}px`;
  lens.style.top = `${my}px`;

  const zoom = state.magnifierZoom || 4;
  const lCtx = lensCanvas.getContext("2d", { willReadFrequently: true });
  const lensW = lensCanvas.width;
  const lensH = lensCanvas.height;

  lCtx.imageSmoothingEnabled = false;
  lCtx.clearRect(0, 0, lensW, lensH);

  const srcBoxW = lensW / zoom;
  const srcBoxH = lensH / zoom;
  const sx = mx - srcBoxW / 2;
  const sy = my - srcBoxH / 2;

  lCtx.drawImage(canvas, sx, sy, srcBoxW, srcBoxH, 0, 0, lensW, lensH);

  // Apply enhancement filter
  if (state.magnifierEnhancement !== "none" && window.ForensicEngine) {
    const imgData = lCtx.getImageData(0, 0, lensW, lensH);
    if (state.magnifierEnhancement === "histeq") {
      window.ForensicEngine.equalizeRGB(imgData);
    } else if (state.magnifierEnhancement === "contrast") {
      window.ForensicEngine.autoContrast(imgData);
    } else if (state.magnifierEnhancement === "contrast-channel") {
      window.ForensicEngine.autoContrastByChannel(imgData);
    } else if (state.magnifierEnhancement === "edges") {
      window.ForensicEngine.laplacianEdges(imgData);
    } else if (state.magnifierEnhancement === "invert") {
      const d = imgData.data;
      for (let i = 0; i < d.length; i += 4) {
        d[i] = 255 - d[i];
        d[i + 1] = 255 - d[i + 1];
        d[i + 2] = 255 - d[i + 2];
      }
    }
    lCtx.putImageData(imgData, 0, 0);
  }

  updateMagnifierHUD(mx, my);
}

function updateMagnifierHUD(mx, my) {
  const canvas = document.getElementById("magnifier-canvas");
  const hud = document.getElementById("magnifier-hud");
  if (!canvas || !hud) return;

  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  const pixel = ctx.getImageData(Math.floor(mx), Math.floor(my), 1, 1).data;

  const r = pixel[0];
  const g = pixel[1];
  const b = pixel[2];
  const hex = `#${((1 << 24) + (r << 16) + (g << 8) + b).toString(16).slice(1).toUpperCase()}`;
  const luma = Math.round(0.2126 * r + 0.7152 * g + 0.0722 * b);

  document.getElementById("hud-hex").textContent = hex;
  document.getElementById("hud-coords").textContent = `X: ${Math.round(mx)}, Y: ${Math.round(my)}`;
  document.getElementById("hud-rgb").textContent = `RGB: ${r}, ${g}, ${b}`;
  document.getElementById("hud-luma").textContent = `Luminance: ${luma} (${Math.round((luma / 255) * 100)}%)`;
  document.getElementById("hud-color-swatch").style.backgroundColor = hex;
  document.getElementById("hud-zoom-tag").textContent = `${state.magnifierZoom}×`;

  hud.classList.remove("hidden");
}

function toggleMagnifierLock(explicitState) {
  state.magnifierLocked = explicitState !== undefined ? explicitState : !state.magnifierLocked;
  const lockIcon = document.getElementById("lock-icon");
  const lockLabel = document.getElementById("lock-label");
  const btn = document.getElementById("btn-toggle-lock");

  if (!btn) return;

  if (state.magnifierLocked) {
    btn.classList.add("bg-white", "text-black", "border-white");
    btn.classList.remove("bg-[#202024]", "text-zinc-300");
    if (lockLabel) lockLabel.textContent = "Locked";
    if (lockIcon) {
      lockIcon.innerHTML = `
        <svg class="w-3.5 h-3.5 text-black" fill="none" stroke="currentColor" stroke-width="2.5" viewBox="0 0 24 24">
          <path stroke-linecap="round" stroke-linejoin="round" d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z"/>
        </svg>
      `;
    }
  } else {
    btn.classList.remove("bg-white", "text-black", "border-white");
    btn.classList.add("bg-[#202024]", "text-zinc-300");
    if (lockLabel) lockLabel.textContent = "Free float";
    if (lockIcon) {
      lockIcon.innerHTML = `
        <svg class="w-3.5 h-3.5 text-zinc-400" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
          <path stroke-linecap="round" stroke-linejoin="round" d="M8 11V7a4 4 0 118 0m-4 8v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2z"/>
        </svg>
      `;
    }
  }
}

// --- Level Sweep Tool ---
function renderLevelSweep() {
  const canvas = document.getElementById("level-sweep-canvas");
  if (!canvas || !sourceImgElement || !window.ForensicEngine) return;

  const w = Math.min(1000, sourceImgElement.naturalWidth);
  const scale = w / sourceImgElement.naturalWidth;
  const h = Math.round(sourceImgElement.naturalHeight * scale);

  canvas.width = w;
  canvas.height = h;

  const off = document.createElement("canvas");
  off.width = w;
  off.height = h;
  const offCtx = off.getContext("2d", { willReadFrequently: true });
  offCtx.drawImage(sourceImgElement, 0, 0, w, h);
  const srcData = offCtx.getImageData(0, 0, w, h);

  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  const dstData = ctx.createImageData(w, h);

  window.ForensicEngine.processLevelSweep(
    srcData,
    dstData,
    state.levelSweepPos,
    state.levelSweepWidth
  );
  ctx.putImageData(dstData, 0, 0);

  renderHistogramPreview();
}

function renderHistogramPreview() {
  const hCanvas = document.getElementById("histogram-preview-canvas");
  if (!hCanvas || !sourceImgElement || !window.ForensicEngine) return;

  if (!state.cachedHistogram) {
    const off = document.createElement("canvas");
    off.width = 300;
    off.height = 300;
    const offCtx = off.getContext("2d", { willReadFrequently: true });
    offCtx.drawImage(sourceImgElement, 0, 0, 300, 300);
    const data = offCtx.getImageData(0, 0, 300, 300);
    state.cachedHistogram = window.ForensicEngine.computeLuminanceHistogram(data);
  }

  const ctx = hCanvas.getContext("2d");
  const w = hCanvas.width;
  const h = hCanvas.height;
  ctx.clearRect(0, 0, w, h);

  const hist = state.cachedHistogram;
  let maxCount = 1;
  for (let i = 0; i < 256; i++) {
    if (hist[i] > maxCount) maxCount = hist[i];
  }

  ctx.fillStyle = "#27272a";
  for (let x = 0; x < 256; x++) {
    const barH = Math.round((hist[x] / maxCount) * (h - 2));
    ctx.fillRect(x, h - barH, 1, barH);
  }

  // Active slice highlight
  const centerBin = Math.round(state.levelSweepPos * 255);
  const halfW = Math.round(state.levelSweepWidth / 2);
  const x1 = Math.max(0, centerBin - halfW);
  const x2 = Math.min(255, centerBin + halfW);

  ctx.fillStyle = "rgba(255, 255, 255, 0.4)";
  ctx.fillRect(x1, 0, x2 - x1, h);

  ctx.fillStyle = "#ffffff";
  ctx.fillRect(centerBin, 0, 1.5, h);
}

// --- Luminance Gradient ---
function renderLuminanceGradient() {
  const canvas = document.getElementById("luminance-canvas");
  if (!canvas || !sourceImgElement || !window.ForensicEngine) return;

  if (!sourceImgElement.complete || !sourceImgElement.naturalWidth) {
    sourceImgElement.onload = () => renderLuminanceGradient();
    return;
  }

  const naturalW = sourceImgElement.naturalWidth || sourceImgElement.width;
  const naturalH = sourceImgElement.naturalHeight || sourceImgElement.height;
  if (!naturalW || !naturalH) return;

  const w = Math.min(1000, naturalW);
  const scale = w / naturalW;
  const h = Math.round(naturalH * scale);

  canvas.width = w;
  canvas.height = h;

  const off = document.createElement("canvas");
  off.width = w;
  off.height = h;
  const offCtx = off.getContext("2d", { willReadFrequently: true });
  offCtx.drawImage(sourceImgElement, 0, 0, w, h);
  const srcData = offCtx.getImageData(0, 0, w, h);

  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  const dstData = ctx.createImageData(w, h);

  window.ForensicEngine.processLuminanceGradient(
    srcData,
    dstData,
    w,
    h,
    state.luminanceIntensity,
    true
  );
  ctx.putImageData(dstData, 0, 0);
}

// --- Noise Analysis ---
function renderNoiseAnalysis() {
  const canvas = document.getElementById("noise-canvas");
  if (!canvas || !sourceImgElement || !window.ForensicEngine) return;

  if (!sourceImgElement.complete || !sourceImgElement.naturalWidth) {
    sourceImgElement.onload = () => renderNoiseAnalysis();
    return;
  }

  const naturalW = sourceImgElement.naturalWidth || sourceImgElement.width;
  const naturalH = sourceImgElement.naturalHeight || sourceImgElement.height;
  if (!naturalW || !naturalH) return;

  const w = Math.min(1000, naturalW);
  const scale = w / naturalW;
  const h = Math.round(naturalH * scale);

  canvas.width = w;
  canvas.height = h;

  const off = document.createElement("canvas");
  off.width = w;
  off.height = h;
  const offCtx = off.getContext("2d", { willReadFrequently: true });
  offCtx.drawImage(sourceImgElement, 0, 0, w, h);
  const srcData = offCtx.getImageData(0, 0, w, h);

  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  const dstData = ctx.createImageData(w, h);

  window.ForensicEngine.processNoiseAnalysis(
    srcData,
    dstData,
    w,
    h,
    state.noiseAmplitude,
    state.noiseEqualize
  );
  ctx.putImageData(dstData, 0, 0);
}

// --- Fast ELA ---
async function renderFastELA() {
  const canvas = document.getElementById("ela-canvas");
  if (!canvas || !sourceImgElement || !window.ForensicEngine) return;

  const w = Math.min(1000, sourceImgElement.naturalWidth);
  const scale = w / sourceImgElement.naturalWidth;
  const h = Math.round(sourceImgElement.naturalHeight * scale);

  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(sourceImgElement, 0, 0, w, h);

  try {
    const elaCanvas = await window.ForensicEngine.processFastELA(
      canvas,
      state.elaQuality || 90,
      state.elaScale || 20
    );
    ctx.clearRect(0, 0, w, h);
    ctx.drawImage(elaCanvas, 0, 0, w, h);
  } catch (err) {
    console.warn("Fast ELA calculation error:", err);
  }
}

// --- Client Controls Listeners ---
function initClientToolControls() {
  // Magnifier Zoom segmented buttons
  document.querySelectorAll("[data-zoom]").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("[data-zoom]").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      state.magnifierZoom = parseInt(btn.dataset.zoom, 10);
      if (state.magnifierLockPos) {
        renderMagnifierLens(state.magnifierLockPos.mx, state.magnifierLockPos.my);
      }
    });
  });

  // Magnifier Filter select
  const filterSelect = document.getElementById("magnifier-enhancement-select");
  if (filterSelect) {
    filterSelect.addEventListener("change", (e) => {
      state.magnifierEnhancement = e.target.value;
      if (state.magnifierLockPos) {
        renderMagnifierLens(state.magnifierLockPos.mx, state.magnifierLockPos.my);
      }
    });
  }

  // Lock button
  const lockBtn = document.getElementById("btn-toggle-lock");
  if (lockBtn) {
    lockBtn.addEventListener("click", () => toggleMagnifierLock());
  }

  // Level sweep sliders
  const sweepPos = document.getElementById("sweep-pos-slider");
  const sweepWidth = document.getElementById("sweep-width-slider");
  if (sweepPos) {
    sweepPos.addEventListener("input", (e) => {
      state.levelSweepPos = parseFloat(e.target.value);
      document.getElementById("sweep-pos-val").textContent = state.levelSweepPos.toFixed(2);
      renderLevelSweep();
    });
  }
  if (sweepWidth) {
    sweepWidth.addEventListener("input", (e) => {
      state.levelSweepWidth = parseInt(e.target.value, 10);
      document.getElementById("sweep-width-val").textContent = state.levelSweepWidth;
      renderLevelSweep();
    });
  }

  // Level sweep canvas mousewheel
  const sweepCanvas = document.getElementById("level-sweep-canvas");
  if (sweepCanvas) {
    sweepCanvas.addEventListener("wheel", (e) => {
      e.preventDefault();
      const delta = e.deltaY > 0 ? -0.02 : 0.02;
      state.levelSweepPos = Math.max(0, Math.min(1, state.levelSweepPos + delta));
      if (sweepPos) sweepPos.value = state.levelSweepPos;
      document.getElementById("sweep-pos-val").textContent = state.levelSweepPos.toFixed(2);
      renderLevelSweep();
    }, { passive: false });
  }

  // Luminance Intensity presets and slider
  document.querySelectorAll(".lum-preset-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".lum-preset-btn").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      const val = parseFloat(btn.dataset.lum);
      state.luminanceIntensity = val;
      const slider = document.getElementById("luminance-intensity-slider");
      if (slider) slider.value = val;
      document.getElementById("luminance-intensity-val").textContent = val.toFixed(1);
      renderLuminanceGradient();
    });
  });

  const lumSlider = document.getElementById("luminance-intensity-slider");
  if (lumSlider) {
    lumSlider.addEventListener("input", (e) => {
      state.luminanceIntensity = parseFloat(e.target.value);
      document.getElementById("luminance-intensity-val").textContent = state.luminanceIntensity.toFixed(1);
      renderLuminanceGradient();
    });
  }

  // Noise Analysis slider and equalize checkbox
  const noiseSlider = document.getElementById("noise-amp-slider");
  if (noiseSlider) {
    noiseSlider.addEventListener("input", (e) => {
      state.noiseAmplitude = parseFloat(e.target.value);
      document.getElementById("noise-amp-val").textContent = `${state.noiseAmplitude.toFixed(1)}×`;
      renderNoiseAnalysis();
    });
  }

  const noiseEq = document.getElementById("noise-equalize-check");
  if (noiseEq) {
    noiseEq.addEventListener("change", (e) => {
      state.noiseEqualize = e.target.checked;
      renderNoiseAnalysis();
    });
  }

  // ELA Quality buttons and scale slider
  document.querySelectorAll(".ela-quality-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".ela-quality-btn").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      state.elaQuality = parseInt(btn.dataset.quality, 10);
      renderFastELA();
    });
  });

  const elaSlider = document.getElementById("ela-scale-slider");
  if (elaSlider) {
    elaSlider.addEventListener("input", (e) => {
      state.elaScale = parseInt(e.target.value, 10);
      document.getElementById("ela-scale-val").textContent = `${state.elaScale}×`;
      renderFastELA();
    });
  }

  // Run full analysis button in right sidebar
  const runBtn = document.getElementById("btn-run-all");
  if (runBtn) {
    runBtn.addEventListener("click", () => runAnalysisSuite("all"));
  }
}

// ---------------------------------------------------------------------------
// 6. Search & Filters (EXIF & Strings)
// ---------------------------------------------------------------------------

function initSearchFilters() {
  const exifSearch = document.getElementById("exif-search-input");
  if (exifSearch) {
    exifSearch.addEventListener("input", (e) => {
      const q = e.target.value.toLowerCase().trim();
      const rows = document.querySelectorAll("#raw-metadata-tbody tr");
      rows.forEach((row) => {
        const text = row.textContent.toLowerCase();
        row.style.display = text.includes(q) ? "" : "none";
      });
    });
  }

  const stringsSearch = document.getElementById("strings-search-input");
  if (stringsSearch) {
    stringsSearch.addEventListener("input", (e) => {
      const q = e.target.value.toLowerCase().trim();
      const rows = document.querySelectorAll("#strings-tbody tr");
      rows.forEach((row) => {
        const text = row.textContent.toLowerCase();
        row.style.display = text.includes(q) ? "" : "none";
      });
    });
  }
}

// ---------------------------------------------------------------------------
// 7. Full Analysis Pipeline & Polling
// ---------------------------------------------------------------------------

async function runAnalysisSuite(moduleKey = "all") {
  if (!state.currentImage) {
    alert("Please upload or select an image from the top ribbon first.");
    return;
  }

  // Ribbon progress & status indicators
  const ribbonProgress = document.getElementById("ribbon-progress-container");
  const ribbonPct = document.getElementById("ribbon-progress-pct");
  const statusEl = document.getElementById("system-status-text");
  const runBtn = document.getElementById("btn-run-all");

  if (ribbonProgress) ribbonProgress.classList.remove("hidden");
  if (ribbonPct) ribbonPct.textContent = "0%";
  if (statusEl) statusEl.textContent = "Initiating full inspection...";
  if (runBtn) {
    runBtn.disabled = true;
    runBtn.innerHTML = `
      <svg class="w-3.5 h-3.5 animate-spin" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4"></circle>
        <path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
      </svg>
      <span>Inspecting...</span>
    `;
  }

  // Auto-detect references in current session
  const compareItem = state.sessionImages.find((i) => i.role === "compare");
  const prnuItems = state.sessionImages.filter((i) => i.role === "prnu");

  try {
    const res = await fetch("/api/analyze", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        image_path: state.currentImage.image_path,
        session_id: state.currentImage.session_id,
        module: moduleKey,
        options: {
          compare: compareItem ? compareItem.image_path : null,
          reference: prnuItems.length > 0 ? prnuItems.map((i) => i.image_path) : null,
        },
      }),
    });
    if (!res.ok) throw new Error("Failed to initiate analysis suite");
    const data = await res.json();
    state.currentTaskId = data.task_id;

    if (state.pollTimer) clearInterval(state.pollTimer);
    state.pollTimer = setInterval(pollAnalysisStatus, 800);
  } catch (err) {
    alert("Analysis suite error: " + err.message);
    if (ribbonProgress) ribbonProgress.classList.add("hidden");
    if (statusEl) statusEl.textContent = "Ready";
    if (runBtn) {
      runBtn.disabled = false;
      runBtn.innerHTML = `
        <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" stroke-width="2.5" viewBox="0 0 24 24">
          <path stroke-linecap="round" stroke-linejoin="round" d="M14.752 11.168l-3.197-2.132A1 1 0 0010 9.87v4.263a1 1 0 001.555.832l3.197-2.132a1 1 0 000-1.664z"/>
          <path stroke-linecap="round" stroke-linejoin="round" d="M21 12a9 9 0 11-18 0 9 9 0 0118 0z"/>
        </svg>
        <span>Run full inspection</span>
      `;
    }
  }
}

async function pollAnalysisStatus() {
  if (!state.currentTaskId) return;

  try {
    const res = await fetch(`/api/analysis/${state.currentTaskId}/status`);
    if (!res.ok) throw new Error("Status check failed");
    const task = await res.json();

    const ribbonPct = document.getElementById("ribbon-progress-pct");
    const statusEl = document.getElementById("system-status-text");

    if (ribbonPct) ribbonPct.textContent = `${task.progress_pct}%`;
    if (statusEl) statusEl.textContent = task.current_step;

    if (task.analyses) {
      updateLeftSidebarAlerts(task.analyses);
      renderDeepDiveModules(task.analyses);
      renderSelectedTechniqueFindings(state.activeTab);
    }

    if (task.status === "completed" || task.status === "failed") {
      clearInterval(state.pollTimer);
      state.pollTimer = null;

      const ribbonProgress = document.getElementById("ribbon-progress-container");
      const runBtn = document.getElementById("btn-run-all");
      if (ribbonProgress) ribbonProgress.classList.add("hidden");
      if (statusEl) statusEl.textContent = task.status === "completed" ? "Inspection Complete" : "Inspection Failed";
      if (runBtn) {
        runBtn.disabled = false;
        runBtn.innerHTML = `
          <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" stroke-width="2.5" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" d="M14.752 11.168l-3.197-2.132A1 1 0 0010 9.87v4.263a1 1 0 001.555.832l3.197-2.132a1 1 0 000-1.664z"/>
            <path stroke-linecap="round" stroke-linejoin="round" d="M21 12a9 9 0 11-18 0 9 9 0 0118 0z"/>
          </svg>
          <span>Run full inspection</span>
        `;
      }

      await fetchFullResults();
    }
  } catch (err) {
    console.error("Polling error:", err);
  }
}

async function fetchFullResults() {
  try {
    const res = await fetch(`/api/analysis/${state.currentTaskId}/results`);
    const data = await res.json();
    state.analysisResults = data;

    updateLeftSidebarAlerts(data.analyses || {});
    renderDeepDiveModules(data.analyses || {});
    renderSelectedTechniqueFindings(state.activeTab);
    renderExportTab(data);
  } catch (err) {
    console.error("Results fetch error:", err);
  }
}

async function runSingleTechnique(moduleKey, event) {
  if (event) {
    event.stopPropagation();
  }

  if (!state.currentImage) {
    alert("Please upload or select an image from the top ribbon first.");
    return;
  }

  // Switch to the relevant tab
  const tabMap = {
    metadata: "tab-metadata",
    ela: "tab-ela",
    keypoint: "tab-keypoint",
    prnu: "tab-prnu",
    shadow: "tab-shadow",
    statistical: "tab-statistical",
  };
  if (tabMap[moduleKey] && state.activeTab !== tabMap[moduleKey]) {
    switchTab(tabMap[moduleKey]);
  }

  const statusEl = document.getElementById("system-status-text");
  if (statusEl) statusEl.textContent = `Analyzing ${moduleKey}...`;

  const runBtn = event?.currentTarget;
  if (runBtn) {
    runBtn.style.opacity = "0.5";
    runBtn.style.pointerEvents = "none";
  }

  const compareItem = state.sessionImages.find((i) => i.role === "compare");
  const prnuItems = state.sessionImages.filter((i) => i.role === "prnu");

  try {
    const res = await fetch("/api/analyze", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        image_path: state.currentImage.image_path,
        session_id: state.currentImage.session_id,
        module: moduleKey,
        options: {
          compare: compareItem ? compareItem.image_path : null,
          reference: prnuItems.length > 0 ? prnuItems.map((i) => i.image_path) : null,
        },
      }),
    });
    if (!res.ok) throw new Error("Failed to start analysis for " + moduleKey);
    const data = await res.json();
    const taskId = data.task_id;

    // Poll until this single module analysis completes
    await pollSingleTaskUntilDone(taskId, moduleKey);
  } catch (err) {
    alert("Single technique error: " + err.message);
  } finally {
    if (runBtn) {
      runBtn.style.opacity = "";
      runBtn.style.pointerEvents = "";
    }
    if (statusEl) statusEl.textContent = "Ready";
  }
}

async function pollSingleTaskUntilDone(taskId, moduleKey) {
  let done = false;
  let attempts = 0;
  while (!done && attempts < 80) {
    attempts++;
    await new Promise((r) => setTimeout(r, 600));
    try {
      const res = await fetch(`/api/analysis/${taskId}/status`);
      if (!res.ok) break;
      const task = await res.json();
      if (task.status === "completed" || task.status === "failed") {
        done = true;
        const resFull = await fetch(`/api/analysis/${taskId}/results`);
        const fullData = await resFull.json();
        if (!state.analysisResults) {
          state.analysisResults = { analyses: {} };
        }
        if (!state.analysisResults.analyses) {
          state.analysisResults.analyses = {};
        }
        if (fullData.analyses && fullData.analyses[moduleKey]) {
          state.analysisResults.analyses[moduleKey] = fullData.analyses[moduleKey];
        }
        updateLeftSidebarAlerts(state.analysisResults.analyses);
        renderDeepDiveModules(state.analysisResults.analyses);
        renderSelectedTechniqueFindings(state.activeTab);
      }
    } catch (e) {
      console.error(e);
      break;
    }
  }
}

function updateLeftSidebarAlerts(analyses) {
  if (!analyses) analyses = {};
  const MODULE_KEYS = ["metadata", "ela", "keypoint", "prnu", "shadow", "statistical"];
  let totalAlerts = 0;

  MODULE_KEYS.forEach((key) => {
    const badgeEl = document.getElementById(`badge-nav-${key}`);
    const entry = analyses[key];
    if (!badgeEl) return;

    if (!entry) {
      badgeEl.className = "nav-tab-badge hidden";
      badgeEl.textContent = "";
      return;
    }

    badgeEl.classList.remove("hidden");
    if (entry.is_positive) {
      totalAlerts++;
      badgeEl.className = "nav-tab-badge badge-positive";
      badgeEl.textContent = "ALERT";
    } else if (
      entry.verdict === "NO_TAMPER_SIGNAL" ||
      entry.verdict === "CONSISTENT" ||
      entry.verdict === "SAME_SOURCE" ||
      entry.verdict === "NORMAL_STATISTICS"
    ) {
      badgeEl.className = "nav-tab-badge badge-clean";
      badgeEl.textContent = "CLEAN";
    } else if (entry.verdict === "INCONCLUSIVE" || entry.verdict === "INSUFFICIENT_REFERENCE") {
      badgeEl.className = "nav-tab-badge badge-neutral";
      badgeEl.textContent = "INCONC";
    } else {
      badgeEl.className = "nav-tab-badge badge-warning";
      badgeEl.textContent = entry.verdict || "WARN";
    }
  });

  const sidebarAlertPill = document.getElementById("sidebar-alert-pill");
  if (sidebarAlertPill) {
    sidebarAlertPill.textContent = `${totalAlerts} alert${totalAlerts === 1 ? "" : "s"}`;
    sidebarAlertPill.className = totalAlerts > 0
      ? "text-[10px] font-mono px-2 py-0.5 rounded bg-rose-500/15 text-rose-300 border border-rose-500/30 font-semibold"
      : "text-[10px] font-mono px-2 py-0.5 rounded bg-[#202024] text-zinc-400";
  }
}

function renderDeepDiveModules(analyses) {
  if (!analyses) return;

  // 1. Metadata Proofs in Tab 1
  const meta = analyses.metadata;
  if (meta && meta.evidence_files && meta.evidence_files.length > 0) {
    const proofContainer = document.getElementById("metadata-proof-container");
    const proofGallery = document.getElementById("metadata-proof-gallery");
    if (proofGallery) {
      proofGallery.innerHTML = "";
      meta.evidence_files.forEach((ef) => {
        proofGallery.appendChild(createEvidenceCard(ef, "Thumbnail vs Pixels", "metadata"));
      });
      if (proofContainer) proofContainer.classList.remove("hidden");
    }
  }

  // 2. ELA Proofs in Tab 6
  const ela = analyses.ela;
  if (ela && ela.evidence_files && ela.evidence_files.length > 0) {
    const proofDiv = document.getElementById("ela-evidence-proof");
    const proofGallery = document.getElementById("ela-proof-gallery");
    if (proofGallery) {
      proofGallery.innerHTML = "";
      ela.evidence_files.forEach((ef) => {
        proofGallery.appendChild(createEvidenceCard(ef, "ELA Anomaly Map", "ela"));
      });
      if (proofDiv) proofDiv.classList.remove("hidden");
    }
  }

  // 3. Keypoint Matching Proofs in Tab 7
  const kp = analyses.keypoint;
  if (kp && kp.evidence_files && kp.evidence_files.length > 0) {
    const gallery = document.getElementById("keypoint-evidence-gallery");
    if (gallery) {
      gallery.innerHTML = "";
      kp.evidence_files.forEach((ef) => {
        gallery.appendChild(createEvidenceCard(ef, "SIFT Match Map", "keypoint"));
      });
    }
  }

  // 4. PRNU Sensor Fingerprint Proofs in Tab 8
  const prnu = analyses.prnu;
  if (prnu && prnu.evidence_files && prnu.evidence_files.length > 0) {
    const gallery = document.getElementById("prnu-evidence-gallery");
    if (gallery) {
      gallery.innerHTML = "";
      prnu.evidence_files.forEach((ef) => {
        gallery.appendChild(createEvidenceCard(ef, "PRNU Sensor Fingerprint", "prnu"));
      });
    }
  }

  // 5. Shadow & Solar Proofs in Tab 9
  const shadow = analyses.shadow;
  if (shadow && shadow.evidence_files && shadow.evidence_files.length > 0) {
    const gallery = document.getElementById("shadow-evidence-gallery");
    if (gallery) {
      gallery.innerHTML = "";
      shadow.evidence_files.forEach((ef) => {
        gallery.appendChild(createEvidenceCard(ef, "Shadow Geometry & Rose Plot", "shadow"));
      });
    }
  }

  // 6. Statistical & 2D FFT Proofs in Tab 10
  const stat = analyses.statistical;
  if (stat && stat.evidence_files && stat.evidence_files.length > 0) {
    const gallery = document.getElementById("statistical-evidence-gallery");
    if (gallery) {
      gallery.innerHTML = "";
      stat.evidence_files.forEach((ef) => {
        gallery.appendChild(createEvidenceCard(ef, "Statistical Spectrum", "statistical"));
      });
    }
  }
}

function renderSelectedTechniqueFindings(tabId) {
  const titleEl = document.getElementById("findings-selected-title");
  const badgeEl = document.getElementById("findings-selected-badge");
  const bodyEl = document.getElementById("findings-detail-body");
  if (!bodyEl) return;

  const currentTab = tabId || state.activeTab;

  const TECHNIQUE_INFO = {
    "tab-metadata": {
      key: "metadata",
      title: "Exif & Metadata Integrity",
      type: "engine",
      desc: "Scans embedded Exif, XMP, and IPTC structures for editing software artifacts, timestamp anomalies, missing GPS metadata, and disparities between embedded thumbnails and primary raster pixels.",
    },
    "tab-magnifier": {
      key: "magnifier",
      title: "Forensic Magnifier",
      type: "interactive",
      desc: "Pixel-level loupe with multi-scale magnification (2x–16x) and enhancement filters (Laplacian edge, auto-contrast) to scrutinize resampling grids, boundary blur, and compression seams.",
    },
    "tab-level-sweep": {
      key: "level-sweep",
      title: "Level Sweep",
      type: "interactive",
      desc: "Sweeps narrow luminance slices across the tonal spectrum to isolate high-frequency noise discrepancies, clone borders, and hidden gradients in highlights or shadows.",
    },
    "tab-luminance": {
      key: "luminance",
      title: "Luminance Gradient",
      type: "interactive",
      desc: "Approximates surface normal vectors from luminance derivatives. Real-world surfaces facing the same light source must exhibit coherent directional gradients.",
    },
    "tab-noise": {
      key: "noise",
      title: "Noise Residual",
      type: "interactive",
      desc: "Applies a 1D median filter to subtract underlying image structure, exposing sensor pattern noise. Spliced objects frequently exhibit inconsistent noise grain density.",
    },
    "tab-ela": {
      key: "ela",
      title: "Error Level Analysis",
      type: "engine",
      desc: "Resaves the image at calibrated quality levels to compute block-level compression error residuals. Modified regions display distinct error rates compared to original pixels.",
    },
    "tab-keypoint": {
      key: "keypoint",
      title: "SIFT Copy-Move",
      type: "engine",
      desc: "Computes Scale-Invariant Feature Transform keypoints and clusters displacement vectors to detect cloned, rotated, or scaled regions inside the same frame.",
    },
    "tab-prnu": {
      key: "prnu",
      title: "PRNU Sensor Fingerprint",
      type: "engine",
      desc: "Extracts Photo-Response Non-Uniformity noise patterns caused by physical sensor manufacturing imperfections to verify camera provenance or identify spliced regions.",
    },
    "tab-shadow": {
      key: "shadow",
      title: "Shadow & Solar Geometry",
      type: "engine",
      desc: "Calculates the astronomical solar azimuth from Exif timestamp and GPS coordinates, and compares it against cast shadow projection vectors in the scene.",
    },
    "tab-statistical": {
      key: "statistical",
      title: "Statistical & 2D FFT",
      type: "engine",
      desc: "Analyzes RGB channel distributions, Benford's Law conformance, 8x8 DCT grid blockiness, and 2D Fourier power spectra to detect periodic resampling artifacts.",
    },
    "tab-strings": {
      key: "strings",
      title: "Strings & Hashes",
      type: "dossier",
      desc: "Extracts printable ASCII / Unicode string sequences from binary headers to reveal editing signatures (Photoshop, GIMP, Canva) and computes SHA256 cryptographic digests.",
    },
    "tab-export": {
      key: "export",
      title: "Export Report",
      type: "dossier",
      desc: "Compiles all technical findings, verdicts, metrics, and evidence references into a court-ready Markdown dossier or structured JSON report.",
    },
  };

  const tech = TECHNIQUE_INFO[currentTab] || {
    key: "unknown",
    title: "Technique Findings",
    type: "unknown",
    desc: "Inspect the selected forensic technique.",
  };

  if (titleEl) titleEl.textContent = tech.title;

  // Case 1: Engine Technique (Metadata, ELA, Keypoint, PRNU, Shadow, Statistical)
  if (tech.type === "engine") {
    const analysis = state.analysisResults?.analyses?.[tech.key];

    if (!analysis) {
      if (badgeEl) {
        badgeEl.textContent = "Awaiting Run";
        badgeEl.className = "text-[10px] px-2 py-0.5 rounded font-mono bg-[#202024] text-zinc-400";
      }

      bodyEl.innerHTML = `
        <div class="findings-detail-card">
          <div class="findings-card-title">Technique Overview</div>
          <p class="text-xs text-zinc-300 leading-relaxed">${escapeHtml(tech.desc)}</p>
          <div class="pt-2">
            <button class="findings-btn-run" onclick="runSingleTechnique('${tech.key}', event)">
              <svg class="w-3 h-3" fill="currentColor" viewBox="0 0 24 24"><polygon points="6,4 20,12 6,20"></polygon></svg>
              <span>Run ${escapeHtml(tech.title)}</span>
            </button>
          </div>
        </div>

        <div class="findings-detail-card">
          <div class="findings-card-title">Inspection Target</div>
          <div class="text-xs font-mono text-zinc-300 truncate">${state.currentImage ? escapeHtml(state.currentImage.filename) : "No image selected"}</div>
          <div class="text-[10px] text-zinc-500 font-mono mt-1">Click Run above or use ▶ in the left sidebar to execute this analysis independently.</div>
        </div>
      `;
      return;
    }

    // Engine HAS run! Render deep technical telemetry & findings
    let badgeClass = "badge-neutral";
    if (analysis.is_positive) {
      badgeClass = "badge-positive";
    } else if (
      analysis.verdict === "NO_TAMPER_SIGNAL" ||
      analysis.verdict === "CONSISTENT" ||
      analysis.verdict === "SAME_SOURCE" ||
      analysis.verdict === "NORMAL_STATISTICS"
    ) {
      badgeClass = "badge-clean";
    } else if (analysis.verdict === "INCONCLUSIVE" || analysis.verdict === "INSUFFICIENT_REFERENCE") {
      badgeClass = "badge-neutral";
    } else {
      badgeClass = "badge-warning";
    }

    if (badgeEl) {
      badgeEl.textContent = analysis.verdict;
      badgeEl.className = `text-[10px] px-2 py-0.5 rounded font-mono ${badgeClass}`;
    }

    // Build metric boxes
    const metricsHtml = `
      <div class="findings-metric-grid">
        <div class="findings-metric-box">
          <span class="findings-metric-label">Verdict</span>
          <span class="findings-metric-value ${analysis.is_positive ? "text-rose-400 font-bold" : "text-zinc-200"}">${escapeHtml(analysis.verdict)}</span>
        </div>
        <div class="findings-metric-box">
          <span class="findings-metric-label">Confidence</span>
          <span class="findings-metric-value text-zinc-300 capitalize">${escapeHtml(analysis.confidence || "normal")}</span>
        </div>
        <div class="findings-metric-box">
          <span class="findings-metric-label">Execution Time</span>
          <span class="findings-metric-value text-zinc-300">${analysis.seconds ? analysis.seconds + "s" : "< 1s"}</span>
        </div>
        <div class="findings-metric-box">
          <span class="findings-metric-label">Signal Status</span>
          <span class="findings-metric-value ${analysis.is_positive ? "text-rose-400" : "text-emerald-400"}">${analysis.is_positive ? "Tamper Signal" : "Clean / Consistent"}</span>
        </div>
      </div>
    `;

    // Build findings bullets
    const findingsList = (analysis.findings && analysis.findings.length > 0)
      ? analysis.findings.map((f) => `<div class="findings-bullet-item ${analysis.is_positive ? "positive" : ""}">${escapeHtml(f)}</div>`).join("")
      : `<div class="text-xs text-zinc-500 font-mono">No localized anomalies or tampering indicators detected.</div>`;

    // Build limitations bullets
    const limitationsList = (analysis.limitations && analysis.limitations.length > 0)
      ? analysis.limitations.map((l) => `<div class="findings-bullet-item">${escapeHtml(l)}</div>`).join("")
      : `<div class="text-xs text-zinc-500 font-mono">Standard forensic tolerance applied.</div>`;

    // Build proof thumbnails
    let proofsHtml = "";
    if (analysis.evidence_files && analysis.evidence_files.length > 0) {
      proofsHtml = `
        <div class="findings-detail-card">
          <div class="findings-card-title">
            <span>Evidence Proofs (${analysis.evidence_files.length})</span>
            <span class="text-[9px] text-zinc-500">Click to enlarge</span>
          </div>
          <div class="findings-proof-grid">
            ${analysis.evidence_files.map((ef) => `
              <div class="findings-proof-thumb-card" onclick="openLightbox('${ef.url}', '${escapeHtml(ef.name)}', '${escapeHtml(tech.title)}')">
                <img src="${ef.url}" alt="${escapeHtml(ef.name)}" class="findings-proof-thumb-img" />
                <span class="findings-proof-thumb-title" title="${escapeHtml(ef.name)}">${escapeHtml(ef.name)}</span>
              </div>
            `).join("")}
          </div>
        </div>
      `;
    }

    bodyEl.innerHTML = `
      <div class="findings-detail-card">
        <div class="findings-card-title">Executive Telemetry</div>
        ${metricsHtml}
      </div>

      <div class="findings-detail-card">
        <div class="findings-card-title">Technical Findings</div>
        <div class="findings-bullet-list">
          ${findingsList}
        </div>
      </div>

      <div class="findings-detail-card">
        <div class="findings-card-title">Methodology & Limitations</div>
        <div class="findings-bullet-list">
          ${limitationsList}
        </div>
      </div>

      ${proofsHtml}

      <div class="pt-1">
        <button class="findings-btn-run" onclick="runSingleTechnique('${tech.key}', event)">
          <svg class="w-3 h-3" fill="currentColor" viewBox="0 0 24 24"><polygon points="6,4 20,12 6,20"></polygon></svg>
          <span>Re-analyze ${escapeHtml(tech.title)}</span>
        </button>
      </div>
    `;
    return;
  }

  // Case 2: Interactive Canvas Tool (Magnifier, Level Sweep, Luminance, Noise)
  if (tech.type === "interactive") {
    if (badgeEl) {
      badgeEl.textContent = "Live Inspection";
      badgeEl.className = "text-[10px] px-2 py-0.5 rounded font-mono bg-[#202024] text-zinc-300";
    }

    let toolTelemetryHtml = "";
    if (tech.key === "magnifier") {
      toolTelemetryHtml = `
        <div class="findings-metric-grid">
          <div class="findings-metric-box">
            <span class="findings-metric-label">Magnification</span>
            <span class="findings-metric-value text-white">${state.magnifierZoom}×</span>
          </div>
          <div class="findings-metric-box">
            <span class="findings-metric-label">Filter Mode</span>
            <span class="findings-metric-value text-zinc-300 capitalize">${escapeHtml(state.magnifierEnhancement)}</span>
          </div>
          <div class="findings-metric-box">
            <span class="findings-metric-label">Loupe Lock</span>
            <span class="findings-metric-value ${state.magnifierLocked ? "text-amber-400 font-bold" : "text-zinc-400"}">${state.magnifierLocked ? "LOCKED (L)" : "UNLOCKED"}</span>
          </div>
          <div class="findings-metric-box">
            <span class="findings-metric-label">Loupe Diameter</span>
            <span class="findings-metric-value text-zinc-300">240 px</span>
          </div>
        </div>
      `;
    } else if (tech.key === "level-sweep") {
      toolTelemetryHtml = `
        <div class="findings-metric-grid">
          <div class="findings-metric-box">
            <span class="findings-metric-label">Slice Position</span>
            <span class="findings-metric-value text-white">${state.levelSweepPos}</span>
          </div>
          <div class="findings-metric-box">
            <span class="findings-metric-label">Window Width</span>
            <span class="findings-metric-value text-zinc-300">${state.levelSweepWidth} / 255</span>
          </div>
        </div>
      `;
    } else if (tech.key === "luminance") {
      toolTelemetryHtml = `
        <div class="findings-metric-grid">
          <div class="findings-metric-box">
            <span class="findings-metric-label">Gradient Gain</span>
            <span class="findings-metric-value text-white">${state.luminanceIntensity}×</span>
          </div>
          <div class="findings-metric-box">
            <span class="findings-metric-label">Sobel Kernel</span>
            <span class="findings-metric-value text-zinc-300">3×3 Convolution</span>
          </div>
        </div>
      `;
    } else if (tech.key === "noise") {
      toolTelemetryHtml = `
        <div class="findings-metric-grid">
          <div class="findings-metric-box">
            <span class="findings-metric-label">Residual Gain</span>
            <span class="findings-metric-value text-white">${state.noiseAmplitude}×</span>
          </div>
          <div class="findings-metric-box">
            <span class="findings-metric-label">Equalization</span>
            <span class="findings-metric-value text-zinc-300">${state.noiseEqualize ? "Enabled" : "Disabled"}</span>
          </div>
        </div>
      `;
    }

    bodyEl.innerHTML = `
      <div class="findings-detail-card">
        <div class="findings-card-title">Live Parameters</div>
        ${toolTelemetryHtml}
      </div>

      <div class="findings-detail-card">
        <div class="findings-card-title">Diagnostic Objective</div>
        <p class="text-xs text-zinc-300 leading-relaxed">${escapeHtml(tech.desc)}</p>
      </div>

      <div class="findings-detail-card">
        <div class="findings-card-title">Interactive Controls</div>
        <div class="text-[11px] text-zinc-400 space-y-1.5">
          <div>• Use the sub-toolbar at the top of the canvas to adjust sensitivity.</div>
          <div>• Click <strong class="text-white">Compare ↔</strong> in the top-right of the workspace to wipe against the original image.</div>
          ${tech.key === "magnifier" ? `<div>• Press <kbd class="px-1 py-0.5 rounded bg-zinc-800 border border-zinc-700 text-white font-mono text-[10px]">L</kbd> to lock or unlock the floating loupe on a specific point of interest.</div>` : ""}
        </div>
      </div>
    `;
    return;
  }

  // Case 3: Strings & Dossier
  if (tech.isStrings) {
    const s = state.stringsData || {};
    if (badgeEl) {
      badgeEl.textContent = `${s.flagged_count || 0} Flagged`;
      badgeEl.className = s.flagged_count > 0 ? "text-[10px] px-2 py-0.5 rounded font-mono badge-warning" : "text-[10px] px-2 py-0.5 rounded font-mono badge-clean";
    }

    bodyEl.innerHTML = `
      <div class="findings-detail-card">
        <div class="findings-card-title">String Extraction Telemetry</div>
        <div class="findings-metric-grid">
          <div class="findings-metric-box">
            <span class="findings-metric-label">Total Strings</span>
            <span class="findings-metric-value text-white">${s.total_extracted || 0}</span>
          </div>
          <div class="findings-metric-box">
            <span class="findings-metric-label">Flagged Indicators</span>
            <span class="findings-metric-value ${s.flagged_count > 0 ? "text-amber-400 font-bold" : "text-emerald-400"}">${s.flagged_count || 0}</span>
          </div>
        </div>
      </div>

      <div class="findings-detail-card">
        <div class="findings-card-title">Suspicious Indicators Checked</div>
        <div class="text-xs text-zinc-300 space-y-1">
          <div>• Image editing software signatures (Photoshop, GIMP, Canva, Paint.NET)</div>
          <div>• Artificial Intelligence & Generative markers (DALL-E, Midjourney, Stable Diffusion)</div>
          <div>• Embedded URLs, domains, and suspicious binary scripts</div>
        </div>
      </div>
    `;
    return;
  }

  // Case 4: Export Report Dossier
  if (tech.isExport) {
    if (badgeEl) {
      badgeEl.textContent = state.analysisResults ? "Dossier Ready" : "Awaiting Suite";
      badgeEl.className = "text-[10px] px-2 py-0.5 rounded font-mono bg-[#202024] text-zinc-400";
    }

    bodyEl.innerHTML = `
      <div class="findings-detail-card">
        <div class="findings-card-title">Export Options</div>
        <p class="text-xs text-zinc-300 leading-relaxed">${escapeHtml(tech.desc)}</p>
      </div>

      <div class="findings-detail-card">
        <div class="findings-card-title">Included Artifacts</div>
        <div class="text-xs text-zinc-400 space-y-1 font-mono">
          <div>✓ Multi-engine forensic verdicts & confidence</div>
          <div>✓ Technical findings & detection limitations</div>
          <div>✓ Hash signatures & provenance audit logs</div>
          <div>✓ Contact sheet & proof references</div>
        </div>
      </div>
    `;
  }
}

function createEvidenceCard(ef, category, toolKey) {
  const div = document.createElement("div");
  div.className = "rounded-lg border border-white/10 bg-[#101014] p-3 hover:border-zinc-700 transition flex flex-col justify-between";
  const safeName = escapeHtml(ef.name);
  const safeUrl = ef.url;
  const safeCat = escapeHtml(category);

  div.innerHTML = `
    <div>
      <div class="flex items-center justify-between mb-2">
        <span class="text-xs font-mono font-medium text-zinc-300 truncate max-w-[180px]" title="${safeName}">${safeName}</span>
        <button class="text-[11px] text-zinc-400 hover:text-white font-mono transition" onclick="compareProofWithOriginal('${safeUrl}', '${safeName}', '${toolKey}')">Compare ↔</button>
      </div>
      <img src="${safeUrl}" alt="${safeName}" class="w-full h-44 object-contain rounded bg-black/40 border border-white/10 mb-2 hover:scale-[1.01] transition cursor-pointer" onclick="openLightbox('${safeUrl}', '${safeName}', '${safeCat}')" />
    </div>
    <div class="text-[10px] text-zinc-500 font-mono flex items-center justify-between">
      <span>${safeCat}</span>
      <div class="flex items-center gap-2">
        <button class="text-zinc-400 hover:text-white hover:underline" onclick="openLightbox('${safeUrl}', '${safeName}', '${safeCat}')">Enlarge ⤢</button>
        <a href="${safeUrl}" download="${safeName}" class="hover:text-zinc-300 transition">Download ↓</a>
      </div>
    </div>
  `;
  return div;
}

function compareProofWithOriginal(proofUrl, label, toolKey) {
  if (!state.currentImage) return;

  const compareMount = document.getElementById(`compare-mount-${toolKey}`);
  const toolContent = document.getElementById(`tool-content-${toolKey}`);
  const btn = document.querySelector(`.btn-toggle-compare[data-tool="${toolKey}"]`);

  if (compareMount && toolContent) {
    toolContent.classList.add("hidden");
    compareMount.classList.remove("hidden");

    let slider = state.activeSliders[toolKey];
    if (!slider) {
      slider = new ComparisonSlider(`compare-mount-${toolKey}`);
      state.activeSliders[toolKey] = slider;
    }
    slider.setImages(state.currentImage.image_url, proofUrl, label);
    slider.setPosition(50);
    state.comparingTools.add(toolKey);

    if (btn) {
      btn.classList.add("active");
      const span = btn.querySelector("span");
      if (span) span.textContent = "Exit Compare ✕";
    }
  }
}

// ---------------------------------------------------------------------------
// 9. Metadata & Strings Inspectors
// ---------------------------------------------------------------------------

function renderQuickMetadata(meta) {
  const container = document.getElementById("quick-metadata-tbody");
  if (!container) return;

  container.innerHTML = "";
  const rows = [
    ["Capture Device / Camera", meta.camera || "Not recorded in EXIF"],
    ["Editing Software Tag", meta.software ? `<span class="text-rose-400 font-semibold">${escapeHtml(meta.software)}</span>` : "None declared"],
    ["Date / Time Original", meta.date_original || "Absent"],
    ["Date / Time Modified", meta.date_modified || "Absent"],
    ["GPS Coordinates", meta.has_gps ? `<span class="text-emerald-400 font-mono">${escapeHtml(meta.gps.formatted)}</span>` : "No GPS geotags"],
    ["Image Dimensions", meta.dimensions ? `${meta.dimensions.width} × ${meta.dimensions.height} px (${meta.dimensions.channels} ch)` : "-"],
    ["File Size", meta.size_bytes ? `${(meta.size_bytes / 1024).toFixed(1)} KB` : "-"],
  ];

  rows.forEach(([k, v]) => {
    const tr = document.createElement("tr");
    tr.className = "border-b border-zinc-800/40 text-xs";
    tr.innerHTML = `
      <td class="py-2.5 px-3 font-medium text-zinc-400">${k}</td>
      <td class="py-2.5 px-3 text-zinc-200 font-mono">${v}</td>
    `;
    container.appendChild(tr);
  });
}

function renderRawMetadataTable(rawTags) {
  const rawContainer = document.getElementById("raw-metadata-tbody");
  if (!rawContainer) return;

  rawContainer.innerHTML = "";
  Object.entries(rawTags).forEach(([k, v]) => {
    const tr = document.createElement("tr");
    tr.className = "border-b border-zinc-800/40 text-xs font-mono";
    tr.innerHTML = `
      <td class="py-1.5 px-3 text-zinc-400 font-medium">${escapeHtml(k)}</td>
      <td class="py-1.5 px-3 text-zinc-200 break-all">${escapeHtml(typeof v === "object" ? JSON.stringify(v) : String(v))}</td>
    `;
    rawContainer.appendChild(tr);
  });
}

function renderGPSMap(gpsData) {
  const meta = gpsData || state.currentImage?.inspection?.metadata?.gps;
  if (!meta) return;

  const mapContainer = document.getElementById("leaflet-map");
  if (!mapContainer) return;

  const { latitude, longitude } = meta;

  if (!window.L) {
    mapContainer.innerHTML = `
      <div class="p-6 text-center text-xs font-mono space-y-2">
        <div class="text-white font-bold text-sm">📍 EXIF GPS Coordinates Detected</div>
        <div class="text-zinc-300">Latitude: <span class="text-white font-bold">${latitude.toFixed(6)}</span></div>
        <div class="text-zinc-300">Longitude: <span class="text-white font-bold">${longitude.toFixed(6)}</span></div>
        <div class="text-zinc-500 pt-2 text-[11px]">(Interactive OpenStreetMap tiles require online connectivity)</div>
      </div>
    `;
    return;
  }

  if (!state.leafletMap) {
    mapContainer.innerHTML = "";
    state.leafletMap = L.map("leaflet-map").setView([latitude, longitude], 14);
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
      maxZoom: 19,
    }).addTo(state.leafletMap);

    state.leafletMarker = L.marker([latitude, longitude]).addTo(state.leafletMap);
  } else {
    state.leafletMap.setView([latitude, longitude], 14);
    state.leafletMarker.setLatLng([latitude, longitude]);
    state.leafletMap.invalidateSize();
  }

  state.leafletMarker.bindPopup(`<b>EXIF GPS Location</b><br>${latitude.toFixed(6)}, ${longitude.toFixed(6)}`).openPopup();
}

function renderStringsTab(stringsData) {
  const countEl = document.getElementById("strings-count-badge");
  const tbody = document.getElementById("strings-tbody");
  if (!tbody) return;

  if (countEl) {
    countEl.textContent = `${stringsData.total_extracted || 0} strings (${stringsData.flagged_count || 0} flagged)`;
  }

  tbody.innerHTML = "";
  (stringsData.sample_strings || []).forEach((item) => {
    const tr = document.createElement("tr");
    tr.className = "border-b border-white/5 text-xs font-mono";
    const isFlagged = item.marker !== null;
    const badge = isFlagged ? `<span class="px-1.5 py-0.5 rounded text-[10px] bg-rose-500/20 text-rose-300 uppercase">${escapeHtml(item.marker)}</span>` : `<span class="text-zinc-600">-</span>`;

    tr.innerHTML = `
      <td class="py-1.5 px-3">${badge}</td>
      <td class="py-1.5 px-3 ${isFlagged ? "text-white font-semibold" : "text-zinc-400"} break-all">${escapeHtml(item.text)}</td>
    `;
    tbody.appendChild(tr);
  });
}

function renderExportTab(results) {
  const pre = document.getElementById("markdown-report-view");
  if (pre && results.summary_md) {
    pre.textContent = results.summary_md;
  }

  const downloadMdBtn = document.getElementById("btn-download-md");
  if (downloadMdBtn) {
    downloadMdBtn.onclick = () => {
      downloadFile(`${results.image_name}_forensics_report.md`, results.summary_md);
    };
  }

  const downloadJsonBtn = document.getElementById("btn-download-json");
  if (downloadJsonBtn) {
    downloadJsonBtn.onclick = () => {
      downloadFile(`${results.image_name}_forensics_report.json`, JSON.stringify(results.report, null, 2));
    };
  }
}

// ---------------------------------------------------------------------------
// 10. Utilities & Lightbox
// ---------------------------------------------------------------------------

function resetResultsView() {
  const sidebarList = document.getElementById("sidebar-findings-list");
  const findingsBadge = document.getElementById("findings-count-badge");
  const overallBanner = document.getElementById("overall-verdict-banner");

  if (sidebarList) {
    renderSummaryMatrix({});
  }
  if (findingsBadge) {
    findingsBadge.textContent = "0 alerts";
    findingsBadge.className = "text-[10px] px-2 py-0.5 rounded bg-[#202024] text-zinc-400 font-mono";
  }
  if (overallBanner) {
    overallBanner.className = "p-3 rounded-lg bg-[#18181b] border border-white/10 text-zinc-400 text-xs";
    overallBanner.innerHTML = `
      <div class="font-medium flex items-center gap-1.5">
        <span class="w-1.5 h-1.5 rounded-full bg-zinc-500"></span>
        <span>Awaiting analysis</span>
      </div>
      <div class="text-[10px] text-zinc-500 mt-1">Select an image from the ribbon and click Run full analysis.</div>
    `;
  }
}

function setLoadingState(isLoading, message = "") {
  const overlay = document.getElementById("global-loading-overlay");
  const msgEl = document.getElementById("loading-message");
  if (!overlay) return;
  if (isLoading) {
    if (msgEl) msgEl.textContent = message;
    overlay.classList.remove("hidden");
  } else {
    overlay.classList.add("hidden");
  }
}

function escapeHtml(str) {
  if (!str) return "";
  return String(str).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function downloadFile(filename, content) {
  const blob = new Blob([content], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

function openLightbox(imgUrl, title, subtitle = "") {
  const lb = document.getElementById("evidence-lightbox");
  const lbImg = document.getElementById("lightbox-img");
  const lbTitle = document.getElementById("lightbox-title");
  const lbSubtitle = document.getElementById("lightbox-subtitle");

  if (!lb || !lbImg) return;

  lbImg.src = imgUrl;
  if (lbTitle) lbTitle.textContent = title;
  if (lbSubtitle) lbSubtitle.textContent = subtitle;

  lb.classList.remove("hidden");
}

function closeLightbox() {
  const lb = document.getElementById("evidence-lightbox");
  if (lb) lb.classList.add("hidden");
}

function initLightbox() {
  const closeBtn = document.getElementById("lightbox-close-btn");
  if (closeBtn) closeBtn.onclick = closeLightbox;

  const lb = document.getElementById("evidence-lightbox");
  if (lb) {
    lb.addEventListener("click", (e) => {
      if (e.target === lb) closeLightbox();
    });
  }
}

function initKeyboardShortcuts() {
  document.addEventListener("keydown", (e) => {
    if ((e.key === "l" || e.key === "L") && state.activeTab === "tab-magnifier") {
      toggleMagnifierLock();
    } else if (e.key === "Escape") {
      closeLightbox();
    }
  });
}

// Global exports
window.state = state;
window.switchTab = switchTab;
window.toggleToolComparison = toggleToolComparison;
window.compareProofWithOriginal = compareProofWithOriginal;
window.openLightbox = openLightbox;
window.closeLightbox = closeLightbox;
window.toggleMagnifierLock = toggleMagnifierLock;
window.runSingleTechnique = runSingleTechnique;
window.renderSelectedTechniqueFindings = renderSelectedTechniqueFindings;
window.updateLeftSidebarAlerts = updateLeftSidebarAlerts;
window.runAnalysisSuite = runAnalysisSuite;
