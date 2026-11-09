import { inspectLocalFile } from "./local-inspector.js";
import { clearLocalImages, listLocalImages, saveLocalImage } from "./local-store.js";

/**
 * app.js - Image Forensics Studio Main Client Orchestrator.
 *
 * Features:
 * 1. Top Horizontal Session Image Ribbon (filmstrip of suspect, compare, and reference frames).
 * 2. Active Image Selection from Ribbon driving all forensic techniques.
 * 3. Exif & Metadata first in sidebar and default active workspace.
 * 4. Universal Toggleable Before/After Comparison Slider embedded inside every forensic tool.
 * 5. Client-Side Canvas Tools: Magnifier, Level Sweep, Luminance Gradient, Noise Analysis, and Fast ELA.
 * 6. Asynchronous Deep Forensic Suite Runner with Real-Time Findings Telemetry.
 */

const state = {
  sessionImages: [],         // Image File objects and derived inspection stay in IndexedDB on this device.
  sessionId: null,
  currentImage: null,        // Currently active selected image item
  keypointReferenceId: null,
  currentTaskId: null,
  currentTaskSessionId: null,
  pollTimer: null,
  pollInFlight: false,
  activeTab: "tab-case", // Case workspace default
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
};

let sourceImgElement = null;
let magnifierResizeObserver = null;
let magnifierPointerInside = false;

function showToast(message, type = "error", durationMs = 5000) {
  const container = document.getElementById("toast-container") || createToastContainer();
  const toast = document.createElement("div");
  toast.className = `toast-notification toast-${type}`;
  toast.innerHTML = `
    <span class="toast-message">${escapeHtml(message)}</span>
    <button class="toast-close" onclick="this.parentElement.remove()">✕</button>
  `;
  container.appendChild(toast);
  // Trigger entrance animation
  requestAnimationFrame(() => toast.classList.add("toast-visible"));
  setTimeout(() => {
    toast.classList.remove("toast-visible");
    setTimeout(() => toast.remove(), 300);
  }, durationMs);
}

function createToastContainer() {
  const c = document.createElement("div");
  c.id = "toast-container";
  c.style.cssText = "position:fixed;top:16px;right:16px;z-index:10000;display:flex;flex-direction:column;gap:8px;pointer-events:none;";
  document.body.appendChild(c);
  return c;
}

// ---------------------------------------------------------------------------
// 1. App Initialization
// ---------------------------------------------------------------------------

document.addEventListener("DOMContentLoaded", async () => {
  initTabs();
  initHomeNavigation();
  initCaseWorkspace();
  initRibbonUploads();
  initCompareButtons();
  initClientToolControls();
  initSearchFilters();
  initLightbox();
  initKeyboardShortcuts();
  registerOfflineApp();
  initClearLocalCase();
  initSidebarDrawers();
  switchTab(state.activeTab);
  await restoreSession();
});

function initSidebarDrawers() {
  const tools = document.getElementById("sidebar-tools");
  const findings = document.getElementById("sidebar-findings");
  const backdrop = document.getElementById("sidebar-backdrop");
  const toolsToggle = document.getElementById("btn-toggle-tools");
  const findingsToggle = document.getElementById("btn-toggle-findings");
  const header = document.querySelector(".app-navbar");
  const workspace = document.getElementById("center-stage");
  const mobileLayout = window.matchMedia("(max-width: 900px)");
  let activeMobileDrawer = null;
  let desktopFindingsOpen = !mobileLayout.matches && findings?.classList.contains("is-open");
  if (mobileLayout.matches) findings?.classList.remove("is-open");

  const setExpanded = (button, expanded) => {
    if (!button) return;
    button.setAttribute("aria-expanded", String(expanded));
    if (button === findingsToggle) {
      const actionLabel = `${expanded ? "Close" : "Open"} findings sidebar`;
      button.setAttribute("aria-label", actionLabel);
      button.title = actionLabel;
    }
  };
  setExpanded(findingsToggle, desktopFindingsOpen);
  const closeDrawers = (restoreFocus = false) => {
    const previous = activeMobileDrawer;
    activeMobileDrawer = null;
    tools?.classList.remove("is-mobile-open");
    findings?.classList.remove("is-mobile-open", "is-open");
    [tools, findings].forEach((panel) => {
      panel?.removeAttribute("role");
      panel?.removeAttribute("aria-modal");
      if (panel) panel.inert = false;
    });
    if (header) header.inert = false;
    if (workspace) workspace.inert = false;
    backdrop && (backdrop.hidden = true);
    setExpanded(toolsToggle, false);
    setExpanded(findingsToggle, false);
    if (!mobileLayout.matches) desktopFindingsOpen = false;
    if (restoreFocus) {
      const trigger = previous === "sidebar-tools" ? toolsToggle : findingsToggle;
      trigger?.focus();
    }
  };

  const openMobileDrawer = (panel, trigger) => {
    closeDrawers(false);
    activeMobileDrawer = panel.id;
    panel.classList.add("is-mobile-open");
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-modal", "true");
    panel.inert = false;
    if (header) header.inert = true;
    if (workspace) workspace.inert = true;
    const otherPanel = panel === tools ? findings : tools;
    if (otherPanel) otherPanel.inert = true;
    if (backdrop) backdrop.hidden = false;
    setExpanded(trigger, true);
    panel.querySelector("[data-close-sidebar]")?.focus();
  };

  toolsToggle?.addEventListener("click", () => {
    if (activeMobileDrawer === tools?.id) closeDrawers(true);
    else if (tools) openMobileDrawer(tools, toolsToggle);
  });

  findingsToggle?.addEventListener("click", () => {
    if (mobileLayout.matches) {
      if (activeMobileDrawer === findings?.id) closeDrawers(true);
      else if (findings) openMobileDrawer(findings, findingsToggle);
      return;
    }
    const isOpen = findings?.classList.toggle("is-open") || false;
    desktopFindingsOpen = isOpen;
    setExpanded(findingsToggle, isOpen);
  });

  mobileLayout.addEventListener("change", () => {
    if (activeMobileDrawer) closeDrawers(false);
    if (mobileLayout.matches) {
      findings?.classList.remove("is-open");
      setExpanded(findingsToggle, false);
    } else {
      findings?.classList.toggle("is-open", desktopFindingsOpen);
      setExpanded(findingsToggle, desktopFindingsOpen);
    }
  });

  backdrop?.addEventListener("click", () => closeDrawers(true));
  document.querySelectorAll("[data-close-sidebar]").forEach((button) => {
    button.addEventListener("click", () => closeDrawers(true));
  });
  tools?.querySelectorAll(".nav-tab").forEach((tab) => {
    tab.addEventListener("click", (event) => {
      if (activeMobileDrawer === tools.id) closeDrawers(true);
    });
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && (activeMobileDrawer || findings?.classList.contains("is-open"))) {
      closeDrawers(true);
      return;
    }
    if (event.key === "Tab" && activeMobileDrawer) {
      const panel = document.getElementById(activeMobileDrawer);
      const focusable = [...(panel?.querySelectorAll("button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled), summary, [tabindex='0']") || [])]
        .filter((element) => element.getClientRects().length > 0);
      if (!focusable.length) {
        event.preventDefault();
        panel?.focus();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && (document.activeElement === first || document.activeElement === panel)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }
  });
  window.closeSidebarDrawers = (restoreFocus = false) => {
    if (activeMobileDrawer) closeDrawers(restoreFocus);
  };
}

async function registerOfflineApp() {
  const status = document.getElementById("task-status");
  const updateStatus = () => {
    if (status) status.textContent = `${navigator.onLine ? "Online" : "Offline"} · images stay on this device`;
  };
  window.addEventListener("online", updateStatus);
  window.addEventListener("offline", updateStatus);
  if (import.meta.env.DEV) {
    if (status) status.textContent = "Development preview · build the app to prepare its offline cache";
    return;
  }
  if (!("serviceWorker" in navigator)) {
    if (status) status.textContent = "Local processing · offline app caching is not supported by this browser";
    return;
  }
  try {
    await navigator.serviceWorker.register("./sw.js", { scope: "./" });
    await navigator.serviceWorker.ready;
    if (status) status.textContent = `Offline ready · ${navigator.onLine ? "online" : "offline"} · images stay on this device`;
  } catch (error) {
    console.warn("Offline cache could not be registered:", error);
    if (status) status.textContent = "Local processing · offline cache could not be prepared";
  }
}

// ---------------------------------------------------------------------------
// 2. Tab Navigation
// ---------------------------------------------------------------------------

function initTabs() {
  const tabs = document.querySelectorAll(".nav-tab");
  tabs.forEach((tab) => {
    tab.type = "button";
    const modeSuffix = tab.dataset.analysisMode ? `-${tab.dataset.analysisMode}` : "";
    tab.id = tab.id || (`nav-${tab.dataset.target}${modeSuffix}`);
    if (tab.classList.contains("active")) tab.setAttribute("aria-current", "page");
    tab.addEventListener("click", () => {
      const targetId = tab.dataset.target;
      if (tab.dataset.analysisMode) {
        const modeSelect = document.getElementById("keypoint-mode");
        if (modeSelect) modeSelect.value = tab.dataset.analysisMode;
        refreshAdvancedInputControls();
      }
      switchTab(targetId);
      const keypointAnalysis = state.analysisResults?.analyses?.keypoint;
      if (targetId === "tab-keypoint" && tab.dataset.analysisMode === "copy-move" && state.currentImage && keypointAnalysis?.metrics?.mode === "pairwise") {
        window.runSingleTechnique?.("keypoint-copy-move", event);
      }
    });
  });
}

