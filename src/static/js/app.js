import { ForensicCanvasEngine, hasTransparency, pixelLuma } from "./forensic_canvas.js";
import { ComparisonSlider } from "./slider.js";
import { inspectLocalFile } from "./local-inspector.js";
import { clearLocalImages, listLocalImages, readActiveTarget, saveActiveTarget, saveLocalImages } from "./local-store.js";
import {
  analyzeModule, automaticKeys, buildReport, matchingResidualReferences, moduleLabels,
  releaseEvidence, statusLabels,
} from "./local-mode.js";

const state = {
  sessionImages: [],         // Image File objects and derived inspection stay in IndexedDB on this device.
  currentImage: null,        // Currently active selected image item
  keypointReferenceId: null,
  activeTab: "tab-case", // Case workspace default
  analysisResults: null,
  caseResults: new Map(),
  analysisJob: null,
  intakeBusy: false,
  activeSliders: {},         // toolKey -> ComparisonSlider instance
  comparingTools: new Set(), // Set of toolKey strings currently in comparison mode
  canvasComparisonTools: new Set(),
  // Canvas tool parameters
  magnifierZoom: 4,
  magnifierEnhancement: "none",
  magnifierLocked: false,
  magnifierLockPos: null,
  levelSweepPos: 0.5,
  levelSweepWidth: 32,
  luminanceIntensity: 2.0,
  noiseAmplitude: 5.0,
  noiseEqualize: true,
  elaQuality: 90,
  elaScale: 20,
  rawTags: {},
};

const forensicCanvas = new ForensicCanvasEngine();
let sourceImgElement = null;
let canvasSource = null;
let magnifierCrop = null;
let elaPreview = null;
let elaRenderQueue = Promise.resolve();

function showToast(message, type = "error", durationMs = 5000) {
  const container = document.getElementById("toast-container") || createToastContainer();
  const toast = document.createElement("div");
  toast.className = `toast-notification toast-${type}`;
  toast.innerHTML = `
    <span class="toast-message">${escapeHtml(message)}</span>
    <button type="button" class="toast-close" aria-label="Dismiss notification">✕</button>
  `;
  toast.setAttribute("role", type === "error" ? "alert" : "status");
  toast.querySelector("button").addEventListener("click", () => toast.remove());
  container.appendChild(toast);
  // Trigger entrance animation
  requestAnimationFrame(() => toast.classList.add("toast-visible"));
  setTimeout(() => {
    if (toast.contains(document.activeElement)) return;
    toast.classList.remove("toast-visible");
    setTimeout(() => toast.remove(), 300);
  }, durationMs);
}