function initHomeNavigation() {
  document.getElementById("brand-home-link")?.addEventListener("click", (event) => {
    event.preventDefault();
    window.closeSidebarDrawers?.(false);
    switchTab("tab-case");
  });
  document.getElementById("workspace-empty-open")?.addEventListener("click", () => {
    document.getElementById("file-input")?.click();
  });
}

function initCaseWorkspace() {
  document.getElementById("case-dropzone-open-btn")?.addEventListener("click", (e) => {
    e.stopPropagation();
    document.getElementById("file-input")?.click();
  });

  const dropzone = document.getElementById("case-empty-intake-panel");
  if (dropzone) {
    dropzone.addEventListener("click", () => {
      document.getElementById("file-input")?.click();
    });
    dropzone.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        document.getElementById("file-input")?.click();
      }
    });
    ["dragenter", "dragover"].forEach((evt) => {
      dropzone.addEventListener(evt, (e) => {
        e.preventDefault();
        e.stopPropagation();
        dropzone.classList.add("drag-active");
      });
    });
    ["dragleave", "drop"].forEach((evt) => {
      dropzone.addEventListener(evt, (e) => {
        e.preventDefault();
        e.stopPropagation();
        dropzone.classList.remove("drag-active");
      });
    });
    dropzone.addEventListener("drop", (e) => {
      const files = e.dataTransfer?.files;
      if (files && files.length > 0) {
        handleUpload(files[0], "suspect");
      }
    });
  }

  document.querySelectorAll("[data-case-goto]").forEach((button) => {
    button.addEventListener("click", () => {
      const targetTab = button.dataset.caseGoto;
      if (button.dataset.caseMode) {
        const modeSelect = document.getElementById("keypoint-mode");
        if (modeSelect) modeSelect.value = button.dataset.caseMode;
        refreshAdvancedInputControls();
      }
      switchTab(targetTab);
    });
  });
}

function renderCaseWorkspace() {
  const activeTargetPanel = document.getElementById("case-active-target-panel");
  const emptyIntakePanel = document.getElementById("case-empty-intake-panel");
  const inventoryCount = document.getElementById("case-inventory-count");
  const inventoryEmpty = document.getElementById("case-inventory-empty");
  const inventoryGrid = document.getElementById("case-inventory-grid");

  const activeImage = state.currentImage;
  const sessionImages = state.sessionImages || [];

  if (!activeImage) {
    activeTargetPanel?.classList.add("hidden");
    emptyIntakePanel?.classList.remove("hidden");
  } else {
    emptyIntakePanel?.classList.add("hidden");
    activeTargetPanel?.classList.remove("hidden");

    const meta = activeImage.inspection?.metadata || {};
    const dims = meta.dimensions;
    const size = activeImage.file?.size;
    const format = meta.format || "IMAGE";
    const sha256 = meta.hashes?.sha256 || "Calculating...";
    const mime = activeImage.file?.type || (format ? `image/${format.toLowerCase()}` : "image/*");

    const thumb = document.getElementById("case-target-thumb");
    const nameEl = document.getElementById("case-target-filename");
    const dimsEl = document.getElementById("case-target-dimensions-size");
    const formatBadge = document.getElementById("case-target-format-badge");
    const sha256El = document.getElementById("case-target-sha256");
    const mimeEl = document.getElementById("case-target-mime");

    if (thumb) {
      thumb.src = activeImage.image_url;
      thumb.alt = activeImage.filename;
    }
    if (nameEl) nameEl.textContent = activeImage.filename;
    if (dimsEl) {
      const parts = [];
      if (dims) parts.push(`${dims.width} × ${dims.height} px`);
      if (size) parts.push(`${(size / 1024).toFixed(1)} KB`);
      dimsEl.textContent = parts.join(" · ") || "Active target image";
    }
    if (formatBadge) formatBadge.textContent = format.toUpperCase();
    if (sha256El) sha256El.textContent = sha256;
    if (mimeEl) mimeEl.textContent = mime;
  }

  // Inventory list
  if (inventoryCount) {
    inventoryCount.textContent = `${sessionImages.length} image${sessionImages.length === 1 ? "" : "s"}`;
  }
  if (sessionImages.length === 0) {
    inventoryEmpty?.classList.remove("hidden");
    inventoryGrid?.classList.add("hidden");
    if (inventoryGrid) inventoryGrid.innerHTML = "";
  } else {
    inventoryEmpty?.classList.add("hidden");
    inventoryGrid?.classList.remove("hidden");
    if (inventoryGrid) {
      inventoryGrid.innerHTML = "";
      sessionImages.forEach((item) => {
        const itemBtn = document.createElement("button");
        itemBtn.type = "button";
        const isActive = activeImage && activeImage.id === item.id;
        itemBtn.className = `case-inventory-item ${isActive ? "is-active" : ""}`;
        itemBtn.title = item.role === "suspect" ? "Active analysis target" : `Reference (${item.role})`;

        const roleBadge = item.role === "suspect"
          ? `<span class="text-[9px] font-mono px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-300 uppercase">Target</span>`
          : item.role === "compare"
          ? `<span class="text-[9px] font-mono px-1.5 py-0.5 rounded bg-blue-500/20 text-blue-300 uppercase">Compare</span>`
          : `<span class="text-[9px] font-mono px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 uppercase">Noise Ref</span>`;

        const dims = item.inspection?.metadata?.dimensions;
        const dimsText = dims ? `${dims.width}×${dims.height}` : "";

        itemBtn.innerHTML = `
          <img src="${item.image_url}" alt="${escapeHtml(item.filename)}" class="case-inventory-thumb" />
          <div class="min-w-0 flex-1 text-left">
            <div class="text-xs font-semibold text-zinc-200 truncate">${escapeHtml(item.filename)}</div>
            <div class="flex items-center gap-1.5 mt-1">
              ${roleBadge}
              <span class="text-[10px] font-mono text-zinc-500">${dimsText}</span>
            </div>
          </div>
        `;
        itemBtn.addEventListener("click", () => {
          if (item.role === "suspect") {
            selectSessionImage(item);
            renderCaseWorkspace();
          } else {
            showToast(`${item.filename} is a reference image. Only target images can be primary inspection subjects.`);
          }
        });
        inventoryGrid.appendChild(itemBtn);
      });
    }
  }
}

function updateWorkspaceEmptyState() {
  const needsTarget = !state.currentImage && state.activeTab !== "tab-case";
  const emptyState = document.getElementById("workspace-empty-state");
  const title = document.getElementById("workspace-empty-title");
  const description = document.getElementById("workspace-empty-description");
  const titles = {
    "tab-metadata": "Add a target image",
    "tab-export": "Open an image to create a report",
  };
  document.body.classList.toggle("no-target", needsTarget);
  emptyState?.classList.toggle("hidden", !needsTarget);
  if (title) title.textContent = titles[state.activeTab] || "Add a target image";
  if (description) description.textContent = state.activeTab === "tab-export"
    ? "The report download becomes available after the local analysis finishes."
    : "Open an image to enable this tool. The standard analysis set runs automatically on this device.";
}

function switchTab(targetId) {
  state.activeTab = targetId;
  updateWorkspaceEmptyState();

  document.querySelectorAll(".nav-tab").forEach((t) => {
    const modeMatches = !t.dataset.analysisMode || t.dataset.analysisMode === (document.getElementById("keypoint-mode")?.value || "copy-move");
    const isActive = t.dataset.target === targetId && modeMatches;
    t.classList.toggle("active", isActive);
    if (isActive) t.setAttribute("aria-current", "page");
    else t.removeAttribute("aria-current");
  });

  document.querySelectorAll(".tab-content").forEach((c) => {
    c.classList.toggle("hidden", c.id !== targetId);
  });

  // Tab-specific redraw triggers
  if (targetId === "tab-case") {
    renderCaseWorkspace();
  } else if (targetId === "tab-magnifier" && state.currentImage && state.magnifierLockPos) {
    renderMagnifierLens(state.magnifierLockPos.mx, state.magnifierLockPos.my);
  } else if (targetId === "tab-level-sweep") {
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
// 3. Local file intake & case filmstrip
// ---------------------------------------------------------------------------

function initRibbonUploads() {
  const suspectInput = document.getElementById("file-input");
  const compareInput = document.getElementById("compare-file-input");
  const prnuInput = document.getElementById("ref-files-input");
  const modeInput = document.getElementById("keypoint-mode");

  document.getElementById("btn-upload-compare")?.addEventListener("click", () => compareInput?.click());
  document.getElementById("btn-upload-prnu")?.addEventListener("click", () => prnuInput?.click());
  document.getElementById("btn-run-pairwise")?.addEventListener("click", (event) => window.runSingleTechnique?.("keypoint-pairwise", event));
  document.getElementById("btn-run-prnu")?.addEventListener("click", (event) => window.runSingleTechnique?.("prnu", event));
  modeInput?.addEventListener("change", refreshAdvancedInputControls);
  document.getElementById("keypoint-reference-select")?.addEventListener("change", (event) => {
    state.keypointReferenceId = event.currentTarget.value || null;
    refreshAdvancedInputControls();
    renderSelectedTechniqueFindings(state.activeTab);
  });
  modeInput?.addEventListener("change", () => {
    document.querySelectorAll('.nav-tab[data-target="tab-keypoint"]').forEach((tab) => {
      const active = tab.dataset.analysisMode === modeInput.value;
      tab.classList.toggle("active", active && state.activeTab === "tab-keypoint");
      if (active && state.activeTab === "tab-keypoint") tab.setAttribute("aria-current", "page");
      else tab.removeAttribute("aria-current");
    });
  });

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

  // A multiple-file drop uses the first image as target and the rest as reference images.
  window.addEventListener("dragover", (e) => {
    if (e.dataTransfer?.types?.includes("Files")) e.preventDefault();
  });
  window.addEventListener("drop", async (e) => {
    if (!e.dataTransfer?.files?.length) return;
    e.preventDefault();
    const files = Array.from(e.dataTransfer.files);
    if (files.length > 1) {
      showToast("Open one target image here. Add comparison and reference images inside their analysis panels.", "warning");
      return;
    }
    await handleUpload(files[0], "suspect");
  });
}

async function handleUpload(file, role = "suspect") {
  if (role !== "suspect" && !state.sessionImages.some((item) => item.role === "suspect")) {
    showToast("Choose a target image before adding comparison or noise references.", "warning");
    return false;
  }
  setLoadingState(true, `Inspecting ${file.name} locally...`);
  try {
    const item = await makeLocalImageItem(file, role);
    await saveLocalImage(item);
    state.sessionImages.push(item);
    if (role === "compare") state.keypointReferenceId = item.id;
    state.sessionId = "local-case";
    if (!state.currentImage || role === "suspect") selectSessionImage(item);
    else renderRibbon();
    refreshAdvancedInputControls();
    renderSelectedTechniqueFindings(state.activeTab);
    return true;
  } catch (err) {
    showToast("Local inspection error: " + err.message);
    return false;
  } finally {
    setLoadingState(false);
  }
}

async function handleUploadBatch(files, role = "prnu") {
  if (!state.sessionImages.some((item) => item.role === "suspect")) {
    showToast("Choose a target image before adding comparison or noise references.", "warning");
    return false;
  }
  setLoadingState(true, `Inspecting ${files.length} image(s) locally...`);
  try {
    for (const file of files) {
      const item = await makeLocalImageItem(file, role);
      await saveLocalImage(item);
      state.sessionImages.push(item);
    }
    state.sessionId = "local-case";
    renderRibbon();
    refreshAdvancedInputControls();
    renderSelectedTechniqueFindings(state.activeTab);
    return true;
  } catch (err) {
    showToast("Local inspection error: " + err.message);
    return false;
  } finally {
    setLoadingState(false);
  }
}

function refreshAdvancedInputControls() {
  const mode = document.getElementById("keypoint-mode")?.value || "copy-move";
  const pairwiseMode = mode === "pairwise";
  const keypointTitle = document.getElementById("keypoint-main-title");
  const keypointDescription = document.getElementById("keypoint-main-description");
  const keypointInputPanel = document.getElementById("keypoint-input-panel");
  const keypointInputTitle = document.getElementById("keypoint-input-title");
  const keypointInputDescription = document.getElementById("keypoint-input-description");
  if (keypointTitle) keypointTitle.textContent = pairwiseMode ? "Pairwise ORB image matching" : "ORB keypoint matching & copy-move candidates";
  if (keypointDescription) keypointDescription.textContent = pairwiseMode
    ? "Compare this target with an image added here. ORB matches are exploratory and do not verify shared geometry or authenticity."
    : "Runs locally with OpenCV.js. Search this image for repeated regions; candidates are exploratory and do not establish authenticity.";
  keypointInputPanel?.classList.toggle("hidden", !pairwiseMode);
  if (keypointInputTitle) keypointInputTitle.textContent = pairwiseMode ? "Add a comparison image" : "Copy-move search";
  if (keypointInputDescription) keypointInputDescription.textContent = pairwiseMode
    ? "Choose a reference image and run the exploratory ORB match."
    : "Repeated-region search runs automatically with the single-image analysis.";
  const pairwiseControls = document.getElementById("keypoint-reference-controls");
  const compareSelect = document.getElementById("keypoint-reference-select");
  const compareStatus = document.getElementById("keypoint-reference-status");
  const compareButton = document.getElementById("btn-upload-compare");
  const pairwiseRunButton = document.getElementById("btn-run-pairwise");
  const compareItems = state.sessionImages.filter((item) => item.role === "compare");

  pairwiseControls?.classList.toggle("hidden", mode !== "pairwise");
  document.querySelectorAll('.nav-tab[data-target="tab-keypoint"]').forEach((tab) => {
    const active = state.activeTab === "tab-keypoint" && tab.dataset.analysisMode === mode;
    tab.classList.toggle("active", active);
    if (active) tab.setAttribute("aria-current", "page");
    else tab.removeAttribute("aria-current");
  });
  if (compareSelect) {
    const current = compareItems.find((item) => item.id === state.keypointReferenceId);
    const selected = current || compareItems.at(-1) || null;
    state.keypointReferenceId = selected?.id || null;
    compareSelect.replaceChildren();
    if (!compareItems.length) {
      const option = document.createElement("option");
      option.value = "";
      option.textContent = "No comparison image added";
      compareSelect.append(option);
      compareSelect.value = "";
      compareSelect.disabled = true;
    } else {
      for (const item of compareItems) {
        const option = document.createElement("option");
        option.value = item.id;
        option.textContent = item.filename;
        compareSelect.append(option);
      }
      compareSelect.disabled = false;
      compareSelect.value = selected.id;
    }
  }
  if (compareStatus) {
    compareStatus.textContent = compareItems.length
      ? `${compareItems.length} comparison image${compareItems.length === 1 ? "" : "s"} available. Pairwise matching is exploratory.`
      : state.currentImage ? "Add a comparison image to run pairwise matching." : "Choose a target image before adding a comparison.";
  }
  if (compareButton) compareButton.disabled = !state.currentImage;
  if (pairwiseRunButton) pairwiseRunButton.disabled = !state.currentImage || !compareItems.some((item) => item.id === state.keypointReferenceId);
  const keypointAnalysis = state.analysisResults?.analyses?.keypoint;
  const analysisIsPairwise = keypointAnalysis?.metrics?.mode === "pairwise";
  if (keypointAnalysis && analysisIsPairwise !== pairwiseMode) {
    const gallery = document.getElementById("keypoint-evidence-gallery");
    if (gallery) {
      const emptyState = document.createElement("div");
      emptyState.className = "p-8 text-center text-xs font-mono text-zinc-500 col-span-3";
      emptyState.textContent = pairwiseMode
        ? "Add a comparison image and run pairwise matching."
        : "Copy-move results appear here after the next analysis run.";
      gallery.replaceChildren(emptyState);
    }
    if (state.activeTab === "tab-keypoint") renderSelectedTechniqueFindings("tab-keypoint");
  }

  const noiseItems = state.sessionImages.filter((item) => item.role === "prnu");
  const noiseStatus = document.getElementById("prnu-reference-status");
  const noiseList = document.getElementById("prnu-reference-list");
  const noiseButton = document.getElementById("btn-upload-prnu");
  const noiseRunButton = document.getElementById("btn-run-prnu");
  const targetDimensions = state.currentImage?.inspection?.metadata?.dimensions;
  const matchingNoiseItems = targetDimensions
    ? noiseItems.filter((item) => {
      const dimensions = item.inspection?.metadata?.dimensions;
      return dimensions?.width === targetDimensions.width && dimensions?.height === targetDimensions.height;
    })
    : [];
  if (noiseStatus) noiseStatus.textContent = !state.currentImage
    ? "Choose a target image first."
    : !noiseItems.length
      ? "No reference images added."
      : matchingNoiseItems.length
        ? `${matchingNoiseItems.length} dimension-matched reference image${matchingNoiseItems.length === 1 ? "" : "s"} available.`
        : "No references match this target’s dimensions. Add images with the same dimensions.";
  if (noiseList) {
    noiseList.replaceChildren();
    for (const item of noiseItems) {
      const li = document.createElement("li");
      const dims = item.inspection?.metadata?.dimensions;
      li.textContent = dims ? `${item.filename} · ${dims.width} × ${dims.height}` : item.filename;
      noiseList.append(li);
    }
  }
  if (noiseButton) noiseButton.disabled = !state.currentImage;
  if (noiseRunButton) noiseRunButton.disabled = !state.currentImage || matchingNoiseItems.length === 0;
}

async function makeLocalImageItem(file, role) {
  const inspection = await inspectLocalFile(file, (percent) => {
    announceStatus(`Hashing ${file.name}: ${percent}%`);
  });
  const id = crypto.randomUUID();
  return {
    id,
    session_id: "local-case",
    filename: file.name,
    file,
    image_path: id,
    image_url: URL.createObjectURL(file),
    role,
    inspection,
  };
}

async function restoreSession() {
  try {
    state.sessionImages = await listLocalImages();
    if (state.sessionImages.length === 0) return;
    state.sessionId = "local-case";
    const target = state.sessionImages.find((item) => item.role === "suspect");
    if (target) selectSessionImage(target);
    refreshAdvancedInputControls();
    const display = document.getElementById("session-id-display");
    if (display) display.textContent = "Saved on this device";
    renderRibbon();
  } catch (error) {
    console.warn("Could not restore local case images:", error);
    showToast("This browser could not open local case storage. The selected image will not persist after closing the page.", "warning", 8000);
  }
}

function initClearLocalCase() {
  document.getElementById("btn-clear-local")?.addEventListener("click", async () => {
    if (!window.confirm("Remove all images stored for this case from this browser? This cannot be undone.")) return;
    Array.from(state.comparingTools).forEach((toolKey) => toggleToolComparison(toolKey));
    try {
      await clearLocalImages();
    } catch (error) {
      showToast("Could not clear local case storage: " + (error.message || String(error)));
      return;
    }
    for (const item of state.sessionImages) URL.revokeObjectURL(item.image_url);
    for (const entry of Object.values(state.analysisResults?.analyses || {})) {
      for (const evidence of entry.evidence_files || []) if (evidence.local && evidence.url) URL.revokeObjectURL(evidence.url);
    }
    state.sessionImages = [];
    state.currentImage = null;
    state.sessionId = null;
    state.analysisResults = null;
    state.keypointReferenceId = null;
    state.rawTags = {};
    state.localAnalysisRunToken = crypto.randomUUID();
    const keypointMode = document.getElementById("keypoint-mode");
    if (keypointMode) keypointMode.value = "copy-move";
    if (state.pollTimer) clearInterval(state.pollTimer);
    state.pollTimer = null;
    state.currentTaskId = null;
    if (sourceImgElement) sourceImgElement.src = "";
    document.getElementById("btn-run-all")?.setAttribute("disabled", "");
    renderRibbon();
    refreshAdvancedInputControls();
    resetResultsView();
    updateLeftSidebarAlerts({});
    document.getElementById("quick-metadata-tbody")?.replaceChildren();
    document.getElementById("raw-metadata-tbody")?.replaceChildren();
    renderFileDigests({});
    renderStringsTab({});
    document.querySelectorAll("#center-stage canvas").forEach((canvas) => {
      canvas.getContext("2d")?.clearRect(0, 0, canvas.width, canvas.height);
    });
    document.getElementById("metadata-empty-notice")?.classList.remove("hidden");
    document.getElementById("metadata-content-container")?.classList.add("hidden");
    const map = document.getElementById("leaflet-map");
    if (map) map.textContent = "No image selected.";
    switchTab("tab-case");
    renderCaseWorkspace();
    announceStatus("Local case cleared.");
  });
}

function selectSessionImage(item) {
  if (item.role !== "suspect") {
    announceStatus("Reference images cannot be selected as the analysis target. Open or select a target image.");
    return;
  }
  if (state.currentImage?.id === item.id) return;
  const isNewTarget = state.currentImage?.id !== item.id;
  state.currentImage = item;
  updateWorkspaceEmptyState();
  if (isNewTarget) {
    const keypointMode = document.getElementById("keypoint-mode");
    if (keypointMode) keypointMode.value = "copy-move";
  }
  refreshAdvancedInputControls();
  state.sessionId = item.session_id;
  if (state.pollTimer) clearInterval(state.pollTimer);
  state.pollTimer = null;
  state.currentTaskId = null;
  state.currentTaskSessionId = null;
  state.pollInFlight = false;
  const runButton = document.getElementById("btn-run-all");
  if (runButton) runButton.disabled = false;
  for (const entry of Object.values(state.analysisResults?.analyses || {})) {
    for (const evidence of entry.evidence_files || []) if (evidence.local && evidence.url) URL.revokeObjectURL(evidence.url);
  }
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
  if (isNewTarget) window.runSingleImageAnalyses?.();
}

function announceStatus(message) {
  const status = document.getElementById("task-status");
  if (status) status.textContent = message;
}

function renderRibbon() {
  const strip = document.getElementById("ribbon-filmstrip");
  const emptyHint = document.getElementById("ribbon-empty-hint");
  const clearButton = document.getElementById("btn-clear-local");
  if (!strip) return;
  if (clearButton) clearButton.disabled = state.sessionImages.length === 0;

  if (state.sessionImages.length === 0) {
    if (emptyHint) emptyHint.classList.remove("hidden");
    strip.innerHTML = "";
    if (emptyHint) strip.appendChild(emptyHint);
    return;
  }

  if (emptyHint) emptyHint.classList.add("hidden");
  strip.innerHTML = "";

  state.sessionImages.forEach((item) => {
    const card = document.createElement("button");
    card.type = "button";
    const isActive = state.currentImage && state.currentImage.image_path === item.image_path;
    card.className = `ribbon-card ${isActive ? "active" : ""}`;
    card.title = item.role === "suspect"
      ? item.filename + " (target)\nSelect as the active analysis target"
      : item.filename + " (" + item.role + ")\nReference images are not analysis targets";
    card.setAttribute("aria-label", item.filename + ", " + item.role + (isActive ? ", active target" : ""));
    card.setAttribute("aria-pressed", String(Boolean(isActive)));

    const meta = item.inspection?.metadata || {};
    const dimsStr = meta.dimensions ? `${meta.dimensions.width}×${meta.dimensions.height}` : (meta.format || "IMG");

    const roleBadgeClass = item.role === "compare" ? "ribbon-badge-compare" : "ribbon-badge-prnu";
    const roleLabel = item.role === "compare" ? "Compare" : "Noise ref";
    const roleBadge = item.role === "suspect" ? "" : `<span class="ribbon-badge ${roleBadgeClass}">${roleLabel}</span>`;

    card.innerHTML = `
      <img src="${item.image_url}" alt="${escapeHtml(item.filename)}" class="ribbon-thumb" />
      <span class="ribbon-meta">
        <span class="ribbon-name">${escapeHtml(item.filename)}</span>
        <span class="ribbon-sub">
          ${roleBadge}
          <span>${dimsStr}</span>
        </span>
      </span>
    `;

    card.addEventListener("click", () => {
      selectSessionImage(item);
    });

    strip.appendChild(card);
  });
  if (state.activeTab === "tab-case") renderCaseWorkspace();
}

function applyLoadedImage(item) {
  if (state.activeTab === "tab-case") renderCaseWorkspace();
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

  // Render embedded strings and original-file digests inside the metadata view.
  renderFileDigests(meta.hashes || {});
  renderStringsTab(item.inspection?.strings || {});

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
    showToast("Please open or select an image from the top ribbon first.", "warning");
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
      label = "ORB Copy-Move Candidates";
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
      label = "Experimental Reference Residuals";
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
      slider = new window.ComparisonSlider(`compare-mount-${toolKey}`);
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
  // Clean up previous image to prevent memory leaks
  if (sourceImgElement) {
    sourceImgElement.onload = null;
    sourceImgElement.onerror = null;
    sourceImgElement.src = "";
    sourceImgElement = null;
  }

  // Auto-calibrate ELA slider from DQT estimated quality if available
  const estQ = state.currentImage?.inspection?.metadata?.jpeg_structure?.estimated_quality;
  if (estQ && estQ >= 40 && estQ <= 100) {
    state.elaQuality = estQ;
    const matchingBtn = document.querySelector(`.ela-quality-btn[data-quality="${estQ}"]`);
    if (matchingBtn) {
      document.querySelectorAll(".ela-quality-btn").forEach((b) => b.classList.remove("active"));
      matchingBtn.classList.add("active");
    }
  }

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
  magnifierPointerInside = false;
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

  canvas.onpointerenter = () => { magnifierPointerInside = true; };
  canvas.onpointermove = (e) => {
    magnifierPointerInside = true;
    const point = magnifierPointFromEvent(e, canvas);
    if (!point) return;

    if (!state.magnifierLocked) {
      state.magnifierLockPos = point;
      renderMagnifierLens(point.mx, point.my);
    } else {
      updateMagnifierHUD(point.mx, point.my);
    }
  };

  canvas.onpointerleave = () => {
    magnifierPointerInside = false;
    if (!state.magnifierLocked) {
      lens.classList.remove("active");
      const hud = document.getElementById("magnifier-hud");
      if (hud) hud.classList.add("hidden");
    }
  };

  canvas.onclick = (e) => {
    const point = magnifierPointFromEvent(e, canvas);
    if (!point) return;
    toggleMagnifierLock();
    state.magnifierLockPos = point;
    renderMagnifierLens(point.mx, point.my);
  };

  magnifierResizeObserver?.disconnect();
  if (typeof ResizeObserver !== "undefined") {
    magnifierResizeObserver = new ResizeObserver(() => {
      if (state.magnifierLockPos) renderMagnifierLens(state.magnifierLockPos.mx, state.magnifierLockPos.my);
    });
    magnifierResizeObserver.observe(canvas);
  }

  // Render initial center state
  renderMagnifierLens(state.magnifierLockPos.mx, state.magnifierLockPos.my);
}

function magnifierPointFromEvent(event, canvas) {
  const rect = canvas.getBoundingClientRect();
  if (!rect.width || !rect.height) return null;
  return {
    mx: Math.max(0, Math.min(canvas.width - 1, (event.clientX - rect.left) * canvas.width / rect.width)),
    my: Math.max(0, Math.min(canvas.height - 1, (event.clientY - rect.top) * canvas.height / rect.height)),
  };
}

function renderMagnifierLens(mx, my) {
  const canvas = document.getElementById("magnifier-canvas");
  const lens = document.getElementById("magnifier-lens");
  const lensCanvas = document.getElementById("lens-canvas");
  if (!canvas || !lens || !lensCanvas || !sourceImgElement) return;

  lens.classList.add("active");
  const canvasRect = canvas.getBoundingClientRect();
  const wrapper = canvas.parentElement;
  const wrapperRect = wrapper.getBoundingClientRect();
  const displayScaleX = canvasRect.width ? canvasRect.width / canvas.width : 1;
  const displayScaleY = canvasRect.height ? canvasRect.height / canvas.height : 1;
  const lensSize = lensCanvas.width || 240;
  const insetX = canvasRect.width ? canvasRect.left - wrapperRect.left - wrapper.clientLeft : 0;
  const insetY = canvasRect.height ? canvasRect.top - wrapperRect.top - wrapper.clientTop : 0;
  const displayWidth = wrapper.clientWidth || canvasRect.width || canvas.width;
  const displayHeight = wrapper.clientHeight || canvasRect.height || canvas.height;
  const lensLeft = Math.max(0, Math.min(insetX + mx * displayScaleX - lensSize / 2, displayWidth - lensSize));
  const lensTop = Math.max(0, Math.min(insetY + my * displayScaleY - lensSize / 2, displayHeight - lensSize));
  lens.style.left = `${lensLeft}px`;
  lens.style.top = `${lensTop}px`;

  const zoom = state.magnifierZoom || 4;
  const lCtx = lensCanvas.getContext("2d", { willReadFrequently: true });
  const lensW = lensCanvas.width;
  const lensH = lensCanvas.height;

  lCtx.imageSmoothingEnabled = false;
  lCtx.clearRect(0, 0, lensW, lensH);

  const srcBoxW = lensW / zoom / displayScaleX;
  const srcBoxH = lensH / zoom / displayScaleY;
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
  const x = Math.max(0, Math.min(canvas.width - 1, Math.floor(mx)));
  const y = Math.max(0, Math.min(canvas.height - 1, Math.floor(my)));
  const pixel = ctx.getImageData(x, y, 1, 1).data;

  const r = pixel[0];
  const g = pixel[1];
  const b = pixel[2];
  const hex = `#${((1 << 24) + (r << 16) + (g << 8) + b).toString(16).slice(1).toUpperCase()}`;
  const luma = Math.round(0.2126 * r + 0.7152 * g + 0.0722 * b);

  document.getElementById("hud-hex").textContent = hex;
  document.getElementById("hud-coords").textContent = `X: ${x}, Y: ${y}`;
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
  const lens = document.getElementById("magnifier-lens");
  const hud = document.getElementById("magnifier-hud");
  if (state.magnifierLockPos && (state.magnifierLocked || magnifierPointerInside)) {
    renderMagnifierLens(state.magnifierLockPos.mx, state.magnifierLockPos.my);
  } else if (!state.magnifierLocked) {
    lens?.classList.remove("active");
    hud?.classList.add("hidden");
  }
  if (state.activeTab === "tab-magnifier") renderSelectedTechniqueFindings("tab-magnifier");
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

// --- Interactive Telemetry Synchronization ---
function syncInteractiveTelemetry() {
  const sweepPosEl = document.getElementById("findings-telemetry-sweep-pos");
  if (sweepPosEl) sweepPosEl.textContent = state.levelSweepPos.toFixed(2);

  const sweepWidthEl = document.getElementById("findings-telemetry-sweep-width");
  if (sweepWidthEl) sweepWidthEl.textContent = `${state.levelSweepWidth} / 255`;

  const lumGainEl = document.getElementById("findings-telemetry-lum-gain");
  if (lumGainEl) lumGainEl.textContent = `${state.luminanceIntensity.toFixed(1)}×`;

  const noiseGainEl = document.getElementById("findings-telemetry-noise-gain");
  if (noiseGainEl) noiseGainEl.textContent = `${state.noiseAmplitude.toFixed(1)}×`;

  const noiseEqEl = document.getElementById("findings-telemetry-noise-eq");
  if (noiseEqEl) noiseEqEl.textContent = state.noiseEqualize ? "Enabled" : "Disabled";

  const magZoomEl = document.getElementById("findings-telemetry-mag-zoom");
  if (magZoomEl) magZoomEl.textContent = `${state.magnifierZoom}×`;

  const magFilterEl = document.getElementById("findings-telemetry-mag-filter");
  if (magFilterEl) magFilterEl.textContent = state.magnifierEnhancement;

  const magLockEl = document.getElementById("findings-telemetry-mag-lock");
  if (magLockEl) {
    magLockEl.textContent = state.magnifierLocked ? "LOCKED (L)" : "UNLOCKED";
    magLockEl.className = `findings-metric-value ${state.magnifierLocked ? "text-amber-400 font-bold" : "text-zinc-400"}`;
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
      syncInteractiveTelemetry();
      renderSelectedTechniqueFindings("tab-magnifier");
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
      syncInteractiveTelemetry();
      renderSelectedTechniqueFindings("tab-magnifier");
    });
  }

  // Lock button
  const lockBtn = document.getElementById("btn-toggle-lock");
  if (lockBtn) {
    lockBtn.addEventListener("click", () => {
      toggleMagnifierLock();
      syncInteractiveTelemetry();
    });
  }

  // Level sweep sliders
  const sweepPos = document.getElementById("sweep-pos-slider");
  const sweepWidth = document.getElementById("sweep-width-slider");
  if (sweepPos) {
    sweepPos.addEventListener("input", (e) => {
      state.levelSweepPos = parseFloat(e.target.value);
      document.getElementById("sweep-pos-val").textContent = state.levelSweepPos.toFixed(2);
      renderLevelSweep();
      syncInteractiveTelemetry();
    });
  }
  if (sweepWidth) {
    sweepWidth.addEventListener("input", (e) => {
      state.levelSweepWidth = parseInt(e.target.value, 10);
      document.getElementById("sweep-width-val").textContent = state.levelSweepWidth;
      renderLevelSweep();
      syncInteractiveTelemetry();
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
      syncInteractiveTelemetry();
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
      syncInteractiveTelemetry();
    });
  });

  const lumSlider = document.getElementById("luminance-intensity-slider");
  if (lumSlider) {
    lumSlider.addEventListener("input", (e) => {
      state.luminanceIntensity = parseFloat(e.target.value);
      document.getElementById("luminance-intensity-val").textContent = state.luminanceIntensity.toFixed(1);
      renderLuminanceGradient();
      syncInteractiveTelemetry();
    });
  }

  // Noise Analysis slider and equalize checkbox
  const noiseSlider = document.getElementById("noise-amp-slider");
  if (noiseSlider) {
    noiseSlider.addEventListener("input", (e) => {
      state.noiseAmplitude = parseFloat(e.target.value);
      document.getElementById("noise-amp-val").textContent = `${state.noiseAmplitude.toFixed(1)}×`;
      renderNoiseAnalysis();
      syncInteractiveTelemetry();
    });
  }

  const noiseEq = document.getElementById("noise-equalize-check");
  if (noiseEq) {
    noiseEq.addEventListener("change", (e) => {
      state.noiseEqualize = e.target.checked;
      renderNoiseAnalysis();
      syncInteractiveTelemetry();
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
    runBtn.addEventListener("click", () => window.runAnalysisSuite("single"));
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
// 7. Browser-local analysis entry points. The static frontend overrides these with its local runner.
// ---------------------------------------------------------------------------

async function runAnalysisSuite(moduleKey = "all") {
  return window.runAnalysisSuiteLocal?.(moduleKey);
}

async function runSingleTechnique(moduleKey, event) {
  event?.stopPropagation?.();
  return window.runAnalysisSuiteLocal?.(moduleKey);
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
      badgeEl.className = "nav-tab-badge hidden";
      badgeEl.textContent = "";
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
        gallery.appendChild(createEvidenceCard(ef, "ORB Match Map", "keypoint"));
      });
    }
  }

  // 4. Experimental Reference Residual Proofs in Tab 8
  const prnu = analyses.prnu;
  if (prnu && prnu.evidence_files && prnu.evidence_files.length > 0) {
    const gallery = document.getElementById("prnu-evidence-gallery");
    if (gallery) {
      gallery.innerHTML = "";
      prnu.evidence_files.forEach((ef) => {
        gallery.appendChild(createEvidenceCard(ef, "High-Pass Reference Residual Map", "prnu"));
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
        gallery.appendChild(createEvidenceCard(ef, ef.category || "Statistical Analysis", "statistical"));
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
    "tab-case": {
      key: "case",
      title: "Case Workspace",
      type: "case",
      desc: "Central investigation workspace. Ingest target evidence, inspect case images, and monitor triage signals across all forensic analysis engines.",
    },
    "tab-metadata": {
      key: "metadata",
      title: "Exif & Metadata Integrity",
      type: "engine",
      desc: "Reviews embedded Exif, XMP, and IPTC tags, original-file digests, printable strings, and thumbnail discrepancies for editing artifacts and metadata anomalies.",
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
      title: "Clone / Copy-Move Duplication",
      type: "engine",
      desc: "Pure-JavaScript 16×16 spatial block-matching and displacement clustering for within-image clone detection, with optional pairwise ORB matching for reference comparison images.",
    },
    "tab-prnu": {
      key: "prnu",
      title: "Experimental Reference Residuals",
      type: "engine",
      desc: "Compares simple high-pass residuals against dimension-matched reference images. This estimate is exploratory and does not establish camera provenance or identify spliced regions.",
    },
    "tab-shadow": {
      key: "shadow",
      title: "Shadow & Solar Geometry",
      type: "engine",
      desc: "Estimates solar position from embedded GPS and capture time, then visualizes heuristic shadow-vector candidates. It does not establish physical lighting consistency.",
    },
    "tab-statistical": {
      key: "statistical",
      title: "Statistical & 2D FFT",
      type: "engine",
      desc: "Computes 2D Fast Fourier Transform (FFT) frequency spectrum, PCA color-space noise floor (PC3), JPEG 8×8 Block Artifact Grid (BAG), multi-quality JPEG Ghost detection, and LSB Bit-Plane 0 pairs-of-values χ² steganography test.",
    },
    "tab-export": {
      key: "export",
      title: "Export Report",
      type: "dossier",
      desc: "Exports the measurements and limitations produced by this browser build as Markdown or JSON. It is an investigative aid, not a legal conclusion.",
    },
  };

  let tech = TECHNIQUE_INFO[currentTab] || {
    key: "unknown",
    title: "Technique Findings",
    type: "unknown",
    desc: "Inspect the selected forensic technique.",
  };
  if (currentTab === "tab-keypoint" && document.getElementById("keypoint-mode")?.value === "pairwise") {
    tech = {
      ...tech,
      title: "Pairwise ORB Image Matching",
      desc: "Compares ORB descriptors between the selected target and reference image. Candidate matches are exploratory and do not verify shared geometry or authenticity.",
    };
  }

  if (titleEl) titleEl.textContent = tech.title;

  // Case 0: Case Workspace Overview
  if (tech.type === "case") {
    if (badgeEl) {
      badgeEl.textContent = state.currentImage ? "Active Case" : "Empty Case";
      badgeEl.className = `text-[10px] px-2 py-0.5 rounded font-mono ${state.currentImage ? "badge-clean" : "badge-neutral"}`;
    }
    const triageMount = document.getElementById("executive-triage-mount");
    if (triageMount && state.analysisResults?.analyses) {
      triageMount.classList.remove("hidden");
      renderExecutiveTriageCard();
    }
    const targetsCount = state.sessionImages.filter((img) => img.role === "suspect").length;
    const refCount = state.sessionImages.length - targetsCount;
    bodyEl.innerHTML = `
      <div class="findings-detail-card">
        <div class="findings-card-title">Investigation Status</div>
        <div class="text-xs text-zinc-400 leading-relaxed mb-3">${escapeHtml(tech.desc)}</div>
        <div class="space-y-1.5 text-xs font-mono">
          <div class="flex justify-between border-b border-white/5 py-1">
            <span class="text-zinc-500">Active Target:</span>
            <span class="text-zinc-200 truncate max-w-[150px]">${state.currentImage ? escapeHtml(state.currentImage.filename) : "None"}</span>
          </div>
          <div class="flex justify-between border-b border-white/5 py-1">
            <span class="text-zinc-500">Session ID:</span>
            <span class="text-zinc-200">${escapeHtml(state.sessionId || "local-case")}</span>
          </div>
          <div class="flex justify-between border-b border-white/5 py-1">
            <span class="text-zinc-500">Case Images:</span>
            <span class="text-zinc-200">${state.sessionImages.length} (${targetsCount} target, ${refCount} ref)</span>
          </div>
          <div class="flex justify-between py-1">
            <span class="text-zinc-500">Engine Sandbox:</span>
            <span class="text-emerald-400">100% In-Browser</span>
          </div>
        </div>
      </div>
    `;
    return;
  }

  // Case 1: Engine Technique (Metadata, ELA, Keypoint, Reference Residuals, Shadow, Statistical)
  if (tech.type === "engine") {
    const selectedPairwise = tech.key === "keypoint" && document.getElementById("keypoint-mode")?.value === "pairwise";
    const targetDimensions = state.currentImage?.inspection?.metadata?.dimensions;
    const hasPairwiseReference = Boolean(state.keypointReferenceId && state.sessionImages.some((item) => item.id === state.keypointReferenceId && item.role === "compare"));
    const hasResidualReference = Boolean(targetDimensions && state.sessionImages.some((item) => {
      const dimensions = item.inspection?.metadata?.dimensions;
      return item.role === "prnu" && dimensions?.width === targetDimensions.width && dimensions?.height === targetDimensions.height;
    }));
    const runDisabled = !state.currentImage || (selectedPairwise && !hasPairwiseReference) || (tech.key === "prnu" && !hasResidualReference);
    let analysis = state.analysisResults?.analyses?.[tech.key];
    if (tech.key === "keypoint" && analysis) {
      if (selectedPairwise !== (analysis.metrics?.mode === "pairwise")) analysis = null;
    }

    if (!analysis) {
      if (badgeEl) {
        badgeEl.textContent = !state.currentImage ? "No target" : runDisabled ? "Needs input" : "Awaiting Run";
        badgeEl.className = "text-[10px] px-2 py-0.5 rounded font-mono bg-[#202024] text-zinc-400";
      }

      const runGuidance = !state.currentImage
        ? "Choose a target image to begin."
        : tech.key === "prnu"
          ? "Add at least one reference image with the target’s dimensions."
          : selectedPairwise
            ? "Add a comparison image, then run pairwise matching from this panel."
            : "This analysis runs automatically when you select a target image. Use the button above to rerun it.";

      bodyEl.innerHTML = `
        <div class="findings-detail-card">
          <div class="findings-card-title">Technique Overview</div>
          <p class="text-xs text-zinc-300 leading-relaxed">${escapeHtml(tech.desc)}</p>
          <div class="pt-2">
            <button class="findings-btn-run" onclick="runSingleTechnique('${tech.key}', event)" ${runDisabled ? "disabled" : ""}>
              <svg class="w-3 h-3" fill="currentColor" viewBox="0 0 24 24"><polygon points="6,4 20,12 6,20"></polygon></svg>
              <span>Run ${escapeHtml(tech.title)}</span>
            </button>
          </div>
        </div>

        <div class="findings-detail-card">
          <div class="findings-card-title">Inspection Target</div>
          <div class="text-xs font-mono text-zinc-300 truncate">${state.currentImage ? escapeHtml(state.currentImage.filename) : "No image selected"}</div>
          <div class="text-[10px] text-zinc-500 font-mono mt-1">${escapeHtml(runGuidance)}</div>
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

    let subMetricsHtml = "";
    if (tech.key === "statistical" && analysis.metrics) {
      const m = analysis.metrics;
      subMetricsHtml = `
        <div class="findings-detail-card">
          <div class="findings-card-title">Statistical Sub-Engine Readouts</div>
          <div class="grid grid-cols-2 gap-2 text-[11px] font-mono">
            <div class="p-2 rounded bg-black/30 border border-white/5">
              <span class="text-zinc-500 block text-[10px]">2D FFT Spikes</span>
              <span class="font-bold ${m.fft?.periodic_peaks_detected ? "text-amber-400" : "text-zinc-300"}">${m.fft?.spike_count ?? 0} peaks</span>
            </div>
            <div class="p-2 rounded bg-black/30 border border-white/5">
              <span class="text-zinc-500 block text-[10px]">BAG Phase Mismatch</span>
              <span class="font-bold ${m.bag?.mismatched_blocks_pct > 15 ? "text-amber-400" : "text-zinc-300"}">${m.bag?.mismatched_blocks_pct !== undefined ? m.bag.mismatched_blocks_pct.toFixed(1) + "%" : "0.0%"}</span>
            </div>
            <div class="p-2 rounded bg-black/30 border border-white/5">
              <span class="text-zinc-500 block text-[10px]">JPEG Ghost Foreign Q</span>
              <span class="font-bold ${m.ghost?.foreign_cluster_detected ? "text-rose-400" : "text-zinc-300"}">${m.ghost?.foreign_cluster_detected ? `~Q${m.ghost.foreign_quality} (${m.ghost.largest_cluster} blks)` : "None"}</span>
            </div>
            <div class="p-2 rounded bg-black/30 border border-white/5">
              <span class="text-zinc-500 block text-[10px]">LSB χ²/dof Stego</span>
              <span class="font-bold ${m.lsb?.stego_anomaly ? "text-rose-400" : "text-emerald-400"}">${m.lsb?.chi_per_dof !== undefined ? m.lsb.chi_per_dof.toFixed(2) : "N/A"} ${m.lsb?.stego_anomaly ? "(ALERT)" : "(Normal)"}</span>
            </div>
          </div>
        </div>
      `;
    } else if (tech.key === "keypoint" && analysis.metrics) {
      const m = analysis.metrics;
      subMetricsHtml = `
        <div class="findings-detail-card">
          <div class="findings-card-title">Spatial Copy-Move Readouts</div>
          <div class="grid grid-cols-2 gap-2 text-[11px] font-mono">
            <div class="p-2 rounded bg-black/30 border border-white/5">
              <span class="text-zinc-500 block text-[10px]">Matched Clone Pairs</span>
              <span class="font-bold ${m.matched_pairs >= 30 ? "text-rose-400" : "text-zinc-300"}">${m.matched_pairs ?? 0}</span>
            </div>
            <div class="p-2 rounded bg-black/30 border border-white/5">
              <span class="text-zinc-500 block text-[10px]">Displacement Clusters</span>
              <span class="font-bold ${m.clusters?.length > 0 ? "text-amber-400" : "text-zinc-300"}">${m.clusters?.length ?? 0}</span>
            </div>
          </div>
        </div>
      `;
    }

    bodyEl.innerHTML = `
      <div class="findings-detail-card">
        <div class="findings-card-title">Executive Telemetry</div>
        ${metricsHtml}
      </div>

      ${subMetricsHtml}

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
        <button class="findings-btn-run" onclick="runSingleTechnique('${tech.key}', event)" ${runDisabled ? "disabled" : ""}>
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
            <span id="findings-telemetry-mag-zoom" class="findings-metric-value text-white">${state.magnifierZoom}×</span>
          </div>
          <div class="findings-metric-box">
            <span class="findings-metric-label">Filter Mode</span>
            <span id="findings-telemetry-mag-filter" class="findings-metric-value text-zinc-300 capitalize">${escapeHtml(state.magnifierEnhancement)}</span>
          </div>
          <div class="findings-metric-box">
            <span class="findings-metric-label">Loupe Lock</span>
            <span id="findings-telemetry-mag-lock" class="findings-metric-value ${state.magnifierLocked ? "text-amber-400 font-bold" : "text-zinc-400"}">${state.magnifierLocked ? "LOCKED (L)" : "UNLOCKED"}</span>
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
            <span id="findings-telemetry-sweep-pos" class="findings-metric-value text-white">${state.levelSweepPos.toFixed(2)}</span>
          </div>
          <div class="findings-metric-box">
            <span class="findings-metric-label">Window Width</span>
            <span id="findings-telemetry-sweep-width" class="findings-metric-value text-zinc-300">${state.levelSweepWidth} / 255</span>
          </div>
        </div>
      `;
    } else if (tech.key === "luminance") {
      toolTelemetryHtml = `
        <div class="findings-metric-grid">
          <div class="findings-metric-box">
            <span class="findings-metric-label">Gradient Gain</span>
            <span id="findings-telemetry-lum-gain" class="findings-metric-value text-white">${state.luminanceIntensity.toFixed(1)}×</span>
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
            <span id="findings-telemetry-noise-gain" class="findings-metric-value text-white">${state.noiseAmplitude.toFixed(1)}×</span>
          </div>
          <div class="findings-metric-box">
            <span class="findings-metric-label">Equalization</span>
            <span id="findings-telemetry-noise-eq" class="findings-metric-value text-zinc-300">${state.noiseEqualize ? "Enabled" : "Disabled"}</span>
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

  // Case 3: Export Report Dossier
  if (tech.key === "export") {
    if (badgeEl) {
      badgeEl.textContent = state.analysisResults ? "Dossier Ready" : state.currentImage ? "Awaiting Suite" : "No target";
      badgeEl.className = "text-[10px] px-2 py-0.5 rounded font-mono bg-[#202024] text-zinc-400";
    }

    bodyEl.innerHTML = `
      <div class="findings-detail-card">
        <div class="findings-card-title">Export Options</div>
        <p class="text-xs text-zinc-300 leading-relaxed">${escapeHtml(tech.desc)}</p>
        <p class="text-[10px] text-zinc-500">${state.analysisResults ? "A report is ready to download." : "Open an image and wait for local analysis to finish."}</p>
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
  const displayName = ef.label || ef.name;
  const safeName = escapeHtml(displayName);
  const safeFile = escapeHtml(ef.name);
  const safeUrl = ef.url;
  const safeCat = escapeHtml(category);

  div.innerHTML = `
    <div>
      <div class="flex items-center justify-between mb-2">
        <span class="text-xs font-mono font-medium text-zinc-300 truncate max-w-[180px]" title="${safeFile}">${safeName}</span>
        <button class="text-[11px] text-zinc-400 hover:text-white font-mono transition" onclick="compareProofWithOriginal('${safeUrl}', '${safeName}', '${toolKey}')">Compare ↔</button>
      </div>
      <img src="${safeUrl}" alt="${safeName}" class="w-full h-44 object-contain rounded bg-black/40 border border-white/10 mb-2 hover:scale-[1.01] transition cursor-pointer" onclick="openLightbox('${safeUrl}', '${safeName}', '${safeCat}')" />
    </div>
    <div class="text-[10px] text-zinc-500 font-mono flex items-center justify-between">
      <span>${safeCat}</span>
      <div class="flex items-center gap-2">
        <button class="text-zinc-400 hover:text-white hover:underline" onclick="openLightbox('${safeUrl}', '${safeName}', '${safeCat}')">Enlarge ⤢</button>
        <a href="${safeUrl}" download="${safeFile}" class="hover:text-zinc-300 transition">Download ↓</a>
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
      slider = new window.ComparisonSlider(`compare-mount-${toolKey}`);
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
    ["Editing Software Tag", meta.software || "None declared"],
    ["Date / Time Original", meta.date_original || "Absent"],
    ["Date / Time Modified", meta.date_modified || "Absent"],
    ["GPS Coordinates", meta.has_gps ? `<span class="text-emerald-400 font-mono">${escapeHtml(meta.gps.formatted)}</span>` : "No GPS geotags"],
    ["Image Dimensions", meta.dimensions ? `${meta.dimensions.width} × ${meta.dimensions.height} px (${meta.dimensions.channels} ch)` : "-"],
    ["File Size", meta.size_bytes ? `${(meta.size_bytes / 1024).toFixed(1)} KB` : "-"],
  ];

  // Sprint 1 additions
  if (meta.jpeg_structure) {
    const q = meta.jpeg_structure.estimated_quality;
    const qc = meta.jpeg_structure.estimated_quality_chroma;
    const numTables = meta.jpeg_structure.quantization_tables?.length || 0;
    const qStr = q != null ? `~${q}${qc ? ` (Chroma ~${qc})` : ""} [from ${numTables} DQT tables]` : "Non-standard DQT";
    rows.push(["JPEG Quality (DQT)", `<span class="text-sky-300 font-mono">${escapeHtml(qStr)}</span>`]);
  }

  if (meta.trailing_bytes > 0) {
    const desc = meta.trailing_payload_type ? ` (${escapeHtml(meta.trailing_payload_type)})` : "";
    rows.push(["Trailing Payload (EOI)", `<span class="text-rose-400 font-mono font-semibold">${meta.trailing_bytes.toLocaleString()} bytes${desc}</span>`]);
  } else if (meta.jpeg_structure?.is_jpeg) {
    rows.push(["Trailing Payload (EOI)", `<span class="text-emerald-400 font-mono">Clean (0 bytes past EOI)</span>`]);
  }

  if (meta.c2pa_present) {
    const c2 = meta.c2pa_details || {};
    rows.push(["Content Credentials", `<span class="text-emerald-400 font-mono">C2PA Manifest Present (${c2.segments || 1} seg)</span>`]);
  }

  if (meta.ai_provenance && meta.ai_provenance.length > 0) {
    const aiLabels = meta.ai_provenance.map(a => `${a.label} (${a.source})`).join(", ");
    rows.push(["AI Generation Provenance", `<span class="text-amber-300 font-mono font-semibold">${escapeHtml(aiLabels)}</span>`]);
  }

  if (meta.thumbnail_present) {
    rows.push(["Embedded Hardware Thumbnail", `<span class="text-zinc-200 font-mono">Present (${Math.round((meta.thumbnail_bytes || 0) / 1024)} KB)</span>`]);
  }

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

  mapContainer.innerHTML = `
    <div class="p-6 text-center text-xs font-mono space-y-2">
      <div class="text-white font-bold text-sm">GPS coordinates found in image metadata</div>
      <div class="text-zinc-300">Latitude: <span class="text-white font-bold">${latitude.toFixed(6)}</span></div>
      <div class="text-zinc-300">Longitude: <span class="text-white font-bold">${longitude.toFixed(6)}</span></div>
      <a class="text-zinc-300 underline underline-offset-2 hover:text-white" target="_blank" rel="noopener noreferrer" href="https://www.openstreetmap.org/?mlat=${encodeURIComponent(latitude)}&mlon=${encodeURIComponent(longitude)}#map=14/${encodeURIComponent(latitude)}/${encodeURIComponent(longitude)}">Open location in OpenStreetMap</a>
      <div class="text-zinc-500 pt-2 text-[11px]">Only opens an external map if you choose this link.</div>
    </div>
  `;
}

function renderFileDigests(hashes = {}) {
  const list = document.getElementById("file-digest-list");
  if (!list) return;

  list.replaceChildren();
  [["MD5", hashes.md5], ["SHA-1", hashes.sha1], ["SHA-256", hashes.sha256]].forEach(([label, value]) => {
    const item = document.createElement("div");
    item.className = "metadata-digest-item";

    const term = document.createElement("dt");
    term.textContent = label;
    const description = document.createElement("dd");
    description.textContent = value || "Unavailable";

    item.append(term, description);
    list.appendChild(item);
  });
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
  const hasReport = Boolean(results?.summary_md);
  if (pre) pre.textContent = hasReport
    ? results.summary_md
    : "Open an image and run local analysis to create a report.";

  const downloadMdBtn = document.getElementById("btn-download-md");
  if (downloadMdBtn) {
    downloadMdBtn.disabled = !hasReport;
    downloadMdBtn.onclick = hasReport ? () => downloadFile(`${results.image_name}_forensics_report.md`, results.summary_md) : null;
  }

  const downloadJsonBtn = document.getElementById("btn-download-json");
  if (downloadJsonBtn) {
    downloadJsonBtn.disabled = !hasReport;
    downloadJsonBtn.onclick = hasReport ? () => downloadFile(`${results.image_name}_forensics_report.json`, JSON.stringify(results.report, null, 2)) : null;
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
      <div class="text-[10px] text-zinc-500 mt-1">Select an image and run the available browser analysis.</div>
    `;
  }

  document.getElementById("metadata-proof-container")?.classList.add("hidden");
  document.getElementById("metadata-proof-gallery")?.replaceChildren();
  document.getElementById("ela-evidence-proof")?.classList.add("hidden");
  document.getElementById("ela-proof-gallery")?.replaceChildren();

  const resetGallery = (id, message) => {
    const gallery = document.getElementById(id);
    if (!gallery) return;
    const empty = document.createElement("div");
    empty.className = "p-8 text-center text-xs font-mono text-zinc-500 col-span-full";
    empty.textContent = message;
    gallery.replaceChildren(empty);
  };
  const pairwise = document.getElementById("keypoint-mode")?.value === "pairwise";
  resetGallery("keypoint-evidence-gallery", pairwise
    ? "Add a comparison image and run pairwise matching."
    : "Copy-move candidates appear after the automatic image analysis completes.");
  resetGallery("prnu-evidence-gallery", state.currentImage
    ? "Run the reference comparison to generate a residual map."
    : "Add a target image and dimension-matched references to compare.");
  resetGallery("shadow-evidence-gallery", "Shadow geometry evidence appears after image analysis completes.");
  resetGallery("statistical-evidence-gallery", "Descriptive statistics appear after image analysis completes.");
  const triageMount = document.getElementById("executive-triage-mount");
  if (triageMount) {
    triageMount.classList.add("hidden");
    triageMount.innerHTML = "";
  }
  renderExportTab(null);
  updateLeftSidebarAlerts({});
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
  const lbDownload = document.getElementById("lightbox-download-btn");

  if (!lb || !lbImg) return;

  lbImg.src = imgUrl;
  if (lbTitle) lbTitle.textContent = title;
  if (lbSubtitle) lbSubtitle.textContent = subtitle;
  if (lbDownload) {
    lbDownload.href = imgUrl;
    lbDownload.download = title || "evidence_proof.png";
  }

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

function renderExecutiveTriage(triage, analyses) {
  const mount = document.getElementById("executive-triage-mount");
  if (!mount) return;

  if (!triage) {
    mount.classList.add("hidden");
    mount.innerHTML = "";
    return;
  }

  mount.classList.remove("hidden");

  let meterBg = "bg-emerald-500";
  if (triage.score >= 70) meterBg = "bg-rose-500";
  else if (triage.score >= 40) meterBg = "bg-amber-500";

  const anomalyPills = (triage.anomalies || []).map((a) => {
    const isCrit = a.severity === "critical";
    const pillBorder = isCrit ? "border-rose-500/40 bg-rose-500/10 text-rose-300" : "border-amber-500/40 bg-amber-500/10 text-amber-300";
    return `
      <div class="flex items-start gap-1.5 p-1.5 rounded text-[11px] font-mono border ${pillBorder}">
        <span class="font-bold uppercase tracking-wider ${isCrit ? "text-rose-400" : "text-amber-400"}">[${escapeHtml(a.severity.substring(0, 4))}]</span>
        <div class="flex-1 min-w-0">
          <div class="font-medium text-white truncate">${escapeHtml(a.label)}</div>
          <div class="text-[10px] text-zinc-400 line-clamp-2">${escapeHtml(a.description)}</div>
        </div>
      </div>
    `;
  }).join("");

  mount.innerHTML = `
    <div class="findings-detail-card bg-[#141418] border border-white/10 p-2.5 rounded-lg mb-2">
      <div class="flex items-center justify-between mb-2">
        <span class="text-[10px] font-mono font-medium text-zinc-400 uppercase tracking-wider">Forensic Triage</span>
        <span class="text-[10px] px-2 py-0.5 rounded font-mono font-semibold border ${triage.badgeColor}">${escapeHtml(triage.badgeText)}</span>
      </div>

      <!-- Severity Meter -->
      <div class="mb-2.5">
        <div class="flex items-center justify-between text-[11px] font-mono mb-1">
          <span class="text-zinc-400">Tamper Risk Score</span>
          <span class="font-bold text-white">${triage.score}%</span>
        </div>
        <div class="w-full h-1.5 bg-zinc-800 rounded-full overflow-hidden">
          <div class="h-full ${meterBg} transition-all duration-500 rounded-full" style="width: ${triage.score}%"></div>
        </div>
      </div>

      <!-- Discrepancy & Corroboration Summary -->
      <div class="flex items-center justify-between text-[10px] font-mono text-zinc-400 border-t border-white/10 pt-2 mb-2">
        <span class="flex items-center gap-1">
          <span class="w-2 h-2 rounded-full ${triage.criticalCount > 0 ? "bg-rose-500" : "bg-zinc-600"}"></span>
          <span>${triage.criticalCount} Critical</span>
        </span>
        <span class="flex items-center gap-1">
          <span class="w-2 h-2 rounded-full ${triage.warningCount > 0 ? "bg-amber-500" : "bg-zinc-600"}"></span>
          <span>${triage.warningCount} Warning</span>
        </span>
        <span class="flex items-center gap-1">
          <span class="w-2 h-2 rounded-full bg-emerald-500"></span>
          <span>${triage.cleanSignals?.length || 0} Clean</span>
        </span>
      </div>

      <!-- Anomaly List or Clean State -->
      <div class="space-y-1.5">
        ${triage.anomalies?.length > 0 ? anomalyPills : `
          <div class="p-2 rounded bg-emerald-500/10 border border-emerald-500/20 text-[11px] text-emerald-300 font-mono">
            ✓ Container, EXIF, and statistical engines show no cross-engine tampering discrepancies.
          </div>
        `}
      </div>
    </div>
  `;
}

// Global exports
window.state = state;
window.refreshAdvancedInputControls = refreshAdvancedInputControls;
window.switchTab = switchTab;
window.toggleToolComparison = toggleToolComparison;
window.compareProofWithOriginal = compareProofWithOriginal;
window.openLightbox = openLightbox;
window.closeLightbox = closeLightbox;
window.toggleMagnifierLock = toggleMagnifierLock;
if (!window.runSingleTechnique) window.runSingleTechnique = runSingleTechnique;
window.renderSelectedTechniqueFindings = renderSelectedTechniqueFindings;
window.renderExecutiveTriage = renderExecutiveTriage;
window.updateLeftSidebarAlerts = updateLeftSidebarAlerts;
if (!window.runAnalysisSuite) window.runAnalysisSuite = runAnalysisSuite;
window.renderDeepDiveModules = renderDeepDiveModules;
window.renderExportTab = renderExportTab;
window.handleUpload = handleUpload;
window.showToast = showToast;