function createToastContainer() {
  const c = document.createElement("div");
  c.id = "toast-container";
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
  initFindingsControls();
  void registerOfflineApp();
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
    tab.addEventListener("click", () => {
      if (activeMobileDrawer !== tools.id) return;
      closeDrawers();
      workspace?.focus();
    });
  });
  document.addEventListener("keydown", (event) => {
    if (event.defaultPrevented || document.getElementById("evidence-lightbox")?.open) return;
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
  const status = document.getElementById("offline-status");
  let cacheState = "Preparing offline cache";
  const updateStatus = () => {
    if (status) status.textContent = `${cacheState} · ${navigator.onLine ? "online" : "offline"}`;
  };
  window.addEventListener("online", updateStatus);
  window.addEventListener("offline", updateStatus);
  if (import.meta.env.DEV) {
    cacheState = "Development preview";
    updateStatus();
    return;
  }
  if (!("serviceWorker" in navigator)) {
    cacheState = "Offline caching unavailable";
    updateStatus();
    return;
  }
  try {
    updateStatus();
    const registration = await navigator.serviceWorker.register("./sw.js", { scope: "./" });
    const updateWorkerState = () => {
      cacheState = registration.active ? "Offline ready"
        : registration.installing?.state === "redundant" ? "Offline cache unavailable" : "Preparing offline cache";
      updateStatus();
    };
    const watchInstall = () => {
      const installing = registration.installing;
      installing?.addEventListener("statechange", () => {
        if (installing.state === "redundant" && !registration.active) {
          cacheState = "Offline cache unavailable";
          updateStatus();
        } else {
          updateWorkerState();
        }
      });
      updateWorkerState();
    };
    registration.addEventListener("updatefound", watchInstall);
    watchInstall();
    void navigator.serviceWorker.ready.then(() => {
      cacheState = "Offline ready";
      updateStatus();
    });
  } catch (error) {
    console.warn("Offline cache could not be registered:", error);
    cacheState = "Offline cache unavailable";
    updateStatus();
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
        setToolComparison("keypoint", null);
        if (modeSelect) modeSelect.value = tab.dataset.analysisMode;
        refreshAdvancedInputControls();
      }
      switchTab(targetId);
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
  document.getElementById("case-dropzone-open-btn")?.addEventListener("click", () => {
    document.getElementById("file-input")?.click();
  });

  const dropzone = document.getElementById("case-empty-intake-panel");
  for (const type of ["dragenter", "dragover", "dragleave", "drop"]) {
    dropzone?.addEventListener(type, (event) => {
      if (!event.dataTransfer?.types.includes("Files")) return;
      dropzone.classList.toggle("drag-active", type === "dragenter" || type === "dragover");
    });
  }

  document.querySelectorAll("[data-case-goto]").forEach((button) => {
    button.addEventListener("click", () => {
      const targetTab = button.dataset.caseGoto;
      if (button.dataset.caseMode) {
        const modeSelect = document.getElementById("keypoint-mode");
        setToolComparison("keypoint", null);
        if (modeSelect) modeSelect.value = button.dataset.caseMode;
        refreshAdvancedInputControls();
      }
      switchTab(targetTab);
      document.getElementById("center-stage")?.focus();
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
    const thumb = document.getElementById("case-target-thumb");
    thumb?.removeAttribute("src");
    if (thumb) thumb.alt = "";
    for (const id of ["case-target-filename", "case-target-dimensions-size", "case-target-format-badge", "case-target-sha256", "case-target-mime"]) {
      document.getElementById(id)?.replaceChildren();
    }
  } else {
    emptyIntakePanel?.classList.add("hidden");
    activeTargetPanel?.classList.remove("hidden");

    const meta = activeImage.inspection?.metadata || {};
    const dims = meta.dimensions;
    const size = activeImage.file?.size;
    const format = meta.format || "IMAGE";
    const sha256 = meta.hashes?.sha256 || "Unavailable";
    const mime = meta.mime_type || "Unknown";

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
      if (size) parts.push(`${(size / 1024).toFixed(1)} KiB`);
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
        const isTarget = item.role === "suspect";
        const itemBtn = document.createElement(isTarget ? "button" : "div");
        if (isTarget) {
          itemBtn.type = "button";
          itemBtn.dataset.caseImage = item.id;
        }
        const isActive = activeImage && activeImage.id === item.id;
        itemBtn.className = `case-inventory-item ${isActive ? "is-active" : ""}`;
        if (isTarget) itemBtn.setAttribute("aria-pressed", String(Boolean(isActive)));

        const roleBadge = item.role === "suspect"
          ? `<span class="text-[9px] font-mono px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-300 uppercase">Target</span>`
          : item.role === "compare"
          ? `<span class="text-[9px] font-mono px-1.5 py-0.5 rounded bg-blue-500/20 text-blue-300 uppercase">Compare</span>`
          : `<span class="text-[9px] font-mono px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 uppercase">Noise Ref</span>`;

        const dims = item.inspection?.metadata?.dimensions;
        const dimsText = dims ? `${dims.width}×${dims.height}` : "";

        itemBtn.innerHTML = `
          <img src="${item.image_url}" alt="" class="case-inventory-thumb" />
          <div class="min-w-0 flex-1 text-left">
            <div class="text-xs font-semibold text-zinc-200 truncate">${escapeHtml(item.filename)}</div>
            <div class="flex items-center gap-1.5 mt-1">
              ${roleBadge}
              <span class="text-[10px] font-mono text-zinc-500">${dimsText}</span>
            </div>
          </div>
        `;
        if (isTarget) itemBtn.addEventListener("click", () => {
          selectSessionImage(item);
          inventoryGrid.querySelector(`[data-case-image="${item.id}"]`)?.focus();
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

  }

  if (targetId === "tab-keypoint") renderDeepDiveModules(state.analysisResults?.analyses);
  renderExecutiveTriage(state.analysisResults?.triage);
  renderSelectedTechniqueFindings(targetId);
}

// ---------------------------------------------------------------------------
// 3. Local file intake & case filmstrip
// ---------------------------------------------------------------------------

function initRibbonUploads() {
  const inputs = [
    ["btn-upload-suspect", "file-input", "suspect"],
    ["btn-upload-compare", "compare-file-input", "compare"],
    ["btn-upload-prnu", "ref-files-input", "prnu"],
  ];
  for (const [buttonId, inputId, role] of inputs) {
    const input = document.getElementById(inputId);
    document.getElementById(buttonId)?.addEventListener("click", () => input?.click());
    input?.addEventListener("change", () => {
      const files = Array.from(input.files);
      input.value = "";
      if (files.length) void importImages(files, role);
    });
  }
  document.getElementById("btn-run-pairwise")?.addEventListener("click", () => runAnalysisSuite("keypoint-pairwise"));
  document.getElementById("btn-run-prnu")?.addEventListener("click", () => runAnalysisSuite("prnu"));
  document.getElementById("keypoint-reference-select")?.addEventListener("change", (event) => {
    setToolComparison("keypoint", null);
    state.keypointReferenceId = event.currentTarget.value || null;
    refreshAdvancedInputControls();
    renderDeepDiveModules(state.analysisResults?.analyses);
    renderSelectedTechniqueFindings(state.activeTab);
  });
  window.addEventListener("dragover", (event) => {
    if (event.dataTransfer?.types.includes("Files")) event.preventDefault();
  });
  window.addEventListener("drop", (event) => {
    if (!event.dataTransfer?.files.length) return;
    event.preventDefault();
    void importImages(Array.from(event.dataTransfer.files), "suspect");
  });
}

async function importImages(files, role) {
  if (state.intakeBusy) {
    showToast("Wait for the current case operation to finish.", "warning");
    return;
  }
  if (role !== "suspect" && !state.currentImage) return;
  state.intakeBusy = true;
  updateCaseControls();
  setLoadingState(true, files.length === 1 ? `Inspecting ${files[0].name}…` : `Inspecting ${files.length} files…`);
  const accepted = [];
  const rejected = [];
  try {
    for (const file of files) {
      try {
        const item = await makeLocalImageItem(file, role);
        const duplicate = [...state.sessionImages, ...accepted].some((existing) =>
          existing.role === role && existing.inspection.metadata.hashes.sha256 === item.inspection.metadata.hashes.sha256
        );
        if (duplicate) {
          URL.revokeObjectURL(item.image_url);
          rejected.push(`${file.name} already exists in this case for this role.`);
        } else {
          accepted.push(item);
        }
      } catch (error) {
        rejected.push(`${file.name}: ${error.message}`);
      }
    }
    if (accepted.length) {
      try {
        await saveLocalImages(accepted);
      } catch {
        showToast("Local storage is unavailable. The added files are available until you close or reload this page.", "warning", 8000);
      }
      state.sessionImages.push(...accepted);
      if (role === "suspect") {
        selectSessionImage(accepted[0]);
      } else {
        if (role === "compare") {
          setToolComparison("keypoint", null);
          state.keypointReferenceId = accepted.at(-1).id;
        } else {
          setToolComparison("prnu", null);
        }
        renderRibbon();
      }
    }
    if (rejected.length) showToast(rejected.join("\n"), accepted.length ? "warning" : "error", 9000);
    if (role !== "suspect" || accepted.length === 0) announceStatus(`${accepted.length} added, ${rejected.length} skipped.`);
  } finally {
    state.intakeBusy = false;
    setLoadingState(false);
    updateCaseControls();
    if (role === "suspect" && accepted.length) document.getElementById("btn-upload-suspect")?.focus();
    renderDeepDiveModules(state.analysisResults?.analyses);
    renderSelectedTechniqueFindings(state.activeTab);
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
    : "Find similarly textured blocks with a shared displacement. Repeated scene patterns can also match.";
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
  const targetHash = state.currentImage?.inspection?.metadata?.hashes?.sha256;
  const compareItems = state.sessionImages.filter((item) =>
    item.role === "compare" && (!targetHash || item.inspection.metadata.hashes?.sha256 !== targetHash)
  );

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
  if (compareButton) compareButton.disabled = !state.currentImage || state.intakeBusy;
  if (pairwiseRunButton) pairwiseRunButton.disabled = !state.currentImage || !state.keypointReferenceId || Boolean(state.analysisJob) || state.intakeBusy;
  updateComparisonControls();

  const noiseItems = state.sessionImages.filter((item) => item.role === "prnu");
  const noiseStatus = document.getElementById("prnu-reference-status");
  const noiseList = document.getElementById("prnu-reference-list");
  const noiseButton = document.getElementById("btn-upload-prnu");
  const noiseRunButton = document.getElementById("btn-run-prnu");
  const matchingNoiseItems = matchingResidualReferences(state.currentImage, state.sessionImages);
  if (noiseStatus) noiseStatus.textContent = !state.currentImage
    ? "Choose a target image first."
    : !noiseItems.length
      ? "No reference images added."
      : matchingNoiseItems.length
        ? `${matchingNoiseItems.length} unique, dimension-matched reference image${matchingNoiseItems.length === 1 ? "" : "s"} selected (up to 6).`
        : "Add distinct reference images with the same dimensions as the target.";
  if (noiseList) {
    noiseList.replaceChildren();
    for (const item of noiseItems) {
      const li = document.createElement("li");
      const dims = item.inspection?.metadata?.dimensions;
      li.textContent = dims ? `${item.filename} · ${dims.width} × ${dims.height}` : item.filename;
      noiseList.append(li);
    }
  }
  if (noiseButton) noiseButton.disabled = !state.currentImage || state.intakeBusy;
  if (noiseRunButton) noiseRunButton.disabled = matchingNoiseItems.length === 0 || Boolean(state.analysisJob) || state.intakeBusy;
}

async function makeLocalImageItem(file, role) {
  const inspection = await inspectLocalFile(file, (percent) => {
    announceStatus(`Hashing ${file.name}: ${percent}%`);
  });
  return {
    id: crypto.randomUUID(),
    createdAt: Date.now(),
    filename: file.name,
    file,
    image_url: URL.createObjectURL(file.slice(0, file.size, inspection.metadata.mime_type)),
    role,
    inspection,
  };
}

async function restoreSession() {
  state.intakeBusy = true;
  updateCaseControls();
  try {
    const [images, activeId] = await Promise.all([listLocalImages(), readActiveTarget()]);
    state.sessionImages = images;
    const targets = images.filter((item) => item.role === "suspect");
    const target = targets.find((item) => item.id === activeId) || targets.at(-1);
    if (target) selectSessionImage(target);
    else renderRibbon();
  } catch (error) {
    console.warn("Could not restore local case images:", error);
    showToast("Local case storage could not be read. New images can still be inspected during this visit.", "warning", 8000);
  } finally {
    state.intakeBusy = false;
    updateCaseControls();
  }
}

function updateCaseControls() {
  const disable = (id, disabled) => {
    const element = document.getElementById(id);
    if (element) element.disabled = disabled;
  };
  for (const id of ["btn-upload-suspect", "case-dropzone-open-btn", "workspace-empty-open"]) disable(id, state.intakeBusy);
  disable("btn-clear-local", state.intakeBusy || !state.sessionImages.length);
  disable("btn-run-all", state.intakeBusy || !state.currentImage || Boolean(state.analysisJob));
  refreshAdvancedInputControls();
}

function initClearLocalCase() {
  document.getElementById("btn-clear-local")?.addEventListener("click", async () => {
    if (state.intakeBusy || !window.confirm("Remove all images from this browser’s local case?")) return;
    state.intakeBusy = true;
    updateCaseControls();
    try {
      const storageError = await clearLocalImages().then(() => null, (error) => error);
      cancelAnalysis();
      closeLightbox();
      for (const tool of state.comparingTools) setToolComparison(tool, null);
      for (const item of state.sessionImages) URL.revokeObjectURL(item.image_url);
      for (const results of state.caseResults.values()) {
        for (const entry of Object.values(results)) releaseEvidence(entry);
      }
      state.caseResults.clear();
      state.sessionImages = [];
      state.currentImage = null;
      state.analysisResults = null;
      state.keypointReferenceId = null;
      state.rawTags = {};
      document.getElementById("keypoint-mode").value = "copy-move";
      clearClientCanvasTools();
      renderRibbon();
      document.getElementById("quick-metadata-tbody")?.replaceChildren();
      document.getElementById("raw-metadata-tbody")?.replaceChildren();
      document.getElementById("leaflet-map")?.replaceChildren();
      renderFileDigests({});
      renderStringsTab({});
      document.getElementById("metadata-content-container")?.classList.add("hidden");
      switchTab("tab-case");
      renderAnalysisViews();
      setSystemStatus(storageError ? "Open case cleared" : "Case cleared");
      if (storageError) showToast(`The browser could not clear saved case data. ${storageError.message}`, "warning");
    } catch (error) {
      showToast(`Could not clear local case storage: ${error.message}`);
    } finally {
      state.intakeBusy = false;
      updateCaseControls();
      document.getElementById("btn-upload-suspect")?.focus();
    }
  });
}

function selectSessionImage(item) {
  if (item.role !== "suspect" || state.currentImage?.id === item.id) return;
  cancelAnalysis();
  closeLightbox();
  for (const tool of state.comparingTools) setToolComparison(tool, null);
  state.currentImage = item;
  state.analysisResults = null;
  void saveActiveTarget(item.id).catch(() => {});
  updateWorkspaceEmptyState();
  renderRibbon();
  applyLoadedImage(item);
  const results = state.caseResults.get(item.id);
  const missing = automaticKeys.filter((key) => !results?.[key]);
  renderAnalysisViews();
  if (missing.length) void executeAnalysis(missing);
  else setSystemStatus("Local inspection complete");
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
  if (clearButton) clearButton.disabled = state.intakeBusy || state.sessionImages.length === 0;

  if (state.sessionImages.length === 0) {
    if (emptyHint) emptyHint.classList.remove("hidden");
    strip.innerHTML = "";
    if (emptyHint) strip.appendChild(emptyHint);
    return;
  }

  if (emptyHint) emptyHint.classList.add("hidden");
  strip.innerHTML = "";

  state.sessionImages.forEach((item) => {
    const isTarget = item.role === "suspect";
    const card = document.createElement(isTarget ? "button" : "div");
    if (isTarget) {
      card.type = "button";
      card.dataset.ribbonImage = item.id;
    }
    const isActive = state.currentImage?.id === item.id;
    card.className = `ribbon-card ${isActive ? "active" : ""}`;
    card.title = item.role === "suspect"
      ? item.filename + " (target)\nSelect as the active analysis target"
      : item.filename + " (" + item.role + ")\nReference images are not analysis targets";
    card.setAttribute("aria-label", item.filename + ", " + item.role + (isActive ? ", active target" : ""));
    if (isTarget) card.setAttribute("aria-pressed", String(isActive));

    const meta = item.inspection?.metadata || {};
    const dimsStr = meta.dimensions ? `${meta.dimensions.width}×${meta.dimensions.height}` : (meta.format || "IMG");

    const roleBadgeClass = item.role === "compare" ? "ribbon-badge-compare" : "ribbon-badge-prnu";
    const roleLabel = item.role === "compare" ? "Compare" : "Noise ref";
    const roleBadge = item.role === "suspect" ? "" : `<span class="ribbon-badge ${roleBadgeClass}">${roleLabel}</span>`;

    card.innerHTML = `
      <img src="${item.image_url}" alt="" class="ribbon-thumb" />
      <span class="ribbon-meta">
        <span class="ribbon-name">${escapeHtml(item.filename)}</span>
        <span class="ribbon-sub">
          ${roleBadge}
          <span>${escapeHtml(dimsStr)}</span>
        </span>
      </span>
    `;

    if (isTarget) card.addEventListener("click", () => {
      selectSessionImage(item);
      strip.querySelector(`[data-ribbon-image="${item.id}"]`)?.focus();
    });

    strip.appendChild(card);
  });
  const activeCard = strip.querySelector(".ribbon-card.active");
  if (activeCard) {
    const stripBounds = strip.getBoundingClientRect();
    const bounds = activeCard.getBoundingClientRect();
    if (bounds.right > stripBounds.right) strip.scrollLeft += bounds.right - stripBounds.right;
    else if (bounds.left < stripBounds.left) strip.scrollLeft += bounds.left - stripBounds.left;
  }
  if (state.activeTab === "tab-case") renderCaseWorkspace();
}

function applyLoadedImage(item) {
  if (state.activeTab === "tab-case") renderCaseWorkspace();
  // Reveal metadata container, hide empty notice
  const container = document.getElementById("metadata-content-container");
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
  document.getElementById("exif-search-input").value = "";
  document.getElementById("strings-search-input").value = "";
  state.rawTags = meta.raw_tags || {};
  renderRawMetadataTable(state.rawTags);

  // Render embedded strings and original-file digests inside the metadata view.
  renderFileDigests(meta.hashes || {});
  renderStringsTab(item.inspection?.strings || {});

  // Load into client canvas tools
  setupClientCanvasTools(item.image_url);
}

// ---------------------------------------------------------------------------
// 4. Universal Toggleable Comparison Slider
// ---------------------------------------------------------------------------

const canvasComparisons = {
  "level-sweep": "Luminance slice",
  luminance: "Luminance gradient",
  noise: "Median residual",
  ela: "JPEG recompression preview",
};

function initCompareButtons() {
  for (const button of document.querySelectorAll(".btn-toggle-compare")) {
    button.addEventListener("click", () => {
      const key = button.dataset.tool;
      if (state.comparingTools.has(key)) {
        setToolComparison(key, null);
      } else {
        const layer = comparisonLayer(key);
        if (layer?.canvas) layer.url = layer.canvas.toDataURL("image/png");
        if (layer) setToolComparison(key, layer);
      }
    });
  }
}

function activeKeypointKey() {
  return document.getElementById("keypoint-mode")?.value === "pairwise" ? "keypoint-pairwise" : "keypoint";
}

function getDisplayedAnalysis(key, analyses = state.analysisResults?.analyses) {
  const result = analyses?.[key];
  if (key === "keypoint-pairwise" && result?.references[0]?.id !== state.keypointReferenceId) return null;
  if (key === "prnu" && result) {
    const ids = matchingResidualReferences(state.currentImage, state.sessionImages).map(({ id }) => id);
    if (ids.length !== result.references.length || ids.some((id, index) => id !== result.references[index].id)) return null;
  }
  return result;
}

function comparisonLayer(key) {
  const canvas = document.getElementById(`${key}-canvas`);
  if (canvasComparisons[key]) {
    if (canvas?.dataset.comparable === "true") return { canvas, label: canvasComparisons[key] };
    return null;
  }
  const moduleKey = key === "keypoint" ? activeKeypointKey() : key;
  return getDisplayedAnalysis(moduleKey)?.evidence_files.find((item) => item.comparable);
}

function updateComparisonControls() {
  for (const button of document.querySelectorAll(".btn-toggle-compare")) {
    const key = button.dataset.tool;
    const open = state.comparingTools.has(key);
    button.disabled = !open && !comparisonLayer(key);
    button.setAttribute("aria-pressed", String(open));
    button.classList.toggle("active", open);
    const label = button.querySelector("span");
    if (label) label.textContent = open ? "Exit comparison" : "Compare";
  }
}

function setToolComparison(key, layer) {
  const mount = document.getElementById(`compare-mount-${key}`);
  const content = document.getElementById(`tool-content-${key}`);
  if (!mount || !content) return;
  mount.classList.toggle("hidden", !layer);
  content.classList.toggle("hidden", Boolean(layer));
  if (layer && state.currentImage) {
    const slider = state.activeSliders[key] ||= new ComparisonSlider(mount.id);
    slider.setImages(state.currentImage.image_url, layer.url, layer.label);
    slider.setPosition(50);
    state.comparingTools.add(key);
    if (layer.canvas) state.canvasComparisonTools.add(key);
    else state.canvasComparisonTools.delete(key);
  } else {
    const slider = state.activeSliders[key];
    if (slider) {
      for (const img of mount.querySelectorAll("img")) img.removeAttribute("src");
    }
    state.comparingTools.delete(key);
    state.canvasComparisonTools.delete(key);
  }
  updateComparisonControls();
}

function refreshCanvasComparison(key, canvas) {
  if (state.canvasComparisonTools.has(key)) {
    if (canvas.dataset.comparable === "true") {
      state.activeSliders[key].setImages(state.currentImage.image_url, canvas.toDataURL("image/png"), canvasComparisons[key]);
    } else {
      setToolComparison(key, null);
    }
  }
  updateComparisonControls();
}

// ---------------------------------------------------------------------------
// 5. Client-Side Interactive Forensic Tools
// ---------------------------------------------------------------------------

function clearClientCanvasTools() {
  if (sourceImgElement) {
    sourceImgElement.onload = null;
    sourceImgElement.onerror = null;
    sourceImgElement = null;
  }
  canvasSource = null;
  elaPreview = null;
  state.magnifierLockPos = null;
  const lockButton = document.getElementById("btn-toggle-lock");
  state.magnifierLocked = false;
  lockButton.setAttribute("aria-pressed", "false");
  document.getElementById("magnifier-lens").classList.remove("active");
  document.getElementById("magnifier-hud").classList.add("hidden");
  document.getElementById("magnifier-announcement").textContent = "";

  for (const key of ["magnifier", "level-sweep", "luminance", "noise", "ela"]) {
    const canvas = document.getElementById(`${key}-canvas`);
    canvas.width = 1;
    canvas.height = 1;
    canvas.hidden = true;
    if (key !== "magnifier") setCanvasComparable(key, canvas, false);
  }
  const histogram = document.getElementById("histogram-preview-canvas");
  histogram.getContext("2d").clearRect(0, 0, histogram.width, histogram.height);
  const status = document.getElementById("ela-preview-status");
  status.hidden = true;
  status.textContent = "";
}

function setupClientCanvasTools(imageUrl) {
  clearClientCanvasTools();
  const metadata = state.currentImage?.inspection?.metadata;
  const estimatedQuality = metadata?.jpeg_structure?.estimated_quality;
  state.elaQuality = Number.isFinite(estimatedQuality) ? Math.max(1, Math.min(100, Math.round(estimatedQuality))) : 90;
  document.getElementById("ela-quality-slider").value = state.elaQuality;
  document.getElementById("ela-quality-val").textContent = state.elaQuality;

  const image = new Image();
  sourceImgElement = image;
  image.onload = () => {
    if (image !== sourceImgElement) return;
    const scale = Math.min(1, 1000 / Math.max(image.naturalWidth, image.naturalHeight));
    const preview = document.createElement("canvas");
    preview.width = Math.max(1, Math.round(image.naturalWidth * scale));
    preview.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const context = preview.getContext("2d", { willReadFrequently: true });
    context.imageSmoothingQuality = "high";
    context.drawImage(image, 0, 0, preview.width, preview.height);
    const pixels = context.getImageData(0, 0, preview.width, preview.height);
    canvasSource = {
      preview,
      pixels,
      transparent: hasTransparency(pixels),
      histogram: null,
      jpeg: Boolean(metadata?.jpeg_structure),
    };
    updateELAControls(canvasSource.transparent);
    initMagnifier();
    const render = canvasRenderers[state.activeTab];
    if (render) void render();
  };
  image.onerror = () => {
    if (image !== sourceImgElement) return;
    clearClientCanvasTools();
    showToast("The browser could not decode this image for pixel inspection.");
  };
  image.src = imageUrl;
}

function setCanvasComparable(tool, canvas, isReady) {
  if (isReady) canvas.dataset.comparable = "true";
  else delete canvas.dataset.comparable;
  const button = document.querySelector(`.btn-toggle-compare[data-tool="${tool}"]`);
  if (button) button.disabled = !isReady && !state.comparingTools.has(tool);
  if (isReady) refreshCanvasComparison(tool, canvas);
}

function initMagnifier() {
  const canvas = document.getElementById("magnifier-canvas");
  const { preview } = canvasSource;
  canvas.width = preview.width;
  canvas.height = preview.height;
  canvas.getContext("2d").drawImage(preview, 0, 0);
  canvas.hidden = false;
  state.magnifierLockPos = {
    mx: Math.floor(sourceImgElement.naturalWidth / 2),
    my: Math.floor(sourceImgElement.naturalHeight / 2),
  };
  renderMagnifierAtCurrentPoint();
}

function renderMagnifierAtCurrentPoint(announce = false) {
  const point = state.magnifierLockPos;
  if (point) renderMagnifierLens(point.mx, point.my, announce);
}

function magnifierPointFromEvent(event, canvas) {
  const rect = canvas.getBoundingClientRect();
  return {
    mx: Math.floor(Math.min(sourceImgElement.naturalWidth - 1, Math.max(0, (event.clientX - rect.left) / rect.width * sourceImgElement.naturalWidth))),
    my: Math.floor(Math.min(sourceImgElement.naturalHeight - 1, Math.max(0, (event.clientY - rect.top) / rect.height * sourceImgElement.naturalHeight))),
  };
}

function renderMagnifierLens(mx, my, announce = false) {
  if (!canvasSource || state.activeTab !== "tab-magnifier") return;
  const canvas = document.getElementById("magnifier-canvas");
  const lens = document.getElementById("magnifier-lens");
  const lensCanvas = document.getElementById("lens-canvas");
  if (!canvas.clientWidth || !canvas.clientHeight) return;

  const image = sourceImgElement;
  const size = Math.min(220, canvas.clientWidth, Math.max(64, canvas.clientHeight));
  const maxLeft = Math.max(0, canvas.clientWidth - size);
  const maxTop = Math.max(0, canvas.clientHeight - size);
  const centerX = (mx + 0.5) / image.naturalWidth * canvas.clientWidth;
  const centerY = (my + 0.5) / image.naturalHeight * canvas.clientHeight;
  lens.style.left = `${Math.min(maxLeft, Math.max(0, centerX - size / 2))}px`;
  lens.style.top = `${Math.min(maxTop, Math.max(0, centerY - size / 2))}px`;
  lens.style.width = `${size}px`;
  lens.style.height = `${size}px`;
  lens.classList.add("active");

  const zoom = state.magnifierZoom;
  const radius = Math.floor((size - 1) / (2 * zoom));
  const cropSize = radius * 2 + 1;
  if (!magnifierCrop) magnifierCrop = document.createElement("canvas");
  magnifierCrop.width = cropSize;
  magnifierCrop.height = cropSize;
  const cropContext = magnifierCrop.getContext("2d", { willReadFrequently: true });
  cropContext.drawImage(image, mx - radius, my - radius, cropSize, cropSize, 0, 0, cropSize, cropSize);
  const data = cropContext.getImageData(0, 0, cropSize, cropSize);
  const center = (radius * cropSize + radius) * 4;
  const [red, green, blue, alpha] = data.data.subarray(center, center + 4);

  switch (state.magnifierEnhancement) {
    case "histeq": forensicCanvas.equalizeRGB(data); break;
    case "contrast": forensicCanvas.autoContrast(data); break;
    case "contrast-channel": forensicCanvas.autoContrast(data, true); break;
    case "edges": forensicCanvas.laplacianEdges(data); break;
    case "invert": forensicCanvas.invertColors(data); break;
  }
  if (state.magnifierEnhancement !== "none") cropContext.putImageData(data, 0, 0);

  lensCanvas.width = size;
  lensCanvas.height = size;
  const lensContext = lensCanvas.getContext("2d");
  lensContext.imageSmoothingEnabled = false;
  const drawSize = cropSize * zoom;
  const offset = Math.floor((size - drawSize) / 2);
  lensContext.drawImage(magnifierCrop, offset, offset, drawSize, drawSize);
  updateMagnifierHUD(mx, my, red, green, blue, alpha, announce);
}

function updateMagnifierHUD(x, y, red, green, blue, alpha, announce) {
  const hex = alpha ? `#${[red, green, blue].map((channel) => channel.toString(16).padStart(2, "0")).join("").toUpperCase()}` : "Transparent";
  const luma = Math.round(pixelLuma(red, green, blue));
  document.getElementById("hud-hex").textContent = hex;
  document.getElementById("hud-coords").textContent = `X: ${x}, Y: ${y}`;
  document.getElementById("hud-rgb").textContent = alpha ? `sRGB: ${red}, ${green}, ${blue} · Alpha: ${alpha}` : "Alpha: 0";
  document.getElementById("hud-luma").textContent = alpha ? `Luma: ${luma} / 255` : "Luma: —";
  document.getElementById("hud-color-swatch").style.backgroundColor = alpha ? `rgb(${red} ${green} ${blue} / ${alpha / 255})` : "transparent";
  document.getElementById("hud-zoom-tag").textContent = `${state.magnifierZoom}×`;
  document.getElementById("magnifier-hud").classList.remove("hidden");
  if (announce) {
    document.getElementById("magnifier-announcement").textContent = `Pixel ${x}, ${y}. ${hex}. ${alpha ? `Luma ${luma}.` : ""}`;
  }
}

function toggleMagnifierLock() {
  if (!canvasSource || state.activeTab !== "tab-magnifier") return;
  state.magnifierLocked = !state.magnifierLocked;
  document.getElementById("btn-toggle-lock").setAttribute("aria-pressed", String(state.magnifierLocked));
  syncInteractiveTelemetry();
}

function paintCanvasTool(tool, transform) {
  if (!canvasSource) return;
  const { pixels } = canvasSource;
  const canvas = document.getElementById(`${tool}-canvas`);
  canvas.width = pixels.width;
  canvas.height = pixels.height;
  const context = canvas.getContext("2d");
  const output = context.createImageData(pixels.width, pixels.height);
  transform(pixels, output);
  context.putImageData(output, 0, 0);
  canvas.hidden = false;
  setCanvasComparable(tool, canvas, true);
}

function renderLevelSweep() {
  paintCanvasTool("level-sweep", (pixels, output) => {
    forensicCanvas.processLevelSweep(pixels, output, state.levelSweepPos, state.levelSweepWidth);
    canvasSource.histogram ??= forensicCanvas.computeLumaHistogram(pixels);
    forensicCanvas.drawSweepHistogram(
      document.getElementById("histogram-preview-canvas"),
      canvasSource.histogram,
      state.levelSweepPos,
      state.levelSweepWidth,
    );
  });
}

function renderLuminanceGradient() {
  paintCanvasTool("luminance", (pixels, output) =>
    forensicCanvas.processLuminanceGradient(pixels, output, state.luminanceIntensity));
}

function renderNoiseAnalysis() {
  paintCanvasTool("noise", (pixels, output) =>
    forensicCanvas.processNoiseAnalysis(pixels, output, state.noiseAmplitude, state.noiseEqualize));
}

function updateELAControls(disabled) {
  for (const id of ["ela-quality-slider", "ela-scale-slider"]) {
    document.getElementById(id).disabled = disabled;
  }
}

async function renderFastELA() {
  const source = canvasSource;
  if (!source) return;
  const canvas = document.getElementById("ela-canvas");
  const status = document.getElementById("ela-preview-status");
  status.hidden = false;
  if (source.transparent) {
    status.textContent = "JPEG recompression is unavailable because the decoded preview contains transparency.";
    return;
  }

  const { width, height } = source.pixels;
  const quality = state.elaQuality;
  if (elaPreview?.source !== source || elaPreview.quality !== quality) {
    setCanvasComparable("ela", canvas, false);
    canvas.hidden = true;
    status.textContent = "Rendering JPEG recompression preview…";
    const preview = { source, quality };
    elaPreview = preview;
    preview.result = elaRenderQueue.then(() => {
      if (preview !== elaPreview) return null;
      return forensicCanvas.processFastELA(source.preview, source.pixels, quality);
    });
    elaRenderQueue = preview.result.catch(() => {});
  }
  const preview = elaPreview;
  try {
    const differences = await preview.result;
    if (!differences || preview !== elaPreview || source !== canvasSource) return;
    canvas.width = width;
    canvas.height = height;
    forensicCanvas.drawELAPreview(canvas.getContext("2d"), differences, width, height, state.elaScale);
    canvas.hidden = false;
    status.textContent = [
      source.jpeg ? "JPEG recompression preview." : "JPEG conversion preview for a non-JPEG source.",
      width !== sourceImgElement.naturalWidth || height !== sourceImgElement.naturalHeight
        ? `Reduced to ${width} × ${height} pixels.`
        : "",
    ].filter(Boolean).join(" ");
    setCanvasComparable("ela", canvas, true);
  } catch (error) {
    if (preview !== elaPreview || source !== canvasSource) return;
    elaPreview = null;
    status.textContent = error instanceof Error ? error.message : "Could not render a JPEG preview.";
    setCanvasComparable("ela", canvas, false);
    refreshCanvasComparison("ela", canvas);
  }
}

const canvasRenderers = {
  "tab-level-sweep": renderLevelSweep,
  "tab-luminance": renderLuminanceGradient,
  "tab-noise": renderNoiseAnalysis,
  "tab-ela": renderFastELA,
};

function syncInteractiveTelemetry() {
  const values = {
    "sweep-pos": state.levelSweepPos.toFixed(2),
    "sweep-width": `${state.levelSweepWidth} / 255`,
    "lum-gain": `${state.luminanceIntensity.toFixed(1)}×`,
    "noise-gain": `${state.noiseAmplitude.toFixed(1)}×`,
    "noise-eq": state.noiseEqualize ? "Enabled" : "Disabled",
    "mag-zoom": `${state.magnifierZoom}×`,
    "mag-filter": document.getElementById("magnifier-enhancement-select").selectedOptions[0].text,
    "mag-lock": state.magnifierLocked ? "Locked" : "Follows pointer",
  };
  for (const [metric, value] of Object.entries(values)) {
    const output = document.getElementById(`findings-telemetry-${metric}`);
    if (output) output.textContent = value;
  }
}

function initClientToolControls() {
  let renderFrame = 0;
  const schedule = (render) => {
    cancelAnimationFrame(renderFrame);
    renderFrame = requestAnimationFrame(() => { void render(); });
  };

  const magnifier = document.getElementById("magnifier-canvas");
  magnifier.addEventListener("pointermove", (event) => {
    if (!canvasSource || state.magnifierLocked || event.pointerType === "touch") return;
    state.magnifierLockPos = magnifierPointFromEvent(event, magnifier);
    schedule(renderMagnifierAtCurrentPoint);
  });
  magnifier.addEventListener("click", (event) => {
    if (!canvasSource) return;
    state.magnifierLockPos = magnifierPointFromEvent(event, magnifier);
    renderMagnifierAtCurrentPoint(true);
  });
  magnifier.addEventListener("keydown", (event) => {
    const movement = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
    if (!canvasSource || !movement) return;
    event.preventDefault();
    const distance = event.shiftKey ? 10 : 1;
    const point = state.magnifierLockPos;
    point.mx = Math.max(0, Math.min(sourceImgElement.naturalWidth - 1, point.mx + movement[0] * distance));
    point.my = Math.max(0, Math.min(sourceImgElement.naturalHeight - 1, point.my + movement[1] * distance));
    renderMagnifierAtCurrentPoint(true);
  });
  const magnifierResizeObserver = new ResizeObserver(() => renderMagnifierAtCurrentPoint());
  magnifierResizeObserver.observe(magnifier);

  function selectPreset(buttons, field, value) {
    for (const button of buttons) {
      const selected = Number(button.dataset[field]) === value;
      button.classList.toggle("active", selected);
      button.setAttribute("aria-pressed", String(selected));
    }
  }

  const zoomButtons = document.querySelectorAll("[data-zoom]");
  for (const button of zoomButtons) {
    button.addEventListener("click", () => {
      state.magnifierZoom = Number(button.dataset.zoom);
      selectPreset(zoomButtons, "zoom", state.magnifierZoom);
      renderMagnifierAtCurrentPoint();
      syncInteractiveTelemetry();
    });
  }
  document.getElementById("magnifier-enhancement-select").addEventListener("change", (event) => {
    state.magnifierEnhancement = event.currentTarget.value;
    renderMagnifierAtCurrentPoint();
    syncInteractiveTelemetry();
  });
  document.getElementById("btn-toggle-lock").addEventListener("click", toggleMagnifierLock);

  function bindRange(id, stateKey, format, render) {
    const input = document.getElementById(`${id}-slider`);
    const output = document.getElementById(`${id}-val`);
    input.addEventListener("input", () => {
      const value = input.valueAsNumber;
      state[stateKey] = value;
      output.textContent = format(value);
      syncInteractiveTelemetry();
      schedule(render);
    });
    return input;
  }

  const sweepPosition = bindRange("sweep-pos", "levelSweepPos", (value) => value.toFixed(2), renderLevelSweep);
  bindRange("sweep-width", "levelSweepWidth", String, renderLevelSweep);
  document.getElementById("level-sweep-canvas").addEventListener("wheel", (event) => {
    if (!event.shiftKey || !event.deltaY || !canvasSource) return;
    event.preventDefault();
    sweepPosition.value = Math.max(0, Math.min(1, sweepPosition.valueAsNumber + (event.deltaY > 0 ? -0.02 : 0.02)));
    sweepPosition.dispatchEvent(new Event("input"));
  }, { passive: false });

  const luminanceButtons = document.querySelectorAll(".lum-preset-btn");
  const luminanceRange = bindRange("luminance-intensity", "luminanceIntensity", (value) => {
    selectPreset(luminanceButtons, "lum", value);
    return `${value.toFixed(1)}×`;
  }, renderLuminanceGradient);
  for (const button of luminanceButtons) {
    button.addEventListener("click", () => {
      luminanceRange.value = button.dataset.lum;
      luminanceRange.dispatchEvent(new Event("input"));
    });
  }
  bindRange("noise-amp", "noiseAmplitude", (value) => `${value.toFixed(1)}×`, renderNoiseAnalysis);
  document.getElementById("noise-equalize-check").addEventListener("change", (event) => {
    state.noiseEqualize = event.currentTarget.checked;
    syncInteractiveTelemetry();
    schedule(renderNoiseAnalysis);
  });
  bindRange("ela-quality", "elaQuality", String, renderFastELA);
  bindRange("ela-scale", "elaScale", (value) => `${value}×`, renderFastELA);
  document.getElementById("btn-run-all").addEventListener("click", () => runAnalysisSuite("all"));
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
// 7. Local analysis lifecycle and result views
// ---------------------------------------------------------------------------

function setSystemStatus(message) {
  const status = document.getElementById("system-status-text");
  if (status) status.textContent = message;
  announceStatus(message);
}

function updateProgress(completed, total) {
  const progress = document.getElementById("ribbon-progress-container");
  progress?.classList.toggle("hidden", !total);
  const percent = document.getElementById("ribbon-progress-pct");
  if (percent && total) percent.textContent = `${Math.round(completed / total * 100)}%`;
}

function cancelAnalysis() {
  const job = state.analysisJob;
  state.analysisJob = null;
  job?.controller.abort();
  updateProgress(0, 0);
}

function runAnalysisSuite(key = "all") {
  if (!state.currentImage || state.analysisJob || state.intakeBusy) return;
  const keys = key === "all" ? automaticKeys : [key];
  return executeAnalysis(keys);
}

async function executeAnalysis(keys) {
  const image = state.currentImage;
  if (!image) return;
  const controller = new AbortController();
  const job = { controller, key: keys[0] };
  state.analysisJob = job;
  const results = state.caseResults.get(image.id) || {};
  state.caseResults.set(image.id, results);
  const pairwiseReference = state.sessionImages.find((item) => item.id === state.keypointReferenceId);
  const residualReferences = matchingResidualReferences(image, state.sessionImages);
  updateCaseControls();

  try {
    for (const [index, key] of keys.entries()) {
      job.key = key;
      updateProgress(index, keys.length);
      setSystemStatus(`Running ${moduleLabels[key]} (${index + 1}/${keys.length})`);
      renderSelectedTechniqueFindings(state.activeTab);
      const references = key === "prnu" ? residualReferences
        : key === "keypoint-pairwise" && pairwiseReference ? [pairwiseReference]
        : [];
      const result = await analyzeModule(key, image, references, controller.signal);
      if (state.analysisJob !== job) {
        releaseEvidence(result);
        return;
      }
      if (state.comparingTools.has(key) && !state.canvasComparisonTools.has(key)) setToolComparison(key, null);
      if (results[key]) closeLightbox(results[key].evidence_files);
      releaseEvidence(results[key]);
      results[key] = result;
      renderAnalysisViews();
    }
    const failed = keys.filter((key) => results[key].status === "error").length;
    setSystemStatus(failed ? `Analysis finished with ${failed} failed tool${failed === 1 ? "" : "s"}` : "Local inspection complete");
  } catch (error) {
    if (!controller.signal.aborted) {
      setSystemStatus("Analysis interrupted");
      showToast(`Analysis error: ${error.message}`);
    }
  } finally {
    if (state.analysisJob === job) {
      state.analysisJob = null;
      updateProgress(0, 0);
      updateCaseControls();
      renderSelectedTechniqueFindings(state.activeTab);
    }
  }
}

function renderAnalysisViews() {
  const results = state.caseResults.get(state.currentImage?.id);
  state.analysisResults = results && Object.keys(results).length ? buildReport(state.currentImage, results) : null;
  const analyses = state.analysisResults?.analyses;
  updateLeftSidebarAlerts(analyses);
  renderDeepDiveModules(analyses);
  renderExecutiveTriage(state.analysisResults?.triage);
  renderExportTab(state.analysisResults);
  renderSelectedTechniqueFindings(state.activeTab);
  updateCaseControls();
}

function updateLeftSidebarAlerts(analyses = {}) {
  let total = 0;
  for (const [key] of Object.entries(moduleLabels)) {
    const badge = document.getElementById(`badge-nav-${key}`);
    const count = analyses[key]?.observations.length || 0;
    total += count;
    if (badge) {
      badge.className = count ? "nav-tab-badge badge-warning" : "nav-tab-badge hidden";
      badge.textContent = count ? String(count) : "";
      if (count) badge.setAttribute("aria-label", `${count} review flag${count === 1 ? "" : "s"}`);
      else badge.removeAttribute("aria-label");
    }
  }
  const summary = document.getElementById("sidebar-alert-pill");
  if (summary) summary.textContent = `${total} review flag${total === 1 ? "" : "s"}`;
}

function renderDeepDiveModules(analyses) {
  const displays = {
    metadata: ["metadata-proof-gallery", "Metadata comparison", "metadata-proof-container"],
    ela: ["ela-proof-gallery", "JPEG recompression", "ela-evidence-proof"],
    keypoint: ["keypoint-evidence-gallery", "Repeated-region candidates"],
    prnu: ["prnu-evidence-gallery", "Reference residuals"],
    shadow: ["shadow-evidence-gallery", "Shadow candidates"],
    statistical: ["statistical-evidence-gallery", "Image statistics"],
  };
  for (const [tool, [id, category, wrapper]] of Object.entries(displays)) {
    const gallery = document.getElementById(id);
    if (!gallery) continue;
    const key = tool === "keypoint" ? activeKeypointKey() : tool;
    const entry = getDisplayedAnalysis(key, analyses);
    const files = entry?.evidence_files || [];
    document.getElementById(wrapper)?.classList.toggle("hidden", !files.length);
    if (files.length) {
      gallery.replaceChildren(...files.map((file) => createEvidenceCard(file, file.category || category, tool)));
    } else if (!wrapper) {
      const message = document.createElement("p");
      message.className = "col-span-full p-6 text-sm text-zinc-400";
      message.textContent = entry?.findings[0] || (["keypoint-pairwise", "prnu"].includes(key)
        ? "Select references and run this comparison." : "Results appear here after analysis.");
      gallery.replaceChildren(message);
    } else {
      gallery.replaceChildren();
    }
  }
  updateComparisonControls();
}

function initFindingsControls() {
  document.getElementById("findings-detail-body")?.addEventListener("click", (event) => {
    const run = event.target.closest("[data-run-technique]");
    if (run) {
      void runAnalysisSuite(run.dataset.runTechnique);
      return;
    }
    const proof = event.target.closest("[data-evidence-index]");
    if (proof) {
      const entry = getDisplayedAnalysis(proof.dataset.evidenceTool);
      const file = entry?.evidence_files[Number(proof.dataset.evidenceIndex)];
      if (file) openLightbox(file.url, file.label || file.name, entry.label, file.name);
    }
  });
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
      desc: "Shows the magnitude and direction of local brightness changes.",
    },
    "tab-noise": {
      key: "noise",
      title: "Noise Residual",
      type: "interactive",
      desc: "Subtracts a median-filtered image to highlight fine texture, edges and noise.",
    },
    "tab-ela": {
      key: "ela",
      title: "Error Level Analysis",
      type: "engine",
      desc: "Shows pixel differences after JPEG recompression. Image detail, scaling and the browser encoder affect this preview.",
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
      desc: "Computes 2D Fast Fourier Transform (FFT) frequency spectrum, RGB principal component (PC3), JPEG 8×8 Block Artifact Grid (BAG), JPEG recompression minima, and a least-significant-bit pairs-of-values statistic.",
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
      key: "keypoint-pairwise",
      title: "Pairwise ORB image matching",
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

  if (tech.type === "engine") {
    const analysis = getDisplayedAnalysis(tech.key);
    const pending = state.analysisJob?.key === tech.key;
    const referencesRequired = tech.key === "keypoint-pairwise" || tech.key === "prnu";
    const hasReferences = tech.key === "keypoint-pairwise" ? Boolean(state.keypointReferenceId)
      : matchingResidualReferences(state.currentImage, state.sessionImages).length > 0;
    const cannotRun = !state.currentImage || Boolean(state.analysisJob) || state.intakeBusy || (referencesRequired && !hasReferences);
    const status = pending ? "Running" : analysis ? statusLabels[analysis.status]
      : !state.currentImage ? "No target" : referencesRequired && !hasReferences ? "Needs input" : "Ready";
    if (badgeEl) {
      badgeEl.textContent = status;
      badgeEl.className = `text-xs px-2 py-0.5 rounded ${analysis?.status === "error" ? "badge-warning" : "badge-neutral"}`;
    }
    const list = (items) => items.map((item) => `<li>${escapeHtml(item)}</li>`).join("");
    bodyEl.innerHTML = `
      <div class="findings-detail-card">
        <p class="text-xs text-zinc-300 leading-relaxed">${escapeHtml(tech.desc)}</p>
        ${analysis ? `<p class="text-xs text-zinc-400 mt-2">${statusLabels[analysis.status]} in ${analysis.seconds.toFixed(2)} s</p>` : ""}
        <div class="pt-2">
          <button type="button" class="findings-btn-run" data-run-technique="${tech.key}" ${cannotRun ? "disabled" : ""}>
            ${analysis ? "Run again" : "Run analysis"}
          </button>
        </div>
      </div>
      ${analysis?.findings.length ? `
        <div class="findings-detail-card">
          <h3 class="findings-card-title">Results</h3>
          <ul class="text-xs text-zinc-300 space-y-2 list-disc pl-4">${list(analysis.findings)}</ul>
        </div>` : ""}
      ${analysis?.limitations.length ? `
        <div class="findings-detail-card">
          <h3 class="findings-card-title">Method limits</h3>
          <ul class="text-xs text-zinc-300 space-y-2 list-disc pl-4">${list(analysis.limitations)}</ul>
        </div>` : ""}
      ${analysis?.evidence_files.length ? `
        <div class="findings-detail-card">
          <h3 class="findings-card-title">Evidence images</h3>
          <div class="findings-proof-grid">
            ${analysis.evidence_files.map(({ url, name, label }, index) => `
              <button type="button" class="findings-proof-thumb-card" data-evidence-tool="${tech.key}" data-evidence-index="${index}">
                <img src="${escapeHtml(url)}" alt="" class="findings-proof-thumb-img" loading="lazy">
                <span class="findings-proof-thumb-title" title="${escapeHtml(label || name)}">${escapeHtml(label || name)}</span>
              </button>`).join("")}
          </div>
        </div>` : ""}
    `;
    return;
  }

  // Case 2: Interactive Canvas Tool (Magnifier, Level Sweep, Luminance, Noise)
  if (tech.type === "interactive") {
    if (badgeEl) {
      badgeEl.textContent = state.currentImage ? "Live inspection" : "No target";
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
            <span id="findings-telemetry-mag-filter" class="findings-metric-value text-zinc-300">${escapeHtml(document.getElementById("magnifier-enhancement-select").selectedOptions[0].text)}</span>
          </div>
          <div class="findings-metric-box">
            <span class="findings-metric-label">Loupe Lock</span>
            <span id="findings-telemetry-mag-lock" class="findings-metric-value text-zinc-300">${state.magnifierLocked ? "Locked" : "Follows pointer"}</span>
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
            <span class="findings-metric-label">Gradient method</span>
            <span class="findings-metric-value text-zinc-300">Central differences</span>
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
          ${tech.key !== "magnifier" ? `<div>• Use <strong class="text-white">Compare</strong> to inspect the preview alongside the original.</div>` : ""}
          ${tech.key === "magnifier" ? `<div>• Use <strong class="text-white">Lock position</strong> to keep the loupe over a selected pixel.</div>` : ""}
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
          <div>Tool results and limits</div>
          <div>Original-file digests</div>
          <div>Evidence image names and reference digests</div>
        </div>
      </div>
    `;
  }
}

function createEvidenceCard(file, category, tool) {
  const card = document.createElement("article");
  card.className = "rounded-lg border border-white/10 bg-[#101014] p-3 flex flex-col gap-2 min-w-0";
  const title = document.createElement("h3");
  title.className = "text-sm font-medium text-zinc-200";
  title.textContent = file.label || file.name;
  const open = document.createElement("button");
  open.type = "button";
  open.className = "block w-full rounded bg-black/40 border border-white/10";
  open.setAttribute("aria-label", `Enlarge ${title.textContent}`);
  const img = document.createElement("img");
  img.src = file.url;
  img.alt = "";
  img.loading = "lazy";
  img.className = "w-full h-44 object-contain";
  open.append(img);
  open.addEventListener("click", () => openLightbox(file.url, title.textContent, category, file.name));
  const actions = document.createElement("div");
  actions.className = "flex flex-wrap items-center gap-3 text-xs text-zinc-300";
  if (file.comparable && document.getElementById(`compare-mount-${tool}`)) {
    const compare = document.createElement("button");
    compare.type = "button";
    compare.textContent = "Compare";
    compare.addEventListener("click", () => {
      setToolComparison(tool, file);
      document.querySelector(`.btn-toggle-compare[data-tool="${tool}"]`)?.focus();
    });
    actions.append(compare);
  }
  const download = document.createElement("a");
  download.href = file.url;
  download.download = file.name;
  download.textContent = "Download";
  download.setAttribute("aria-label", `Download ${title.textContent}`);
  actions.append(download);
  card.append(title, open, actions);
  return card;
}

// ---------------------------------------------------------------------------
// 9. Metadata & Strings Inspectors
// ---------------------------------------------------------------------------

function renderQuickMetadata(meta) {
  const container = document.getElementById("quick-metadata-tbody");
  if (!container) return;

  container.innerHTML = "";
  const rows = [
    ["Capture Device / Camera", escapeHtml(meta.camera || "Not recorded in Exif")],
    ["Editing Software Tag", escapeHtml(meta.software || "None declared")],
    ["Date / Time Original", escapeHtml(meta.date_original || "Absent")],
    ["Date / Time Modified", escapeHtml(meta.date_modified || "Absent")],
    ["GPS Coordinates", meta.has_gps ? `<span class="text-emerald-400 font-mono">${escapeHtml(meta.gps.formatted)}</span>` : "No GPS geotags"],
    ["Image Dimensions", meta.dimensions ? `${meta.dimensions.width} × ${meta.dimensions.height} px` : "-"],
    ["File Size", meta.size_bytes ? `${(meta.size_bytes / 1024).toFixed(1)} KiB` : "-"],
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
    rows.push(["Bytes after image terminator", `<span class="text-amber-300 font-mono">${meta.trailing_bytes.toLocaleString()} bytes${desc}</span>`]);
  } else if (meta.image_end_found === true) {
    rows.push(["Bytes after image terminator", "0 bytes"]);
  }
  if (meta.structure_warning) rows.push(["Container parsing", escapeHtml(meta.structure_warning)]);
  if (meta.parser_warning) rows.push(["Metadata parsing", escapeHtml(meta.parser_warning)]);

  if (meta.c2pa_present) {
    const c2 = meta.c2pa_details || {};
    rows.push(["Content Credentials", `<span class="text-emerald-400 font-mono">C2PA manifest store, unverified (${c2.segments || 1} seg)</span>`]);
  }

  if (meta.ai_provenance && meta.ai_provenance.length > 0) {
    const aiLabels = meta.ai_provenance.map(a => `${a.label} (${a.source})`).join(", ");
    rows.push(["Generation-related metadata", `<span class="text-amber-300 font-mono font-semibold">${escapeHtml(aiLabels)}</span>`]);
  }

  if (meta.thumbnail_present) {
    rows.push(["Embedded Exif thumbnail", `<span class="text-zinc-200 font-mono">Present (${(meta.thumbnail_bytes || 0).toLocaleString()} bytes)</span>`]);
  }

  rows.forEach(([k, v]) => {
    const tr = document.createElement("tr");
    tr.className = "border-b border-zinc-800/40 text-xs";
    tr.innerHTML = `
      <th scope="row" class="py-2.5 px-3 text-left font-medium text-zinc-400">${k}</th>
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
  return String(str ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

function downloadFile(filename, content) {
  const blob = new Blob([content], { type: filename.endsWith(".json") ? "application/json" : "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function openLightbox(imgUrl, title, subtitle, filename) {
  const dialog = document.getElementById("evidence-lightbox");
  if (!dialog) return;
  const image = document.getElementById("lightbox-img");
  image.src = imgUrl;
  image.alt = title;
  document.getElementById("lightbox-title").textContent = title;
  document.getElementById("lightbox-subtitle").textContent = subtitle;
  const download = document.getElementById("lightbox-download-btn");
  download.href = imgUrl;
  download.download = filename;
  if (!dialog.open) dialog.showModal();
}

function closeLightbox(files) {
  const dialog = document.getElementById("evidence-lightbox");
  if (!dialog?.open || (files && !files.some(({ url }) => document.getElementById("lightbox-img").src === url))) return;
  dialog.close();
}

function initLightbox() {
  const dialog = document.getElementById("evidence-lightbox");
  dialog?.addEventListener("close", () => {
    document.getElementById("lightbox-img").removeAttribute("src");
    document.getElementById("lightbox-download-btn").removeAttribute("href");
  });
}

function renderExecutiveTriage(triage) {
  const mount = document.getElementById("executive-triage-mount");
  if (!mount) return;
  mount.classList.toggle("hidden", !triage || state.activeTab !== "tab-case");
  if (!triage) {
    mount.replaceChildren();
    return;
  }
  const count = triage.observations.length;
  mount.innerHTML = `
    <section class="findings-detail-card">
      <h3 class="findings-card-title">Review observations</h3>
      <p class="text-sm font-medium text-zinc-200">${count} review flag${count === 1 ? "" : "s"}</p>
      <p class="text-xs text-zinc-400">${triage.completed} completed · ${triage.unavailable} unavailable · ${triage.failed} failed</p>
      ${count ? `<ul class="mt-2 space-y-2">
        ${triage.observations.map(({ label, description }) => `
          <li class="rounded border border-amber-500/30 px-2 py-1.5">
            <p class="text-xs font-medium text-amber-200">${escapeHtml(label)}</p>
            <p class="text-xs text-zinc-300">${escapeHtml(description)}</p>
          </li>`).join("")}
      </ul>` : ""}
      <p class="mt-2 text-xs text-zinc-400">The measurements support manual review and do not establish authenticity.</p>
    </section>
  `;
}
