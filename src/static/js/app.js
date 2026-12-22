import { summary, compareTags, thumbnailFacts, chunkExplorer, profileFacts, stringChart } from "./inspection-details.js";
import { jpegOverview } from "./jpeg-details.js";
import { imageDownloadName } from "./download-name.js";
import { getSharedRegion, holdOriginal, onSharedRegionChange, releaseOriginal, setInspectionSource } from "./inspection-options.js";
import { createPracticePair } from "./practice-pair.js";
import { initWorkbenchControls, rememberTab, lastTab, refreshSettings, addCopyButton } from "./workbench-controls.js";
import "@fontsource-variable/inter";
import "@fontsource-variable/jetbrains-mono";
import { createAdvancedViews } from "./advanced-views.js";
import { downloadCsv } from "./csv.js";
import { heatmapColors } from "./heatmap-palettes.js";
import { pairwiseTabs, registration, fileRows, perceptualHashRows, metadataComparisonRows, filterMetadataComparisonRows, isDirectPairwiseMode } from "./pairwise.js";
import { AnalysisQueue, analysisSlots } from "./analysis-queue.js";
import { jpegOutputs, statisticalOutputs } from "./statistical-outputs.js";
import { setRunButtonBusy, setToolBusy, syncTabBusy } from "./tool-activity.js";
import {initSteg, selectStegTarget, inspectStegOffset, ensureStegScan} from "./steg-view.js";
import { cloneSettings } from "./clone-settings.js";
import { ForensicCanvasEngine, channelPalette, hasTransparency, pixelLuma, blendPixels, adjustTones, autoToneLevels, initialElaGain, initialSweepPosition, renderThumbnailProofOverlay } from "./forensic_canvas.js";
import { inspectionView, setInspectionTarget, clearInspectionTargets, forgetInspectionTarget } from "./inspection-view.js";
import { ComparisonSlider } from "./slider.js";
import { displayImageBytes, inspectLocalFile } from "./local-inspector.js";
import { metadataGroups } from "./metadata-sources.js";
import { renderAboutTool } from "./tool-about.js";
import { createPortableReportControl } from "./portable-report.js";
import { renderAnalysisDetails, renderLsbGauge, renderPcaDetails } from "./analysis-details.js";
import { clearContentCredentials, ensureContentCredentials, showContentCredentials } from "./c2pa-view.js";
import { openStreetMapUrls } from "./gps-preview.js";
import { fetchRemoteImage } from "./remote-image.js";
import { clearLocalImages, deleteLocalImages, listLocalImages, readActiveTarget, saveActiveTarget, saveLocalImages } from "./local-store.js";
import {
  analyzeModule, automaticKeys, buildReport, groupEvidenceFiles, matchingResidualReferences, residualReferencePlan, targetReferences, moduleLabels, renderPortablePreviews, suiteKeys,
  isRegionFeatureFinding, mergeAnalysisOutput, releaseEvidence, statusLabels,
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
  luminanceSmoothRadius: 0,
  luminanceMode: "normal",
  luminanceLightAngle: 45,
  edgeRadius: 1,
  edgeSmoothRadius: 0,
  edgeGain: 3,
  edgePalette: "inferno",
  noiseAmplitude: 1,
  noiseEqualize: true,
  noiseMode: "median",
  elaQuality: 90,
  elaScale: 20,
  elaThreshold: 0,
  elaDisplay: "rgb",
  elaDisplayMode: "ela",
  channelBitPlane: 8,
  channelDisplay: "native",
  exifGroup: "",
  exifRaw: false,
  pairwiseDiffMode: "aligned",
  pairwiseDiffViz: "rgb",
  pairwiseDiffGain: 4,
  pairwiseDiffThreshold: 0,
  pairwiseSwap: false,
  pairwiseDetailsView: "summary",
  pairwiseDiffModeManual: false,
  pairwiseMetaDiffOnly: false,
  pairwiseMetaGroup: "",
  pairwiseMetaRaw: false,
  pairwiseMetaSearch: "",
  outputFilters: {},         // toolKey -> category filter for grouped evidence ("all" by default)
};

const advancedViews = createAdvancedViews({
  toast: showToast,
  getContext: () => ({
    item: state.currentImage,
    references: [
      ...state.sessionImages.filter(item => item.role === "suspect" && item !== state.currentImage),
      ...targetReferences(state.currentImage, state.sessionImages),
    ],
    jpeg: getDisplayedAnalysis("jpeg-compression"),
    canRun: !state.intakeBusy && !state.analysisJob,
  }),
  onStatus: () => {
    renderDeepDiveModules(state.analysisResults?.analyses, TAB_TOOL_MAP[state.activeTab] || undefined);
    updateCaseControls();
  },
  showLocalSpectra: () => {
    state.outputFilters.statistical = statisticalOutputs.local.name;
    renderDeepDiveModules(state.analysisResults?.analyses, "statistical");
    document.getElementById(`output-statistical-${statisticalOutputs.local.name}`)?.focus();
  },
});

const forensicCanvas = new ForensicCanvasEngine();
let sourceImgElement = null;
let canvasSource = null;
let magnifierCrop = null;
let magnifierRefPixels = null;
let magnifierRefLoadingId = null;
let quantizedRequest = null;
let quantizedResult = null;
let elaPreview = null;
let elaRenderQueue = Promise.resolve();
let iccInspection = null;
const pixelInspectionGeneration = {hidden:0, color:0};
let pcaWorker = null;
let pcaPending = false;
let pcaRequestId = 0;
const pcaCache = new Map();
let stringsWorker = null;
let stringsTimer = null;
let stringsPage = 0;
let stringsRequestId = 0;
let lastThumbnailOverlayUrl = null;
let elaGhostCurve = null;
let ghostCurveWorker = null;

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
  initAboutPanels();
  initTabs();
  initSubtabs("metadata", () => {
    updateCaseControls();
    syncThumbnailOverlayControls();
  });
  initSubtabs("steg", syncStegSubtab);
  initSteg(renderAnalysisViews);
  initHomeNavigation();
  initCaseWorkspace();
  initPcaPreview();
  initRibbonUploads();
  for (const media of document.querySelectorAll(".analysis-canvas, #magnifier-canvas, #pca-preview-image, #steg-image, #lightbox-img")) {
    inspectionView(media);
  }
  initCompareButtons();
  initClientToolControls();
  initCanvasDownloadButtons();
  initSearchFilters();
  initLightbox();
  initAppInfoDialog();
  initFindingsControls();
  void registerOfflineApp();
  initClearLocalCase();
  initSidebarDrawers();
  initWorkbenchControls(showToast);
  initKeyboardShortcuts();
  switchTab(state.activeTab);
  await restoreSession();
});

function initAboutPanels() {
  renderAboutTool("magnifier-help", "magnifier");
  renderAboutTool("shadow-about-text", "shadow");
  renderAboutTool("prnu-about-text", "prnu");
  renderAboutTool("statistical-description", "statistical-default");
  renderAboutTool("jpeg-compression-description", "jpeg-default");
  renderAboutTool("keypoint-main-description", "keypoint-spatial");
}

function initSubtabs(workspace, onSelect) {
  const tablist = document.getElementById(workspace + "-tablist");
  if (!tablist) return;
  tablist.setAttribute("role", "tablist");
  const tabs = [...tablist.querySelectorAll("button[aria-controls]")];
  const panels = new Set(tabs.map(tab => document.getElementById(tab.getAttribute("aria-controls"))).filter(Boolean));

  const selectSubtab = (targetTab, focusTab = false, notify = true) => {
    if (notify) rememberTab(workspace, targetTab.id);
    releaseOriginal();
    for (const tab of tabs) {
      const selected = tab === targetTab;
      tab.setAttribute("aria-selected", String(selected));
      tab.tabIndex = selected ? 0 : -1;
    }
    for (const panel of panels) {
      if (panel.id === targetTab.getAttribute("aria-controls")) {
        panel.removeAttribute("hidden");
        panel.setAttribute("tabindex", "0");
        panel.setAttribute("aria-labelledby", targetTab.id);
      } else {
        panel.setAttribute("hidden", "until-found");
        panel.removeAttribute("tabindex");
      }
    }
    if (targetTab.id === "meta-tab-jpeg") showPendingChunks();
    if (targetTab.id === "meta-tab-pixels") ensureIccInspection();
    if (targetTab.id === "meta-tab-c2pa") void ensureContentCredentials().finally(updateCaseControls);
    if (targetTab.id === "meta-tab-structure") drawThumbnailOverlay();
    const about = document.getElementById(workspace + "-about-text");
    if (about) renderAboutTool(about, targetTab.dataset.about || targetTab.id);
    if (notify) onSelect?.(targetTab);
    if (focusTab) {
      targetTab.focus();
      targetTab.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  };

  for (const tab of tabs) {
    tab.setAttribute("role", "tab");
    tab.addEventListener("click", () => selectSubtab(tab));
    tab.addEventListener("keydown", (event) => {
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight" && event.key !== "Home" && event.key !== "End") return;
      event.preventDefault();
      const idx = tabs.indexOf(tab);
      const nextIdx = event.key === "Home" ? 0
        : event.key === "End" ? tabs.length - 1
        : (idx + (event.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length;
      selectSubtab(tabs[nextIdx], true);
    });
  }
  selectSubtab(tabs.find(tab => tab.id === lastTab(workspace)) || tabs.find(tab => tab.getAttribute("aria-selected") === "true") || tabs[0]);
  for (const panel of panels) {
    panel.addEventListener("beforematch", () => {
      const matchingTab = tabs.find((t) => t.getAttribute("aria-controls") === panel.id);
      if (matchingTab) selectSubtab(matchingTab);
    });
  }
  return mode => {
    const tab = tabs.find(button => button.dataset.viewMode === mode);
    if (tab) selectSubtab(tab, false, false);
  };
}

function selectedChoice(id) {
  return document.getElementById(id).querySelector("input:checked");
}

function subtabMode(name) {
  return document.querySelector(`#${name}-tablist [aria-selected="true"]`)?.dataset.viewMode;
}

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
  let desktopFindingsOpen = false;
  findings?.classList.remove("is-open");

  const setExpanded = (button, expanded) => {
    if (!button) return;
    button.setAttribute("aria-expanded", String(expanded));
    if (button === findingsToggle) {
      const actionLabel = `${expanded ? "Close" : "Open"} triage panel`;
      button.setAttribute("aria-label", actionLabel);
      button.title = actionLabel;
    }
  };
  setExpanded(findingsToggle, false);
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
    if (panel === findings && dirtyViews.delete("triage")) renderExecutiveTriage(state.analysisResults?.triage);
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
    if (isOpen && dirtyViews.delete("triage")) renderExecutiveTriage(state.analysisResults?.triage);
  });

  mobileLayout.addEventListener("change", () => {
    if (activeMobileDrawer) closeDrawers(false);
    if (mobileLayout.matches) {
      findings?.classList.remove("is-open");
      setExpanded(findingsToggle, false);
    } else {
      findings?.classList.toggle("is-open", desktopFindingsOpen);
      setExpanded(findingsToggle, desktopFindingsOpen);
      if (desktopFindingsOpen && dirtyViews.delete("triage")) renderExecutiveTriage(state.analysisResults?.triage);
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
    if (activeMobileDrawer || findings?.classList.contains("is-open")) closeDrawers(restoreFocus);
  };
}

async function registerOfflineApp() {
  if (import.meta.env.DEV || !("serviceWorker" in navigator)) return;
  try {
    await navigator.serviceWorker.register("./sw.js", { scope: "./" });
    await navigator.serviceWorker.ready;
    const status = document.getElementById("system-status-text");
    if (status && !status.textContent) setSystemStatus("Offline ready", "success");
  } catch (error) {
    console.warn("Offline cache could not be registered:", error);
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

function initKeyboardShortcuts() {
  window.addEventListener("keyup", event => {
    if (event.key === " ") releaseOriginal();
  });
  window.addEventListener("blur", releaseOriginal);
  document.addEventListener("visibilitychange", releaseOriginal);
  const techniques = [
    ["metadata", "meta-tab-summary"],
    ["ela", "ela-view-ela"],
    ["noise"],
    ["keypoint-copy-move"],
    ["luminance"],
    ["pca"],
    ["statistical", `output-statistical-${statisticalOutputs.fft.name}`],
    ["jpeg-compression", `output-jpeg-compression-${jpegOutputs.bag.name}`],
    ["metadata", "meta-tab-structure"],
  ];
  techniques.forEach(([tab], index) => {
    const button = document.getElementById("nav-tab-"+tab);
    if (button) button.title = index === 8 ? "Metadata (1) · Embedded thumbnail (9)"
      : button.querySelector(".nav-tab-label").textContent+" ("+(index+1)+")";
  });
  document.getElementById("nav-tab-magnifier").title = "Pixel magnifier (M when no lens is available)";
  const viewKeys = { "+": "in", "=": "in", "-": "out", f: "fit", m: "lens" };
  document.addEventListener("keydown", (event) => {
    if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey ||
        (isTextEntry(event.target) && !event.target.matches("input:is([type=range],[type=radio],[type=checkbox])"))) return;
    const key = event.key.toLowerCase();
    const modal = document.querySelector("dialog[open]");
    const workspace = modal || document.getElementById(state.activeTab);
    let control;
    if (key === " ") {
      // Keep native Space activation on controls unless inspecting the image.
      if (event.target.closest?.("input, button, a, summary, [role='button'], [role='slider']") &&
          !workspace.querySelector(".inspection-port:hover")) return;
      if (holdOriginal(workspace, event.repeat)) event.preventDefault();
      return;
    }
    if (!modal && (key === "[" || key === "]") && !state.intakeBusy) {
      const targets = state.sessionImages.filter(item => item.role === "suspect");
      const index = targets.indexOf(state.currentImage);
      if (index >= 0 && targets.length > 1 && !event.repeat) {
        event.preventDefault();
        selectSessionImage(targets[(index + (key === "]" ? 1 : -1) + targets.length) % targets.length]);
      }
      return;
    }
    if (viewKeys[key]) {
      control = workspace.querySelector(`.inspection-slot [data-view="${viewKeys[key]}"]`);
      if (!control && key === "m" && !modal) control = document.getElementById("nav-tab-magnifier");
    } else if (key === "e" && !event.repeat) {
      control = [...workspace.querySelectorAll("a[download][href], button.evidence-action[id*=download], .copy-image + button")].find(link => link.getClientRects().length);
      const canvas = [...workspace.querySelectorAll("canvas.analysis-canvas:not([hidden]), #magnifier-canvas:not([hidden])")]
        .find(candidate => candidate.getClientRects().length);
      if (!control && canvas && state.currentImage) {
        event.preventDefault();
        const filename = imageDownloadName(state.currentImage.filename, canvas.id.replace(/-canvas$/, "") + ".png");
        canvas.toBlob(blob => {
          if (blob) downloadBlob(filename, blob);
          else showToast("The image preview could not be exported.");
        }, "image/png");
        return;
      }
      if (!control && !modal) control = document.getElementById("nav-tab-export");
    } else if (!modal) {
      if (key === "c") control = workspace.querySelector(".btn-toggle-compare:not(:disabled)");
      else if (key === "o" && !event.repeat) control = workspace.querySelector("[data-show-overlay], .btn-toggle-map-overlay:not(:disabled)");
      else if (/^[1-9]$/.test(key)) {
        const [tab, detailId, value] = techniques[Number(key) - 1];
        document.getElementById(`nav-tab-${tab}`)?.click();
        const detail = detailId && document.getElementById(detailId);
        if (detail && value) {
          detail.value = value;
          detail.dispatchEvent(new Event("change"));
        } else {
          detail?.click();
        }
        event.preventDefault();
        return;
      }
    }
    if (control && !control.disabled) {
      event.preventDefault();
      control.click();
    }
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
  const bindRemoteForm = (formId, inputId, buttonId) => {
    document.getElementById(formId)?.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (state.intakeBusy) { showToast("Wait for the current case operation to finish.", "warning"); return; }
      const button = document.getElementById(buttonId);
      const input = document.getElementById(inputId);
      button.disabled = true;
      state.intakeBusy = true;
      updateCaseControls();
      let file;
      try {
        file = await fetchRemoteImage(input.value);
      } catch (error) {
        showToast(error.message);
      } finally {
        button.disabled = false;
        state.intakeBusy = false;
        updateCaseControls();
      }
      if (file) await importImages([file], "suspect");
    });
  };
  bindRemoteForm("remote-image-form", "remote-image-url", "remote-image-submit");
  bindRemoteForm("remote-image-form-loaded", "remote-image-url-loaded", "remote-image-submit-loaded");

  document.getElementById("case-dropzone-open-btn")?.addEventListener("click", () => {
    document.getElementById("file-input")?.click();
  });

  document.getElementById("btn-load-practice-pair")?.addEventListener("click", async () => {
    if (state.intakeBusy) return;
    try {
      const { targetFile, referenceFile, summary } = await createPracticePair();
      const beforeId = state.currentImage?.id ?? null;
      await importImages([targetFile], "suspect");
      if (state.currentImage && state.currentImage.id !== beforeId && state.currentImage.filename === targetFile.name) {
        await importImages([referenceFile], "compare");
        showToast(summary, "success", 9000);
      }
    } catch (error) {
      showToast(error?.message || "Could not generate the practice pair.", "error");
    }
  });

  document.getElementById("btn-enlarge-target")?.addEventListener("click", () => {
    if (!state.currentImage) return;
    openLightbox(state.currentImage.image_url, state.currentImage.filename, "Active target image", state.currentImage.filename);
  });

  document.getElementById("btn-copy-target-sha256")?.addEventListener("click", async () => {
    const sha = state.currentImage?.inspection?.metadata?.hashes?.sha256;
    if (!sha) return;
    try {
      await navigator.clipboard.writeText(sha);
      showToast("SHA-256 copied.", "success", 2500);
    } catch {
      showToast("Could not copy SHA-256.", "warning");
    }
  });

  const dropzone = document.getElementById("case-dropzone-area");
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

const MODULE_TAB_MAP = {
  metadata: "tab-metadata",
  ela: "tab-ela",
  statistical: "tab-statistical",
  "jpeg-compression": "tab-jpeg-compression",
  keypoint: "tab-keypoint",
  shadow: "tab-shadow",
};

const TAB_TOOL_MAP = {
  "tab-metadata": "metadata",
  "tab-ela": "ela",
  "tab-statistical": "statistical",
  "tab-jpeg-compression": "jpeg-compression",
  "tab-keypoint": "keypoint",
  "tab-shadow": "shadow",
  "tab-prnu": "prnu",
};

const ALL_MODULE_TOOLS = Object.values(TAB_TOOL_MAP);
const dirtyViews = new Set(["triage", "export"]);

function renderCaseWorkspace() {
  const activeTargetPanel = document.getElementById("case-active-target-panel");
  const emptyIntakePanel = document.getElementById("case-empty-intake-panel");
  const inventoryCount = document.getElementById("case-inventory-count");
  const inventoryEmpty = document.getElementById("case-inventory-empty");
  const inventoryGrid = document.getElementById("case-inventory-grid");
  const triageBanner = document.getElementById("case-triage-summary-banner");
  const triageBannerText = document.getElementById("case-triage-summary-text");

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

  const triage = state.analysisResults?.triage;
  if (triageBanner && triageBannerText) {
    const flags = triage?.observations?.length || 0;
    triageBanner.classList.toggle("has-flags", flags > 0);
    if (!triage) {
      triageBannerText.textContent = state.analysisJob
        ? "Running automatic forensic checks locally…"
        : "Analysis results appear here when available.";
    } else if (flags > 0) {
      triageBannerText.textContent = `${flags} review flag${flags === 1 ? "" : "s"} detected across ${triage.completed} completed module${triage.completed === 1 ? "" : "s"}.`;
    } else {
      triageBannerText.textContent = `${triage.completed} completed · ${triage.unavailable} unavailable · 0 review flags. Measurements support manual review.`;
    }
    document.getElementById("btn-banner-open-triage")?.classList.toggle("hidden", flags === 0);
  }

  const refItems = targetReferences(activeImage, sessionImages);
  if (inventoryCount) {
    inventoryCount.textContent = `${sessionImages.length} file${sessionImages.length === 1 ? "" : "s"} in session`;
  }
  if (refItems.length === 0) {
    inventoryEmpty?.classList.remove("hidden");
    inventoryGrid?.classList.add("hidden");
    if (inventoryGrid) inventoryGrid.innerHTML = "";
  } else {
    inventoryEmpty?.classList.add("hidden");
    inventoryGrid?.classList.remove("hidden");
    if (inventoryGrid) {
      inventoryGrid.innerHTML = "";
      refItems.forEach((item) => {
        const chip = document.createElement("div");
        chip.className = "reference-chip";
        const roleBadge = item.role === "compare"
          ? `<span class="ribbon-badge ribbon-badge-compare">Compare</span>`
          : `<span class="ribbon-badge ribbon-badge-prnu">Noise ref</span>`;
        const dims = item.inspection?.metadata?.dimensions;
        const dimsText = dims ? `${dims.width}×${dims.height}` : "";
        chip.innerHTML = `
          <img src="${item.image_url}" alt="" />
          <span class="truncate max-w-[160px] text-zinc-200">${escapeHtml(item.filename)}</span>
          ${roleBadge}
          <span class="text-[10px] font-mono text-zinc-400">${dimsText}</span>
        `;
        chip.title = item.filename;
        chip.append(caseRemoveButton(item));
        inventoryGrid.appendChild(chip);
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
    : "Open an image to enable this tool. Analysis runs locally on this device.";
}

const automaticHiddenPixelChecks = new WeakSet();
const automaticGhostSweeps = new WeakMap();

function syncStegSubtab(tab = document.querySelector("#steg-tablist [aria-selected=true]")) {
  if (!tab) return;
  document.getElementById("steg-scan").classList.toggle("hidden", tab.id !== "steg-tab-overview");
  const image = state.currentImage;
  if (state.activeTab !== "tab-steg" || !image) return;
  if (tab.id === "steg-tab-hidden") {
    if (automaticHiddenPixelChecks.has(image)) return;
    automaticHiddenPixelChecks.add(image);
    void inspectPixelDetails("hidden");
  } else {
    ensureStegScan();
  }
}

function switchTab(targetId) {
  releaseOriginal();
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

  if (targetId === "tab-metadata") {
    ensureIccInspection();
  } else if (targetId === "tab-steg") {
    syncStegSubtab();
  } else if (targetId === "tab-case") {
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
    ensureElaQualityCurve();
  }

  const tabTool = TAB_TOOL_MAP[targetId];
  if (tabTool && (dirtyViews.delete(tabTool) || ["tab-keypoint", "tab-statistical", "tab-jpeg-compression"].includes(targetId))) {
    renderDeepDiveModules(state.analysisResults?.analyses, tabTool);
  }
  if (targetId === "tab-export") {
    dirtyViews.delete("export");
    renderExportTab(state.analysisResults);
  }
  maybeAutoRunReferenceResiduals(targetId);
}

function maybeAutoRunReferenceResiduals(targetId = state.activeTab) {
  if (!state.currentImage || state.intakeBusy) return;
  if (targetId === "tab-prnu") {
    if (matchingResidualReferences(state.currentImage, state.sessionImages).length > 0 && !getDisplayedAnalysis("prnu")) {
      void runAnalysisSuite("prnu");
    }
  }
}

// ---------------------------------------------------------------------------
// 3. Local file intake & case filmstrip
// ---------------------------------------------------------------------------

function isTextEntry(target) {
  return Boolean(target?.closest?.("input, textarea, select, [contenteditable]:not([contenteditable='false'])"));
}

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
  const cloneForm = document.getElementById("clone-settings");
  cloneForm.addEventListener("submit", event => event.preventDefault());
  cloneForm.addEventListener("change", event => {
    if (event.target.name === "fullResolution") cloneForm.elements.namedItem("maxImageSize").disabled = event.target.checked;
    if (["showQuantized", "blockExponent", "maxImageSize", "fullResolution"].includes(event.target.name)) {
      void renderQuantizedPreview();
    }
  });
  const maxSide = cloneForm.elements.namedItem("maxImageSize");
  maxSide.addEventListener("input", () => {
    cloneForm.querySelector('output[for="clone-maxImageSize"]').value = maxSide.value;
  });
  for (const name of ["minContrast", "minSeparation", "minPairs"]) {
    const input = cloneForm.elements.namedItem(name);
    const out = cloneForm.querySelector(`output[for="clone-${name}"]`);
    if (input && out) input.addEventListener("input", () => { out.value = input.value; });
  }
  const requestPairwiseOutput = (outputName) => {
    if (!state.currentImage || !state.keypointReferenceId || state.intakeBusy) return;
    const job = state.analysisJob;
    if (job?.runningKeys.has("keypoint-pairwise")) {
      job.selectedOutputs.set("keypoint-pairwise", outputName);
      job.restart("keypoint-pairwise");
      return;
    }
    if (job?.pending.has("keypoint-pairwise")) {
      job.selectedOutputs.set("keypoint-pairwise", outputName);
      return;
    }
    runAnalysisSuite("keypoint-pairwise", outputName);
  };
  document.getElementById("keypoint-reference-select")?.addEventListener("change", (event) => {
    setToolComparison("keypoint", null);
    state.pairwiseSwap = false;
    state.pairwiseDiffModeManual = false;
    state.keypointReferenceId = event.currentTarget.value || null;
    syncSmartDiffMode();
    magnifierRefPixels = null;
    magnifierRefLoadingId = null;
    if (state.analysisJob?.runningKeys.has("keypoint-pairwise")) state.analysisJob.restart("keypoint-pairwise");
    refreshAdvancedInputControls();
    renderDeepDiveModules(state.analysisResults?.analyses);
    void ensureMagnifierRefPixels();
  });
  let pairwiseDiffTimer = null;
  const triggerPairwiseDiff = (immediate = false) => {
    clearTimeout(pairwiseDiffTimer);
    const run = () => {
      if (state.outputFilters["keypoint-pairwise"] !== "difference") return;
      requestPairwiseOutput("pairwise_difference.png");
    };
    if (immediate) run();
    else pairwiseDiffTimer = setTimeout(run, 140);
  };
  document.getElementById("pairwise-swap-btn")?.addEventListener("click", (event) => {
    state.pairwiseSwap = !state.pairwiseSwap;
    event.currentTarget.setAttribute("aria-pressed", String(state.pairwiseSwap));
    const tab = state.outputFilters["keypoint-pairwise"] ?? "side-by-side";
    if (tab === "side-by-side" || tab === "details") {
      renderDeepDiveModules(state.analysisResults?.analyses, "keypoint");
    } else if (tab === "difference" || tab === "aligned") {
      const targetFile = tab === "aligned" ? "pairwise_aligned.png" : "pairwise_difference.png";
      requestPairwiseOutput(targetFile);
    }
    refreshAdvancedInputControls();
  });
  document.getElementById("pairwise-diff-mode")?.addEventListener("change", (event) => {
    if (event.target.name !== "pairwiseDiffMode") return;
    state.pairwiseDiffMode = event.target.value;
    state.pairwiseDiffModeManual = true;
    triggerPairwiseDiff(true);
  });
  document.getElementById("pairwise-diff-viz")?.addEventListener("change", (event) => {
    state.pairwiseDiffViz = event.currentTarget.value;
    document.getElementById("pairwise-diff-gain-row")?.classList.toggle("hidden", state.pairwiseDiffViz === "mask");
    triggerPairwiseDiff(true);
  });
  const diffGain = document.getElementById("pairwise-diff-gain");
  diffGain?.addEventListener("input", () => {
    state.pairwiseDiffGain = diffGain.valueAsNumber;
    const out = document.querySelector('output[for="pairwise-diff-gain"]');
    if (out) out.value = `${diffGain.value}×`;
    triggerPairwiseDiff(false);
  });
  const diffThreshold = document.getElementById("pairwise-diff-threshold");
  diffThreshold?.addEventListener("input", () => {
    state.pairwiseDiffThreshold = diffThreshold.valueAsNumber;
    const out = document.querySelector('output[for="pairwise-diff-threshold"]');
    if (out) out.value = diffThreshold.value;
    triggerPairwiseDiff(false);
  });
  document.getElementById("pairwise-metadata-group")?.addEventListener("change", (event) => {
    state.pairwiseMetaGroup = event.currentTarget.value;
    renderDeepDiveModules(state.analysisResults?.analyses, "keypoint");
  });
  document.getElementById("pairwise-metadata-raw")?.addEventListener("change", (event) => {
    state.pairwiseMetaRaw = event.currentTarget.checked;
    renderDeepDiveModules(state.analysisResults?.analyses, "keypoint");
  });
  document.getElementById("pairwise-metadata-diff-only")?.addEventListener("change", (event) => {
    state.pairwiseMetaDiffOnly = event.currentTarget.checked;
    renderDeepDiveModules(state.analysisResults?.analyses, "keypoint");
  });
  document.getElementById("pairwise-metadata-search")?.addEventListener("input", (event) => {
    state.pairwiseMetaSearch = event.currentTarget.value;
    renderDeepDiveModules(state.analysisResults?.analyses, "keypoint");
  });
  document.getElementById("exif-group-filter")?.addEventListener("change", (event) => {
    state.exifGroup = event.currentTarget.value;
    renderRawMetadataTable(state.currentImage?.inspection?.metadata?.raw_tags || {});
  });
  document.getElementById("exif-raw-values")?.addEventListener("change", (event) => {
    state.exifRaw = event.currentTarget.checked;
    renderRawMetadataTable(state.currentImage?.inspection?.metadata?.raw_tags || {});
  });
  document.addEventListener("paste", (event) => {
    if (event.defaultPrevented || isTextEntry(event.target)) return;
    const files = Array.from(event.clipboardData?.files || []).filter(file => file.type.startsWith("image/"));
    if (!files.length) return;
    event.preventDefault();
    void importImages(files, "suspect");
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

const unsavedImages = new WeakSet();

async function importImages(files, role) {
  if (state.intakeBusy) {
    showToast("Wait for the current case operation to finish.", "warning");
    return;
  }
  const targetId = role === "suspect" ? undefined : state.currentImage?.id;
  if (role !== "suspect" && !targetId) return;
  state.intakeBusy = true;
  updateCaseControls();
  setLoadingState(true, files.length === 1 ? `Inspecting ${files[0].name}…` : `Inspecting ${files.length} files…`);
  const accepted = [];
  const rejected = [];
  try {
    for (const file of files) {
      try {
        const item = await makeLocalImageItem(file, role);
        item.targetId = targetId;
        const duplicate = [...state.sessionImages, ...accepted].some((existing) =>
          existing.role === role && existing.targetId === targetId && existing.inspection.metadata.hashes.sha256 === item.inspection.metadata.hashes.sha256
        );
        if (duplicate) {
          URL.revokeObjectURL(item.image_url);
          rejected.push(`${file.name} has already been added here for this role.`);
        } else {
          accepted.push(item);
        }
      } catch (error) {
        rejected.push(`${file.name}: ${error.message}`);
      }
    }
    if (accepted.length) {
      try {
        if (targetId && unsavedImages.has(state.currentImage)) {
          for (const item of accepted) unsavedImages.add(item);
        } else {
          await saveLocalImages(accepted);
        }
      } catch {
        for (const item of accepted) unsavedImages.add(item);
        showToast("Local storage is unavailable. The added files are available until you close or reload this page.", "warning", 8000);
      }
      state.sessionImages.push(...accepted);
      if (role === "suspect") {
        selectSessionImage(accepted[0]);
      } else {
        if (role === "compare") {
          setToolComparison("keypoint", null);
          state.pairwiseSwap = false;
          state.pairwiseDiffModeManual = false;
          state.keypointReferenceId = accepted.at(-1).id;
          syncSmartDiffMode();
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
    renderExecutiveTriage(state.analysisResults?.triage);
    if (accepted.length && role === "prnu" &&
        matchingResidualReferences(state.currentImage, state.sessionImages).length > 0 && !getDisplayedAnalysis("prnu")) {
      void runAnalysisSuite("prnu");
    }
  }
}

function readSpatialOptions() {
  const form = document.getElementById("clone-settings");
  return {
    ...cloneSettings(Object.fromEntries(new FormData(form))),
    fullResolution: form.elements.namedItem("fullResolution").checked,
    showMore: form.elements.namedItem("showMore").checked,
    maxMatchError: form.elements.namedItem("maxMatchError").valueAsNumber,
    maxDisplayedPairs: form.elements.namedItem("maxDisplayedPairs").valueAsNumber,
    showLines: document.getElementById("clone-show-lines").checked,
  };
}

function clearQuantizedPreview() {
  quantizedRequest?.abort();
  quantizedRequest = null;
  if (quantizedResult) releaseEvidence(quantizedResult);
  quantizedResult = null;
  document.getElementById("clone-quantized-image").removeAttribute("src");
  const dl = document.getElementById("clone-quantized-download");
  dl?.removeAttribute("href");
  dl?.classList.add("hidden");
  document.getElementById("clone-quantized-preview").hidden = true;
}

async function renderQuantizedPreview() {
  clearQuantizedPreview();
  const item = state.currentImage;
  const form = document.getElementById("clone-settings");
  if (!item || !form.elements.namedItem("showQuantized").checked) return;
  const request = new AbortController();
  quantizedRequest = request;
  const panel = document.getElementById("clone-quantized-preview");
  const status = document.getElementById("clone-quantized-status");
  panel.hidden = false;
  status.textContent = "Rendering quantized blocks…";
  try {
    const settings = readSpatialOptions();
    const result = await analyzeModule("keypoint", item, [], request.signal, { ...settings, showQuantized: true });
    if (quantizedRequest !== request) return releaseEvidence(result);
    quantizedResult = result;
    status.textContent = result.findings[0] ?? "";
    const url = result.evidence_files[0]?.url;
    if (url) {
      document.getElementById("clone-quantized-image").src = url;
      const dl = document.getElementById("clone-quantized-download");
      if (dl) {
        dl.href = url;
        dl.download = imageDownloadName(item.filename, "quantized_"+analysisSuffix("",settings)+".png");
        dl.classList.remove("hidden");
      }
    }
  } catch (error) {
    if (!request.signal.aborted) status.textContent = error.message;
  }
}

function refreshAdvancedInputControls() {
  const mode = document.getElementById("keypoint-mode")?.value || "copy-move";
  const pairwiseMode = mode === "pairwise";
  const isRegionsTab = !pairwiseMode && state.outputFilters.keypoint === "Feature matching";
  const keypointTitle = document.getElementById("keypoint-main-title");
  const keypointDescription = document.getElementById("keypoint-main-description");
  const keypointInputPanel = document.getElementById("keypoint-input-panel");
  const keypointInputTitle = document.getElementById("keypoint-input-title");
  const keypointInputDescription = document.getElementById("keypoint-input-description");
  if (keypointTitle) {
    keypointTitle.textContent = pairwiseMode ? "Pairwise matching" : "Copy-move search";
  }
  if (keypointDescription) {
    renderAboutTool(keypointDescription, pairwiseMode ? `pairwise-${state.outputFilters["keypoint-pairwise"] ?? "side-by-side"}` : isRegionsTab ? "keypoint-features" : "keypoint-spatial", "keypoint-pairwise");
  }
  keypointInputPanel?.classList.toggle("hidden", !pairwiseMode);
  if (keypointInputTitle) keypointInputTitle.textContent = pairwiseMode ? "Comparison image" : "Copy-move search";
  if (keypointInputDescription) keypointInputDescription.textContent = pairwiseMode
    ? "Select a file to match it against the target."
    : "Search settings control how repeated regions are matched.";
  const pairwiseControls = document.getElementById("keypoint-reference-controls");
  const compareSelect = document.getElementById("keypoint-reference-select");
  const compareStatus = document.getElementById("keypoint-reference-status");
  const compareButton = document.getElementById("btn-upload-compare");
  const targetHash = state.currentImage?.inspection?.metadata?.hashes?.sha256;
  const references = targetReferences(state.currentImage, state.sessionImages);
  const compareItems = references.filter((item) =>
    item.role === "compare" && (!targetHash || item.inspection.metadata.hashes?.sha256 !== targetHash)
  );

  pairwiseControls?.classList.toggle("hidden", mode !== "pairwise");
  document.getElementById("clone-settings")?.classList.toggle("hidden", pairwiseMode || isRegionsTab);
  document.getElementById("tool-content-keypoint").classList.toggle("hide-quantized", pairwiseMode || isRegionsTab);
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
        const dims = item.inspection.metadata.dimensions;
        option.textContent = dims ? `${item.filename} · ${dims.width}×${dims.height}` : item.filename;
        compareSelect.append(option);
      }
      compareSelect.disabled = false;
      compareSelect.value = selected.id;
      syncSmartDiffMode();
    }
  }
  document.querySelector('[data-run-module="keypoint"]').classList.toggle("hidden", pairwiseMode);
  const pairwiseTab = state.outputFilters["keypoint-pairwise"] ?? "side-by-side";
  syncPairwiseControls(pairwiseMode, pairwiseTab);
  if (compareStatus) {
    const metrics = getDisplayedAnalysis("keypoint-pairwise")?.metrics;
    let statusText;
    if (metrics?.geometry_status === "fitted") {
      const percent = (100 * metrics.geometric_inlier_ratio).toFixed(1);
      statusText = `${metrics.geometric_inliers} of ${metrics.matched_descriptors} candidates fit a homography (${percent}%). Amber lines show fitted matches.`;
    } else if (metrics?.matched_descriptors != null) {
      statusText = `${metrics.matched_descriptors} candidates. No homography fitted.`;
    } else if (compareItems.length) {
      statusText = `${compareItems.length} comparison image${compareItems.length === 1 ? "" : "s"} available.`;
    } else if (references.some(item => item.role === "compare")) {
      statusText = "The comparison file is identical to the target. Add a different image.";
    } else {
      statusText = state.currentImage ? "Add a comparison image to run pairwise matching." : "Choose a target image before adding a comparison.";
    }
    if (pairwiseMode && state.pairwiseSwap && pairwiseTab === "matches") {
      statusText += " (Matches shows A → B; other tabs are swapped.)";
    }
    compareStatus.textContent = statusText;
  }
  if (compareButton) compareButton.disabled = !state.currentImage || state.intakeBusy;
  updateComparisonControls();

  const noiseStatus = document.getElementById("prnu-reference-status");
  const noiseList = document.getElementById("prnu-reference-list");
  const noiseButton = document.getElementById("btn-upload-prnu");
  const plan = residualReferencePlan(state.currentImage, state.sessionImages);
  const matchingNoiseItems = plan.filter(entry => !entry.reason);
  const scores = getDisplayedAnalysis("prnu")?.metrics?.reference_correlations;
  if (noiseStatus) noiseStatus.textContent = !state.currentImage
    ? "Choose a target image first."
    : !plan.length
      ? "No reference images added."
      : matchingNoiseItems.length
        ? `${matchingNoiseItems.length} unique, dimension-matched reference image${matchingNoiseItems.length === 1 ? "" : "s"} selected (up to 6).`
        : "Add distinct reference images with the same dimensions as the target.";
  if (noiseList) {
    noiseList.replaceChildren();
    for (const { item, reason, index } of plan) {
      const li = document.createElement("li");
      const dims = item.inspection?.metadata?.dimensions;
      li.textContent = dims ? `${item.filename} · ${dims.width} × ${dims.height}` : item.filename;
      const score = scores?.[index];
      const detail = document.createElement("div");
      detail.className = "text-xs text-zinc-400";
      if (reason) detail.textContent = reason;
      else if (score === undefined) detail.textContent = "Selected";
      else if (score.skipped) detail.textContent = score.skipped;
      else detail.textContent = score.correlation === null ? "Constant residual" : `Correlation ${score.correlation.toFixed(5)}`;
      li.append(detail);
      noiseList.append(li);
    }
  }
  if (noiseButton) noiseButton.disabled = !state.currentImage || state.intakeBusy;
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
    image_url: URL.createObjectURL(displayImageBytes({ file, inspection })),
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
    if (state.activeTab === "tab-case") renderCaseWorkspace();
  }
}

function preferredPairwiseDiffMode(target, reference) {
  const td = target?.inspection?.metadata?.dimensions;
  const rd = reference?.inspection?.metadata?.dimensions;
  if (td && rd && td.width === rd.width && td.height === rd.height) return "direct-grid";
  return "aligned";
}

function syncSmartDiffMode() {
  if (state.pairwiseDiffModeManual || !state.currentImage || !state.keypointReferenceId) return;
  const reference = targetReferences(state.currentImage, state.sessionImages).find(item => item.id === state.keypointReferenceId);
  if (!reference) return;
  const preferred = preferredPairwiseDiffMode(state.currentImage, reference);
  state.pairwiseDiffMode = preferred;
  const radio = document.querySelector(`#pairwise-diff-mode input[value="${preferred}"]`);
  if (radio) radio.checked = true;
}

function syncPairwiseControls(pairwiseMode, pairwiseTab) {
  const isStaticTab = pairwiseTab === "side-by-side" || pairwiseTab === "details";
  const runPairwise = document.querySelector('[data-run-module="keypoint-pairwise"]');
  if (runPairwise) {
    runPairwise.classList.toggle("hidden", !pairwiseMode || isStaticTab);
    runPairwise.disabled = !state.currentImage || state.intakeBusy || !state.keypointReferenceId
      || Boolean(state.analysisJob?.has("keypoint-pairwise"));
  }
  const swapBtn = document.getElementById("pairwise-swap-btn");
  if (swapBtn) {
    swapBtn.classList.toggle("hidden", !pairwiseMode || !state.keypointReferenceId || pairwiseTab === "matches");
    swapBtn.setAttribute("aria-pressed", String(state.pairwiseSwap));
    swapBtn.textContent = state.pairwiseSwap ? "Swapped (B / A)" : "Swap A / B";
  }
  document.getElementById("pairwise-diff-controls")?.classList.toggle("hidden", !pairwiseMode || pairwiseTab !== "difference");
  document.getElementById("pairwise-diff-gain-row")?.classList.toggle("hidden", state.pairwiseDiffViz === "mask");
  document.getElementById("pairwise-metadata-controls")?.classList.toggle(
    "hidden", !pairwiseMode || pairwiseTab !== "details" || state.pairwiseDetailsView !== "metadata"
  );
  if (pairwiseMode && pairwiseTab === "matches") {
    const compareStatus = document.getElementById("keypoint-reference-status");
    const swapSuffix = " (Matches shows A → B; other tabs are swapped.)";
    if (compareStatus) {
      const base = compareStatus.textContent.replaceAll(swapSuffix, "");
      compareStatus.textContent = state.pairwiseSwap ? base + swapSuffix : base;
    }
  }
}

function updateCaseControls() {
  const disable = (id, disabled) => {
    const element = document.getElementById(id);
    if (element) element.disabled = disabled;
  };
  for (const id of ["btn-upload-suspect", "case-dropzone-open-btn", "workspace-empty-open", "remote-image-submit", "remote-image-submit-loaded", "btn-load-practice-pair"]) {
    disable(id, state.intakeBusy);
  }
  disable("btn-clear-local", state.intakeBusy || !state.sessionImages.length);
  const suiteBusy = Boolean(state.analysisJob);
  const runAllDisabled = state.intakeBusy || !state.currentImage || suiteBusy;
  const runAll = document.getElementById("btn-run-all");
  runAll.disabled = runAllDisabled;
  setRunButtonBusy(runAll, suiteBusy);
  const runMenuToggle = document.getElementById("btn-run-menu-toggle");
  const runMenuDisabled = state.intakeBusy || !state.currentImage;
  if (runMenuToggle) runMenuToggle.disabled = runMenuDisabled;
  if (runMenuDisabled) {
    const runMenu = document.getElementById("run-analysis-menu");
    if (runMenu?.matches?.(":popover-open")) runMenu.hidePopover();
  }
  updateRunMenuState();
  for (const btn of document.querySelectorAll("[data-run-module]")) {
    const key = btn.dataset.runModule;
    const metadataTab = key === "metadata" ? document.querySelector("#metadata-tablist [aria-selected=true]") : null;
    const busy = Boolean(state.analysisJob?.has(key)) || metadataTab?.getAttribute("aria-busy") === "true";
    if (metadataTab) {
      btn.classList.toggle("hidden", !["meta-tab-structure", "meta-tab-pixels", "meta-tab-c2pa"].includes(metadataTab.id));
    }
    btn.disabled = state.intakeBusy || !state.currentImage || busy;
    setRunButtonBusy(btn, busy);
    for (const applyBtn of document.querySelectorAll(`[data-apply-module="${key}"]`)) {
      applyBtn.disabled = btn.disabled;
      setRunButtonBusy(applyBtn, busy);
    }
  }
  for (const btn of document.querySelectorAll("[data-remove-case-file]")) btn.disabled = state.intakeBusy;
  refreshAdvancedInputControls();
}

function initClearLocalCase() {
  document.getElementById("btn-clear-local")?.addEventListener("click", async () => {
    if (state.intakeBusy || !window.confirm("Remove all images from this browser’s local case?")) return;
    state.intakeBusy = true;
    updateCaseControls();
    try {
      const storageError = await clearLocalImages().then(() => null, (error) => error);
      for (const item of state.sessionImages) URL.revokeObjectURL(item.image_url);
      for (const results of state.caseResults.values()) {
        for (const entry of Object.values(results)) releaseEvidence(entry);
      }
      state.caseResults.clear();
      clearInspectionTargets(state.sessionImages);
      state.sessionImages = [];
      clearPcaPreview(true);
      resetActiveTarget();
      setSystemStatus(storageError ? "Open case cleared" : "Case cleared", storageError ? "warning" : "neutral");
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

function resetActiveTarget() {
  clearPcaPreview();
  document.querySelector('#clone-settings [name="showQuantized"]').checked = false;
  clearQuantizedPreview();
  clearContentCredentials();
  stringsWorker?.terminate();
  stringsWorker = null;
  setToolBusy("steg", false, "strings");
  cancelAnalysis();
  closeLightbox();
  for (const tool of state.comparingTools) setToolComparison(tool, null);
  state.currentImage = null;
  setInspectionTarget(null);
  advancedViews.reset(null);
  resetPixelInspections();
  selectStegTarget(null);
  state.analysisResults = null;
  document.getElementById("keypoint-mode").value = "copy-move";
  clearClientCanvasTools();
  renderRibbon();
  document.getElementById("quick-metadata-tbody")?.replaceChildren();
  renderRawMetadataTable({});
  clearGPSMap();
  renderFileDigests({});
  renderStringsTab({});
  document.getElementById("metadata-content-container")?.classList.add("hidden");
  switchTab("tab-case");
  renderAnalysisViews();
}

async function removeCaseImage(item) {
  if (state.intakeBusy || !state.sessionImages.includes(item)) return;
  const children = item.role === "suspect" ? targetReferences(item, state.sessionImages) : [];
  if (children.length && !window.confirm(`Remove ${item.filename} and its ${children.length} attached file${children.length === 1 ? "" : "s"} from this case?`)) return;
  const removed = new Set([item, ...children]);
  state.intakeBusy = true;
  updateCaseControls();
  try {
    const ids = [...removed].filter(image => !unsavedImages.has(image)).map(image => image.id);
    if (ids.length) await deleteLocalImages(ids);
  } catch (error) {
    showToast(`Could not remove ${item.filename}. ${error.message}`);
    return;
  } finally {
    state.intakeBusy = false;
    updateCaseControls();
  }

  state.sessionImages = state.sessionImages.filter(image => !removed.has(image));
  for (const child of children) URL.revokeObjectURL(child.image_url);
  if (state.keypointReferenceId === item.id) state.keypointReferenceId = null;
  if (state.currentImage === item) {
    const next = state.sessionImages.findLast(image => image.role === "suspect");
    if (next) selectSessionImage(next);
    else {
      resetActiveTarget();
      setSystemStatus("Open a target image", "neutral");
    }
  } else {
    const key = item.role === "compare" ? "keypoint-pairwise" : item.role === "prnu" ? "prnu" : null;
    if (key) {
      setToolComparison(key === "keypoint-pairwise" ? "keypoint" : key, null);
      if (state.analysisJob?.runningKeys.has(key)) state.analysisJob.restart(key);
      for (const results of state.caseResults.values()) {
        if (!results[key]?.references?.some(reference => reference.id === item.id)) continue;
        closeLightbox(results[key].evidence_files);
        releaseEvidence(results[key]);
        delete results[key];
      }
    }
    renderRibbon();
    updateCaseControls();
    renderAnalysisViews();
    maybeAutoRunReferenceResiduals();
  }

  for (const entry of Object.values(state.caseResults.get(item.id) ?? {})) releaseEvidence(entry);
  state.caseResults.delete(item.id);
  advancedViews.forgetTarget(item.id);
  const pca = pcaCache.get(item.id);
  if (pca?.url) URL.revokeObjectURL(pca.url);
  pcaCache.delete(item.id);
  forgetInspectionTarget(item.id);
  URL.revokeObjectURL(item.image_url);
  const nextReference = item.role === "suspect" ? null : document.querySelector(".reference-remove");
  const focus = nextReference ?? document.querySelector(".ribbon-card.active") ??
    document.querySelector("[data-remove-case-file]") ?? document.getElementById("btn-upload-suspect");
  focus?.focus();
  announceStatus(`${item.filename} removed from the case.`);
}

function selectSessionImage(item) {
  if (item.role !== "suspect" || state.currentImage?.id === item.id) return;
  cancelAnalysis();
  document.querySelector('#clone-settings [name="showQuantized"]').checked = false;
  clearQuantizedPreview();
  closeLightbox();
  for (const tool of state.comparingTools) setToolComparison(tool, null);
  setInspectionTarget(item.id);
  state.currentImage = item;
  state.pairwiseSwap = false;
  state.pairwiseDiffModeManual = false;
  state.keypointReferenceId = state.caseResults.get(item.id)?.["keypoint-pairwise"]?.references?.[0]?.id ?? null;
  syncSmartDiffMode();
  advancedViews.reset(item);
  selectStegTarget(item);
  clearPcaPreview();
  restorePcaOptions(item.id);
  state.analysisResults = null;
  refreshAdvancedInputControls();
  void saveActiveTarget(item.id).catch(() => {});
  updateWorkspaceEmptyState();
  renderRibbon();
  applyLoadedImage(item);
  syncStegSubtab();
  const results = state.caseResults.get(item.id);
  const missing = automaticKeys.filter((key) => !results?.[key]);
  if (missing.length) executeAnalysis(missing, { skipGhost: true });
  renderAnalysisViews();
  if (!missing.length) {
    setSystemStatus("Analysis complete", "success");
    runPcaPreview(item);
  }
  maybeAutoRunReferenceResiduals();
}

function readPcaOptions() {
  const form = document.getElementById("pca-preview-form");
  const raw = form ? Object.fromEntries(new FormData(form)) : {};
  const component = Number(raw.component) || 1;
  const mode = subtabMode("pca") === "anomaly" ? "anomaly" : raw.mode || "distance";
  const enhancement = raw.enhancement || "equalize";
  const linearize = Boolean(raw.linearize);
  const invert = Boolean(raw.invert);
  return { component, mode, enhancement, linearize, invert, input: raw.input || "color", opacity: 100, palette: raw.palette || "viridis" };
}

function formatPcaSummary(options) {
  const modeNames = {
    distance: "Distance",
    projection: "Projection",
    difference: "Difference",
    component: "Component",
    anomaly: "Regional anomalies",
  };
  const enhName = { none: "No stretch", auto: "Auto contrast", equalize: "Histogram equalization" }[options.enhancement];
  const parts = [`PC${options.component}`, modeNames[options.mode] || options.mode];
  if (options.mode !== "anomaly") parts.push(enhName);
  if (options.input === "gradient") parts.push("Luminance gradient");
  if (options.opacity < 100) parts.push(`${options.opacity}% opacity`);
  if (options.linearize) parts.push("Linearized");
  if (options.invert && options.mode !== "anomaly") parts.push("Inverted");
  return {
    statusText: parts.join(" · "),
    filename: `pca_pc${options.component}_${options.mode}_${options.input}_${options.mode === "anomaly" ? options.palette : options.enhancement}${options.linearize ? "_linear" : ""}${options.invert && options.mode !== "anomaly" ? "_inverted" : ""}.png`,
    optionsKey: JSON.stringify(options),
  };
}

function syncPcaCardUi(imageId) {
  const img = document.getElementById("pca-preview-image");
  const zoom = document.getElementById("pca-preview-zoom");
  const download = document.getElementById("pca-preview-download");
  const status = document.getElementById("pca-preview-status");
  const cached = imageId ? pcaCache.get(imageId) : null;
  const metrics = document.getElementById("pca-metrics");
  metrics.replaceChildren();
  metrics.classList.toggle("hidden", !cached?.metrics);
  if (cached?.metrics) {
    const head = document.createElement("div");
    head.className = "result-summary-head";
    const badge = document.createElement("span");
    badge.className = "result-status badge-clean";
    badge.textContent = "Complete";
    const titleMeta = document.createElement("span");
    titleMeta.className = "result-summary-meta";
    titleMeta.textContent = "Component variance & covariance";
    head.append(badge, titleMeta);
    metrics.append(head);

    const pcaDetails = renderPcaDetails(cached.metrics);
    if (pcaDetails) {
      metrics.append(pcaDetails);
    } else {
      const rows = document.createElement("dl");
      rows.className = "result-metrics";
      cached.metrics.variance_pct.forEach((variance, index) => {
        const row = document.createElement("div");
        row.className = "result-metric";
        const dt = document.createElement("dt");
        dt.className = "result-metric-label";
        dt.textContent = `PC${index + 1} variance`;
        const dd = document.createElement("dd");
        dd.className = "result-metric-value";
        dd.textContent = `${variance}% (λ ${cached.metrics.eigenvalues[index]})`;
        row.append(dt, dd);
        rows.append(row);
      });
      metrics.append(rows);
    }
    const anomaly = cached.metrics.anomaly;
    if (anomaly) {
      const anomalyRows = document.createElement("dl");
      anomalyRows.className = "result-metrics";
      const row = document.createElement("div");
      row.className = "result-metric";
      const dt = document.createElement("dt");
      dt.className = "result-metric-label";
      dt.textContent = `Anomalies ≥ ${anomaly.threshold}×`;
      const dd = document.createElement("dd");
      dd.className = "result-metric-value";
      dd.textContent = `${anomaly.flagged} / ${anomaly.measured} blocks`;
      row.append(dt, dd);
      anomalyRows.append(row);
      metrics.append(anomalyRows);
    }
    if (anomaly?.regions.length) {
      const details = document.createElement("details");
      details.open = true;
      const heading = document.createElement("summary");
      heading.textContent = `Flagged 32×32 blocks (${anomaly.regions.length})`;
      const regionToolbar = document.createElement("div");
      regionToolbar.className = "dock-regions-head";
      const hint = document.createElement("p");
      hint.className = "dock-description-text";
      hint.textContent = "Select a coordinate to highlight the block on the preview.";
      const clearBtn = document.createElement("button");
      clearBtn.type = "button";
      clearBtn.className = "case-tool-btn";
      clearBtn.textContent = "Clear outline";
      clearBtn.addEventListener("click", () => {
        metrics.querySelectorAll(".region-jump-btn.is-active").forEach((active) => active.classList.remove("is-active"));
        inspectionView(img).clearRegion();
      });
      regionToolbar.append(hint, clearBtn);

      const scrollBox = document.createElement("div");
      scrollBox.className = "dock-regions-scroll";
      const table = document.createElement("table");
      table.className = "data-table is-compact";
      table.innerHTML = '<thead><tr><th scope="col">Origin</th><th scope="col">Size</th><th scope="col">Projection ratio</th></tr></thead>';
      const tbody = table.createTBody();
      for (const { x, y, ratio } of anomaly.regions) {
        const tr = tbody.insertRow();
        tr.insertCell().append(regionButton(img, { x, y, width: 32, height: 32 }, `${x}, ${y}`));
        tr.insertCell().textContent = "32×32";
        tr.insertCell().textContent = `${ratio.toFixed(2)}× RMS`;
      }
      scrollBox.append(table);
      details.append(heading, regionToolbar, scrollBox);
      metrics.append(details);
    }
  }

  if (cached?.url) {
    if (img && img.getAttribute("src") !== cached.url) {
      inspectionView(img).clearRegion();
      img.src = cached.url;
    }
    zoom?.classList.remove("hidden");
    if (download) {
      download.href = cached.url;
      download.download = imageDownloadName(state.currentImage?.filename, cached.filename);
      download.classList.remove("hidden");
    }
    if (status) status.textContent = cached.statusText;
  } else {
    img?.removeAttribute("src");
    zoom?.classList.add("hidden");
    download?.classList.add("hidden");
    if (status && !pcaPending) status.textContent = "Waiting for analysis…";
  }
}

function clearPcaPreview(clearCache = false) {
  pcaRequestId++;
  pcaPending = false;
  setToolBusy("pca", false);
  pcaWorker?.terminate();
  pcaWorker = null;
  if (clearCache) {
    for (const entry of pcaCache.values()) {
      if (entry.url) URL.revokeObjectURL(entry.url);
    }
    pcaCache.clear();
  }
  syncPcaCardUi(null);
}

function runPcaPreview(item = state.currentImage) {
  if (!item?.file) return;
  const options = readPcaOptions();
  const { statusText, filename, optionsKey } = formatPcaSummary(options);
  const existing = pcaCache.get(item.id);
  if (existing?.optionsKey === optionsKey && !pcaPending) {
    syncPcaCardUi(item.id);
    updateComparisonControls();
    return;
  }

  const requestId = ++pcaRequestId;
  if (!pcaWorker) {
    pcaWorker = new Worker(new URL("./local-analysis.worker.js", import.meta.url), { type: "module" });
  }
  pcaPending = true;
  setToolBusy("pca", true, "analysis", ["pca-preview-card"]);
  const worker = pcaWorker;
  const status = document.getElementById("pca-preview-status");
  if (status) status.textContent = `Rendering ${statusText}…`;

  worker.onmessage = ({ data }) => {
    if (pcaWorker !== worker || data.id !== requestId) return;
    pcaPending = false;
    setToolBusy("pca", false);
    if (state.currentImage?.id !== item.id) return;
    if (data.type !== "result") {
      if (status) status.textContent = data.message || "PCA could not be rendered.";
      return;
    }
    const prev = pcaCache.get(item.id);
    if (prev?.url) URL.revokeObjectURL(prev.url);
    pcaCache.set(item.id, {
      url: URL.createObjectURL(data.evidence),
      label: `PCA decomposition (${statusText})`,
      filename,
      statusText,
      optionsKey,
      options,
      metrics: data.metrics,
    });
    syncPcaCardUi(item.id);
    if (state.comparingTools.has("pca")) setToolComparison("pca", comparisonLayer("pca"));
    else updateComparisonControls();
  };
  worker.onerror = () => {
    worker.terminate();
    if (pcaWorker === worker) {
      pcaWorker = null;
      pcaPending = false;
      setToolBusy("pca", false);
      if (status) status.textContent = "PCA could not be rendered.";
    }
  };
  worker.postMessage({ id: requestId, key: "pca-preview", imageId: item.id, file: item.inspection.previewBlob || item.file, options });
}

function syncPcaControls(form) {
  const options = readPcaOptions();
  const anomaly = options.mode === "anomaly";
  document.getElementById("pca-palette-control").hidden = !anomaly;
  for (const id of ["pca-mode-control", "pca-enhancement-control", "pca-invert-control"]) {
    document.getElementById(id).hidden = anomaly;
  }
  form.elements.namedItem("enhancement").disabled = anomaly;
  form.elements.namedItem("invert").disabled = anomaly;
}

let selectPcaSubtab;

function restorePcaOptions(imageId) {
  const form = document.getElementById("pca-preview-form");
  form.reset();
  const options = pcaCache.get(imageId)?.options;
  if (options) selectPcaSubtab(options.mode === "anomaly" ? "anomaly" : "decomposition");
  for (const [name, value] of Object.entries(options ?? {})) {
    if ((name === "mode" && value === "anomaly") || name === "opacity") continue;
    const input = form.elements.namedItem(name);
    if (!input) continue;
    if (input.type === "checkbox") input.checked = value;
    else input.value = value;
  }
  syncPcaControls(form);
}

function initPcaPreview() {
  const form = document.getElementById("pca-preview-form");
  if (!form) return;
  const updatePreview = () => {
    syncPcaControls(form);
    runPcaPreview();
  };
  selectPcaSubtab = initSubtabs("pca", updatePreview);
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    updatePreview();
  });
  form.addEventListener("change", updatePreview);
}

function announceStatus(message) {
  const status = document.getElementById("task-status");
  if (status) status.textContent = message;
}

function caseRemoveButton(item) {
  const remove = document.createElement("button");
  remove.type = "button";
  remove.className = item.role === "suspect" ? "ribbon-remove-file" : "reference-remove";
  remove.dataset.removeCaseFile = item.id;
  remove.disabled = state.intakeBusy;
  remove.title = "Remove from case";
  remove.setAttribute("aria-label", `Remove ${item.filename} from case`);
  remove.innerHTML = '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18M8 6V4h8v2m3 0-1 14H6L5 6m4 4v6m6-6v6"/></svg>';
  remove.addEventListener("click", () => void removeCaseImage(item));
  return remove;
}

function renderRibbon() {
  const strip = document.getElementById("ribbon-filmstrip");
  if (!strip) return;
  const clearButton = document.getElementById("btn-clear-local");
  clearButton.disabled = state.intakeBusy || !state.sessionImages.length;
  const hint = document.getElementById("ribbon-empty-hint");
  const targets = state.sessionImages.filter(item => item.role === "suspect");
  hint.classList.toggle("hidden", targets.length > 0);
  strip.replaceChildren(hint);
  targets.forEach(item => {
    const card = document.createElement("button");
    card.type = "button";
    card.dataset.ribbonImage = item.id;
    const isActive = state.currentImage?.id === item.id;
    card.className = `ribbon-card ${isActive ? "active" : ""}`;
    card.title = item.filename + " (target)\nSelect as the active analysis target";
    card.setAttribute("aria-label", item.filename + (isActive ? ", active target" : ", target"));
    card.setAttribute("aria-pressed", String(isActive));

    const meta = item.inspection?.metadata || {};
    const dimsStr = meta.dimensions ? `${meta.dimensions.width}×${meta.dimensions.height}` : (meta.format || "IMG");

    card.innerHTML = `
      <img src="${item.image_url}" alt="" class="ribbon-thumb" />
      <span class="ribbon-meta">
        <span class="ribbon-name">${escapeHtml(item.filename)}</span>
        <span class="ribbon-sub">
          <span>${escapeHtml(dimsStr)}</span>
        </span>
      </span>
    `;

    card.addEventListener("click", () => {
      if (state.intakeBusy) return;
      selectSessionImage(item);
      strip.querySelector(`[data-ribbon-image="${item.id}"]`)?.focus();
    });

    const preview = document.createElement("div");
    preview.className = "ribbon-file";
    preview.append(card, caseRemoveButton(item));
    strip.appendChild(preview);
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
  showContentCredentials(item, updateCaseControls);
  if (state.activeTab === "tab-case") renderCaseWorkspace();
  // Reveal metadata container, hide empty notice
  const container = document.getElementById("metadata-content-container");
  if (container) container.classList.remove("hidden");

  const meta = item.inspection?.metadata || {};

  // Render quick metadata table in Tab 1
  renderQuickMetadata(meta);
  renderJpegDetails(meta.jpeg_structure, meta);

  // Render GPS Geolocation Map
  if (meta.has_gps) {
    renderGPSMap(meta.gps);
  } else {
    clearGPSMap();
  }

  // Render raw EXIF tag dump
  document.getElementById("exif-search-input").value = "";
  document.getElementById("strings-search-input").value = "";
  document.getElementById("strings-kind").value = "";
  renderRawMetadataTable(meta.raw_tags || {});

  // Update both file inspection workspaces for the selected target.
  renderFileDigests(meta.hashes || {}, meta.perceptual_hashes || {});
  renderStringsTab(item.inspection?.strings || {});

  resetPixelInspections();
  ensureIccInspection();
  lastThumbnailOverlayUrl = null;
  thumbnailOverlayImage = null;
  const thumbnailOverlay = document.getElementById("thumbnail-overlay");
  thumbnailOverlay.getContext("2d").clearRect(0, 0, thumbnailOverlay.width, thumbnailOverlay.height);
  // Load into client canvas tools
  setupClientCanvasTools(item.image_url);
}

function resetPixelInspections() {
  document.getElementById("icc-facts").replaceChildren();
  iccInspection?.cancel?.();
  iccInspection = null;
  for (const mode of ["hidden","color"]) {
    pixelInspectionGeneration[mode]++;
    setToolBusy(mode === "hidden" ? "steg" : "metadata", false, mode);
    const {status,canvas,frame,download} = inspectionControls(mode);
    status.textContent = mode === "hidden" ? "Inspect transparent RGB values or padding outside the visible JPEG frame."
      : "Compare embedded profile conversion with unconverted RGB.";
    canvas.hidden = true;
    canvas.width = canvas.height = 0;
    frame.classList.add("hidden");
    download?.classList.add("hidden");
  }
}

// Start only when the ICC panel is active. Keep its canvas or unavailable
// message for this target without retaining full-size results for other files.
function ensureIccInspection() {
  if (iccInspection || !state.currentImage?.file || state.activeTab !== "tab-metadata" ||
      document.getElementById("meta-panel-pixels").hidden) return;
  iccInspection = {};
  void inspectPixelDetails("color").finally(updateCaseControls);
}

function inspectionControls(mode) {
  const prefix = mode === "hidden" ? "pixel-inspection-" : "icc-inspection-";
  const control = suffix => document.getElementById(prefix + suffix);
  return {
    status: control("status"),
    canvas: control("canvas"),
    frame: control("frame"),
    download: document.getElementById(mode === "hidden" ? "pixel-inspection-download" : "icc-download"),
  };
}

// Run on demand so full-resolution PNG decoding does not block ordinary inspection.
async function inspectPixelDetails(mode) {
  const item = state.currentImage;
  if (!item?.file) return;
  const generation = ++pixelInspectionGeneration[mode];
  const tool = mode === "hidden" ? "steg" : "metadata";
  setToolBusy(tool, true, mode, [mode === "hidden" ? "steg-tab-hidden" : "meta-tab-pixels"]);
  const isCurrent = () => state.currentImage === item && generation === pixelInspectionGeneration[mode];
  const {status,canvas,frame,download} = inspectionControls(mode);
  status.textContent = mode === "color" ? "Reading embedded ICC profile and comparing colors…" : "Inspecting image…";
  canvas.hidden = true;
  frame?.classList.add("hidden");
  download?.classList.add("hidden");
  try {
    if (mode === "hidden") {
      const result = await new Promise((resolve, reject) => {
        const worker = new Worker(new URL("./hidden-pixels.worker.js", import.meta.url), { type: "module" });
        const timeout = setTimeout(() => { worker.terminate(); reject(new Error("Hidden pixel inspection timed out.")); }, 90000);
        worker.onmessage = ({ data }) => {
          clearTimeout(timeout);
          worker.terminate();
          if (data.error) reject(new Error(data.error)); else resolve(data.result);
        };
        worker.onerror = (event) => { clearTimeout(timeout); worker.terminate(); reject(new Error(event.message || "Hidden pixel inspection failed.")); };
        worker.postMessage({ file: item.file });
      });
      if (!isCurrent()) return;
      canvas.width = result.width; canvas.height = result.height;
      canvas.getContext("2d").putImageData(new ImageData(result.data, result.width, result.height), 0, 0);
      status.textContent = result.kind === "jpeg"
        ? `${result.count.toLocaleString()} encoded pixels lie outside the visible ${result.progressive ? "progressive " : ""}JPEG frame. The visible frame is black; edge colors depend on browser decoding.`
        : result.kind === "webp"
          ? `${result.count.toLocaleString()} WebP pixels have transparency. Their stored RGB is shown; opaque pixels are black.`
          : `${result.count.toLocaleString()} pixels have transparency. Their stored RGB is shown; opaque pixels are black. Values above 8 bits are scaled for display.`;
      canvas.setAttribute("aria-label", result.kind === "jpeg" ? "JPEG pixels beyond the visible frame; visible pixels are black" : "Stored RGB under transparent pixels; opaque pixels are black");
    } else {
      const result = await new Promise((resolve, reject) => {
        const worker = new Worker(new URL("./icc-profile.worker.js", import.meta.url), { type: "module" });
        const job = iccInspection;
        const finish = (error, data) => {
          clearTimeout(timeout);
          worker.terminate();
          job.cancel = null;
          if (error) reject(error);
          else resolve(data);
        };
        const timeout = setTimeout(() => finish(new Error("ICC comparison timed out.")), 300000);
        job.cancel = () => finish(new DOMException("Target changed", "AbortError"));
        worker.onmessage = ({data}) => finish(data.error ? new Error(data.error) : null, data);
        worker.onerror = event => finish(new Error(event.message || "ICC comparison failed."));
        try { worker.postMessage(item.file); } catch (error) { finish(error); }
      });
      if (!isCurrent()) return;
      canvas.width = result.width; canvas.height = result.height;
      canvas.getContext("2d").putImageData(new ImageData(result.data, result.width, result.height), 0, 0);
      canvas.setAttribute("aria-label", "Left: unconverted RGB. Center: embedded profile converted to sRGB. Right: eight times the color difference.");
      profileFacts(result);
      status.textContent = "Left to right · Unconverted RGB, converted sRGB, difference amplified 8×. Browser decoding and transparency can affect sampled RGB.";
    }
    canvas.hidden = false;
    frame?.classList.remove("hidden");
    download?.classList.remove("hidden");
  } catch (error) {
    if (isCurrent()) status.textContent = error.message || "Pixel inspection failed.";
  } finally {
    if (isCurrent()) setToolBusy(tool, false, mode);
  }
}
document.getElementById("hidden-pixels-button").addEventListener("click", () => void inspectPixelDetails("hidden"));

// ---------------------------------------------------------------------------
// 4. Universal Toggleable Comparison Slider
// ---------------------------------------------------------------------------

const canvasComparisons = {
  "level-sweep": "Tone analysis preview",
  luminance: "Color analysis preview",
  noise: "Noise analysis preview",
  ela: "JPEG recompression preview",
};

function initCompareButtons() {
  for (const button of document.querySelectorAll(".btn-toggle-compare")) {
    const key = button.dataset.tool;
    button.addEventListener("click", () => {
      const current = state.activeSliders[key];
      const layer = comparisonLayer(key);
      if (current && !current.overlay) setToolComparison(key, null);
      else if (layer) setToolComparison(key, layer, "split");
    });
    const options = document.createElement("div");
    options.className = "options-slot";
    button.after(options);
    if (canvasComparisons[key]) continue;

    const card = document.createElement("div");
    card.id = "overlay-controls-" + key;
    card.className = "dock-card";
    card.hidden = true;
    card.innerHTML = `
      <div class="dock-slider-row">
        <label class="dock-checkbox-row mb-1" title="Toggle overlay (O)">
          <input type="checkbox" class="btn-toggle-map-overlay" checked>
          <span>Show overlay</span>
        </label>
        <div class="dock-slider-head">
          <label for="map-opacity-${key}" class="dock-label">Layer opacity</label>
          <output for="map-opacity-${key}" class="dock-val">100%</output>
        </div>
        <input id="map-opacity-${key}" type="range" min="0" max="100" value="100">
      </div>`;
    const overlay = card.querySelector(".btn-toggle-map-overlay");
    const opacity = card.querySelector("input[type=range]");
    // At full opacity the output itself is the preview. Load the original only
    // when the user blends the layers or hides the analysis.
    const applyOverlay = () => {
      const amount = overlay.checked ? opacity.valueAsNumber : 0;
      const slider = state.activeSliders[key];
      opacity.disabled = !overlay.checked;
      card.querySelector("output").value = opacity.value + "%";
      if (amount === 100) {
        if (slider) setToolComparison(key, null);
      } else if (slider?.overlay) {
        slider.setOverlay(amount);
      } else {
        setToolComparison(key, comparisonLayer(key), "overlay");
      }
    };
    overlay.addEventListener("change", applyOverlay);
    opacity.addEventListener("input", applyOverlay);
    button.closest(".studio-view").querySelector(".dock-description-card").before(card);
  }
}

function activeKeypointKey() {
  return document.getElementById("keypoint-mode")?.value === "pairwise" ? "keypoint-pairwise" : "keypoint";
}

function getDisplayedAnalysis(key, analyses = state.analysisResults?.analyses) {
  const result = state.analysisJob?.drafts.get(key) ?? analyses?.[key];
  if (key === "keypoint-pairwise" && result?.references[0]?.id !== state.keypointReferenceId) return null;
  if (key === "prnu" && result) {
    const ids = matchingResidualReferences(state.currentImage, state.sessionImages).map(({ id }) => id);
    if (ids.length !== result.references.length || ids.some((id, index) => id !== result.references[index].id)) return null;
  }
  return result;
}

function analysisSuffix(name, options) {
  if (!options) return "";
  if (name === statisticalOutputs.fft.name) return [options.fftWindow,options.fftPalette].join("_");
  if (name === jpegOutputs.bag.name) {
    const phase = Number.isInteger(options.gridPhase) ? `phase${options.gridPhase}` : "auto";
    return [options.gridSize+"px", options.gridView, phase].join("_");
  }
  if (name === jpegOutputs.dct.name) return options.dctPalette;
  if (options.ghostRange && name.startsWith("browser_jpeg_ghost")) {
    const { palette, min, max, step } = options.ghostRange;
    return [palette, ...[min,max,step].map(value => Number.isFinite(value) ? value : "auto")].join("_");
  }
  if (options.blockExponent) return "block"+(2 ** options.blockExponent)+"_"+(options.fullResolution ? "full" : "max"+options.maxImageSize);
  return "";
}

function comparisonLayer(key) {
  const canvas = document.getElementById(`${key}-canvas`);
  const useCanvas = canvasComparisons[key];
  if (useCanvas) {
    if (canvas?.dataset.comparable === "true") return { canvas, label: canvasComparisons[key] };
    return null;
  }
  const moduleKey = key === "keypoint" ? activeKeypointKey() : key;
  if (key === "pca") {
    const cached = pcaCache.get(state.currentImage?.id);
    return cached?.url ? { url: cached.url, label: cached.label, comparable: true } : null;
  }
  const files = getDisplayedAnalysis(moduleKey)?.evidence_files || [];
  const groups = files.length ? groupEvidenceFiles(files) : [];
  const { tabs, activeTab } = findActiveOutputTab(moduleKey, groups);
  const candidates = tabs.length && activeTab
    ? files.filter((file) => outputItemKey(file) === activeTab.fileName)
    : files;
  return candidates.find((item) => item.comparable && item.url) || null;
}

function updateComparisonControls() {
  for (const button of document.querySelectorAll(".btn-toggle-compare")) {
    const key = button.dataset.tool;
    const open = Boolean(state.activeSliders[key] && !state.activeSliders[key].overlay);
    button.disabled = !open && !comparisonLayer(key);
    button.setAttribute("aria-pressed", String(open));
    button.classList.toggle("active", open);
    button.title = open ? "Exit comparison (C)" : "Compare original and analysis (C)";
    const card = document.getElementById("overlay-controls-" + key);
    if (!card) continue;
    const overlay = card.querySelector(".btn-toggle-map-overlay");
    const opacity = card.querySelector("input[type=range]");
    card.hidden = overlay.disabled = button.disabled;
    if (!state.activeSliders[key]?.overlay) overlay.checked = !open;
    if (!state.activeSliders[key] && opacity.value !== opacity.defaultValue) {
      opacity.value = opacity.defaultValue;
      card.querySelector("output").value = opacity.value + "%";
      syncSliderTrack(opacity);
    }
    opacity.disabled = !overlay.checked;
  }
}

function setToolComparison(key, layer, mode) {
  const previous = state.activeSliders[key];
  const content = document.getElementById(`tool-content-${key}`);
  const media = layer?.canvas || (layer?.url && [...content.querySelectorAll(".evidence-card-img")]
    .find(image => image.getAttribute("src") === layer.url));
  const overlay = mode ? mode === "overlay" : previous?.overlay;
  const originalSrc = layer?.originalUrl || state.currentImage?.image_url;
  if (previous && previous.view.media === media && Boolean(previous.overlay) === Boolean(overlay) &&
      previous.original.getAttribute("src") === originalSrc) {
    return;
  }
  previous?.remove();
  delete state.activeSliders[key];
  state.comparingTools.delete(key);
  state.canvasComparisonTools.delete(key);
  if (media && originalSrc) {
    const view = inspectionView(media);
    state.activeSliders[key] = new ComparisonSlider(view, originalSrc, layer.label, previous?.split);
    if (overlay) {
      const card = document.getElementById("overlay-controls-" + key);
      const enabled = card.querySelector(".btn-toggle-map-overlay").checked;
      state.activeSliders[key].setOverlay(enabled ? card.querySelector("input[type=range]").valueAsNumber : 0);
    }
    state.comparingTools.add(key);
    if (layer.canvas) state.canvasComparisonTools.add(key);
  }
  updateComparisonControls();
}

function refreshCanvasComparison(key, canvas) {
  if (state.canvasComparisonTools.has(key) && canvas.dataset.comparable !== "true") {
    setToolComparison(key, null);
  } else {
    updateComparisonControls();
  }
}

// ---------------------------------------------------------------------------
// 5. Client-Side Interactive Forensic Tools
// ---------------------------------------------------------------------------

function clearClientCanvasTools() {
  document.getElementById("color-statistics").hidden = true;
  document.getElementById("color-statistics-metrics")?.replaceChildren();
  const sweepSummary = document.getElementById("sweep-range-summary");
  if (sweepSummary) sweepSummary.textContent = "";
  renderRegionMeasurements("ela-regions", null);
  renderRegionMeasurements("noise-regions", null);
  document.getElementById("sweep-auto-levels").disabled = true;
  if (sourceImgElement) {
    sourceImgElement.onload = null;
    sourceImgElement.onerror = null;
    sourceImgElement = null;
  }
  canvasSource = null;
  elaPreview = null;
  elaGhostCurve = null;
  ghostCurveWorker?.terminate();
  ghostCurveWorker = null;
  setToolBusy("ela", false, "curve");
  const scanCurve = document.getElementById("btn-scan-ghost-curve");
  scanCurve.disabled = true;
  setRunButtonBusy(scanCurve, false);
  document.getElementById("ela-curve-box")?.setAttribute("hidden", "");
  const curveCanvas = document.getElementById("ela-curve-canvas");
  if (curveCanvas) {
    curveCanvas.classList.add("hidden");
    curveCanvas.getContext("2d").clearRect(0, 0, curveCanvas.width, curveCanvas.height);
  }
  const curveStatus = document.getElementById("ela-curve-status");
  if (curveStatus) { curveStatus.classList.add("hidden"); curveStatus.textContent = ""; }
  state.magnifierLockPos = null;
  magnifierRefPixels = null;
  magnifierRefLoadingId = null;
  document.getElementById("hud-delta-row")?.setAttribute("hidden", "");
  const lockButton = document.getElementById("btn-toggle-lock");
  state.magnifierLocked = false;
  lockButton.setAttribute("aria-pressed", "false");
  inspectionView(document.getElementById("magnifier-canvas")).loupe.hidden = true;
  document.getElementById("magnifier-hud").classList.add("hidden");
  document.getElementById("magnifier-announcement").textContent = "";
  magnifierHudLast = { hex: null, coords: null, rgb: null, luma: null, swatch: null, zoom: null, visible: false };

  for (const key of ["magnifier", "level-sweep", "luminance", "noise", "ela"]) {
    const canvas = document.getElementById(`${key}-canvas`);
    canvas._outputImageData = null;
    canvas._effectBuffer = null;
    canvas._effectKey = null;
    canvas._rawNoiseBuffer = null;
    canvas._rawNoiseKey = null;
    canvas.width = 1;
    canvas.height = 1;
    canvas.hidden = true;
    if (key !== "magnifier") setCanvasComparable(key, canvas, false);
  }
  syncCanvasDownloads();
  lastNoiseRegionKey = null;
  const histogram = document.getElementById("histogram-preview-canvas");
  histogram.getContext("2d").clearRect(0, 0, histogram.width, histogram.height);
  const status = document.getElementById("ela-preview-status");
  status.hidden = true;
  status.textContent = "";
}

function syncSliderTrack(input) {
  if (!input) return;
  input.style.setProperty("--attr-min", input.min || "0");
  input.style.setProperty("--attr-max", input.max || "100");
  input.style.setProperty("--control-value", input.value);
}

function setupClientCanvasTools(imageUrl) {
  clearClientCanvasTools();
  if (document.getElementById("sweep-auto-reset").checked) resetToneAdjustments();
  const metadata = state.currentImage?.inspection?.metadata;
  const estimatedQuality = metadata?.jpeg_structure?.estimated_quality;
  state.elaQuality = Number.isFinite(estimatedQuality) ? Math.max(1, Math.min(100, Math.round(estimatedQuality))) : 90;
  const elaQSlider = document.getElementById("ela-quality-slider");
  elaQSlider.defaultValue = elaQSlider.value = state.elaQuality;
  syncSliderTrack(elaQSlider);
  document.getElementById("ela-quality-val").textContent = state.elaQuality;
  document.getElementById("ela-auto-gain").checked = true;

  const image = new Image();
  sourceImgElement = image;
  image.onload = () => {
    if (image !== sourceImgElement) return;
    const preview = document.createElement("canvas");
    preview.width = image.naturalWidth;
    preview.height = image.naturalHeight;
    let pixels;
    try {
      const context = preview.getContext("2d", { willReadFrequently: true });
      context.drawImage(image, 0, 0);
      pixels = context.getImageData(0, 0, preview.width, preview.height);
    } catch {
      showToast("The browser could not allocate the full-resolution pixel preview.");
      return;
    }
    canvasSource = {
      preview,
      pixels,
      transparent: hasTransparency(pixels),
      histogram: null,
      jpeg: Boolean(metadata?.jpeg_structure),
      jpegOrientation: metadata?.jpeg_structure ? metadata.orientation : null,
    };
    setInspectionSource(image,pixels);
    refreshSettings();
    document.getElementById("sweep-auto-levels").disabled = false;
    updateELAControls(canvasSource.transparent);
    initMagnifier();
    const render = canvasRenderers[state.activeTab];
    if (render) void render();
    if (state.activeTab === "tab-ela") ensureElaQualityCurve();
    if (thumbnailOverlayImage?.complete && thumbnailOverlayImage.naturalWidth > 8) drawThumbnailOverlay();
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

let lastNoiseRegionKey = null;
let magnifierEls = null;
let magnifierHudLast = { hex: null, coords: null, rgb: null, luma: null, zoom: null, visible: false };

function getMagnifierEls() {
  return (magnifierEls ??= {
    canvas: document.getElementById("magnifier-canvas"),
    hex: document.getElementById("hud-hex"),
    coords: document.getElementById("hud-coords"),
    rgb: document.getElementById("hud-rgb"),
    luma: document.getElementById("hud-luma"),
    swatch: document.getElementById("hud-color-swatch"),
    zoomTag: document.getElementById("hud-zoom-tag"),
    hud: document.getElementById("magnifier-hud"),
    announcement: document.getElementById("magnifier-announcement"),
  });
}

async function ensureMagnifierRefPixels() {
  const refId = state.keypointReferenceId;
  if (!refId || !state.currentImage) {
    magnifierRefPixels = null;
    magnifierRefLoadingId = null;
    document.getElementById("hud-delta-row")?.setAttribute("hidden", "");
    return;
  }
  if (magnifierRefPixels?.id === refId || magnifierRefLoadingId === refId) return;
  const ref = targetReferences(state.currentImage, state.sessionImages).find(item => item.id === refId);
  if (!ref) return;
  magnifierRefLoadingId = refId;
  try {
    const bitmap = await createImageBitmap(displayImageBytes(ref));
    try {
      const canvas = document.createElement("canvas");
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      ctx.drawImage(bitmap, 0, 0);
      const imageData = ctx.getImageData(0, 0, bitmap.width, bitmap.height);
      if (state.keypointReferenceId === refId) {
        magnifierRefPixels = { id: refId, width: bitmap.width, height: bitmap.height, data: imageData.data };
        if (state.activeTab === "tab-magnifier" && state.magnifierLockPos) {
          renderMagnifierAtCurrentPoint();
        }
      }
    } finally {
      bitmap.close();
    }
  } catch {
    if (magnifierRefLoadingId === refId) magnifierRefPixels = null;
  } finally {
    if (magnifierRefLoadingId === refId) magnifierRefLoadingId = null;
  }
}

function renderMagnifierLens(mx, my, announce = false, pointer) {
  if (!canvasSource || state.activeTab !== "tab-magnifier") return;
  if (state.keypointReferenceId && magnifierRefPixels?.id !== state.keypointReferenceId) {
    void ensureMagnifierRefPixels();
  }
  const view = inspectionView(getMagnifierEls().canvas);
  if (!view.width || !view.port.clientWidth) return;
  const image = sourceImgElement;
  const x = view.x + (mx + 0.5) / image.naturalWidth * view.width;
  const y = view.y + (my + 0.5) / image.naturalHeight * view.height;
  const size = view.positionLoupe(pointer?.x ?? x, pointer?.y ?? y);
  const [red, green, blue, alpha] = drawLoupe(
    view.lensCtx, image, mx, my, size, state.magnifierZoom, state.magnifierEnhancement);
  updateMagnifierHUD(mx, my, red, green, blue, alpha, announce);
}

function drawLoupe(lensContext, image, mx, my, size, zoom, enhancement) {
  const radius = Math.floor((size - 1) / (2 * zoom));
  const cropSize = radius * 2 + 1;
  magnifierCrop ??= document.createElement("canvas");
  if (magnifierCrop.width !== cropSize || magnifierCrop.height !== cropSize) {
    magnifierCrop.width = cropSize;
    magnifierCrop.height = cropSize;
    magnifierCrop._ctx = null;
  }
  const cropContext = (magnifierCrop._ctx ??= magnifierCrop.getContext("2d", { willReadFrequently: true }));
  cropContext.clearRect(0, 0, cropSize, cropSize);
  cropContext.drawImage(image, mx - radius, my - radius, cropSize, cropSize, 0, 0, cropSize, cropSize);
  const pixels = cropContext.getImageData(0, 0, cropSize, cropSize);
  const center = (radius * cropSize + radius) * 4;
  const p = pixels.data;
  const r0 = p[center], g0 = p[center + 1], b0 = p[center + 2], a0 = p[center + 3];
  if (enhancement !== "none") {
    forensicCanvas.enhancePixels(pixels, enhancement);
    cropContext.putImageData(pixels, 0, 0);
  }

  lensContext.imageSmoothingEnabled = false;
  const drawSize = cropSize * zoom;
  const offset = Math.floor((size - drawSize) / 2);
  lensContext.drawImage(magnifierCrop, offset, offset, drawSize, drawSize);
  return [r0, g0, b0, a0];
}

function updateMagnifierHUD(x, y, red, green, blue, alpha, announce) {
  const els = getMagnifierEls();
  const hex = x == null ? (magnifierHudLast.hex || "—") : alpha
    ? `#${((1 << 24) | (red << 16) | (green << 8) | blue).toString(16).slice(1).toUpperCase()}`
    : "Transparent";
  const luma = Math.round(pixelLuma(red, green, blue));
  const coords = x == null ? (magnifierHudLast.coords || "—") : `X: ${x}, Y: ${y}`;
  const rgb = x == null ? (magnifierHudLast.rgb || "—") : alpha ? `sRGB: ${red}, ${green}, ${blue} · Alpha: ${alpha}` : "Alpha: 0";
  const lumaText = x == null ? (magnifierHudLast.luma || "Luma: —") : alpha ? `Luma: ${luma} / 255` : "Luma: —";
  const zoomText = `${state.magnifierZoom}×`;
  const statusEl = els.hud.querySelector(".result-summary-meta");
  if (statusEl) {
    statusEl.textContent = state.magnifierLocked ? "Locked pixel" : x == null ? "Last pixel" : "Pixel readout";
  }
  const deltaRow = document.getElementById("hud-delta-row");
  const deltaEl = document.getElementById("hud-delta");
  if (deltaRow && deltaEl) {
    const ref = magnifierRefPixels;
    if (!ref) {
      deltaRow.hidden = true;
    } else {
      deltaRow.hidden = false;
      if (x != null) {
        if (x < ref.width && y < ref.height) {
          const ri = (y * ref.width + x) * 4;
          if (!alpha || !ref.data[ri + 3]) {
            deltaEl.textContent = "Transparent";
          } else {
            const dr = Math.abs(red - ref.data[ri]);
            const dg = Math.abs(green - ref.data[ri + 1]);
            const db = Math.abs(blue - ref.data[ri + 2]);
            deltaEl.textContent = `${dr} / ${dg} / ${db}`;
          }
        } else {
          deltaEl.textContent = "Out of B";
        }
      }
    }
  }

  if (magnifierHudLast.hex !== hex) {
    magnifierHudLast.hex = hex;
    els.hex.textContent = hex;
  }
  if (magnifierHudLast.coords !== coords) {
    magnifierHudLast.coords = coords;
    els.coords.textContent = coords;
  }
  if (magnifierHudLast.rgb !== rgb) {
    magnifierHudLast.rgb = rgb;
    els.rgb.textContent = rgb;
  }
  if (magnifierHudLast.luma !== lumaText) {
    magnifierHudLast.luma = lumaText;
    els.luma.textContent = lumaText;
  }
  const swatchColor = x == null
    ? (magnifierHudLast.swatch || "transparent")
    : alpha ? `rgb(${red} ${green} ${blue} / ${alpha / 255})` : "transparent";
  if (magnifierHudLast.swatch !== swatchColor) {
    magnifierHudLast.swatch = swatchColor;
    els.swatch.style.setProperty("--swatch-color", swatchColor);
    els.swatch.style.backgroundColor = swatchColor;
  }
  if (magnifierHudLast.zoom !== zoomText) {
    magnifierHudLast.zoom = zoomText;
    els.zoomTag.textContent = zoomText;
  }
  if (!magnifierHudLast.visible) {
    magnifierHudLast.visible = true;
    els.hud.classList.remove("hidden");
  }
  if (announce) {
    els.announcement.textContent = `Pixel ${x}, ${y}. ${hex}. ${alpha ? `Luma ${luma}.` : ""}`;
  }
}

function toggleMagnifierLock() {
  if (!canvasSource || state.activeTab !== "tab-magnifier") return;
  state.magnifierLocked = !state.magnifierLocked;
  if (state.magnifierLocked) renderMagnifierAtCurrentPoint();
  document.getElementById("btn-toggle-lock").setAttribute("aria-pressed", String(state.magnifierLocked));
  const statusEl = getMagnifierEls().hud?.querySelector(".result-summary-meta");
  if (statusEl) statusEl.textContent = state.magnifierLocked ? "Locked pixel" : "Pixel readout";
}

function layerOpacity(tool) {
  if (!document.querySelector(`[data-show-overlay="${tool}"]`).checked) return 0;
  return document.querySelector(`[data-layer-opacity="${tool}"]`).valueAsNumber / 100;
}

function resetToneAdjustments() {
  for (const input of document.querySelectorAll("#sweep-adjust-controls input[type='range']")) {
    input.value = input.defaultValue;
    input.dispatchEvent(new Event("input"));
  }
}

function paintCanvasTool(tool, transform, effectKey = null) {
  if (!canvasSource) return;
  const { pixels } = canvasSource;
  const canvas = document.getElementById(`${tool}-canvas`);
  if (canvas.width !== pixels.width || canvas.height !== pixels.height) {
    canvas.width = pixels.width;
    canvas.height = pixels.height;
    canvas._outputImageData = null;
    canvas._effectBuffer = null;
    canvas._effectKey = null;
    canvas._ctx = null;
  }
  const context = (canvas._ctx ??= canvas.getContext("2d"));
  const output = (canvas._outputImageData ||= context.createImageData(pixels.width, pixels.height));
  const opacity = layerOpacity(tool);
  if (opacity <= 0 && tool !== "luminance") {
    output.data.set(pixels.data);
  } else if (effectKey && canvas._effectKey === effectKey && canvas._effectBuffer?.length === output.data.length) {
    output.data.set(canvas._effectBuffer);
    blendPixels(output, pixels, opacity);
  } else {
    transform(pixels, output);
    if (effectKey) {
      if (!canvas._effectBuffer || canvas._effectBuffer.length !== output.data.length) {
        canvas._effectBuffer = new Uint8ClampedArray(output.data.length);
      }
      canvas._effectBuffer.set(output.data);
      canvas._effectKey = effectKey;
    } else {
      canvas._effectKey = null;
    }
    blendPixels(output, pixels, opacity);
  }
  context.putImageData(output, 0, 0);
  canvas.hidden = false;
  setCanvasComparable(tool, canvas, true);
  syncCanvasDownloads(tool);
}

const canvasDownloadSpecs = [
  { tool: "level-sweep", buttonId: "download-level-sweep", canvasId: "level-sweep-canvas",
    suffix: () => subtabMode("sweep") === "adjust" ? "tone_adjustments.png" : "level_sweep.png" },
  { tool: "luminance", buttonId: "download-luminance", canvasId: "luminance-canvas",
    suffix: () => {
      if (subtabMode("color") !== "channels") return "luminance_gradient.png";
      const view = selectedChoice("color-view").value;
      return `color_${view}${showChannelColor(view) ? "_rgb" : ""}.png`;
    } },
  { tool: "noise", buttonId: "download-noise", canvasId: "noise-canvas",
    suffix: () => `noise_${state.noiseMode}.png` },
  { tool: "ela", buttonId: "download-ela", canvasId: "ela-canvas",
    suffix: () => `${state.elaDisplayMode === "ghost" ? "ela_heatmap" : "ela"}_q${state.elaQuality}.png` },
  { tool: "icc", buttonId: "icc-download", canvasId: "icc-inspection-canvas",
    suffix: () => "icc_color_comparison.png" },
  { tool: "hidden", buttonId: "pixel-inspection-download", canvasId: "pixel-inspection-canvas",
    suffix: () => "hidden_pixels.png" },
];

function outputFilename(spec) {
  const value = id => document.getElementById(id).value;
  const checked = id => document.getElementById(id).checked;
  const settings = [];
  if (spec.tool === "level-sweep") {
    if (subtabMode("sweep") === "adjust") {
      for (const name of ["brightness","contrast","gamma"]) settings.push(name + value("sweep-"+name+"-slider"));
    } else settings.push(selectedChoice("sweep-channels").value,"pos"+state.levelSweepPos,"width"+state.levelSweepWidth);
  } else if (spec.tool === "noise") {
    settings.push("gain"+state.noiseAmplitude);
    if (["median","residual-variance"].includes(state.noiseMode)) settings.push("kernel"+selectedChoice("noise-kernel").value);
    if (state.noiseMode === "residual-variance") settings.push("window"+selectedChoice("noise-window").value);
    if (state.noiseEqualize) settings.push("equalized");
  } else if (spec.tool === "ela") {
    settings.push("gain"+state.elaScale);
    if (state.elaDisplayMode === "ghost") settings.push(value("ghost-palette"));
    else {
      if (state.elaDisplay !== "rgb") settings.push(state.elaDisplay);
      if (state.elaThreshold > 0) settings.push("thr"+state.elaThreshold);
    }
  } else if (spec.tool === "luminance") {
    const mode = subtabMode("color");
    if (mode === "gradient") {
      settings.push(state.luminanceMode, "gain"+state.luminanceIntensity);
      if (state.luminanceSmoothRadius > 0) settings.push("smooth"+state.luminanceSmoothRadius);
      if (state.luminanceMode === "relief") settings.push("angle"+state.luminanceLightAngle);
      if (checked("luminance-normalize")) settings.push("normalized");
      if (checked("luminance-equalize")) settings.push("equalized");
    } else if (mode === "edge") {
      settings.push("edge", "r"+state.edgeRadius, "gain"+state.edgeGain, state.edgePalette);
      if (state.edgeSmoothRadius > 0) settings.push("smooth"+state.edgeSmoothRadius);
    } else {
      settings.push(selectedChoice("color-view").value);
      if (state.channelBitPlane < 8) settings.push("bit"+state.channelBitPlane);
      if (state.channelDisplay !== "native") settings.push(state.channelDisplay);
    }
  }
  if (canvasComparisons[spec.tool]) settings.push("opacity"+Math.round(layerOpacity(spec.tool)*100));
  const output = [spec.suffix().replace(/\.png$/,""),...settings].join("_")+".png";
  return imageDownloadName(state.currentImage?.filename, output);
}

function syncCanvasDownloads(onlyTool) {
  for (const spec of canvasDownloadSpecs) {
    if (onlyTool && spec.tool !== onlyTool) continue;
    const button = document.getElementById(spec.buttonId);
    const canvas = document.getElementById(spec.canvasId);
    if (button && canvas) button.classList.toggle("hidden", canvas.hidden || canvas.width <= 1);
  }
}

function initCanvasDownloadButtons() {
  for (const spec of canvasDownloadSpecs) {
    const button = document.getElementById(spec.buttonId);
    if (!button) continue;
    button.addEventListener("click", () => {
      const canvas = document.getElementById(spec.canvasId);
      if (!canvas || canvas.hidden || !canvas.toBlob) return;
      const filename = outputFilename(spec);
      canvas.toBlob((blob) => {
        if (!blob) return;
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = filename;
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      }, "image/png");
    });
  }
}

function renderLevelSweep() {
  if (!canvasSource) return;
  const adjustMode = document.getElementById("sweep-tab-adjust").getAttribute("aria-selected") === "true";
  const sweepTitle = document.getElementById("level-sweep-card-title");
  if (sweepTitle) sweepTitle.textContent = adjustMode ? "Tone adjustments" : "Level sweep";
  let effectKey;
  let adjustments;
  let channels;
  if (adjustMode) {
    adjustments = ["brightness", "contrast", "gamma"].map(
      name => document.getElementById(`sweep-${name}-slider`).valueAsNumber
    );
    effectKey = `adjust:${adjustments.join(":")}`;
  } else {
    if (!canvasSource.histogram) {
      canvasSource.histogram = forensicCanvas.computeLumaHistogram(canvasSource.pixels);
      const slider = document.getElementById("sweep-pos-slider");
      slider.value = initialSweepPosition(canvasSource.histogram.bins, state.levelSweepWidth).toFixed(2);
      state.levelSweepPos = slider.valueAsNumber;
      document.getElementById("sweep-pos-val").textContent = slider.value;
      syncSliderTrack(slider);
    }
    channels = selectedChoice("sweep-channels").value;
    effectKey = `slice:${state.levelSweepPos}:${state.levelSweepWidth}:${channels}`;
    forensicCanvas.drawSweepHistogram(
      document.getElementById("histogram-preview-canvas"),
      canvasSource.histogram,
      state.levelSweepPos,
      state.levelSweepWidth,
    );
    const sweepSummary = document.getElementById("sweep-range-summary");
    if (sweepSummary) {
      const lower = Math.round(state.levelSweepPos * (255 - state.levelSweepWidth));
      const upper = Math.min(255, lower + state.levelSweepWidth);
      sweepSummary.textContent = `${lower}–${upper}`;
    }
  }
  paintCanvasTool("level-sweep", (pixels, output) => {
    if (adjustMode) adjustTones(pixels, output, ...adjustments);
    else forensicCanvas.processLevelSweep(pixels, output, state.levelSweepPos, state.levelSweepWidth, channels);
  }, effectKey);
}

function showChannelColor(view) {
  return view !== "luma" && document.getElementById("channel-color").checked;
}

function renderLuminanceGradient() {
  if (!canvasSource) return;
  const colorMode = subtabMode("color");
  const gradient = colorMode === "gradient";
  const edge = colorMode === "edge";
  const channel = selectedChoice("color-view");
  const view = channel.value;
  const channelName = channel.getAttribute("aria-label");
  const color = !gradient && !edge && state.channelDisplay === "native" && showChannelColor(view);
  document.getElementById("channel-color-control").hidden = view === "luma" || view === "alpha" || state.channelDisplay !== "native";
  const lumTitle = document.getElementById("luminance-card-title");
  if (lumTitle) {
    lumTitle.textContent = gradient
      ? (state.luminanceMode === "relief" ? `Directional relief · ${state.luminanceLightAngle}°`
        : state.luminanceMode === "angle" ? "Gradient angle"
        : "Luminance gradient")
      : edge ? "Edge strength"
      : `Color channel · ${channelName}${state.channelBitPlane < 8 ? ` · bit ${state.channelBitPlane}` : ""}`;
  }
  const statsCard = document.getElementById("color-statistics");
  statsCard.hidden = gradient || !canvasSource;
  const statsHeading = statsCard.querySelector(".panel-heading");
  if (statsHeading) statsHeading.textContent = edge ? "Edge strength statistics" : "Channel statistics";
  const norm = document.getElementById("luminance-normalize").checked;
  const eq = document.getElementById("luminance-equalize").checked;
  const sharedRegion = getSharedRegion();
  const regionKey = sharedRegion ? `${sharedRegion.x},${sharedRegion.y},${sharedRegion.width},${sharedRegion.height}` : "";
  const effectKey = gradient
    ? `grad:${state.luminanceMode}:${state.luminanceIntensity}:${state.luminanceSmoothRadius}:${state.luminanceLightAngle}:${norm ? 1 : 0}:${eq ? 1 : 0}`
    : edge
      ? `edge:${state.edgeRadius}:${state.edgeSmoothRadius}:${state.edgeGain}:${state.edgePalette}:${regionKey}`
      : `chan:${view}:${color}:${state.channelBitPlane}:${state.channelDisplay}:${regionKey}`;
  paintCanvasTool("luminance", (pixels, output) => {
    if (gradient) {
      forensicCanvas.processLuminanceGradient(pixels, output, state.luminanceIntensity, norm, eq, {
        mode: state.luminanceMode,
        smoothRadius: state.luminanceSmoothRadius,
        lightAngle: state.luminanceLightAngle,
      });
      return;
    }
    if (edge) {
      const stats = forensicCanvas.processEdgeStrength(pixels, output, {
        radius: state.edgeRadius,
        smoothRadius: state.edgeSmoothRadius,
        gain: state.edgeGain,
        palette: state.edgePalette,
        region: sharedRegion,
      });
      const items = [
        ["Mean edge strength", stats.count ? stats.mean.toFixed(2) : "—"],
        ["RMS edge strength", stats.count ? stats.rms.toFixed(2) : "—"],
        ["95th percentile", stats.count ? String(stats.p95) : "—"],
        ["Peak gradient", stats.count ? stats.max.toFixed(2) : "—"],
        ["Window radius", `${state.edgeRadius} px`],
      ];
      if (stats.regionStats) {
        items.push(
          ["Region mean", stats.regionStats.mean.toFixed(2)],
          ["Region RMS", stats.regionStats.rms.toFixed(2)],
          ["Region peak", stats.regionStats.max.toFixed(2)],
        );
      }
      document.getElementById("color-statistics-text").textContent = stats.count
        ? `Mean ${stats.mean.toFixed(2)} · RMS ${stats.rms.toFixed(2)} · Peak ${stats.max.toFixed(2)}`
        : "No visible pixels.";
      const metricsHost = document.getElementById("color-statistics-metrics");
      if (metricsHost) {
        metricsHost.innerHTML = items.map(([label, value]) =>
          `<div class="result-metric"><dt class="result-metric-label">${escapeHtml(label)}</dt><dd class="result-metric-value">${escapeHtml(value)}</dd></div>`
        ).join("");
      }
      return;
    }
    const palette = state.channelDisplay === "heat" ? heatmapColors("inferno")
      : state.channelDisplay === "cyan" ? heatmapColors("cyan")
      : state.channelDisplay === "gray" ? null
      : color ? channelPalette(view) : null;
    const isRgbPalette = state.channelDisplay === "heat" || state.channelDisplay === "cyan";
    const bitPlane = state.channelBitPlane;
    const histogram = document.getElementById("color-histogram");
    const context = histogram.getContext("2d");
    const bins = new Uint32Array(256);
    let sum = 0, squares = 0, count = 0;
    let rSum = 0, rSq = 0, rCount = 0;
    const rX0 = sharedRegion ? Math.max(0, sharedRegion.x) : 0;
    const rY0 = sharedRegion ? Math.max(0, sharedRegion.y) : 0;
    const rX1 = sharedRegion ? Math.min(pixels.width, sharedRegion.x + sharedRegion.width) : 0;
    const rY1 = sharedRegion ? Math.min(pixels.height, sharedRegion.y + sharedRegion.height) : 0;
    const srcData = pixels.data;
    const outData = output.data;
    const width = pixels.width;
    const height = pixels.height;
    const clampByte = new Uint8ClampedArray(1);
    const mode = view === "red" ? 0 : view === "green" ? 1 : view === "blue" ? 2 : view === "alpha" ? 6 : view === "luma" ? 3 : view === "cb" ? 4 : 5;
    for (let y = 0, index = 0; y < height; y++) {
      const inRegionY = sharedRegion && y >= rY0 && y < rY1;
      for (let x = 0; x < width; x++, index += 4) {
        const alpha = srcData[index + 3];
        outData[index + 3] = mode === 6 ? 255 : alpha;
        if (mode !== 6 && !alpha) continue;
        let raw;
        if (mode < 3) {
          raw = srcData[index + mode];
        } else if (mode === 6) {
          raw = alpha;
        } else if (mode === 3) {
          raw = 0.299 * srcData[index] + 0.587 * srcData[index + 1] + 0.114 * srcData[index + 2];
        } else if (mode === 4) {
          raw = 128 - 0.168736 * srcData[index] - 0.331264 * srcData[index + 1] + 0.5 * srcData[index + 2];
        } else {
          raw = 128 + 0.5 * srcData[index] - 0.418688 * srcData[index + 1] - 0.081312 * srcData[index + 2];
        }
        clampByte[0] = raw;
        const value = clampByte[0];
        const displayed = bitPlane < 8 ? (((value >>> bitPlane) & 1) ? 255 : 0) : value;
        if (isRgbPalette) {
          const entry = palette[displayed];
          outData[index] = entry[0];
          outData[index + 1] = entry[1];
          outData[index + 2] = entry[2];
        } else if (palette) {
          const pi = displayed * 3;
          outData[index] = palette[pi];
          outData[index + 1] = palette[pi + 1];
          outData[index + 2] = palette[pi + 2];
        } else {
          outData[index] = outData[index + 1] = outData[index + 2] = displayed;
        }
        bins[value]++;
        sum += value;
        squares += value * value;
        count++;
        if (inRegionY && x >= rX0 && x < rX1) {
          rSum += value;
          rSq += value * value;
          rCount++;
        }
      }
    }
    let peak = 1;
    for (let i = 0; i < 256; i++) if (bins[i] > peak) peak = bins[i];
    context.clearRect(0, 0, histogram.width, histogram.height);
    context.fillStyle = "#a1a1aa";
    for (let value = 0; value < 256; value++) {
      const h = histogram.height * bins[value] / peak;
      if (h > 0) context.fillRect(value, histogram.height - h, 1, h);
    }
    const mean = count ? sum / count : 0;
    const deviation = count ? Math.sqrt(Math.max(0, squares / count - mean * mean)) : 0;
    const regionMean = rCount ? rSum / rCount : null;
    const regionDev = rCount ? Math.sqrt(Math.max(0, rSq / rCount - regionMean * regionMean)) : null;
    document.getElementById("color-statistics-text").textContent = count
      ? `Mean ${mean.toFixed(1)} · Standard deviation ${deviation.toFixed(1)}`
      : "No visible pixels.";
    const metricsHost = document.getElementById("color-statistics-metrics");
    if (metricsHost) {
      const items = [
        ["Channel", channelName],
        ["Mean intensity", count ? mean.toFixed(1) : "—"],
        ["Standard deviation", count ? deviation.toFixed(1) : "—"],
        ["Visible pixels", count.toLocaleString()],
      ];
      if (regionMean != null) {
        items.push(
          ["Region mean", regionMean.toFixed(1)],
          ["Region SD", regionDev.toFixed(1)],
        );
      }
      metricsHost.innerHTML = items.map(([label, value]) =>
        `<div class="result-metric"><dt class="result-metric-label">${escapeHtml(label)}</dt><dd class="result-metric-value">${escapeHtml(value)}</dd></div>`
      ).join("");
    }
  }, effectKey);
}

function regionButton(media, region, label) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "region-jump-btn";
  button.textContent = label;
  button.title = "Highlight region on canvas";
  button.addEventListener("click", () => {
    const scope = button.closest("details, #pca-metrics");
    scope?.querySelectorAll(".region-jump-btn.is-active").forEach((active) => active.classList.remove("is-active"));
    button.classList.add("is-active");
    const target = typeof media === "function" ? media() : media;
    if (target) inspectionView(target).highlightRegion(region);
  });
  return button;
}

function renderRegionMeasurements(id, container, units) {
  const details = document.getElementById(id);
  const mount = details.lastElementChild;
  mount.className = "dock-regions-body";
  details.classList.toggle("hidden", !container?.rows.length);
  mount.replaceChildren();
  const media = document.getElementById(id === "noise-regions" ? "noise-canvas" : "ela-canvas");
  if (!container?.rows.length) {
    inspectionView(media).clearRegion();
    return;
  }

  const statMetrics = [
    ["Measured blocks", `${container.count.toLocaleString()} (top ${container.rows.length})`],
  ];
  if (container.mean != null) {
    statMetrics.push(
      ["Mean", container.mean.toFixed(2)],
      ["Max", container.max.toFixed(2)],
      ["Std dev", container.stddev.toFixed(2)],
    );
  }
  if (container.threshold != null) {
    statMetrics.push(["Outlier cutoff", `${container.threshold.toFixed(2)} levels²`]);
  }
  const metricsList = document.createElement("dl");
  metricsList.className = "result-metrics";
  metricsList.innerHTML = statMetrics.map(([label, value]) =>
    `<div class="result-metric"><dt class="result-metric-label">${escapeHtml(label)}</dt><dd class="result-metric-value">${escapeHtml(value)}</dd></div>`
  ).join("");

  const head = document.createElement("div");
  head.className = "dock-regions-head";
  const caption = document.createElement("p");
  caption.className = "dock-description-text";
  caption.textContent = container.threshold != null
    ? "Select a block origin to highlight it on the canvas (★ exceeds outlier cutoff)."
    : "Select a block origin to highlight it on the canvas.";
  const clearBtn = document.createElement("button");
  clearBtn.type = "button";
  clearBtn.className = "case-tool-btn";
  clearBtn.textContent = "Clear outline";
  clearBtn.addEventListener("click", () => {
    mount.querySelectorAll(".region-jump-btn.is-active").forEach((active) => active.classList.remove("is-active"));
    inspectionView(media).clearRegion();
  });
  head.append(caption, clearBtn);

  const scrollBox = document.createElement("div");
  scrollBox.className = "dock-regions-scroll";
  const table = document.createElement("table");
  table.className = "data-table is-compact";
  table.innerHTML = `<thead><tr><th scope="col">Origin</th><th scope="col">Size</th><th scope="col">${units}</th></tr></thead>`;
  const body = table.createTBody();
  for (const { x, y, width, height, value } of container.rows) {
    const row = body.insertRow();
    row.insertCell().append(regionButton(media, { x, y, width, height }, `${x}, ${y}`));
    row.insertCell().textContent = `${width}×${height}`;
    const flagged = container.threshold != null && value > container.threshold;
    row.insertCell().textContent = `${value.toFixed(2)}${flagged ? " ★" : ""}`;
  }
  scrollBox.append(table);
  mount.append(metricsList, head, scrollBox);
}

function strongestRegions(rows) {
  return { count: rows.length, rows: rows.sort((a, b) => b.value - a.value).slice(0, 12) };
}

function renderNoiseAnalysis() {
  if (!canvasSource) return;
  const noiseTitle = document.getElementById("noise-card-title");
  if (noiseTitle) {
    const names = {
      median: "Median residual",
      "residual-variance": "Residual variance",
      laplacian: "High-pass (Laplacian)",
      variance: "Local variance",
    };
    noiseTitle.textContent = names[state.noiseMode] || "Noise analysis";
  }
  const kernel = Number(selectedChoice("noise-kernel").value);
  const windowSize = Number(selectedChoice("noise-window").value);
  const regionKey = `${state.currentImage?.id || ""}:${state.noiseMode}:${kernel}:${windowSize}`;
  const collectRegions = state.noiseMode === "residual-variance" && lastNoiseRegionKey !== regionKey;
  const regions = collectRegions ? [] : null;
  const noiseCanvas = document.getElementById("noise-canvas");
  const rawNoiseKey = `${state.currentImage?.id || ""}:${state.noiseMode}:${kernel}:${windowSize}`;
  const effectKey = `${rawNoiseKey}:${state.noiseAmplitude}:${state.noiseEqualize ? 1 : 0}`;
  const cacheableRaw = state.noiseMode === "median";
  paintCanvasTool("noise", (pixels, output) => {
    if (cacheableRaw && noiseCanvas._rawNoiseKey === rawNoiseKey && noiseCanvas._rawNoiseBuffer?.length === output.data.length) {
      const raw = noiseCanvas._rawNoiseBuffer;
      const out = output.data;
      const amp = state.noiseAmplitude;
      for (let i = 0; i < out.length; i += 4) {
        const a = raw[i + 3];
        out[i + 3] = a;
        if (!a) continue;
        out[i] = raw[i] * amp;
        out[i + 1] = raw[i + 1] * amp;
        out[i + 2] = raw[i + 2] * amp;
      }
      if (state.noiseEqualize) forensicCanvas.equalizeRGB(output);
      return;
    }
    if (cacheableRaw) {
      forensicCanvas.processNoiseAnalysis(pixels, output, 1, false, state.noiseMode, { kernel, window: windowSize });
      if (!noiseCanvas._rawNoiseBuffer || noiseCanvas._rawNoiseBuffer.length !== output.data.length) {
        noiseCanvas._rawNoiseBuffer = new Uint8Array(output.data.length);
      }
      noiseCanvas._rawNoiseBuffer.set(output.data);
      noiseCanvas._rawNoiseKey = rawNoiseKey;
      const out = output.data;
      const amp = state.noiseAmplitude;
      if (amp !== 1) {
        for (let i = 0; i < out.length; i += 4) {
          if (!out[i + 3]) continue;
          out[i] = out[i] * amp;
          out[i + 1] = out[i + 1] * amp;
          out[i + 2] = out[i + 2] * amp;
        }
      }
      if (state.noiseEqualize) forensicCanvas.equalizeRGB(output);
      return;
    }
    forensicCanvas.processNoiseAnalysis(pixels, output, state.noiseAmplitude, state.noiseEqualize, state.noiseMode, {
      kernel,
      window: windowSize,
      onRegion: regions ? region => regions.push(region) : undefined,
    });
  }, regions ? null : effectKey);
  if (lastNoiseRegionKey !== regionKey) {
    lastNoiseRegionKey = regionKey;
    const measurements = strongestRegions(regions || []);
    if (regions && regions.length >= 4) {
      const center = regions[Math.floor(regions.length / 2)].value;
      const deviations = regions.map(region => Math.abs(region.value - center)).sort((a, b) => a - b);
      measurements.threshold = center + 3 * 1.4826 * deviations[Math.floor(deviations.length / 2)];
    }
    renderRegionMeasurements("noise-regions", measurements, "Variance (levels²)");
  }
}

function measureElaRegions(differences, width, height) {
  const rows = [];
  const size = 32;
  let total = 0, squares = 0, max = 0;
  for (let top = 0; top < height; top += size) {
    const rowsInRegion = Math.min(size, height - top);
    for (let left = 0; left < width; left += size) {
      const colsInRegion = Math.min(size, width - left);
      let sum = 0;
      for (let y = top; y < top + rowsInRegion; y++) {
        const rowBase = y * width * 4;
        for (let x = left; x < left + colsInRegion; x++) {
          const index = rowBase + x * 4;
          const error = differences[index] + differences[index + 1] + differences[index + 2];
          sum += error;
          squares += error * error;
          if (error > max) max = error;
        }
      }
      total += sum;
      rows.push({ x: left, y: top, width: colsInRegion, height: rowsInRegion,
        value: sum / (rowsInRegion * colsInRegion * 3) });
    }
  }
  const count = width * height;
  const mean = total / (3 * count);
  return { ...strongestRegions(rows), mean, max: max / 3,
    stddev: Math.sqrt(Math.max(0, squares / (9 * count) - mean * mean)) };
}

function ensureElaQualityCurve() {
  const source = canvasSource;
  if (!source || source.transparent || source.qualityCurveRequested) return;
  document.getElementById("btn-scan-ghost-curve").click();
}

function updateELAControls(disabled) {
  for (const id of ["ela-quality-slider", "ela-scale-slider", "ela-auto-gain", "ghost-palette", "btn-scan-ghost-curve"]) {
    const el = document.getElementById(id);
    if (el) el.disabled = disabled || (id === "btn-scan-ghost-curve" && Boolean(ghostCurveWorker));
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
    source.elaCache ??= new Map();
    const cached = source.elaCache.get(quality);
    if (cached) {
      source.elaCache.delete(quality);
      source.elaCache.set(quality, cached);
      elaPreview = cached;
      if (cached.regions) renderRegionMeasurements("ela-regions", cached.regions, "Mean error");
    } else {
      setCanvasComparable("ela", canvas, false);
      canvas.hidden = true;
      status.textContent = "Rendering JPEG recompression preview…";
      renderRegionMeasurements("ela-regions", null);
      const preview = { source, quality };
      elaPreview = preview;
      setToolBusy("ela", true, preview);
      preview.result = elaRenderQueue.then(() => {
        if (preview !== elaPreview) return null;
        return forensicCanvas.processFastELA(source.preview, source.pixels, quality, source.jpegOrientation);
      }).then((differences) => {
        if (differences) {
          source.elaCache.set(quality, preview);
          if (source.elaCache.size > 4) {
            source.elaCache.delete(source.elaCache.keys().next().value);
          }
        }
        return differences;
      }).finally(() => setToolBusy("ela", false, preview));
      elaRenderQueue = preview.result.catch(() => {});
    }
  }
  const preview = elaPreview;
  try {
    const differences = await preview.result;
    if (!differences || preview !== elaPreview || source !== canvasSource) return;
    if (!preview.regions) {
      preview.regions = measureElaRegions(differences, width, height);
      renderRegionMeasurements("ela-regions", preview.regions, "Mean error");
    }
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
      canvas._outputImageData = null;
    }
    const context = canvas.getContext("2d");
    const output = (canvas._outputImageData ||= context.createImageData(width, height));
    const out = output.data;
    if (document.getElementById("ela-auto-gain").checked) {
      preview.automaticGain ??= initialElaGain(differences);
      state.elaScale = preview.automaticGain;
      const slider = document.getElementById("ela-scale-slider");
      slider.value = state.elaScale;
      document.getElementById("ela-scale-val").textContent = `${state.elaScale}×`;
      syncSliderTrack(slider);
    }
    const palette = document.getElementById("ghost-palette").value;
    const gain = state.elaScale;
    const opacity = layerOpacity("ela");
    if (state.elaDisplayMode === "ghost") {
      forensicCanvas.drawGhostHeatmap(context, differences, width, height, gain, source.pixels, opacity, output, palette);
    } else if (opacity <= 0) {
      out.set(source.pixels.data);
      context.putImageData(output, 0, 0);
    } else if (opacity >= 1) {
      forensicCanvas.drawELAPreview(context, differences, width, height, gain, output, {
        threshold: state.elaThreshold,
        display: state.elaDisplay,
      });
    } else {
      const orig = source.pixels.data;
      const inv = 1 - opacity;
      const elaCanvas = forensicCanvas.drawELAPreview(context, differences, width, height, gain, output, {
        threshold: state.elaThreshold,
        display: state.elaDisplay,
        commit: false,
      });
      const elaData = elaCanvas.data;
      const thr = state.elaThreshold;
      for (let index = 0; index < out.length; index += 4) {
        const dr = differences[index], dg = differences[index + 1], db = differences[index + 2];
        const maxD = dr >= dg ? (dr >= db ? dr : db) : (dg >= db ? dg : db);
        if (maxD <= thr) {
          out[index] = orig[index];
          out[index + 1] = orig[index + 1];
          out[index + 2] = orig[index + 2];
        } else {
          out[index] = orig[index] * inv + elaData[index] * opacity;
          out[index + 1] = orig[index + 1] * inv + elaData[index + 1] * opacity;
          out[index + 2] = orig[index + 2] * inv + elaData[index + 2] * opacity;
        }
        out[index + 3] = 255;
      }
      context.putImageData(output, 0, 0);
    }
    if (elaGhostCurve?.source === source) {
      forensicCanvas.drawQualityCurve(document.getElementById("ela-curve-canvas"), elaGhostCurve.curve, quality);
    }
    canvas.hidden = false;
    const elaTitle = document.getElementById("ela-card-title");
    if (elaTitle) {
      elaTitle.textContent = state.elaDisplayMode === "ghost"
        ? `Intensity heatmap · Q${quality}`
        : `Error level analysis · Q${quality}`;
    }
    syncCanvasDownloads("ela");
    status.textContent = [
      state.elaDisplayMode === "ghost"
        ? `Intensity heatmap at Q${quality} (palette runs from low to high error).`
        : source.jpeg ? "JPEG recompression preview." : "JPEG conversion preview for a non-JPEG source.",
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

function initClientToolControls() {
  let renderFrame = 0;
  const schedule = (render) => {
    cancelAnimationFrame(renderFrame);
    renderFrame = requestAnimationFrame(() => { void render(); });
  };

  for (const rangeInput of document.querySelectorAll('input[type="range"]:not(.slider-range)')) {
    syncSliderTrack(rangeInput);
    rangeInput.addEventListener("input", () => syncSliderTrack(rangeInput));
  }

  for (const btn of document.querySelectorAll("[data-run-module]")) {
    btn.addEventListener("click", () => {
      const key = btn.dataset.runModule;
      if (key === "metadata") {
        const tab = document.querySelector("#metadata-tablist [aria-selected=true]")?.id;
        if (tab === "meta-tab-pixels" || tab === "meta-tab-c2pa") {
          if (tab === "meta-tab-pixels") iccInspection = {};
          const task = tab === "meta-tab-pixels" ? inspectPixelDetails("color") : ensureContentCredentials(true);
          updateCaseControls();
          void task.finally(updateCaseControls);
        } else if (tab === "meta-tab-structure") {
          runAnalysisSuite(key);
        }
        return;
      }
      const entry = getDisplayedAnalysis(key);
      const groups = groupEvidenceFiles(entry?.evidence_files || []);
      const { activeTab } = findActiveOutputTab(key, groups);
      runAnalysisSuite(key, key === "keypoint-pairwise" && !activeTab?.pixels ? undefined : activeTab?.fileName);
    });
  }

  const magnifier = document.getElementById("magnifier-canvas");
  const magnifierView = inspectionView(magnifier);
  let pendingMagnifierMove = null;
  let magnifierMoveFrame = 0;
  magnifierView.port.addEventListener("pointermove", (event) => {
    if (!canvasSource || state.magnifierLocked || event.pointerType === "touch") return;
    pendingMagnifierMove = { clientX: event.clientX, clientY: event.clientY };
    if (magnifierMoveFrame) return;
    magnifierMoveFrame = requestAnimationFrame(() => {
      magnifierMoveFrame = 0;
      if (!pendingMagnifierMove || !canvasSource || state.magnifierLocked) return;
      const event = pendingMagnifierMove;
      pendingMagnifierMove = null;
      const port = magnifierView.port.getBoundingClientRect();
      const x = event.clientX - port.left, y = event.clientY - port.top;
      const bounds = magnifier.getBoundingClientRect();
      if (event.clientX < bounds.left || event.clientX >= bounds.right ||
          event.clientY < bounds.top || event.clientY >= bounds.bottom) {
        magnifierView.positionLoupe(x, y);
        updateMagnifierHUD(null, null, 0, 0, 0, 0, false);
        return;
      }
      const point = magnifierPointFromEvent(event, magnifier);
      state.magnifierLockPos = point;
      renderMagnifierLens(point.mx, point.my, false, { x, y });
    });
  });
  magnifierView.port.addEventListener("pointerleave", event => {
    cancelAnimationFrame(magnifierMoveFrame);
    magnifierMoveFrame = 0;
    pendingMagnifierMove = null;
    if (!state.magnifierLocked && event.pointerType !== "touch") magnifierView.loupe.hidden = true;
  });
  magnifier.addEventListener("click", (event) => {
    if (!canvasSource) return;
    state.magnifierLockPos = magnifierPointFromEvent(event, magnifier);
    renderMagnifierAtCurrentPoint(true);
  });
  magnifier.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && state.magnifierLocked) {
      event.preventDefault();
      toggleMagnifierLock();
      return;
    }
    const movement = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
    if (!canvasSource || !movement) return;
    event.preventDefault();
    const distance = event.shiftKey ? 10 : 1;
    const point = state.magnifierLockPos;
    point.mx = Math.max(0, Math.min(sourceImgElement.naturalWidth - 1, point.mx + movement[0] * distance));
    point.my = Math.max(0, Math.min(sourceImgElement.naturalHeight - 1, point.my + movement[1] * distance));
    renderMagnifierAtCurrentPoint(true);
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && state.activeTab === "tab-magnifier" && state.magnifierLocked) {
      toggleMagnifierLock();
    }
  });
  magnifierView.onLayout = () => renderMagnifierAtCurrentPoint();

  function selectPreset(buttons, field, value) {
    for (const button of buttons) {
      const selected = Number(button.dataset[field]) === value;
      button.classList.toggle("active", selected);
      button.setAttribute("aria-pressed", String(selected));
    }
  }

  const zoomButtons = document.querySelectorAll("[data-zoom]");
  magnifierView.scrollMagnifier = direction => {
    const current = [...zoomButtons].findIndex(b => Number(b.dataset.zoom) === state.magnifierZoom);
    zoomButtons[current + direction]?.click();
  };
  for (const button of zoomButtons) {
    button.addEventListener("click", () => {
      state.magnifierZoom = Number(button.dataset.zoom) || 4;
      selectPreset(zoomButtons, "zoom", state.magnifierZoom);
      document.getElementById("hud-zoom-tag").textContent = `${state.magnifierZoom}×`;
      schedule(renderMagnifierAtCurrentPoint);
    });
  }
  document.getElementById("magnifier-enhancement-select").addEventListener("change", (event) => {
    state.magnifierEnhancement = event.currentTarget.value;
    renderMagnifierAtCurrentPoint();
  });
  document.getElementById("btn-toggle-lock").addEventListener("click", toggleMagnifierLock);

  function bindRange(id, stateKey, format, render) {
    const input = document.getElementById(`${id}-slider`);
    const output = document.getElementById(`${id}-val`);
    input.addEventListener("input", () => {
      const value = input.valueAsNumber;
      state[stateKey] = value;
      output.textContent = format(value);
      schedule(render);
    });
    return input;
  }

  for (const input of document.querySelectorAll("[data-layer-opacity]")) {
    const valEl = document.getElementById(`${input.id}-val`);
    const updateVal = () => { if (valEl) valEl.textContent = `${input.value}%`; };
    updateVal();
    input.addEventListener("input", () => {
      updateVal();
      schedule(canvasRenderers[`tab-${input.dataset.layerOpacity}`]);
    });
  }

  for (const toggle of document.querySelectorAll("[data-show-overlay]")) {
    const syncOpacityDisabled = () => {
      const slider = document.querySelector(`[data-layer-opacity="${toggle.dataset.showOverlay}"]`);
      if (slider) slider.disabled = !toggle.checked;
    };
    syncOpacityDisabled();
    toggle.addEventListener("change", () => {
      syncOpacityDisabled();
      schedule(canvasRenderers[`tab-${toggle.dataset.showOverlay}`]);
    });
  }

  for (const button of document.querySelectorAll("[data-apply-module]")) {
    button.addEventListener("click", () => {
      document.querySelector(`[data-run-module="${button.dataset.applyModule}"]`)?.click();
    });
  }
  initSubtabs("sweep", () => {
    if (state.activeTab === "tab-level-sweep") schedule(renderLevelSweep);
  });
  document.getElementById("sweep-auto-levels").addEventListener("click", () => {
    if (!canvasSource) return;
    const { bins } = canvasSource.histogram || forensicCanvas.computeLumaHistogram(canvasSource.pixels);
    for (const [name, value] of Object.entries(autoToneLevels(bins))) {
      const input = document.getElementById(`sweep-${name}-slider`);
      input.valueAsNumber = value;
      input.dispatchEvent(new Event("input"));
    }
  });
  document.getElementById("sweep-reset").addEventListener("click", resetToneAdjustments);
  for (const input of document.querySelectorAll("#sweep-adjust-controls input[type='range']")) {
    input.addEventListener("input", () => {
      const out = document.getElementById(input.id.replace("-slider", "-val"));
      if (out) out.value = input.id === "sweep-brightness-slider" ? input.value : Number(input.value).toFixed(2);
      if (state.activeTab === "tab-level-sweep") schedule(renderLevelSweep);
    });
  }

  const sweepPosition = bindRange("sweep-pos", "levelSweepPos", (value) => value.toFixed(2), renderLevelSweep);
  bindRange("sweep-width", "levelSweepWidth", String, renderLevelSweep);
  document.getElementById("sweep-channels").addEventListener("change", renderLevelSweep);
  document.getElementById("level-sweep-canvas").addEventListener("wheel", (event) => {
    if (!event.shiftKey || !event.deltaY || !canvasSource ||
        document.getElementById("sweep-tab-slice").getAttribute("aria-selected") !== "true") return;
    event.preventDefault();
    sweepPosition.value = Math.max(0, Math.min(1, sweepPosition.valueAsNumber + Math.max(0.01, state.levelSweepWidth / 512) * (event.deltaY > 0 ? -1 : 1)));
    sweepPosition.dispatchEvent(new Event("input"));
  }, { passive: false });

  initSubtabs("color", tab => {
    const mode = tab.dataset.viewMode;
    document.getElementById("color-channel-controls").hidden = mode !== "channels";
    document.getElementById("color-gradient-controls").hidden = mode !== "gradient";
    document.getElementById("color-edge-controls").hidden = mode !== "edge";
    if (state.activeTab === "tab-luminance") schedule(renderLuminanceGradient);
  });
  initSubtabs("thumbnail", drawThumbnailOverlay);
  for (const id of ["color-view", "channel-color"]) {
    document.getElementById(id).addEventListener("change", () => schedule(renderLuminanceGradient));
  }
  const bitPlaneSlider = document.getElementById("channel-bit-plane");
  bitPlaneSlider?.addEventListener("input", () => {
    state.channelBitPlane = bitPlaneSlider.valueAsNumber;
    const out = document.getElementById("channel-bit-plane-val");
    if (out) out.value = bitPlaneSlider.value;
    schedule(renderLuminanceGradient);
  });
  document.getElementById("channel-display-select")?.addEventListener("change", (event) => {
    state.channelDisplay = event.currentTarget.value;
    schedule(renderLuminanceGradient);
  });
  const luminanceButtons = document.querySelectorAll(".lum-preset-btn");
  const luminanceRange = bindRange("luminance-intensity", "luminanceIntensity", (value) => {
    selectPreset(luminanceButtons, "lum", value);
    return `${value.toFixed(2)}×`;
  }, renderLuminanceGradient);
  for (const button of luminanceButtons) {
    button.addEventListener("click", () => {
      luminanceRange.value = button.dataset.lum;
      luminanceRange.dispatchEvent(new Event("input"));
    });
  }
  for (const id of ["luminance-normalize", "luminance-equalize"]) {
    document.getElementById(id).addEventListener("change", renderLuminanceGradient);
  }
  document.getElementById("luminance-mode-select")?.addEventListener("change", (event) => {
    state.luminanceMode = event.currentTarget.value;
    document.getElementById("luminance-angle-row").hidden = state.luminanceMode !== "relief";
    schedule(renderLuminanceGradient);
  });
  bindRange("luminance-smooth", "luminanceSmoothRadius", (value) => `${value} px`, renderLuminanceGradient);
  bindRange("luminance-angle", "luminanceLightAngle", (value) => `${value}°`, renderLuminanceGradient);
  bindRange("edge-radius", "edgeRadius", (value) => `${value} px`, renderLuminanceGradient);
  bindRange("edge-smooth", "edgeSmoothRadius", (value) => `${value} px`, renderLuminanceGradient);
  bindRange("edge-gain", "edgeGain", (value) => `${value}×`, renderLuminanceGradient);
  document.getElementById("edge-palette-select")?.addEventListener("change", (event) => {
    state.edgePalette = event.currentTarget.value;
    schedule(renderLuminanceGradient);
  });
  onSharedRegionChange(() => {
    if (state.activeTab === "tab-luminance" && subtabMode("color") !== "gradient") {
      schedule(renderLuminanceGradient);
    }
  });
  bindRange("noise-amp", "noiseAmplitude", (value) => `${value}×`, renderNoiseAnalysis);
  initSubtabs("noise", (tab) => {
    const view = tab.dataset.viewMode;
    state.noiseMode = view;
    const usesMedianKernel = view === "median" || view === "residual-variance";
    document.getElementById("noise-kernel-control").hidden = !usesMedianKernel;
    document.getElementById("noise-window-control").hidden = view !== "residual-variance";
    if (state.activeTab === "tab-noise") schedule(renderNoiseAnalysis);
  });
  for (const id of ["noise-kernel", "noise-window"]) {
    document.getElementById(id).addEventListener("change", () => schedule(renderNoiseAnalysis));
  }
  document.getElementById("noise-equalize-check").addEventListener("change", (event) => {
    state.noiseEqualize = event.currentTarget.checked;
    schedule(renderNoiseAnalysis);
  });
  bindRange("ela-quality", "elaQuality", String, renderFastELA);
  const elaScale = bindRange("ela-scale", "elaScale", (value) => `${value}×`, renderFastELA);
  const autoGain = document.getElementById("ela-auto-gain");
  elaScale.addEventListener("input", () => { autoGain.checked = false; });
  autoGain.addEventListener("change", () => schedule(renderFastELA));
  document.getElementById("ghost-palette").addEventListener("change", () => schedule(renderFastELA));
  initSubtabs("ela", (tab) => {
    state.elaDisplayMode = tab.dataset.viewMode;
    document.getElementById("ghost-palette-control").hidden = state.elaDisplayMode !== "ghost";
    document.getElementById("ela-diff-options").hidden = state.elaDisplayMode === "ghost";
    if (state.activeTab === "tab-ela") schedule(renderFastELA);
  });
  const jpegGridSize = document.getElementById("jpeg-grid-size");
  const syncGridPhaseOptions = () => {
    const phaseSelect = document.getElementById("jpeg-grid-phase");
    if (!phaseSelect) return;
    const period = Number(selectedChoice("jpeg-grid-size")?.value || 8);
    for (const option of phaseSelect.options) {
      if (option.value === "auto") continue;
      option.disabled = Number(option.value) >= period;
    }
    if (phaseSelect.value !== "auto" && Number(phaseSelect.value) >= period) {
      phaseSelect.value = "auto";
    }
  };
  jpegGridSize?.addEventListener("change", syncGridPhaseOptions);
  syncGridPhaseOptions();
  const elaThresholdSlider = document.getElementById("ela-threshold-slider");
  elaThresholdSlider?.addEventListener("input", () => {
    state.elaThreshold = elaThresholdSlider.valueAsNumber;
    const out = document.getElementById("ela-threshold-val");
    if (out) out.value = elaThresholdSlider.value;
    schedule(renderFastELA);
  });
  document.getElementById("ela-display-select")?.addEventListener("change", (event) => {
    state.elaDisplay = event.currentTarget.value;
    schedule(renderFastELA);
  });
  document.getElementById("btn-scan-ghost-curve")?.addEventListener("click", () => {
    const item = state.currentImage;
    const source = canvasSource;
    if (!item?.file || !source || source.transparent || ghostCurveWorker) return;
    source.qualityCurveRequested = true;
    const btn = document.getElementById("btn-scan-ghost-curve");
    const curveCanvas = document.getElementById("ela-curve-canvas");
    const curveStatus = document.getElementById("ela-curve-status");
    btn.disabled = true;
    setRunButtonBusy(btn, true);
    document.getElementById("ela-curve-box")?.removeAttribute("hidden");
    if (curveStatus) { curveStatus.classList.remove("hidden"); curveStatus.textContent = "Scanning Q15–Q100…"; }
    const worker = new Worker(new URL("./local-analysis.worker.js", import.meta.url), { type: "module" });
    ghostCurveWorker = worker;
    setToolBusy("ela", true, "curve");
    worker.onmessage = ({ data }) => {
      if (ghostCurveWorker !== worker) return;
      worker.terminate();
      ghostCurveWorker = null;
      setToolBusy("ela", false, "curve");
      btn.disabled = false;
      setRunButtonBusy(btn, false);
      if (data.type !== "result" || state.currentImage !== item || canvasSource !== source) {
        if (curveStatus) curveStatus.textContent = data.message || "Quality curve scan failed.";
        return;
      }
      elaGhostCurve = { source, curve: data.curve };
      if (curveCanvas) {
        curveCanvas.classList.remove("hidden");
        forensicCanvas.drawQualityCurve(curveCanvas, data.curve, state.elaQuality);
      }
      const minPt = data.curve.reduce((best, pt) => (pt.mse < best.mse ? pt : best), data.curve[0]);
      if (curveStatus) curveStatus.textContent = `Lowest MSE: ${minPt.mse} at Q${minPt.quality}. Click the curve to set quality.`;
    };
    worker.onerror = () => {
      worker.terminate();
      if (ghostCurveWorker !== worker) return;
      ghostCurveWorker = null;
      setToolBusy("ela", false, "curve");
      btn.disabled = false;
      setRunButtonBusy(btn, false);
      if (curveStatus) curveStatus.textContent = "Quality curve scan failed.";
    };
    worker.postMessage({ id: "curve", key: "ghost-curve", file: item.inspection.previewBlob || item.file });
  });
  document.getElementById("ela-curve-canvas")?.addEventListener("click", (event) => {
    if (!elaGhostCurve?.curve?.length) return;
    const canvas = event.currentTarget;
    const x = event.offsetX * canvas.width / canvas.clientWidth;
    const ratio = Math.max(0, Math.min(1, (x - 8) / (canvas.width - 16)));
    const targetQ = 15 + ratio * 85;
    const closest = elaGhostCurve.curve.reduce((best, pt) =>
      Math.abs(pt.quality - targetQ) < Math.abs(best.quality - targetQ) ? pt : best, elaGhostCurve.curve[0]);
    const slider = document.getElementById("ela-quality-slider");
    if (slider) {
      slider.value = String(closest.quality);
      syncSliderTrack(slider);
      slider.dispatchEvent(new Event("input"));
    }
  });
  document.getElementById("btn-run-all").addEventListener("click", () => runAnalysisSuite("all"));
  document.getElementById("btn-stop-analysis")?.addEventListener("click", stopRunningAnalyses);
  initRunAnalysisMenu();
}

function getAvailableRunContext(image = state.currentImage) {
  if (!image) return { hasCompare: false, hasResiduals: false };
  const hasCompare = Boolean(
    state.keypointReferenceId &&
    targetReferences(image, state.sessionImages).some(item => item.role === "compare" && item.id === state.keypointReferenceId)
  );
  const hasResiduals = matchingResidualReferences(image, state.sessionImages).length > 0;
  return { hasCompare, hasResiduals };
}

function updateRunMenuState() {
  const menu = document.getElementById("run-analysis-menu");
  if (!menu) return;
  const activeJob = state.analysisJob;
  const { hasCompare, hasResiduals } = getAvailableRunContext();
  const allBtn = menu.querySelector('[data-run-action="all-available"]');
  const quickBtn = menu.querySelector('[data-run-action="quick"]');
  if (allBtn) allBtn.disabled = Boolean(activeJob);
  if (quickBtn) quickBtn.disabled = Boolean(activeJob);
  const desc = document.getElementById("run-all-available-desc");
  if (desc) {
    desc.textContent = activeJob
      ? "Analyses already running"
      : hasCompare && hasResiduals
        ? "Full suite, pairwise matching & reference residuals"
        : hasCompare
          ? "Full suite & pairwise matching"
          : hasResiduals
            ? "Full suite & reference residuals"
            : "Full suite, incl. JPEG ghost & copy-move";
  }
  for (const btn of menu.querySelectorAll("[data-module]")) {
    const mod = btn.dataset.module;
    const isRunning = Boolean(activeJob?.runningKeys?.has(mod));
    const isQueued = !isRunning && Boolean(activeJob?.pending?.has(mod));
    if (mod === "keypoint-pairwise" || mod === "prnu") {
      const eligible = mod === "keypoint-pairwise" ? hasCompare : hasResiduals;
      const hint = menu.querySelector(`[data-module-hint="${mod}"]`);
      btn.disabled = !eligible || isRunning || isQueued;
      if (hint) {
        const text = isRunning ? "Running…" : isQueued ? "Queued" : eligible ? "" : mod === "keypoint-pairwise" ? "Select a comparison image first" : "Add a matching-size reference first";
        hint.textContent = text;
        hint.hidden = !text;
      }
    } else {
      btn.disabled = isRunning || isQueued;
      let status = btn.querySelector(".run-menu-state");
      if (isRunning || isQueued) {
        if (!status) {
          status = document.createElement("span");
          status.className = "run-menu-desc run-menu-state";
          btn.append(status);
        }
        status.textContent = isRunning ? "Running…" : "Queued";
      } else {
        status?.remove();
      }
    }
  }
}

function initRunAnalysisMenu() {
  const toggle = document.getElementById("btn-run-menu-toggle");
  const menu = document.getElementById("run-analysis-menu");
  if (!toggle || !menu) return;
  const group = menu.querySelector('[focusgroup~="menu"]');
  let enterOnOpen = false;
  let pointerDownOnToggle = false;
  let lastPointerActivation = false;

  const menuItems = () => [...menu.querySelectorAll("button")].filter(item => !item.disabled);
  const positionFallback = () => {
    if (CSS.supports("position-area: block-end")) return;
    const rect = toggle.getBoundingClientRect();
    const menuRect = menu.getBoundingClientRect();
    const gap = 5;
    let left = rect.right - menuRect.width;
    let top = rect.bottom + gap;
    if (top + menuRect.height > window.innerHeight - 8) top = rect.top - menuRect.height - gap;
    left = Math.max(8, Math.min(left, window.innerWidth - menuRect.width - 8));
    top = Math.max(8, Math.min(top, window.innerHeight - menuRect.height - 8));
    menu.style.left = `${left}px`;
    menu.style.top = `${top}px`;
  };

  if (!("focusGroup" in HTMLElement.prototype) && group) {
    group.setAttribute("role", "menu");
    group.querySelectorAll("button:not([role])").forEach(item => item.setAttribute("role", "menuitem"));
    group.addEventListener("keydown", (event) => {
      if (!["ArrowDown", "ArrowUp"].includes(event.key)) return;
      const items = menuItems();
      if (!items.length) return;
      const current = items.indexOf(document.activeElement);
      const next = current < 0 ? 0 : (current + (event.key === "ArrowUp" ? -1 : 1) + items.length) % items.length;
      event.preventDefault();
      event.stopImmediatePropagation();
      items[next].focus({ preventScroll: true });
    }, true);
  }
  if (group) {
    group.addEventListener("keydown", (event) => {
      if (event.key !== "Home" && event.key !== "End") return;
      const items = menuItems();
      if (!items.length) return;
      event.preventDefault();
      (event.key === "Home" ? items[0] : items.at(-1)).focus({ preventScroll: true });
    });
  }

  toggle.addEventListener("pointerdown", () => { pointerDownOnToggle = true; });
  toggle.addEventListener("click", () => {
    enterOnOpen = !pointerDownOnToggle;
    pointerDownOnToggle = false;
  });
  toggle.addEventListener("keydown", (event) => {
    if (event.key !== "ArrowDown") return;
    event.preventDefault();
    if (!menu.matches(":popover-open")) {
      enterOnOpen = true;
      toggle.click();
    } else {
      menuItems()[0]?.focus({ preventScroll: true });
    }
  });
  menu.addEventListener("toggle", (event) => {
    const open = event.newState === "open";
    toggle.setAttribute("aria-expanded", String(open));
    if (!open) {
      enterOnOpen = false;
      return;
    }
    updateRunMenuState();
    positionFallback();
    if (enterOnOpen) {
      enterOnOpen = false;
      menuItems()[0]?.focus({ preventScroll: true });
    } else {
      toggle.focus({ preventScroll: true });
    }
  });
  menu.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      toggle.focus({ preventScroll: true });
      menu.hidePopover();
    } else if (event.key === "Tab") {
      menu.hidePopover();
    }
  });
  menu.addEventListener("pointermove", (event) => {
    const item = event.target.closest("button:not(:disabled)");
    if (!item || !menu.contains(item) || document.activeElement === item) return;
    item.focus({ preventScroll: true });
  });
  menu.addEventListener("pointerdown", () => { lastPointerActivation = true; });
  menu.addEventListener("pointercancel", () => { lastPointerActivation = false; });
  menu.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " ") lastPointerActivation = false;
  });
  menu.addEventListener("click", (event) => {
    const button = event.target.closest("button[data-run-action]");
    if (!button || button.disabled) return;
    const action = button.dataset.runAction;
    const mod = button.dataset.module;
    const fromPointer = lastPointerActivation;
    lastPointerActivation = false;
    menu.hidePopover();
    if (!fromPointer) toggle.focus({ preventScroll: true });
    if (action === "all-available") {
      runAllAnalyses();
    } else if (action === "quick") {
      runAnalysisSuite("quick");
    } else if (action === "module" && mod) {
      runAnalysisSuite(mod);
    }
  });
  document.addEventListener("focusin", (event) => {
    if (!menu.matches(":popover-open")) return;
    if (!menu.contains(event.target) && event.target !== toggle) menu.hidePopover();
  });
}

function stopRunningAnalyses() {
  if (!state.analysisJob) return;
  cancelAnalysis();
  renderAnalysisViews();
  setSystemStatus("Analysis stopped", "neutral");
  const runAll = document.getElementById("btn-run-all");
  if (runAll && !runAll.disabled) runAll.focus({ preventScroll: true });
}

function runAllAnalyses() {
  if (!state.currentImage || state.intakeBusy || state.analysisJob) return;
  const { hasCompare, hasResiduals } = getAvailableRunContext(state.currentImage);
  const keys = [...suiteKeys];
  if (hasCompare) keys.push("keypoint-pairwise");
  if (hasResiduals) keys.push("prnu");
  executeAnalysis(keys);
  runPcaPreview(state.currentImage);
}

// ---------------------------------------------------------------------------
// 6. Search & Filters (EXIF & Strings)
// ---------------------------------------------------------------------------

function initSearchFilters() {
  const stringsSearch = document.getElementById("strings-search-input");
  if (stringsSearch) {
    stringsSearch.addEventListener("input", () => {
      stringsPage = 0;
      clearTimeout(stringsTimer);
      stringsTimer = setTimeout(searchAllStrings, 150);
    });
    document.getElementById("strings-kind").addEventListener("change", () => {
      stringsPage = 0;
      searchAllStrings();
    });
    document.getElementById("strings-prev").addEventListener("click", () => { stringsPage--; searchAllStrings(); });
    document.getElementById("strings-next").addEventListener("click", () => { stringsPage++; searchAllStrings(); });
  }
}

// ---------------------------------------------------------------------------
// 7. Local analysis lifecycle and result views
// ---------------------------------------------------------------------------

function setSystemStatus(message, statusType) {
  const status = document.getElementById("system-status-text");
  if (status) {
    status.parentElement.dataset.state = statusType;
    status.textContent = message;
    status.title = message;
  }
  announceStatus(message);
}

function updateProgress(completed, total, detail = "") {
  const progress = document.getElementById("ribbon-progress-container");
  progress?.classList.toggle("hidden", !total);
  const percent = document.getElementById("ribbon-progress-pct");
  if (progress) progress.title = detail;
  if (percent && total) percent.textContent = `${Math.min(99, Math.floor(completed / total * 100))}%`;
}

function cancelAnalysis() {
  const job = state.analysisJob;
  state.analysisJob = null;
  if (job) {
    for (const key of job.runningKeys.keys()) setToolBusy(key, false);
    job.cancel();
  }
  updateProgress(0, 0);
}

function queueAnalysis(job, keys, outputName) {
  if (outputName && !job.has(keys[0])) job.selectedOutputs.set(keys[0], outputName);
  job.enqueue(keys);
  // Show queued tabs even when memory limits delay the start of their worker.
  for (const key of job.pending) {
    if (job.drafts.has(key) || !plannedOutputs(key).length) continue;
    const selected = job.selectedOutputs.get(key);
    const previous = getDisplayedAnalysis(key);
    job.drafts.set(key, {
      ...(selected ? previous : null), key, outputName: selected,
      evidence_files: selected ? (previous?.evidence_files ?? []).filter(file => file.name !== selected) : [],
      skipGhost: key === "jpeg-compression" && job.skipGhost,
    });
    renderDeepDiveModules(state.analysisResults?.analyses, key);
  }
}

function runAnalysisSuite(key = "all", outputName) {
  if (!state.currentImage || state.intakeBusy) return;
  if (state.analysisJob) {
    if (key !== "all" && key !== "quick") queueAnalysis(state.analysisJob, [key], outputName);
    updateCaseControls();
    return;
  }
  if (key === "quick") {
    executeAnalysis(suiteKeys, { skipGhost: true });
    return;
  }
  executeAnalysis(key === "all" ? suiteKeys : [key], { outputName });
}

function executeAnalysis(keys, { skipGhost = false, outputName } = {}) {
  const image = state.currentImage;
  if (!image) return;
  const results = state.caseResults.get(image.id) || {};
  state.caseResults.set(image.id, results);
  const slots = analysisSlots(image.inspection?.metadata?.dimensions, navigator);
  const job = new AnalysisQueue(slots, run, settle);
  // Only tool views consume drafts. Reports and triage use settled results.
  const drafts = job.drafts = new Map();
  job.skipGhost = skipGhost && keys.includes("jpeg-compression");
  job.selectedOutputs = new Map();
  let sweep = null;
  state.analysisJob = job;
  queueAnalysis(job, keys, outputName);
  updateCaseControls();

  function updateStatus(announce = true) {
    if (state.analysisJob !== job) return;
    job.sweep = sweep;
    const done = job.completed.size;
    const detail = sweep ? `JPEG sweep ${sweep.done}/${sweep.total}` : "";
    updateProgress(done + (sweep ? sweep.done / sweep.total : 0), job.total, detail);
    if (announce && job.runningKeys.size) {
      setSystemStatus(`Analyzing ${done}/${job.total}`, "running");
    }
    if (isFindingsDrawerOpen()) {
      dirtyViews.delete("triage");
      patchExecutiveTriageProgress();
    } else {
      dirtyViews.add("triage");
    }
    if (document.getElementById("run-analysis-menu")?.matches?.(":popover-open")) {
      updateRunMenuState();
    }
  }

  async function run(key, signal) {
    const outputs = plannedOutputs(key);
    const rawPrevious = results[key];
    const previous = key === "keypoint-pairwise" && rawPrevious?.references?.[0]?.id !== state.keypointReferenceId
      ? null : rawPrevious;
    const requested = job.selectedOutputs.get(key);
    const pixelTab = key === "keypoint-pairwise" && state.keypointReferenceId
      ? pairwiseTabs.find(tab => tab.pixels && tab.fileName === requested) : null;
    const directMode = Boolean(pixelTab?.id === "difference" && isDirectPairwiseMode(state.pairwiseDiffMode));
    const projection = pixelTab && !directMode && previous?.metrics && registration(previous.metrics);
    const selected = key === "keypoint-pairwise" && !projection && !directMode ? undefined : requested;
    const skipGhostForRun = key === "jpeg-compression" && job.skipGhost && !selected;
    if (key === "jpeg-compression") job.skipGhost = false;
    if (outputs.length) drafts.set(key, {
      ...(selected ? previous : null), key, outputName: selected,
      evidence_files: selected ? (previous?.evidence_files ?? []).filter(file => file.name !== selected) : [],
      skipGhost: skipGhostForRun,
    });
    const sections = key === "metadata" && outputs.length
      ? ["meta-tab-structure", ...outputs.map(file => `output-metadata-${file.name}`)] : [];
    if (key === "keypoint-pairwise") sections.push(`output-${key}-${selected || "pairwise_orb_matches.png"}`);
    setToolBusy(key, true, "analysis", sections);
    if (outputs.length) renderDeepDiveModules(state.analysisResults?.analyses, key);
    updateStatus();
    if (state.activeTab === "tab-case") renderCaseWorkspace();
    const references = key === "prnu" ? matchingResidualReferences(image, state.sessionImages)
      : key === "keypoint-pairwise" ? targetReferences(image, state.sessionImages).filter(item => item.role === "compare" && item.id === state.keypointReferenceId)
      : [];
    const readGhostValue = name => document.getElementById(`ghost-quality-${name}`).valueAsNumber;
    const settings = (projection || directMode) ? {
        ...(projection || {}),
        view: pixelTab.id,
        mode: pixelTab.id === "difference" ? state.pairwiseDiffMode : "aligned",
        visualization: pixelTab.id === "difference" ? state.pairwiseDiffViz : "rgb",
        gain: state.pairwiseDiffGain,
        threshold: state.pairwiseDiffThreshold,
        swap: state.pairwiseSwap,
      }
      : key === "keypoint" ? readSpatialOptions()
      : key === "jpeg-compression" ? {
        skipGhost: skipGhostForRun,
        gridSize: Number(selectedChoice("jpeg-grid-size").value),
        gridView: selectedChoice("jpeg-grid-view").value,
        gridPhase: (() => {
          const val = document.getElementById("jpeg-grid-phase")?.value;
          return val && val !== "auto" ? Number(val) : null;
        })(),
        dctPalette: document.getElementById("dct-palette").value,
        ghostRange: {
          palette: document.getElementById("ghost-map-palette").value, min: readGhostValue("min"), max: readGhostValue("max"), step: readGhostValue("step") },
      }
      : key === "statistical" ? { fftWindow: selectedChoice("fft-window-select").value, fftPalette: document.getElementById("fft-palette").value } : undefined;
    const options = selected ? { ...settings, outputName: selected } : settings;
    // A streamed preview may keep its download link after the final result arrives.
    function nameOutputs(result) {
      for (const file of result.evidence_files || []) {
        const suffix = analysisSuffix(file.name, settings);
        if (suffix) file.downloadName = file.name.replace(/\.png$/i, "_"+suffix+".png");
      }
    }
    const result = await analyzeModule(key, image, references, signal, options, (name, partial) => {
      if (signal.aborted || state.analysisJob !== job) return;
      if (partial) {
        nameOutputs(partial);
        drafts.set(key, { ...partial, skipGhost: skipGhostForRun });
      }
      setToolBusy(key, true, "analysis", name ? [`output-${key}-${name}`] : []);
      renderDeepDiveModules(state.analysisResults?.analyses, key);
    }, progress => {
      if (signal.aborted || state.analysisJob !== job) return;
      sweep = progress;
      updateStatus(false);
    });
    if (signal.aborted || state.analysisJob !== job) {
      releaseEvidence(result);
      return;
    }
    if (!outputs.length && state.comparingTools.has(key) && !state.canvasComparisonTools.has(key)) setToolComparison(key, null);
    if ((projection || directMode) && result.status === "error") {
      result.evidence_files.push({ name: selected, category: pixelTab.category, label: pixelTab.label,
        unavailableReason: result.findings[0] });
    } else if (selected && result.status === "error" && previous) {
      showToast(result.findings[0]);
      return;
    }
    nameOutputs(result);
    const replaced = selected ? previous?.evidence_files.filter(file => file.name === selected) : previous?.evidence_files;
    if (replaced?.length) closeLightbox(replaced);
    releaseEvidence({ evidence_files: replaced });
    results[key] = selected ? mergeAnalysisOutput(previous, result, selected) : result;
  }

  function settle(key, error, restarting) {
    if (state.analysisJob !== job) return;
    setToolBusy(key, false);
    drafts.delete(key);
    if (key === "jpeg-compression") sweep = null;
    if (restarting) return;
    job.selectedOutputs.delete(key);
    if (error) {
      releaseEvidence(results[key]);
      results[key] = { key, label: moduleLabels[key], status: "error", findings: [error.message || String(error)],
        limitations: [], observations: [], evidence_files: [], references: [] };
    }
    const finished = !job.runningKeys.size && !job.pending.size;
    if (finished) {
      state.analysisJob = null;
      updateProgress(0, 0);
      const failed = [...job.completed].some(key => results[key]?.status === "error");
      setSystemStatus(failed ? "Finished with errors" : "Analysis complete", failed ? "error" : "success");
    } else updateStatus();
    renderAnalysisViews(finished ? undefined : key === "keypoint-pairwise" ? "keypoint" : key);
    if (finished) {
      if (!pcaPending && !pcaCache.has(image.id)) runPcaPreview(image);
      maybeAutoRunReferenceResiduals();
    }
  }
}

function isFindingsDrawerOpen() {
  const drawer = document.getElementById("sidebar-findings");
  return Boolean(drawer && (drawer.classList.contains("is-open") || drawer.classList.contains("is-mobile-open")));
}

function renderAnalysisViews(onlyTool) {
  const results = state.caseResults.get(state.currentImage?.id);
  state.analysisResults = (state.currentImage?.stego || (results && Object.keys(results).length)) ? buildReport(state.currentImage, results ?? {}) : null;
  const analyses = state.analysisResults?.analyses;
  const activeTool = TAB_TOOL_MAP[state.activeTab] || null;
  updateLeftSidebarAlerts(analyses);

  if (onlyTool) {
    if (onlyTool === activeTool) {
      dirtyViews.delete(onlyTool);
      renderDeepDiveModules(analyses, onlyTool);
    } else {
      dirtyViews.add(onlyTool);
    }
  } else {
    for (const tool of ALL_MODULE_TOOLS) {
      if (tool !== activeTool) dirtyViews.add(tool);
    }
    if (activeTool) {
      dirtyViews.delete(activeTool);
      renderDeepDiveModules(analyses, activeTool);
    }
  }

  syncExecutiveTriageToggle(state.analysisResults?.triage);
  if (isFindingsDrawerOpen()) {
    dirtyViews.delete("triage");
    renderExecutiveTriage(state.analysisResults?.triage);
  } else {
    dirtyViews.add("triage");
  }

  if (state.activeTab === "tab-export") {
    dirtyViews.delete("export");
    renderExportTab(state.analysisResults);
  } else {
    dirtyViews.add("export");
  }

  if (state.activeTab === "tab-case") renderCaseWorkspace();
  updateCaseControls();
}

const reviewFlagSubtabs = new Map([
  ["trailing_data", "meta-tab-summary"],
  ["metadata_provenance", "meta-tab-tags"],
  ["thumbnail_difference", "meta-tab-structure"],
  ["grid_variation", `output-jpeg-compression-${jpegOutputs.bag.name}`],
  ["double_jpeg_periodicity", `output-jpeg-compression-${jpegOutputs.dct.name}`],
  ["recompression_cluster", `output-jpeg-compression-${jpegOutputs.ghost.name}`],
  ["repeated_regions", "output-keypoint-spatial_copy_move_candidates.png"],
  ["repeated_features", "output-keypoint-repeated_region_feature_matches.png"],
]);

function syncSubtabFlag(button) {
  const observations = state.analysisResults?.triage.observations ?? [];
  const count = observations.filter(({ id }) => reviewFlagSubtabs.get(id) === button.id).length;
  let dot = button.querySelector(".subtab-flag-dot");
  if (!count) {
    dot?.remove();
    button.removeAttribute("aria-description");
    return;
  }
  const description = `${count} review flag${count === 1 ? "" : "s"}`;
  if (!dot) {
    dot = document.createElement("span");
    dot.className = "subtab-flag-dot";
    dot.setAttribute("aria-hidden", "true");
    button.append(dot);
  }
  dot.title = description;
  button.setAttribute("aria-description", description);
}

function updateLeftSidebarAlerts(analyses = {}) {
  document.querySelectorAll(".subtab-btn").forEach(syncSubtabFlag);
  for (const [key] of Object.entries(moduleLabels)) {
    const badge = document.getElementById(`badge-nav-${key}`);
    const count = analyses[key]?.observations.length || 0;
    if (badge) {
      badge.className = count ? "nav-tab-badge badge-warning" : "nav-tab-badge hidden";
      badge.textContent = count ? String(count) : "";
      if (count) badge.setAttribute("aria-label", `${count} review flag${count === 1 ? "" : "s"}`);
      else badge.removeAttribute("aria-label");
    }
  }
}

const evidenceDisplays = {
  metadata: { id: "metadata-proof-gallery", tool: "metadata", wrapper: "metadata-proof-container", outputMount: "outputs-metadata" },
  keypoint: { id: "keypoint-evidence-gallery", tool: "keypoint", outputMount: "outputs-keypoint", switcherId: "keypoint-output-switcher" },
  prnu: { id: "prnu-evidence-gallery", tool: "prnu", outputMount: "outputs-prnu", switcherId: "prnu-output-switcher" },
  shadow: { id: "shadow-evidence-gallery", tool: "shadow", outputMount: "outputs-shadow", switcherId: "shadow-output-switcher" },
  statistical: { id: "statistical-evidence-gallery", tool: "statistical", outputMount: "outputs-statistical", switcherId: "statistical-output-switcher" },
  "jpeg-compression": { id: "jpeg-compression-evidence-gallery", tool: "jpeg-compression", outputMount: "outputs-jpeg-compression", switcherId: "jpeg-compression-output-switcher" },
};

function outputItemKey(file) {
  return file?.id || file?.name || file?.label || "";
}

function plannedOutputs(key) {
  if (key === "statistical") return Object.values(statisticalOutputs);
  if (key === "jpeg-compression") return Object.values(jpegOutputs);
  if (key === "metadata" && state.currentImage?.inspection?.thumbnailBlob) return [
    { name: "thumbnail_vs_primary.png", category: "Metadata comparison" },
  ];
  if (key === "keypoint") return [
    { name: "spatial_copy_move_candidates.png", category: "Copy-move", label: "Spatial copy-move" },
    { name: "repeated_region_feature_matches.png", category: "Feature matching", label: "Feature matching" },
  ];
  return [];
}

const compactTabLabels = {
  "thumbnail_vs_primary.png": "Thumbnail vs primary",
  "browser_block_grid_map.png": "JPEG block grid",
  "browser_dct_energy_map.png": "DCT coefficient energy",
  "browser_jpeg_ghost_map.png": "JPEG ghost sweep",
  "browser_2d_fft_spectrum.png": "Frequency (2D FFT)",
};

function outputTabLabel(file, fallback = "") {
  return compactTabLabels[file?.name] || file?.label || file?.name || fallback;
}

const analysisTabOrder = {
  statistical: [
    statisticalOutputs.fft.name, statisticalOutputs.radial.name, statisticalOutputs.directional.name,
    statisticalOutputs.local.name, "detail-map", "region-spectra", "resampling-map",
  ],
  "jpeg-compression": [
    jpegOutputs.bag.name, jpegOutputs.dct.name, jpegOutputs.ghost.name, jpegOutputs.ghostQuality.name,
    "quantization-comparison", "coefficient-histogram", "regional-ghost", "shifted-jpeg",
  ],
};

function buildOutputTabs(groups, tool = "") {
  if (tool === "keypoint-pairwise") return pairwiseTabs;
  if (tool === "metadata") return [];
  const flatFiles = groups.flatMap(({ category, files }) => files.map((file) => ({ category, file })));
  const draft = state.analysisJob?.drafts.get(tool);
  const planned = plannedOutputs(tool);
  if (planned.length && (draft || flatFiles.length || ["statistical", "jpeg-compression"].includes(tool) && state.currentImage)) {
    const tabs = planned.map(spec => {
      const file = flatFiles.find(item => item.file.name === spec.name)?.file;
      const delayed = spec === jpegOutputs.ghost || spec === jpegOutputs.ghostQuality;
      const onDemand = delayed && !file
        && (!draft || (draft.outputName ? draft.outputName !== spec.name : draft.skipGhost))
        && state.currentImage?.inspection?.metadata?.format === "JPEG";
      const pending = Boolean(draft && (!draft.outputName || draft.outputName === spec.name) && !file && !onDemand);
      return {
        id: tool === "keypoint" ? spec.category : spec.name,
        label: outputTabLabel(spec),
        category: spec.category,
        fileName: spec.name,
        pending,
        unavailable: !pending && !file?.url && !onDemand,
        onDemand,
        jpegOnly: tool === "jpeg-compression",
      };
    });
    const order = analysisTabOrder[tool];
    if (!order) return tabs;
    const byId = new Map([...tabs, ...advancedViews.tabs(tool)].map(tab => [tab.id, tab]));
    return order.map(id => byId.get(id)).filter(Boolean);
  }
  if (flatFiles.length <= 1) return [];
  if (groups.every(({ files }) => files.length === 1)) {
    return groups.map(({ category, files }) => ({
      id: category,
      label: outputTabLabel(files[0], category),
      category,
      fileName: outputItemKey(files[0]),
    }));
  }
  return flatFiles.map(({ category, file }) => ({
    id: outputItemKey(file),
    label: outputTabLabel(file),
    category,
    fileName: outputItemKey(file),
  }));
}

function findActiveOutputTab(filterKey, groups) {
  const tabs = buildOutputTabs(groups, filterKey);
  if (!tabs.length) return { tabs, activeTab: null };
  const currentId = state.outputFilters[filterKey] ?? lastTab("output."+filterKey);
  const activeTab = tabs.find((tab) => tab.id === currentId || (tab.fileName && tab.fileName === currentId)) || tabs[0];
  return { tabs, activeTab };
}

const evidenceKindLabels = {
  map: "Map",
  overlay: "Overlay",
  spectrum: "Spectrum",
  comparison: "Comparison",
  difference: "Difference",
  bitplane: "Bit plane",
  live: "Live",
};

const metricLabels = {
  rgb_rmse: "RGB root mean square error",
  mean_absolute_rgb_error: "Mean absolute RGB error",
  maximum_channel_error: "Maximum channel error",
  psnr_db: "PSNR (dB)",
  changed_pixels: "Changed pixels",
  changed_pixels_percent: "Changed pixels (%)",
  ignore_threshold: "Ignore threshold",
  swapped: "A/B swapped",
  method: "Alignment mode",
  target_overlap_percent: "Target overlap (%)",
  mean_difference: "Mean difference",
  max_difference: "Maximum difference",
  above_threshold_pct: "Pixels above threshold (%)",
  p95_difference: "95th percentile",
  stddev_difference: "Standard deviation",
  jpeg_grid_strength_horizontal: "JPEG grid strength, horizontal",
  jpeg_grid_strength_vertical: "JPEG grid strength, vertical",
  jpeg_quality: "Recompression quality",
  analyzed_width: "Analyzed width",
  analyzed_height: "Analyzed height",
  entropy_bits: "Entropy (bits)",
  mean_neighbor_difference: "Neighbor difference",
  spike_count: "peaks",
  variance_pct: "variance %",
  phase_measured: "Grid phase measured",
  mismatched_blocks_pct: "Mismatched blocks %",
  blocks_analyzed: "8×8 blocks",
  leading_period: "Leading DCT period",
  periodicity_ratio: "DCT periodicity ratio",
  mean_dip_depth: "Mean dip depth",
  peak_count: "Local FFT peaks",
  window: "FFT window",
  max_peak_excess: "Strongest peak above radial mean",
  foreign_quality: "Browser quality at candidate minimum",
  largest_cluster: "Largest cluster",
  chi_per_dof: "χ²/dof",
  candidate_blocks: "Exact search blocks",
  approximate_blocks: "Approximate search blocks",
  candidate_clusters: "Candidate clusters",
  clusters_count: "Displayed clusters",
  matched_pairs: "Matched pairs",
  target_keypoints: "Target keypoints",
  reference_keypoints: "Reference keypoints",
  matched_descriptors: "Matched descriptors",
  geometric_inliers: "Inliers",
  global_correlation: "Global correlation",
  tile_correlation_median: "Median tile correlation",
  references_used: "References used",
  candidate_vectors: "Shadow vectors",
  keypoints: "Keypoints",
  candidate_pairs: "Candidate pairs",
  source_format: "Source format",
  resampled: "Resampled",
};

const metricIgnoreKeys = new Set([
  "findings", "limitations", "reason", "reference_correlations", "clusters", "regions", "references", "available", "sun", "solar_position", "peaks",
]);

const statisticalDockConfigs = {
  ...Object.fromEntries(["radial", "directional", "local"].map(stage => [
    statisticalOutputs[stage].name,
    { description: statisticalOutputs[stage].description, metrics: (m) => ({ [stage]: m[stage] }),
      findMatch: /^Analyzed/, obsIds: new Set() },
  ])),
  [jpegOutputs.bag.name]: {
    description: "Measures how consistently block boundaries align. In the local phase map, red encodes horizontal phase and green encodes vertical phase.",
    metrics: (m) => ({ bag: m.bag }),
    findMatch: /block grid|grid phase|dominant phase/i,
    obsIds: new Set(["grid_variation"]),
  },
  [jpegOutputs.dct.name]: {
    description: "Maps DCT coefficient energy and checks stored AC coefficients for periodicity.",
    metrics: (m) => ({
      dct: m.dct ? {
        available: m.dct.available,
        blocks_analyzed: m.dct.blocks_analyzed,
        leading_period: m.dct.leading_period ?? m.dct.detected_period,
        periodicity_ratio: m.dct.periodicity_ratio,
        populated_bands: m.dct.periodicity_bands_eligible,
        periodicity_scores: m.dct.periodicity_scores,
        palette: m.dct.palette,
      } : undefined,
    }),
    findMatch: /DCT|AC coefficient|eligible AC bands/i,
    obsIds: new Set(["double_jpeg_periodicity"]),
  },
  [jpegOutputs.ghostQuality.name]: {
    description: jpegOutputs.ghostQuality.description,
    metrics: m => ({ ghostQuality: m.ghostQuality }),
    findMatch: /JPEG Ghost quality map/i,
    obsIds: new Set(),
  },
  "Recompression Analysis": {
    description: "Shows the largest measured JPEG recompression minimum across qualities and grid offsets.",
    metrics: (m) => ({ ghost: m.ghost }),
    findMatch: /JPEG ghost sweep|recompression sweep|recompression minimum|quantization tables estimate/i,
    obsIds: new Set(["recompression_cluster"]),
  },
  [statisticalOutputs.fft.name]: {
    description: "Computes a centered 512×512 2D Fourier magnitude spectrum to inspect periodic patterns or resampling peaks.",
    metrics: (m) => ({
      analyzed_width: m.analyzed_width,
      analyzed_height: m.analyzed_height,
      entropy_bits: m.entropy_bits,
      channel_means: m.channel_means,
      channel_stddev: m.channel_stddev,
      channel_correlations: m.channel_correlations,
      luminance_p95: m.luminance_p95,
      includes_transparent_pixels: m.includes_transparent_pixels,
      mean_neighbor_difference: m.mean_neighbor_difference,
      fft: m.fft,
    }),
    findMatch: /^(Analyzed|Luminance entropy|RGB statistics|Fourier spectrum)/,
    obsIds: new Set(),
  },
};

function scopeToolEntryForTab(tool, key, entry, activeTab) {
  if (!entry) return null;
  const activeFiles = activeTab?.fileName
    ? (entry.evidence_files || []).filter((file) => outputItemKey(file) === activeTab.fileName)
    : (entry.evidence_files || []);

  if (key === "keypoint-pairwise" && activeTab?.pixels) {
    return { ...entry, seconds: activeFiles[0]?.seconds, evidence_files: activeFiles, metrics: entry.metrics?.comparison ?? {}, findings: [],
      limitations: ["Registration error, lighting, motion and compression can all produce differences."] };
  }
  if (key === "keypoint-pairwise") {
    const { homography, comparison, ...metrics } = entry.metrics ?? {};
    return { ...entry, evidence_files: activeFiles, metrics };
  }

  if (tool === "statistical" || tool === "jpeg-compression") {
    const scopeKey = activeTab?.category;
    const config = statisticalDockConfigs[activeTab?.fileName] ?? statisticalDockConfigs[scopeKey];
    if (!config) return entry;
    const scopedFindings = (entry.findings || []).filter((text) => config.findMatch.test(text));
    return {
      ...entry,
      metrics: config.metrics(entry.metrics || {}),
      findings: scopedFindings.length || entry.status === "complete" ? scopedFindings : entry.findings,
      observations: (entry.observations || []).filter((obs) => config.obsIds.has(obs.id)),
      evidence_files: activeFiles,
    };
  }

  if (tool === "keypoint" && key === "keypoint" && activeTab) {
    const isRegions = activeTab.id === "Feature matching";
    const scopedMetrics = isRegions ? { regions: entry.metrics?.regions } : entry.metrics;
    const obsId = isRegions ? "repeated_features" : "repeated_regions";
    return {
      ...entry,
      metrics: scopedMetrics,
      findings: (entry.findings || []).filter((text) => isRegions === isRegionFeatureFinding(text)),
      observations: (entry.observations || []).filter((obs) => obs.id === obsId),
      evidence_files: activeFiles,
    };
  }

  if (tool === "metadata") {
    const thumbnail = entry.metrics?.thumbnail;
    return {
      ...entry,
      metrics: thumbnail ?? {},
      findings: (entry.findings || []).filter((text) => /thumbnail/i.test(text)),
      observations: (entry.observations || []).filter((obs) => /thumbnail/i.test(obs.id) || /thumbnail/i.test(obs.label)),
      evidence_files: activeFiles,
    };
  }

  return activeFiles.length ? { ...entry, evidence_files: activeFiles } : entry;
}

function syncToolDockContext(tool, key, activeTab) {
  if (tool === "statistical" || tool === "jpeg-compression") {
    if (tool === "jpeg-compression") {
      document.getElementById("dct-palette-control").classList.toggle("hidden", activeTab?.fileName !== jpegOutputs.dct.name);
      document.getElementById("jpeg-grid-controls").classList.toggle("hidden", activeTab?.fileName !== jpegOutputs.bag.name);
    }
    const controlId = tool === "statistical" ? "fft-window-controls" : "ghost-range-controls";
    const showSettings = tool === "statistical" ? activeTab?.fileName === statisticalOutputs.fft.name
      : activeTab?.fileName === jpegOutputs.ghost.name || activeTab?.fileName === jpegOutputs.ghostQuality.name;
    document.getElementById(controlId).classList.toggle("hidden", !showSettings);
    document.getElementById("ghost-map-palette-control").classList.toggle("hidden", activeTab?.fileName !== jpegOutputs.ghostQuality.name);
    const statAbout = document.getElementById(`${tool}-description`);
    if (statAbout) {
      renderAboutTool(
        statAbout,
        activeTab?.fileName || activeTab?.id,
        tool === "statistical" ? "statistical-default" : "jpeg-default",
      );
    }
  } else if (tool === "keypoint" && key === "keypoint") {
    const isRegions = activeTab?.id === "Feature matching";
    document.getElementById("clone-settings")?.classList.toggle("hidden", isRegions);
    document.getElementById("tool-content-keypoint").classList.toggle("hide-quantized", isRegions);
    const kpAbout = document.getElementById("keypoint-main-description");
    if (kpAbout) {
      renderAboutTool(kpAbout, isRegions ? "keypoint-features" : "keypoint-spatial");
    }
  }
}

function pairwisePlaceholder(tab, entry, gallery) {
  const key = "keypoint-pairwise";
  const reference = targetReferences(state.currentImage, state.sessionImages).find(item => item.id === state.keypointReferenceId);
  const file = entry?.evidence_files?.find(item => item.name === tab.fileName);
  if (tab.id !== "side-by-side" && tab.id !== "details" && file?.url) return false;
  if (state.comparingTools.has("keypoint")) setToolComparison("keypoint", null);
  if (reference && tab.id === "side-by-side") {
    const left = state.pairwiseSwap ? reference : state.currentImage;
    const right = state.pairwiseSwap ? state.currentImage : reference;
    const leftLabel = `${left.filename} (A)`;
    const rightLabel = `${right.filename} (B)`;
    const grid = document.createElement("section");
    grid.className = "pairwise-side-by-side";
    grid.setAttribute("aria-label", "Side-by-side image comparison");
    for (const [role, item, label] of [["A", left, leftLabel], ["B", right, rightLabel]]) {
      const meta = item.inspection?.metadata || {};
      const dims = meta.dimensions ? `${meta.dimensions.width} × ${meta.dimensions.height}` : "—";
      const card = document.createElement("article");
      card.className = "pairwise-side-card";
      const head = document.createElement("div");
      head.className = "pairwise-side-head";
      const tag = document.createElement("span");
      tag.className = "pairwise-side-label";
      tag.textContent = role;
      const name = document.createElement("span");
      name.className = "pairwise-side-name";
      name.title = item.filename;
      name.textContent = item.filename;
      head.append(tag, name);
      const stage = document.createElement("div");
      stage.className = "pairwise-side-stage";
      const img = document.createElement("img");
      img.src = item.image_url;
      img.alt = label;
      stage.append(img);
      const info = document.createElement("div");
      info.className = "pairwise-side-meta";
      info.textContent = `${dims} · ${meta.format || "Image"} · ${item.file.size.toLocaleString()} bytes`;
      card.append(head, stage, info);
      grid.append(card);
      inspectionView(img, "pairwise-side-by-side");
    }
    gallery.replaceChildren(grid);
    return true;
  }
  if (reference && tab.id === "details") {
    const left = state.pairwiseSwap ? reference : state.currentImage;
    const right = state.pairwiseSwap ? state.currentImage : reference;
    const leftLabel = `${left.filename} (A)`;
    const rightLabel = `${right.filename} (B)`;
    const showMeta = state.pairwiseDetailsView === "metadata";

    const panel = document.createElement("section");
    panel.className = "panel-card pairwise-details space-y-4";
    const head = document.createElement("div");
    head.className = "panel-toolbar";
    const titleWrap = document.createElement("div");
    const title = document.createElement("h3");
    title.className = "panel-heading";
    title.textContent = showMeta ? "Metadata comparison" : "File details";
    titleWrap.append(title);

    const switcher = document.createElement("div");
    switcher.className = "pairwise-details-switch";
    switcher.setAttribute("role", "group");
    switcher.setAttribute("aria-label", "Details view");
    for (const [mode, text] of [["summary", "Summary & hashes"], ["metadata", "All metadata"]]) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.textContent = text;
      btn.setAttribute("aria-pressed", String(state.pairwiseDetailsView === mode));
      btn.onclick = () => {
        state.pairwiseDetailsView = mode;
        syncPairwiseControls(true, "details");
        renderDeepDiveModules(state.analysisResults?.analyses, "keypoint");
      };
      switcher.append(btn);
    }

    if (!showMeta) {
      const rows = fileRows(left, right);
      const hashRows = perceptualHashRows(left, right);
      head.append(titleWrap, switcher);
      const tableWrap = document.createElement("div");
      tableWrap.className = "table-scroll-box";
      tableWrap.innerHTML = `<table><thead><tr><th>Property</th><th title="${escapeHtml(left.filename)}">${escapeHtml(leftLabel)}</th><th title="${escapeHtml(right.filename)}">${escapeHtml(rightLabel)}</th></tr></thead>
        <tbody>${rows.map(([label, l, r]) => `<tr><th scope="row">${escapeHtml(label)}</th>
          <td class="${label === "SHA-256" ? "pairwise-mono" : ""}">${escapeHtml(String(l))}</td>
          <td class="${l !== r ? "pairwise-changed " : ""}${label === "SHA-256" ? "pairwise-mono" : ""}">${escapeHtml(String(r))}</td></tr>`).join("")}</tbody></table>`;

      const hashSection = document.createElement("div");
      hashSection.className = "space-y-2";
      hashSection.innerHTML = `<h4 class="panel-heading">Perceptual hash similarity</h4>
        <div class="table-scroll-box"><table class="pairwise-phash-table"><thead><tr><th>Hash</th><th title="${escapeHtml(left.filename)}">${escapeHtml(leftLabel)}</th><th title="${escapeHtml(right.filename)}">${escapeHtml(rightLabel)}</th><th class="pairwise-phash-dist">Distance</th><th class="pairwise-phash-sim">Similarity</th></tr></thead>
        <tbody>${hashRows.map(h => {
          const distText = h.distance == null ? "—" : `${h.distance} / 64`;
          const simText = h.similarity == null ? "—" : `${h.similarity.toFixed(1)}%`;
          const diffClass = h.distance != null && h.distance > 0 ? "pairwise-changed" : "";
          return `<tr><th scope="row">${escapeHtml(h.label)}</th>
            <td class="pairwise-mono">${escapeHtml(h.targetHash ?? "—")}</td>
            <td class="pairwise-mono">${escapeHtml(h.referenceHash ?? "—")}</td>
            <td class="pairwise-phash-dist ${diffClass}">${escapeHtml(distText)}</td>
            <td class="pairwise-phash-sim">${escapeHtml(simText)}</td></tr>`;
        }).join("")}</tbody></table></div>
        <p class="evidence-card-caption">Highlighted values differ. Hamming distance counts differing bits out of 64; smaller distances indicate higher visual similarity. A dash means the value was unavailable.</p>`;

      panel.append(head, tableWrap, hashSection);
      gallery.replaceChildren(panel);
      return true;
    }

    const { rows, counts } = metadataComparisonRows(left, right, { raw: state.pairwiseMetaRaw });
    const groupSelect = document.getElementById("pairwise-metadata-group");
    if (groupSelect) {
      const availableGroups = [...new Set(rows.map(row => row.source))];
      const currentValue = state.pairwiseMetaGroup;
      groupSelect.replaceChildren(new Option("All groups", ""), ...availableGroups.map(g => new Option(g, g)));
      groupSelect.value = availableGroups.includes(currentValue) ? currentValue : "";
      state.pairwiseMetaGroup = groupSelect.value;
    }
    const visible = filterMetadataComparisonRows(rows, state.pairwiseMetaDiffOnly, state.pairwiseMetaSearch, state.pairwiseMetaGroup);
    const summary = document.createElement("span");
    summary.className = "text-xs text-zinc-400 font-mono";
    summary.textContent = `${visible.length} of ${counts.total} tags · ${counts.changed} differing · ${counts.targetOnly} A only · ${counts.referenceOnly} B only`;
    titleWrap.append(summary);
    head.append(titleWrap, switcher);
    panel.append(head);

    if (!visible.length) {
      const empty = document.createElement("p");
      empty.className = "evidence-empty";
      empty.textContent = counts.total
        ? "No metadata tags match the current filter."
        : "Neither image contains parsed metadata tags.";
      panel.append(empty);
    } else {
      const tableWrap = document.createElement("div");
      tableWrap.className = "table-scroll-box";
      tableWrap.setAttribute("tabindex", "0");
      tableWrap.setAttribute("role", "region");
      tableWrap.setAttribute("aria-label", "Side-by-side metadata comparison");
      tableWrap.innerHTML = `<table class="pairwise-meta-table"><thead><tr><th>Tag</th><th title="${escapeHtml(left.filename)}">${escapeHtml(leftLabel)}</th><th title="${escapeHtml(right.filename)}">${escapeHtml(rightLabel)}</th></tr></thead>
        <tbody>${visible.map(row => {
          const leftCls = row.status === "target-only" ? "pairwise-only" : "";
          const rightCls = row.status === "changed" ? "pairwise-changed" : row.status === "reference-only" ? "pairwise-only" : "";
          return `<tr>
            <th scope="row"><span class="pairwise-meta-source">${escapeHtml(row.source)} · ${escapeHtml(row.category)}</span><span class="pairwise-mono">${escapeHtml(row.path)}</span></th>
            <td class="pairwise-mono ${leftCls}">${escapeHtml(row.targetValue ?? "—")}</td>
            <td class="pairwise-mono ${rightCls}">${escapeHtml(row.referenceValue ?? "—")}</td>
          </tr>`;
        }).join("")}</tbody></table>`;
      const caption = document.createElement("p");
      caption.className = "evidence-card-caption";
      caption.textContent = "Amber cells differ between files. Tinted cells appear in only one file. Use the sidebar to filter; export CSV from Export dossier.";
      panel.append(tableWrap, caption);
    }
    gallery.replaceChildren(panel);
    return true;
  }
  const message = galleryEmptyMessage(entry, key);
  const directMode = tab.id === "difference" && isDirectPairwiseMode(state.pairwiseDiffMode);
  if (file?.unavailableReason) message.textContent = file.unavailableReason;
  else if (directMode && reference) {
    message.textContent = "Measuring direct RGB differences…";
    if (state.activeTab === "tab-keypoint" && !state.analysisJob?.has(key)) runAnalysisSuite(key, tab.fileName);
  } else if (tab.pixels && entry?.status === "complete") {
    if (!entry.metrics?.geometry_status) {
      message.textContent = "Matching features…";
      if (state.activeTab === "tab-keypoint" && !state.analysisJob?.has(key)) runAnalysisSuite(key);
    } else if (!registration(entry.metrics)) {
      message.textContent = tab.id === "difference"
        ? "Too few well-distributed matches for alignment. Switch Alignment mode to Direct 1:1 or Resize in the sidebar to compare pixels directly."
        : "Too few well-distributed matches for alignment. Choose a closer view of the same scene or an equal-size image for an original-grid comparison.";
    } else {
      message.textContent = tab.id === "aligned" ? "Aligning the reference…" : "Measuring RGB differences…";
      if (state.activeTab === "tab-keypoint" && !state.analysisJob?.has(key)) runAnalysisSuite(key, tab.fileName);
    }
  }
  message.setAttribute("role", "status");
  gallery.replaceChildren(message);
  return true;
}

function renderDeepDiveModules(analyses, onlyTool) {
  if (!onlyTool || onlyTool === "ela") {
    renderToolOutputs("outputs-ela", getDisplayedAnalysis("ela", analyses));
  }
  if (!onlyTool || onlyTool === "statistical") {
    const lsb = getDisplayedAnalysis("statistical", analyses)?.metrics?.lsb;
    const mount = document.getElementById("outputs-lsb");
    mount.replaceChildren();
    if (lsb) {
      const heading = document.createElement("h3");
      heading.className = "panel-heading";
      heading.textContent = "Blue-channel LSB statistics";
      const card = document.createElement("section");
      card.className = "panel-card space-y-3";
      const metrics = document.createElement("dl");
      metrics.className = "result-metrics";
      metrics.innerHTML = collectMetricRows({
        chi_square_per_degree_of_freedom: lsb.chi_per_dof ?? "Insufficient sample counts",
        degrees_of_freedom: lsb.dof,
        one_bit_ratio: lsb.lsb_one_ratio,
        bias_from_half: lsb.lsb_bias,
      }).map(({ label, value }) =>
        `<div class="result-metric"><dt>${escapeHtml(label)}</dt><dd>${escapeHtml(value)}</dd></div>`
      ).join("");
      const reason = document.createElement("p");
      reason.textContent = lsb.reason ?? "Blue-channel LSB statistics are unavailable for this image.";
      const gauge = lsb.available ? renderLsbGauge(lsb) : null;
      card.append(heading, ...(gauge ? [gauge] : []), lsb.available ? metrics : reason);
      mount.append(card);
    }
  }

  for (const [tool, display] of Object.entries(evidenceDisplays)) {
    if (onlyTool && onlyTool !== tool) continue;
    const gallery = document.getElementById(display.id);
    if (!gallery) continue;
    const key = tool === "keypoint" ? activeKeypointKey() : tool;
    const entry = getDisplayedAnalysis(key, analyses);
    const files = entry?.evidence_files || [];
    const groups = files.length ? groupEvidenceFiles(files) : [];
    const wrapper = display.wrapper ? document.getElementById(display.wrapper) : null;
    wrapper?.classList.toggle("hidden", !files.length);
    const switcher = display.switcherId ? document.getElementById(display.switcherId) : null;

    const { tabs, activeTab } = findActiveOutputTab(key, groups);
    if (tool === "metadata") {
      thumbnailFacts(entry?.metrics?.thumbnail);
      const status = document.getElementById("metadata-thumbnail-status");
      status.classList.toggle("hidden", files.length > 0 || Boolean(activeTab?.pending));
      status.textContent = state.currentImage?.inspection?.thumbnailBlob
        ? entry?.findings?.find(text => /thumbnail.*(skipped|could not)/i.test(text)) ?? "Waiting for the embedded thumbnail comparison."
        : "No embedded thumbnail was found.";
    }
    if (tool === "keypoint") switcher.setAttribute("aria-label", key === "keypoint" ? "Copy-move views" : "Pairwise comparison views");
    if (key === "keypoint-pairwise") {
      renderAboutTool("keypoint-main-description", `pairwise-${activeTab.id}`, key);
      syncPairwiseControls(true, activeTab.id);
      document.getElementById("keypoint-reference-status").classList.toggle("hidden", activeTab.id !== "matches");
    } else if (tool === "keypoint") {
      syncPairwiseControls(false, activeTab?.id);
    }
    if (key === "keypoint-pairwise" && pairwisePlaceholder(activeTab, entry, gallery)) {
      renderOutputSwitcher(switcher, tabs, activeTab.id, key);
      renderToolOutputs(display.outputMount, null);
      continue;
    }
    syncToolDockContext(tool, key, activeTab);
    const advancedControls = document.getElementById(`${tool}-advanced-controls`);
    const advancedActions = document.getElementById(`${tool}-advanced-actions`);
    const showPeak = activeTab?.fileName === statisticalOutputs.fft.name &&
      !activeTab.pending && !activeTab.unavailable && files.some(file => file.name === activeTab.fileName && file.url);
    if (advancedControls) {
      document.querySelector(`[data-run-module="${tool}"]`).classList.toggle("hidden", !!activeTab?.advanced);
      if (!activeTab?.advanced) {
        advancedActions.replaceChildren();
        if (!showPeak) advancedControls.replaceChildren();
      }
    }
    if (activeTab?.advanced) {
      state.outputFilters[key] = activeTab.id;
      gallery.classList.remove("hidden");
      if (display.outputMount) renderToolOutputs(display.outputMount, null);
      renderOutputSwitcher(switcher, tabs, activeTab.id, key);
      if (state.comparingTools.has(tool)) setToolComparison(tool, null);
      advancedViews.render(activeTab, gallery, advancedControls, advancedActions, state.activeTab === MODULE_TAB_MAP[tool]);
      continue;
    }
    if (activeTab?.pending || activeTab?.unavailable || activeTab?.onDemand) {
      state.outputFilters[key] = activeTab.id;
      wrapper?.classList.remove("hidden");
      if (tool === "metadata") {
        document.getElementById("thumbnail-overlay-stage")?.classList.add("hidden");
        document.getElementById("tool-content-metadata")?.classList.remove("hidden");
        renderThumbnailOverlay(null);
      }
      gallery.classList.remove("hidden");
      if (display.outputMount) renderToolOutputs(display.outputMount, null);
      renderOutputSwitcher(switcher, tabs, activeTab?.id, key);
      const message = galleryEmptyMessage(null, key);
      message.setAttribute("role", "status");
      const busy = document.getElementById(`output-${key}-${activeTab.fileName}`)?.ariaBusy === "true";
      message.textContent = activeTab.pending
        ? (busy ? `Processing ${activeTab.label}…` : `Waiting to process ${activeTab.label}…`)
        : activeTab.onDemand ? `Waiting to process ${activeTab.label}…`
        : entry?.status === "error" ? entry.findings[0]
        : !entry && (key === "statistical" || key === "jpeg-compression") ? "Waiting for analysis."
        : key === "keypoint" && activeTab.category === "Feature matching"
          ? entry?.findings?.find(text => /No candidate region|ORB region check/.test(text)) || "No feature match image was produced."
          : "No output was produced for this image.";
      gallery.replaceChildren(message);
      if (state.comparingTools.has(tool)) setToolComparison(tool, null);
      const image = state.currentImage;
      if (activeTab.onDemand && image && state.activeTab === MODULE_TAB_MAP[tool] &&
          !state.intakeBusy && !state.analysisJob?.has(key) &&
          !automaticGhostSweeps.get(image)?.has(activeTab.fileName)) {
        const requested = automaticGhostSweeps.get(image) ?? new Set();
        requested.add(activeTab.fileName);
        automaticGhostSweeps.set(image, requested);
        runAnalysisSuite(key, activeTab.fileName);
      }
      continue;
    }
    if (display.outputMount) {
      const hasOutput = tool !== "metadata" || files.length > 0 || Boolean(entry?.metrics?.thumbnail);
      const scopedEntry = hasOutput && entry?.status ? scopeToolEntryForTab(tool, key, entry, activeTab) : null;
      renderToolOutputs(display.outputMount, scopedEntry, {
        containerId: display.id,
        groups,
        tool,
        filterKey: key,
        activeTab,
        switcherId: display.switcherId,
      });
    }

    if (!files.length && !tabs.length) {
      renderOutputSwitcher(switcher, [], null, key);
      if (tool === "metadata") renderThumbnailOverlay(null);
      if (state.comparingTools.has(tool) && !canvasComparisons[tool]) setToolComparison(tool, null);
      if (display.wrapper) gallery.replaceChildren();
      else gallery.replaceChildren(galleryEmptyMessage(entry, key));
      continue;
    }

    state.outputFilters[key] = activeTab ? activeTab.id : "all";

    const inspector = gallery.querySelector("[data-peak-inspector]");
    inspector?.remove();
    renderEvidenceGroups(gallery, {
      entry,
      groups,
      selectedTab: activeTab,
      filter: "all",
      tool,
      compact: false,
    });
    if (showPeak) {
      advancedViews.renderPeakInspector(gallery, advancedControls, entry, inspector);
    }
    renderOutputSwitcher(switcher, tabs, activeTab?.id, key);
    if (tool === "metadata") {
      const proofUrl = files.find((file) => file.name === "thumbnail_vs_primary.png")?.url;
      document.getElementById("thumbnail-overlay-stage")?.classList.toggle("hidden", !proofUrl);
      document.getElementById("tool-content-metadata")?.classList.toggle("hidden", Boolean(proofUrl));
      renderThumbnailOverlay(proofUrl);
    }
    if (state.comparingTools.has(tool) && !canvasComparisons[tool]) {
      setToolComparison(tool, comparisonLayer(tool));
    }
  }
  if (state.activeTab === "tab-keypoint" && activeKeypointKey() === "keypoint-pairwise" &&
      state.keypointReferenceId && !state.analysisJob?.has("keypoint-pairwise")) {
    const displayed = getDisplayedAnalysis("keypoint-pairwise");
    const hasOrb = Boolean(displayed?.metrics?.geometry_status);
    const activePairTab = state.outputFilters["keypoint-pairwise"] ?? "side-by-side";
    const needsOrb = activePairTab === "matches" || activePairTab === "aligned" ||
      (activePairTab === "difference" && !isDirectPairwiseMode(state.pairwiseDiffMode));
    if (needsOrb && !hasOrb) runAnalysisSuite("keypoint-pairwise");
  }
  updateComparisonControls();
}

let thumbnailOverlayImage;

function syncThumbnailOverlayControls() {
  const slider = document.getElementById("thumbnail-opacity");
  const modeSelect = document.getElementById("thumbnail-overlay-mode");
  const valueEl = document.getElementById("thumbnail-opacity-value");
  const labelEl = document.getElementById("thumbnail-opacity-label");
  const view = subtabMode("thumbnail");
  const mode = view === "thumbnail" || view === "primary" || view === "side-by-side" ? view : modeSelect.value;
  const reference = selectedChoice("thumbnail-reference").value;
  const isolated = mode === "thumbnail" || mode === "primary" || mode === "side-by-side";
  const pct = isolated ? (mode === "thumbnail" ? 100 : 0) : Number(slider?.value ?? 50);
  document.getElementById("thumbnail-compare-controls").hidden = isolated;
  const refControl = document.getElementById("thumbnail-reference-control");
  if (refControl) refControl.hidden = mode === "thumbnail";
  const controlsCard = document.getElementById("thumbnail-controls-card");
  if (controlsCard) {
    const inStructure = !document.getElementById("meta-panel-structure")?.hidden;
    const hasProof = !document.getElementById("metadata-proof-container")?.classList.contains("hidden") && Boolean(thumbnailOverlayImage);
    const hasVisibleControl = !refControl?.hidden || !isolated;
    controlsCard.classList.toggle("hidden", !(inStructure && hasProof && hasVisibleControl));
  }
  const refLabel = reference === "original" ? "original image" : "decoded image";
  const cardTitle = document.getElementById("thumbnail-card-title");
  if (cardTitle) {
    cardTitle.textContent = mode === "side-by-side" ? "Side-by-side comparison"
      : mode === "thumbnail" ? "Aligned embedded EXIF thumbnail"
      : mode === "primary" ? (reference === "original" ? "Original image" : "Decoded image (aligned & center-cropped)")
      : `Embedded thumbnail vs ${refLabel}`;
  }
  const isDifference = mode === "diff" || mode === "diff-raw";
  if (valueEl) valueEl.textContent = `${pct}%`;
  if (labelEl) labelEl.textContent = mode === "split" ? "Thumbnail split" : isDifference ? "Difference opacity" : "Thumbnail opacity";
  const hint = document.getElementById("thumbnail-overlay-hint");
  if (hint) hint.textContent = mode === "side-by-side"
    ? (reference === "original" ? "Left: aligned embedded EXIF thumbnail · Right: full original image" : "Left: aligned embedded EXIF thumbnail · Right: center-cropped decoded image")
    : mode === "thumbnail" ? "Aligned embedded EXIF thumbnail"
    : mode === "primary"
    ? (reference === "original" ? "Full original uploaded image at its native aspect ratio" : "Decoded primary image resized and center-cropped to match the thumbnail")
    : mode === "split" ? `0% = ${refLabel} · 100% = embedded EXIF thumbnail (drag slider to wipe)`
    : isDifference
    ? `0% = ${refLabel} · 100% = RGB difference`
    : `0% = ${refLabel} · 100% = embedded EXIF thumbnail`;
  return { pct, mode, reference };
}

function drawThumbnailOverlay() {
  const { pct, mode, reference } = syncThumbnailOverlayControls();
  const canvas = document.getElementById("thumbnail-overlay");
  const referenceImage = reference === "original" && sourceImgElement?.complete &&
    (sourceImgElement.naturalWidth || sourceImgElement.width) > 0
    ? sourceImgElement
    : null;
  renderThumbnailProofOverlay(canvas, thumbnailOverlayImage, pct, mode, referenceImage);
  document.getElementById("thumbnail-download").download = imageDownloadName(
    state.currentImage?.filename, `thumbnail_${reference}_${mode}_${pct}.png`);
}

function renderThumbnailOverlay(url) {
  syncThumbnailOverlayControls();
  const download = document.getElementById("thumbnail-download");
  if (download) {
    if (url) {
      download.href = url;
      download.download = imageDownloadName(state.currentImage?.filename, "thumbnail_vs_primary.png");
      download.classList.remove("hidden");
    } else {
      download.removeAttribute("href");
      download.classList.add("hidden");
    }
  }
  if (!url) {
    lastThumbnailOverlayUrl = null;
    thumbnailOverlayImage = null;
    syncThumbnailOverlayControls();
    const canvas = document.getElementById("thumbnail-overlay");
    canvas?.getContext("2d")?.clearRect(0, 0, canvas.width, canvas.height);
    return;
  }
  if (url === lastThumbnailOverlayUrl && thumbnailOverlayImage?.complete && thumbnailOverlayImage.naturalWidth > 8) {
    drawThumbnailOverlay();
    return;
  }
  lastThumbnailOverlayUrl = url;
  const image = new Image();
  thumbnailOverlayImage = image;
  image.onload = () => {
    if (image !== thumbnailOverlayImage) return;
    drawThumbnailOverlay();
  };
  image.src = url;
}
document.getElementById("thumbnail-download").addEventListener("click", event => {
  event.preventDefault();
  const filename = event.currentTarget.download;
  document.getElementById("thumbnail-overlay").toBlob(blob => {
    if (blob) downloadBlob(filename,blob);
    else showToast("The thumbnail preview could not be exported.");
  });
});
document.getElementById("thumbnail-opacity")?.addEventListener("input", drawThumbnailOverlay);
document.getElementById("thumbnail-opacity")?.addEventListener("change", drawThumbnailOverlay);
document.getElementById("thumbnail-overlay-mode")?.addEventListener("change", drawThumbnailOverlay);
document.getElementById("thumbnail-reference")?.addEventListener("change", drawThumbnailOverlay);

function renderOutputSwitcher(mount, tabs, activeId, filterKey) {
  if (!mount) return;
  if (!tabs || tabs.length <= 1) {
    mount.replaceChildren();
    mount.classList.add("hidden");
    return;
  }
  mount.classList.remove("hidden");
  // Keep focus and running animations intact when a sibling output finishes.
  const tabId = tab => `output-${filterKey}-${tab.fileName || tab.id}`;
  const reuse = mount.children.length === tabs.length && tabs.every((tab, i) => mount.children[i].id === tabId(tab));
  if (!reuse) mount.replaceChildren();
  const select = (tab) => {
    releaseOriginal();
    rememberTab("output."+filterKey, tab.id);
    state.outputFilters[filterKey] = tab.id;
    renderDeepDiveModules(state.analysisResults?.analyses);
  };
  tabs.forEach((tab, idx) => {
    const button = reuse ? mount.children[idx] : document.createElement("button");
    button.type = "button";
    button.role = "tab";
    button.className = "output-switcher-btn";
    button.id = tabId(tab);
    const panelId = evidenceDisplays[filterKey === "keypoint-pairwise" ? "keypoint" : filterKey]?.id;
    if (panelId) button.setAttribute("aria-controls", panelId);
    syncTabBusy(button);
    const label = button.firstChild;
    if (!label) button.append(tab.label);
    else if (label.textContent !== tab.label) label.textContent = tab.label;
    syncSubtabFlag(button);
    button.removeAttribute("aria-label");
    button.classList.toggle("is-on-demand", tab.onDemand === true);
    if (tab.onDemand) {
      button.setAttribute("aria-label", tab.label);
      button.setAttribute("aria-description", "Starts on open; click Run analysis to refresh.");
    }
    const jpegOnly = Boolean(tab.unavailable && (tab.jpegOnly || (tab.advanced && filterKey === "jpeg-compression")));
    button.classList.toggle("is-jpeg-only", jpegOnly);
    if (jpegOnly) {
      button.setAttribute("aria-label", tab.label);
      button.setAttribute("aria-description", "Requires a JPEG target.");
    }
    if (tab.advanced && tab.pending) button.setAttribute("aria-busy", "true");
    if (tab.pending) {
      const processing = button.ariaBusy === "true";
      button.classList.toggle("is-pending", !processing);
      button.setAttribute("aria-label", `${tab.label}, ${processing ? "processing" : "pending"}`);
    }
    const selected = activeId === tab.id;
    button.classList.toggle("active", selected);
    button.setAttribute("aria-selected", String(selected));
    button.toggleAttribute("focusgroupstart", selected);
    button.onclick = () => select(tab);
    button.onkeydown = (event) => {
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight" && event.key !== "Home" && event.key !== "End") return;
      event.preventDefault();
      const nextIdx = event.key === "Home" ? 0
        : event.key === "End" ? tabs.length - 1
        : (idx + (event.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length;
      const nextTab = tabs[nextIdx];
      select(nextTab);
      mount.querySelectorAll(".output-switcher-btn")[nextIdx]?.focus();
    };
    if (!reuse) mount.append(button);
  });
}

// Keep the live viewport and pointer state when unrelated modules finish.
// Key by the mounted group so replaceChildren automatically invalidates it.
const renderedGroups = new WeakMap();
function renderEvidenceGroups(container, options) {
  const { entry, groups = [], filter = "all", selectedTab = null, tool, compact = false, allowCompare = !compact } = options;
  const current = renderedGroups.get(container.firstElementChild);
  const displayed = selectedTab?.fileName ? entry?.evidence_files.find(file => file.name === selectedTab.fileName) : entry;
  if (current && current.displayed === displayed && current.tab === selectedTab?.id &&
      current.filter === filter && current.compact === compact && current.allowCompare === allowCompare) return;
  container.replaceChildren();
  container.classList.add("evidence-groups");
  container.classList.toggle("is-compact", compact);
  const visible = groups
    .map(({ category, files }) => ({
      category,
      files: selectedTab
        ? (category === selectedTab.category ? files.filter((file) => !selectedTab.fileName || outputItemKey(file) === selectedTab.fileName) : [])
        : (filter === "all" || category === filter ? files : []),
    }))
    .filter(({ files }) => files.length > 0);
  if (!visible.length) {
    container.append(galleryEmptyMessage(entry));
    return;
  }
  for (const { category, files } of visible) {
    const section = document.createElement("section");
    section.className = "evidence-group";
    if (container.id) section.id = `${container.id}-group-${slugify(category)}`;
    const grid = document.createElement("div");
    grid.className = "evidence-gallery";
    grid.classList.toggle("is-single", files.length === 1);
    grid.replaceChildren(...files.map((file) => {
      const titleText = file.label || file.name;
      const duplicateTitle = Boolean(selectedTab && selectedTab.label === titleText);
      return createEvidenceCard(file, category, tool, compact, allowCompare && (visible.length > 1 || files.length > 1), duplicateTitle);
    }));
    if (visible.length > 1) {
      const heading = document.createElement("div");
      heading.className = "evidence-group-heading";
      const title = document.createElement("h4");
      title.className = "evidence-group-title";
      title.textContent = category;
      const count = document.createElement("span");
      count.className = "evidence-group-count";
      const available = files.filter((file) => file.url).length;
      const unavailable = files.length - available;
      count.textContent = unavailable
        ? `${available} available · ${unavailable} unavailable`
        : `${available} output${available === 1 ? "" : "s"}`;
      heading.append(title, count);
      section.append(heading, grid);
    } else {
      section.append(grid);
    }
    container.append(section);
  }
  renderedGroups.set(container.firstElementChild, {displayed,tab:selectedTab?.id,filter,compact,allowCompare});
}

function renderToolOutputs(mountId, entry, options = {}) {
  const mount = document.getElementById(mountId);
  if (!mount) return;
  mount.replaceChildren();
  if (!entry) return;
  const summary = renderResultSummary(entry, options);
  if (summary) mount.append(summary);
}

function renderResultSummary(entry, options = {}) {
  if (!entry) return null;
  const files = entry.evidence_files || [];
  const available = files.filter((file) => file.url).length;
  const unavailable = files.length - available;
  const flags = entry.observations?.length || 0;
  const observations = entry.observations || [];
  const richBlocks = renderAnalysisDetails(entry, options);
  const rows = richBlocks.length ? [] : collectMetricRows(entry.metrics || {});
  const status = statusLabels[entry.status] || entry.status || "Complete";
  const statusClass = entry.status === "complete" ? "badge-clean"
    : entry.status === "unavailable" ? "badge-neutral" : "badge-warning";
  const categories = (options.groups || []).map(({ category }) => category);
  const findings = entry.findings || [];
  const limitations = entry.limitations || [];
  const summary = document.createElement("div");
  summary.className = "result-summary";
  summary.innerHTML = `
    <div class="result-summary-head">
      <span class="result-status ${statusClass}">${escapeHtml(status)}</span>
      ${entry.seconds != null ? `<span class="result-summary-meta">${entry.seconds.toFixed(2)} s</span>` : ""}
      <span class="result-summary-meta">${flags} review flag${flags === 1 ? "" : "s"}</span>
      ${files.length ? `<span class="result-summary-meta">${unavailable
        ? `${available} available · ${unavailable} unavailable`
        : `${available} output${available === 1 ? "" : "s"}`}</span>` : ""}
    </div>
    <div class="analysis-details-mount"></div>
    ${rows.length ? `<dl class="result-metrics">${rows.map(({ label, value }) => `
      <div class="result-metric"><dt class="result-metric-label">${escapeHtml(label)}</dt><dd class="result-metric-value">${escapeHtml(value)}</dd></div>`).join("")}</dl>` : ""}
    ${observations.length ? `
      <div class="result-flags-block">
        <h4>Review flags</h4>
        <ul class="result-flags-list">${observations.map(({ label, description }) => `
          <li><strong>${escapeHtml(label)}</strong><span>${escapeHtml(description)}</span></li>`).join("")}</ul>
      </div>
    ` : ""}
    ${(findings.length || limitations.length) ? `
      <div class="result-details-grid">
        ${findings.length ? `<div class="result-detail-block"><h4>Observations</h4><ul>${findings.map((f) => `<li>${escapeHtml(f)}</li>`).join("")}</ul></div>` : ""}
        ${limitations.length ? `<div class="result-detail-block"><h4>Method limits</h4><ul>${limitations.map((l) => `<li>${escapeHtml(l)}</li>`).join("")}</ul></div>` : ""}
      </div>
    ` : ""}
    ${!options.switcherId && categories.length > 1 ? `<div class="result-output-links">${categories.map((category) => `
      <button type="button" class="result-output-link" data-output-category="${escapeHtml(category)}">${escapeHtml(category)}</button>`).join("")}</div>` : ""}
  `;
  const detailsMount = summary.querySelector(".analysis-details-mount");
  if (detailsMount && richBlocks.length) detailsMount.replaceChildren(...richBlocks);
  else detailsMount?.remove();

  const gridRegions = entry.metrics?.bag?.regions;
  if (options.tool === "jpeg-compression" && gridRegions?.length) {
    const details = document.createElement("details");
    const heading = document.createElement("summary");
    heading.textContent = `Regions with a different grid phase (${gridRegions.length})`;
    const list = document.createElement("ul");
    list.className = "result-region-chips";
    for (const { x, y, phase_x, phase_y } of gridRegions) {
      const item = document.createElement("li");
      item.append(regionButton(() => document.getElementById(options.containerId)?.querySelector(".evidence-card-img"),
        { x, y, width: 32, height: 32 }, `(${x}, ${y}) · Phase ${phase_x ?? "–"}, ${phase_y ?? "–"}`));
      list.append(item);
    }
    details.append(heading, list);
    summary.append(details);
  }
  if (entry.metrics && Object.keys(entry.metrics).length) {
    const details = document.createElement("details");
    const title = document.createElement("summary");
    title.textContent = "Raw metrics";
    const json = JSON.stringify(entry.metrics, null, 2);
    const pre = document.createElement("pre");
    pre.className = "steg-code-pre";
    pre.textContent = json;
    const actionsRow = document.createElement("div");
    actionsRow.className = "flex justify-end mt-2";
    const download = document.createElement("button");
    download.type = "button";
    download.className = "view-btn";
    download.textContent = "Download metrics JSON";
    download.addEventListener("click", () => {
      const tool = options.filterKey || options.tool || entry.key || "analysis";
      const output = options.activeTab?.fileName?.replace(/^browser_/, "").replace(/\.[^.]+$/, "");
      downloadFile(`${[state.currentImage?.filename, tool, output, "metrics"].filter(Boolean).join("_")}.json`, json);
    });
    actionsRow.append(download);
    details.append(title, pre, actionsRow);
    summary.append(details);
  }
  const revealGroup = (category) => {
    const target = document.getElementById(`${options.containerId}-group-${slugify(category)}`);
    if (!target) return;
    target.scrollIntoView({ behavior: "smooth", block: "start" });
    target.classList.add("is-flash");
    window.setTimeout(() => target.classList.remove("is-flash"), 1200);
  };
  summary.querySelectorAll("[data-output-category]").forEach((button) => {
    button.addEventListener("click", () => {
      const category = button.dataset.outputCategory;
      const filterKey = options.filterKey || options.tool;
      if (options.switcherId) {
        const tabs = buildOutputTabs(options.groups || []);
        const match = tabs.find((tab) => tab.category === category);
        state.outputFilters[filterKey] = match ? match.id : category;
        renderDeepDiveModules(state.analysisResults?.analyses);
        requestAnimationFrame(() => revealGroup(category));
        return;
      }
      revealGroup(category);
    });
  });
  return summary;
}

function collectMetricRows(metrics, path = "", depth = 0, rows = []) {
  if (!metrics || typeof metrics !== "object" || depth > 2 || rows.length >= 16) return rows;
  for (const [key, value] of Object.entries(metrics)) {
    if (metricIgnoreKeys.has(key) || value == null) continue;
    const nextPath = path ? `${path}.${key}` : key;
    if (typeof value === "number" || typeof value === "boolean" || typeof value === "string") {
      if (typeof value === "string" && value.length > 80) continue;
      const formatted = key === "jpeg_quality" && typeof value === "number"
        ? `Q${Math.round(value * 100)}`
        : formatMetricValue(value);
      rows.push({ label: metricLabel(nextPath), value: formatted });
    } else if (Array.isArray(value)) {
      if (!value.length || !value.every((item) => typeof item === "number" || typeof item === "string")) continue;
      rows.push({
        label: metricLabel(nextPath),
        value: `${value.slice(0, 4).map(formatMetricValue).join(", ")}${value.length > 4 ? ", …" : ""}`,
      });
    } else if (depth < 2) {
      collectMetricRows(value, nextPath, depth + 1, rows);
    }
    if (rows.length >= 16) break;
  }
  return rows;
}

function metricLabel(path) {
  return path.split(".").map((part) => {
    const label = metricLabels[part];
    if (label) return label;
    const word = part.replace(/_/g, " ")
      .replace(/\b(fft|pca|bag|lsb|rgb|jpeg|dof|dct|ela|icc|exif|xmp|iptc|c2pa|orb|mpf)\b/gi, (token) => token.toUpperCase());
    return word.charAt(0).toUpperCase() + word.slice(1);
  }).join(" · ");
}

function formatMetricValue(value) {
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value === "number") {
    if (value === Infinity) return "∞ (identical)";
    if (!Number.isFinite(value)) return "—";
    if (Number.isInteger(value)) return value.toLocaleString();
    if (Math.abs(value) < 0.001) return value.toExponential(2);
    return String(Number(value.toFixed(3)));
  }
  return String(value);
}

function slugify(value) {
  return String(value).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

function galleryEmptyMessage(entry, key) {
  const message = document.createElement("p");
  message.className = "evidence-empty";
  const instructions = {
    keypoint: "Waiting for repeated-region results.",
    "keypoint-pairwise": state.keypointReferenceId ? "Matching features…" : "Add a distinct comparison image.",
    prnu: matchingResidualReferences(state.currentImage, state.sessionImages).length
      ? "Comparing reference residuals…" : "Add a distinct reference with the same dimensions as the target.",
  };
  message.textContent = entry?.findings?.[0] || instructions[key] || "Results appear here after analysis.";
  return message;
}

function initFindingsControls() {
  document.getElementById("btn-banner-open-triage")?.addEventListener("click", () => {
    document.getElementById("btn-toggle-findings")?.click();
  });
  document.getElementById("executive-triage-mount")?.addEventListener("click", (event) => {
    const jump = event.target.closest("[data-triage-goto]");
    if (!jump) return;
    const tab = jump.dataset.triageGoto;
    if (jump.dataset.triageMode) {
      const modeSelect = document.getElementById("keypoint-mode");
      if (modeSelect) modeSelect.value = jump.dataset.triageMode;
      refreshAdvancedInputControls();
    }
    switchTab(tab);
    window.closeSidebarDrawers?.(false);
    const subtab = jump.dataset.triageSubtab ? document.getElementById(jump.dataset.triageSubtab) : null;
    subtab?.click();
    (subtab || document.getElementById("center-stage"))?.focus();
  });
}

function createEvidenceCard(file, category, tool, compact = false, allowCompare = true, duplicateTitle = false) {
  const card = document.createElement("article");
  card.className = "evidence-card";
  if (compact) card.classList.add("is-compact");
  if (file.unavailableReason) card.classList.add("is-unavailable");
  const titleText = file.label || file.name;

  const body = document.createElement("div");
  body.className = "evidence-card-body";

  const headerMain = document.createElement("div");
  headerMain.className = "evidence-card-main";

  const title = document.createElement("h3");
  title.className = duplicateTitle ? "evidence-card-title sr-only" : "evidence-card-title";
  title.textContent = titleText;
  headerMain.append(title);

  const tags = document.createElement("div");
  tags.className = "evidence-card-tags";
  const kind = evidenceKindLabels[file.kind];
  if (kind) tags.append(evidenceTag(kind, file.kind === "overlay" ? "is-overlay" : ""));
  if (file.comparable && file.url) tags.append(evidenceTag("Comparable", "is-comparable"));
  if (tags.childElementCount) headerMain.append(tags);

  body.append(headerMain);

  const actions = document.createElement("div");
  actions.className = "evidence-card-actions";
  if (allowCompare && file.comparable && file.url && tool && document.querySelector(`.btn-toggle-compare[data-tool="${tool}"]`)) {
    const compare = document.createElement("button");
    compare.type = "button";
    compare.className = "evidence-action";
    compare.textContent = "Compare";
    compare.addEventListener("click", () => {
      setToolComparison(tool, state.activeSliders[tool] && !state.activeSliders[tool].overlay ? null : file, "split");
      document.querySelector(`.btn-toggle-compare[data-tool="${tool}"]`)?.focus({preventScroll:true});
    });
    actions.append(compare);
  }
  if (file.url) {
    const download = document.createElement("a");
    download.href = file.url;
    download.download = imageDownloadName(state.currentImage?.filename, file.downloadName || file.name);
    download.textContent = "Download";
    download.className = "evidence-action";
    download.setAttribute("aria-label", `Download ${titleText}`);
    actions.append(download);
  }
  if (actions.childElementCount) body.append(actions);

  card.append(body);

  const omitInlinePreview = tool === "metadata" && file.name === "thumbnail_vs_primary.png";
  if (file.url && !omitInlinePreview) {
    const preview = document.createElement("div");
    preview.className = "evidence-card-preview";
    const img = document.createElement("img");
    img.src = file.url;
    img.alt = titleText;
    img.loading = "lazy";
    img.className = "evidence-card-img";
    preview.append(img);
    card.append(preview);
    if (file.comparable && !file.originalUrl) img.dataset.comparable = "true";
    const link = actions.querySelector("a[download]");
    if (link) addCopyButton(link,img,showToast);
    inspectionView(img, tool + "-" + file.name);
  } else if (!file.url) {
    const placeholder = document.createElement("div");
    placeholder.className = "evidence-card-placeholder";
    const badge = document.createElement("span");
    badge.className = "evidence-unavailable-badge";
    badge.textContent = "Unavailable";
    const reason = document.createElement("p");
    reason.className = "evidence-unavailable-reason";
    reason.textContent = file.unavailableReason || "No output was produced for this source.";
    placeholder.append(badge, reason);
    card.append(placeholder);
  }
  if (file.url && file.description && !["statistical", "jpeg-compression"].includes(tool)) {
    const caption = document.createElement("p");
    caption.className = "evidence-card-caption";
    caption.textContent = file.description;
    card.append(caption);
  }

  return card;
}

function evidenceTag(text, modifier = "") {
  const tag = document.createElement("span");
  tag.className = `evidence-tag ${modifier}`.trim();
  tag.textContent = text;
  return tag;
}

// ---------------------------------------------------------------------------
// 9. Metadata & Strings Inspectors
// ---------------------------------------------------------------------------

function renderQuickMetadata(meta) {
  const container = document.getElementById("quick-metadata-tbody");
  if (!container) return;

  const rows = [
    ["Camera", meta.camera || "Not recorded in Exif"],
    ["Software tag", meta.software || "None declared"],
    ["GPS Coordinates", meta.has_gps ? meta.gps.formatted : "No GPS geotags"],
  ];

  if (meta.jpeg_structure) {
    const q = meta.jpeg_structure.estimated_quality;
    const qc = meta.jpeg_structure.estimated_quality_chroma;
    const numTables = meta.jpeg_structure.quantization_tables?.length || 0;
    const qStr = q != null ? `~${q}${qc ? ` (Chroma ~${qc})` : ""} [from ${numTables} DQT tables]` : "No unambiguous standard quality estimate";
    rows.push(["JPEG Quality (DQT)", qStr]);
    const streamParts = [meta.jpeg_structure.coding_mode, meta.jpeg_structure.subsampling ? `Subsampling ${meta.jpeg_structure.subsampling}` : null, meta.jpeg_structure.scan_count ? `${meta.jpeg_structure.scan_count} scan${meta.jpeg_structure.scan_count === 1 ? "" : "s"}` : null].filter(Boolean);
    if (streamParts.length) rows.push(["JPEG Stream", streamParts.join(" · ")]);
  }
  if (meta.service_info?.candidates?.length) {
    rows.push(["Service / Encoder Heuristics", meta.service_info.candidates.join("; ")]);
  }

  if (meta.trailing_bytes > 0) {
    const desc = meta.trailing_payload_type ? ` (${meta.trailing_payload_type})` : "";
    rows.push(["Bytes after image terminator", `${meta.trailing_bytes.toLocaleString()} bytes${desc}`]);
  } else if (meta.image_end_found === true) {
    rows.push(["Bytes after image terminator", "0 bytes"]);
  }
  if (meta.structure_warning) rows.push(["Container parsing", meta.structure_warning]);
  if (meta.parser_warning) rows.push(["Metadata parsing", meta.parser_warning]);

  if (meta.c2pa_present) {
    const c2 = meta.c2pa_details || {};
    rows.push(["Content Credentials", `C2PA manifest store, unverified (${c2.segments || 1} seg)`]);
  }

  if (meta.ai_provenance && meta.ai_provenance.length > 0) {
    const aiLabels = meta.ai_provenance.map(a => `${a.label} (${a.source})`).join(", ");
    rows.push(["Generation-related metadata", aiLabels]);
  }

  if (meta.thumbnail_present) {
    rows.push(["Embedded Exif thumbnail", `Present (${(meta.thumbnail_bytes || 0).toLocaleString()} bytes)`]);
  }

  summary(meta, rows, container);
}

let pendingChunks = null;
function showPendingChunks() {
  if (!pendingChunks) return;
  chunkExplorer(document.getElementById("jpeg-details-content"), pendingChunks);
  pendingChunks = null;
}

function renderJpegDetails(jpeg, meta = null) {
  const section = document.getElementById("jpeg-details");
  const content = document.getElementById("jpeg-details-content");
  if (!section || !content) return;
  const serviceInfo = meta?.service_info;
  const hasChunks = Boolean(meta?.container_layout?.chunks);
  const format = hasChunks ? (meta.format === "WEBP" ? "WebP" : "PNG") : "JPEG";
  const tab = document.getElementById("meta-tab-jpeg");
  tab.textContent = format + " structure";
  tab.dataset.about = hasChunks ? "container-chunks" : tab.id;
  if (tab.getAttribute("aria-selected") === "true") renderAboutTool("metadata-about-text", tab.dataset.about);
  document.getElementById("jpeg-details-heading").textContent = hasChunks ? format + " chunks" : "JPEG encoding";
  const hasDetails = Boolean(hasChunks || jpeg || serviceInfo?.candidates?.length || serviceInfo?.signals?.length);
  section.classList.toggle("hidden", !hasDetails);
  document.getElementById("jpeg-details-empty").classList.toggle("hidden", hasDetails);
  content.replaceChildren();
  pendingChunks = hasChunks ? meta : null;
  if (hasChunks) {
    if (tab.getAttribute("aria-selected") === "true") showPendingChunks();
    return;
  }
  if (serviceInfo?.candidates?.length || serviceInfo?.signals?.length) {
    const serviceCard = document.createElement("div");
    serviceCard.className = "jpeg-dqt-card space-y-1";
    const lines = [];
    if (serviceInfo.candidates.length) lines.push(`Service / encoder compatibility: ${serviceInfo.candidates.join("; ")}.`);
    if (serviceInfo.signals.length) lines.push(...serviceInfo.signals);
    lines.push("Note: Structural and table heuristics can match multiple tools or re-encoders and are not definitive attribution.");
    serviceCard.textContent = lines.join(" ");
    content.append(serviceCard);
  }
  if (!jpeg) return;

  content.prepend(jpegOverview(jpeg));
  const tables = jpeg.quantization_tables || [];
  if (tables.length) {
    const guide = document.createElement("p");
    guide.textContent = "Quantization · Stronger shading means coarser steps. Frequency increases right and down. Quality is an estimate and varies by encoder.";
    content.append(guide);
  }
  const matrices = document.createElement("div");
  matrices.className = "jpeg-tables";
  content.append(matrices);
  const peak = Math.max(1, ...tables.map(t => Math.max(...t.table)));

  if (jpeg.photoshop_compatible_presets?.length) {
    const presetCard = document.createElement("div");
    presetCard.className = "jpeg-dqt-card";
    presetCard.textContent = `Photoshop-compatible table pair: ${jpeg.photoshop_compatible_presets.join(", ")}. Other software can use these tables; this does not establish the encoder.`;
    content.append(presetCard);
  }

  for (const table of jpeg.quantization_tables || []) {
    const card = document.createElement("div");
    card.className = "jpeg-dqt-card";
    const head = document.createElement("div");
    head.className = "text-zinc-200 font-semibold";
    head.textContent = `Table ${table.id}: ${table.classification || "unclassified"}${table.quality != null ? ` (quality ~${table.quality})` : ""}`;
    const grid = document.createElement("div");
    grid.className = "jpeg-dqt-matrix";
    const ids = jpeg.frame_components?.filter(c => c.table_id === table.id).map(c => c.id);
    if (ids?.length) head.append(document.createTextNode(" · Component IDs " + ids.join(", ")));
    for (const [index, val] of table.table.entries()) {
      const cell = document.createElement("span");
      cell.textContent = String(val);
      cell.title = 'Horizontal ' + index % 8 + ', vertical ' + Math.floor(index / 8) + ' · Step ' + val;
      cell.style.backgroundColor = 'rgb(45 180 170 / ' + (0.04 + 0.4 * val / peak) + ')';
      grid.append(cell);
    }
    card.append(head, grid);
    matrices.append(card);
  }
  if (!jpeg.quantization_tables?.length) {
    const empty = document.createElement("p");
    empty.textContent = "No quantization tables found.";
    content.append(empty);
  }
  for (const comment of jpeg.comments || []) {
    const p = document.createElement("p");
    p.textContent = `Comment: ${comment}`;
    content.append(p);
  }
  if (jpeg.comments_truncated) {
    const p = document.createElement("p");
    p.textContent = "Comments truncated to 100 entries and 4096 bytes each.";
    content.append(p);
  }
}

function renderRawMetadataTable(rawTags) {
  const filterShared = compareTags(rawTags);
  const container = document.getElementById("metadata-sources");
  const count = document.getElementById("exif-tag-count");
  const search = document.getElementById("exif-search-input");
  container.replaceChildren();
  const rawGroups = metadataGroups(rawTags, { raw: state.exifRaw });
  const groupSelect = document.getElementById("exif-group-filter");
  if (groupSelect) {
    const titles = rawGroups.map(g => g.title);
    groupSelect.replaceChildren(new Option("All groups", ""), ...titles.map(t => new Option(t, t)));
    groupSelect.value = titles.includes(state.exifGroup) ? state.exifGroup : "";
    state.exifGroup = groupSelect.value;
  }
  const groups = rawGroups.map(({ title, info, categories }) => {
    const section = document.createElement("section");
    section.className = "panel-card space-y-4";
    section.innerHTML = `
      <div class="panel-toolbar">
        <div>
          <h4 class="panel-heading"></h4>
          <p class="panel-subtext"></p>
        </div>
        <span class="count-pill"></span>
      </div>`;
    section.querySelector("h4").textContent = title;
    section.querySelector(".panel-subtext").textContent = info;
    const sections = categories.map(({ title: category, entries }) => {
      const group = document.createElement("section");
      group.className = "space-y-2";
      group.innerHTML = `
        <h5 class="text-xs font-semibold text-zinc-300"></h5>
        <div class="table-scroll-box" tabindex="0" role="region">
          <table class="data-table table-fixed"><tbody></tbody></table>
        </div>`;
      group.querySelector("h5").textContent = category;
      group.querySelector('[role="region"]').setAttribute("aria-label", `${title} ${category} tags`);
      const body = group.querySelector("tbody");
      const rows = entries.map(([path, value]) => {
        const row = body.insertRow();
        row.className = "text-xs font-mono";
        const name = document.createElement("th");
        name.scope = "row";
        name.className = "text-zinc-400 font-medium w-2/5 break-all";
        name.textContent = path;
        row.append(name);
        const cell = row.insertCell();
        cell.className = "text-zinc-200 break-all";
        cell.textContent = value;
        return { row, text: `${path} ${value}`.toLowerCase() };
      });
      section.append(group);
      return { group, rows, name: category.toLowerCase() };
    });
    container.append(section);
    return { section, sections, title: title.toLowerCase(), badge: section.querySelector(".count-pill") };
  });

  search.oninput = () => {
    const query = search.value.trim().toLowerCase();
    const selectedGroup = state.exifGroup.toLowerCase();
    filterShared(query);
    let total = 0, visible = 0;
    for (const { section, sections, title, badge } of groups) {
      const groupAllowed = !selectedGroup || title === selectedGroup;
      const sourceMatch = title.includes(query);
      let sourceCount = 0;
      for (const { group, rows, name } of sections) {
        const categoryMatch = sourceMatch || name.includes(query);
        let matches = 0;
        for (const { row, text } of rows) {
          row.hidden = !groupAllowed || (!categoryMatch && !text.includes(query));
          if (!row.hidden) matches++;
        }
        group.hidden = matches === 0;
        sourceCount += matches;
        total += rows.length;
      }
      section.hidden = !groupAllowed || sourceCount === 0;
      badge.textContent = sourceCount + (sourceCount === 1 ? " tag" : " tags");
      visible += sourceCount;
    }
    count.textContent = !total ? "No metadata tags found" : !visible ? "No matching tags"
      : (query || selectedGroup ? visible + " of " : "") + total + (total === 1 ? " tag" : " tags");
  };
  search.oninput();
}

function clearGPSMap() {
  document.getElementById("gps-card").hidden = true;
  document.getElementById("leaflet-map").replaceChildren();
  document.getElementById("gps-open").removeAttribute("href");
  document.getElementById("gps-coordinates").textContent = "";
}

document.getElementById("gps-copy").addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(document.getElementById("gps-coordinates").textContent);
    showToast("GPS coordinates copied.", "success", 2000);
  } catch {
    showToast("Could not copy GPS coordinates.", "warning");
  }
});

function renderGPSMap(gpsData, forceEmbed = false) {
  const preview = openStreetMapUrls(gpsData);
  if (!preview) return clearGPSMap();

  const stage = document.getElementById("leaflet-map");
  stage.replaceChildren();
  document.getElementById("gps-open").href = preview.externalUrl;
  document.getElementById("gps-coordinates").textContent = preview.formatted;
  document.getElementById("gps-card").hidden = false;

  if (!forceEmbed && typeof navigator !== "undefined" && navigator.onLine === false) {
    const offline = document.createElement("div");
    offline.className = "gps-map-offline";
    const text = document.createElement("span");
    text.textContent = "Offline — OpenStreetMap preview needs network access.";
    const retryBtn = document.createElement("button");
    retryBtn.type = "button";
    retryBtn.className = "view-btn";
    retryBtn.textContent = "Load preview";
    retryBtn.addEventListener("click", () => renderGPSMap(preview, true));
    offline.append(text, retryBtn);
    stage.append(offline);
  } else {
    const iframe = document.createElement("iframe");
    iframe.className = "gps-map-frame";
    iframe.title = `OpenStreetMap preview at ${preview.formatted}`;
    iframe.loading = "lazy";
    iframe.referrerPolicy = "no-referrer";
    iframe.setAttribute("sandbox", "allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox");
    iframe.src = preview.embedUrl;
    stage.append(iframe);
  }
}

function renderFileDigests(hashes = {}, perceptualHashes = {}) {
  const list = document.getElementById("file-digest-list");
  if (!list) return;

  list.replaceChildren();
  [
    ["MD5", hashes.md5],
    ["SHA-1", hashes.sha1],
    ["SHA-256", hashes.sha256],
    ["aHash (decoded)", perceptualHashes.ahash ?? hashes.ahash],
    ["dHash (decoded)", perceptualHashes.dhash ?? hashes.dhash],
    ["pHash (decoded)", perceptualHashes.phash ?? hashes.phash],
  ].forEach(([label, value]) => {
    const item = document.createElement("div");
    item.className = "metadata-digest-item";

    const head = document.createElement("div");
    head.className = "flex items-center justify-between gap-2";
    const term = document.createElement("dt");
    term.textContent = label;
    head.append(term);

    if (value) {
      const copyBtn = document.createElement("button");
      copyBtn.type = "button";
      copyBtn.className = "inline-copy-btn";
      copyBtn.textContent = "Copy";
      copyBtn.addEventListener("click", async () => {
        try {
          await navigator.clipboard.writeText(value);
          showToast(`${label} copied.`, "success", 2000);
        } catch {
          showToast(`Could not copy ${label}.`, "warning");
        }
      });
      head.append(copyBtn);
    }

    const description = document.createElement("dd");
    description.className = "select-all";
    description.textContent = value || "Unavailable";

    item.append(head, description);
    list.appendChild(item);
  });
}

function renderStringsRows(tbody, status, previous, next, items, total) {
  status.textContent = total ? `${stringsPage * 100 + 1}–${Math.min((stringsPage + 1) * 100, total)} of ${total}` : "No matching strings";
  previous.disabled = stringsPage === 0;
  next.disabled = (stringsPage + 1) * 100 >= total;
  const fragment = document.createDocumentFragment();
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const tr = document.createElement("tr");
    tr.className = "border-b border-white/5 text-xs font-mono";
    const isFlagged = item.marker !== null;
    const badge = isFlagged
      ? `<span class="px-1.5 py-0.5 rounded text-[10px] bg-white/10 border border-white/25 text-zinc-100 uppercase">${escapeHtml(item.marker)}</span>`
      : `<span class="text-zinc-600">-</span>`;
    tr.innerHTML = `
      <td class="py-1.5 px-3">${badge}</td>
      <td class="py-1.5 px-3">${Number.isInteger(item.offset) ? item.offset : "—"}</td>
      <td class="py-1.5 px-3 ${isFlagged ? "text-white font-semibold" : "text-zinc-400"} break-all">${escapeHtml(item.text.slice(0, 4096))}${item.text.length > 4096 ? "… " : ""}</td>
    `;
    if (Number.isInteger(item.offset)) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "case-tool-btn";
      button.textContent = item.offset;
      button.setAttribute("aria-label", `View bytes at offset ${item.offset}`);
      button.addEventListener("click", () => inspectStegOffset(item.offset));
      tr.cells[1].replaceChildren(button);
    }
    if (item.text.length > 4096) {
      const download = document.createElement("button");
      download.type = "button";
      download.textContent = "Download full string";
      download.className = "underline text-zinc-200";
      download.addEventListener("click", () => downloadFile("extracted-string.txt", item.text));
      tr.lastElementChild.appendChild(download);
    }
    fragment.appendChild(tr);
  }
  tbody.replaceChildren(fragment);
}

function renderStringsTab(stringsData) {
  stringChart(stringsData.distribution, state.currentImage?.file?.size, inspectStegOffset);
  const countEl = document.getElementById("strings-count-badge");
  const tbody = document.getElementById("strings-tbody");
  const status = document.getElementById("strings-page");
  const previous = document.getElementById("strings-prev");
  const next = document.getElementById("strings-next");
  if (!tbody) return;

  const total = stringsData.total_extracted || 0;
  if (countEl) {
    countEl.textContent = `${total} strings (${stringsData.flagged_count || 0} flagged)`;
  }

  const markers = document.getElementById("strings-jpeg-markers");
  const markerCounts = stringsData.jpeg_marker_counts;
  markers.hidden = !markerCounts;
  markers.textContent = markerCounts
    ? `JPEG marker byte sequences · ${markerCounts.soi} start (FF D8) · ${markerCounts.eoi} end (FF D9). Counts include embedded data and incidental matches.`
    : "";

  stringsPage = 0;
  if (Array.isArray(stringsData.initial_page) && stringsData.initial_page.every(item => Number.isInteger(item.offset)) && status && previous && next) {
    stringsRequestId++;
    setToolBusy("steg", false, "strings");
    renderStringsRows(tbody, status, previous, next, stringsData.initial_page, total);
    return;
  }
  searchAllStrings();
}

function searchAllStrings() {
  clearTimeout(stringsTimer);
  const tbody = document.getElementById("strings-tbody");
  const status = document.getElementById("strings-page");
  const previous = document.getElementById("strings-prev");
  const next = document.getElementById("strings-next");
  if (!tbody || !status || !previous || !next) return;
  const query = document.getElementById("strings-search-input").value;
  const kind = document.getElementById("strings-kind").value;
  const initialPage = state.currentImage?.inspection?.strings?.initial_page;
  const totalExtracted = state.currentImage?.inspection?.strings?.total_extracted || 0;
  if (stringsPage === 0 && !kind && !query.trim() && Array.isArray(initialPage) && initialPage.every(item => Number.isInteger(item.offset))) {
    stringsRequestId++;
    setToolBusy("steg", false, "strings");
    renderStringsRows(tbody, status, previous, next, initialPage, totalExtracted);
    return;
  }
  tbody.replaceChildren();
  previous.disabled = true;
  next.disabled = true;
  const file = state.currentImage?.file;
  if (!file) { status.textContent = "No strings"; return; }
  const requestId = ++stringsRequestId;
  status.textContent = "Searching strings…";
  if (!stringsWorker) {
    stringsWorker = new Worker(new URL("./local-inspector.worker.js", import.meta.url), { type: "module" });
  }
  const worker = stringsWorker;
  setToolBusy("steg", true, "strings", ["steg-tab-embedded"]);
  worker.onmessage = ({ data }) => {
    if (stringsWorker !== worker || data.requestId !== stringsRequestId) return;
    setToolBusy("steg", false, "strings");
    if (data.type !== "strings-result") {
      status.textContent = data.message || "Could not search strings.";
      return;
    }
    renderStringsRows(tbody, status, previous, next, data.items, data.total);
  };
  worker.onerror = () => {
    worker.terminate();
    if (stringsWorker === worker) {
      stringsWorker = null;
      setToolBusy("steg", false, "strings");
      status.textContent = "Could not search strings.";
    }
  };
  worker.postMessage({ type: "search-strings", requestId, fileId: state.currentImage.id, file, query, kind, page: stringsPage });
}

let renderPortableExport;

function renderExportTab(results) {
  const pre = document.getElementById("markdown-report-view");
  const hasReport = Boolean(results?.summary_md);
  if (pre) pre.textContent = hasReport
    ? results.summary_md
    : "The report appears after an image is opened and analysis results are available.";

  const downloadMdBtn = document.getElementById("btn-download-md");
  if (downloadMdBtn) {
    downloadMdBtn.disabled = !hasReport;
    downloadMdBtn.onclick = hasReport ? () => downloadFile(`${results.image_name}_forensics_report.md`, results.summary_md) : null;
  }

  const downloadTxtBtn = document.getElementById("btn-download-txt");
  downloadTxtBtn.disabled = !hasReport;
  downloadTxtBtn.onclick = hasReport ? () => {
    downloadFile(`${results.image_name}_forensics_report.txt`, results.summary_txt);
  } : null;

  const copyMdBtn = document.getElementById("btn-copy-md-report");
  if (copyMdBtn) {
    copyMdBtn.disabled = !hasReport;
    copyMdBtn.onclick = hasReport ? async () => {
      try {
        await navigator.clipboard.writeText(results.summary_md);
        showToast("Markdown report copied.", "success", 2500);
      } catch {
        showToast("Could not copy report.", "warning");
      }
    } : null;
  }

  const downloadJsonBtn = document.getElementById("btn-download-json");
  if (downloadJsonBtn) {
    downloadJsonBtn.disabled = !hasReport;
    downloadJsonBtn.onclick = hasReport ? () => downloadFile(`${results.image_name}_forensics_report.json`, JSON.stringify(results.report, null, 2)) : null;
  }
  const technique = document.getElementById("export-technique");
  const techniqueDownload = document.getElementById("btn-download-technique");
  const selected = technique.value;
  const analyses = results?.report?.analyses ?? {};
  const entries = Object.entries(analyses);
  technique.replaceChildren(...entries.map(([key, entry]) => new Option(entry.label, key)));
  if (Object.hasOwn(analyses, selected)) technique.value = selected;
  technique.disabled = techniqueDownload.disabled = !entries.length;
  techniqueDownload.onclick = entries.length ? () => {
    const key = technique.value;
    const report = { ...results.report, analyses: { [key]: analyses[key] } };
    delete report.triage;
    delete report.steganography;
    downloadFile(`${results.image_name}_${key}.json`, JSON.stringify(report, null, 2));
  } : null;

  renderPortableExport ??= createPortableReportControl(
    document.getElementById("btn-download-portable"),
    document.getElementById("portable-report-status"),
    downloadFile,
    undefined,
    renderPortablePreviews,
  );
  renderPortableExport(state.currentImage, results);

  const current = state.currentImage;
  const reference = current
    ? targetReferences(current, state.sessionImages).find(item => item.id === state.keypointReferenceId)
    : null;
  const metaCsvBtn = document.getElementById("btn-download-metadata-csv");
  if (metaCsvBtn) {
    const rawTags = current?.inspection?.metadata?.raw_tags || {};
    const parsed = metadataGroups(rawTags, { raw: state.exifRaw });
    metaCsvBtn.disabled = !current || !parsed.length;
    metaCsvBtn.onclick = !metaCsvBtn.disabled ? () => {
      const rows = parsed.flatMap(g => g.categories.flatMap(c => c.entries.map(([path, val]) => [g.title, c.title, path, val])));
      downloadCsv(imageDownloadName(current.filename, "metadata.csv"), ["Source", "Category", "Tag", "Value"], rows);
      showToast(`Exported ${rows.length} metadata row${rows.length === 1 ? "" : "s"}.`, "success", 2000);
    } : null;
  }
  const fileDetailsCsvBtn = document.getElementById("btn-download-file-details-csv");
  if (fileDetailsCsvBtn) {
    fileDetailsCsvBtn.disabled = !current || !reference;
    fileDetailsCsvBtn.onclick = !fileDetailsCsvBtn.disabled ? () => {
      const left = state.pairwiseSwap ? reference : current;
      const right = state.pairwiseSwap ? current : reference;
      const leftLabel = `${left.filename} (A)`;
      const rightLabel = `${right.filename} (B)`;
      const exportRows = [
        ...fileRows(left, right).map(([label, l, r]) => [label, l, r, "", ""]),
        ...perceptualHashRows(left, right).map(h => [
          h.label, h.targetHash ?? "", h.referenceHash ?? "", h.distance ?? "",
          h.similarity != null ? h.similarity.toFixed(1) : "",
        ]),
      ];
      downloadCsv(imageDownloadName(current.filename, "file_details_comparison.csv"),
        ["Property", leftLabel, rightLabel, "Hamming distance (bits)", "Similarity (%)"], exportRows);
      showToast("File details CSV downloaded.", "success", 2000);
    } : null;
  }
  const metaDiffCsvBtn = document.getElementById("btn-download-metadata-diff-csv");
  if (metaDiffCsvBtn) {
    metaDiffCsvBtn.disabled = !current || !reference;
    metaDiffCsvBtn.onclick = !metaDiffCsvBtn.disabled ? () => {
      const left = state.pairwiseSwap ? reference : current;
      const right = state.pairwiseSwap ? current : reference;
      const { rows } = metadataComparisonRows(left, right, { raw: state.pairwiseMetaRaw });
      const csvRows = rows.map(row => [row.source, row.category, row.path, row.status, row.targetValue ?? "", row.referenceValue ?? ""]);
      downloadCsv(imageDownloadName(current.filename, "metadata_comparison.csv"),
        ["Source", "Category", "Tag", "Status", left.filename, right.filename], csvRows);
      showToast(`Exported ${csvRows.length} metadata row${csvRows.length === 1 ? "" : "s"}.`, "success", 2000);
    } : null;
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
  const blob = new Blob([content], { type: filename.endsWith(".json") ? "application/json" : filename.endsWith(".html") ? "text/html;charset=utf-8" : filename.endsWith(".txt") ? "text/plain;charset=utf-8" : "text/markdown;charset=utf-8" });
  downloadBlob(filename, blob);
}

function downloadBlob(filename, blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function enableDialogLightDismiss(dialog) {
  if (!dialog || "closedBy" in HTMLDialogElement.prototype) return;
  dialog.addEventListener("click", (event) => {
    if (event.target !== dialog) return;
    const rect = dialog.getBoundingClientRect();
    const inside = rect.top <= event.clientY && event.clientY <= rect.top + rect.height
      && rect.left <= event.clientX && event.clientX <= rect.left + rect.width;
    if (!inside) dialog.close();
  });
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
  enableDialogLightDismiss(dialog);

  dialog?.addEventListener("close", () => {
    document.getElementById("lightbox-img").removeAttribute("src");
    document.getElementById("lightbox-download-btn").removeAttribute("href");
  });
}

function initAppInfoDialog() {
  const button = document.getElementById("btn-app-info");
  const dialog = document.getElementById("app-info-dialog");
  if (!button || !dialog) return;
  enableDialogLightDismiss(dialog);
  button.addEventListener("click", () => {
    if (!dialog.open) dialog.showModal();
  });
}

function syncExecutiveTriageToggle(triage) {
  const count = triage?.observations.length ?? 0;
  const toggle = document.getElementById("btn-toggle-findings");
  document.getElementById("triage-toggle-label").textContent = count ? `Triage (${count})` : "Triage";
  toggle.classList.toggle("has-flags", count > 0);
  if (count) toggle.setAttribute("aria-description", `${count} review flag${count === 1 ? "" : "s"}`);
  else toggle.removeAttribute("aria-description");
}

function buildTriageModuleSection(triage) {
  const image = state.currentImage;
  if (!image) return null;
  const analyses = state.analysisResults?.analyses || {};
  const extraKeys = ["keypoint-pairwise", "prnu"].filter(k => Boolean(analyses[k]));
  const keys = [...suiteKeys, ...extraKeys];
  const doneCount = keys.filter(k => analyses[k]?.status === "complete").length;

  const section = document.createElement("section");
  section.className = "triage-section";
  const header = document.createElement("div");
  header.className = "triage-section-head";
  const heading = document.createElement("h4");
  heading.textContent = "Modules";
  const progress = document.createElement("span");
  progress.className = "triage-section-meta";
  progress.textContent = `${doneCount} / ${keys.length}`;
  header.append(heading, progress);

  const list = document.createElement("div");
  list.className = "triage-module-list";
  list.setAttribute("role", "list");
  list.setAttribute("aria-label", "Module analysis status");
  for (const key of keys) {
    const entry = analyses[key];
    const running = Boolean(state.analysisJob?.runningKeys?.has(key));
    const queued = !running && Boolean(state.analysisJob?.pending?.has(key));
    const statusKey = running ? "running" : queued ? "queued" : entry?.status || "pending";
    const sweep = running && key === "jpeg-compression" ? state.analysisJob?.sweep : null;
    const statusText = running
      ? (sweep ? `Sweep ${sweep.done}/${sweep.total}` : "Running")
      : queued ? "Queued"
      : entry ? (statusLabels[entry.status] || entry.status) : "Pending";
    const obsList = !running && !queued && entry?.status === "complete" ? (entry.observations || []) : [];
    const flags = obsList.length;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `triage-module-row is-${statusKey}`;
    btn.setAttribute("role", "listitem");
    btn.dataset.triageKey = key;
    btn.dataset.triageGoto = MODULE_TAB_MAP[key] || "tab-case";
    if (key === "keypoint-pairwise" || key === "keypoint") {
      btn.dataset.triageMode = key === "keypoint-pairwise" ? "pairwise" : "copy-move";
    }
    if (flags === 1) {
      const subtab = reviewFlagSubtabs.get(obsList[0].id);
      if (subtab) btn.dataset.triageSubtab = subtab;
    }
    const dot = document.createElement("span");
    dot.className = "triage-module-dot";
    dot.setAttribute("aria-hidden", "true");
    const label = document.createElement("span");
    label.className = "triage-module-name";
    label.textContent = moduleLabels[key] || key;
    btn.append(dot, label);
    if (flags > 0) {
      const flagBadge = document.createElement("span");
      flagBadge.className = "triage-module-flag";
      flagBadge.textContent = `${flags}`;
      flagBadge.title = `${flags} review flag${flags === 1 ? "" : "s"}`;
      btn.append(flagBadge);
    }
    const meta = document.createElement("span");
    meta.className = "triage-module-meta";
    meta.textContent = !running && !queued && entry?.seconds != null && entry.status === "complete"
      ? `${entry.seconds.toFixed(2)}s`
      : statusText;
    const chevron = document.createElement("span");
    chevron.className = "triage-module-chevron";
    chevron.setAttribute("aria-hidden", "true");
    chevron.textContent = "›";
    btn.append(meta, chevron);
    btn.title = `${moduleLabels[key] || key}: ${statusText}${entry?.seconds != null && !running ? ` (${entry.seconds.toFixed(2)}s)` : ""}${flags ? ` · ${flags} flag${flags === 1 ? "" : "s"}` : ""}`;
    list.append(btn);
  }
  section.append(header, list);
  return section;
}

function buildTriageCoverageBar() {
  const analyses = state.analysisResults?.analyses || {};
  const extraKeys = ["keypoint-pairwise", "prnu"].filter(k => Boolean(analyses[k]));
  const keys = [...suiteKeys, ...extraKeys];
  const counts = { complete: 0, running: 0, queued: 0, error: 0, unavailable: 0, pending: 0 };
  for (const key of keys) {
    if (state.analysisJob?.runningKeys?.has(key)) counts.running++;
    else if (state.analysisJob?.pending?.has(key)) counts.queued++;
    else if (analyses[key]?.status === "complete") counts.complete++;
    else if (analyses[key]?.status === "error") counts.error++;
    else if (analyses[key]?.status === "unavailable") counts.unavailable++;
    else counts.pending++;
  }
  const bar = document.createElement("div");
  bar.className = "triage-coverage-bar";
  bar.setAttribute("role", "img");
  bar.setAttribute("aria-label", `${counts.complete} completed, ${counts.running} running, ${counts.queued} queued, ${counts.unavailable} unavailable, ${counts.error} failed of ${keys.length} modules`);
  for (const key of ["complete", "running", "queued", "error", "unavailable", "pending"]) {
    if (!counts[key]) continue;
    const seg = document.createElement("span");
    seg.className = `is-${key}`;
    seg.style.flexGrow = String(counts[key]);
    bar.append(seg);
  }
  return bar;
}

function patchExecutiveTriageProgress() {
  const mount = document.getElementById("executive-triage-mount");
  const badge = document.getElementById("findings-selected-badge");
  const list = mount?.querySelector(".triage-module-list");
  if (!mount || !list || !state.currentImage) {
    renderExecutiveTriage(state.analysisResults?.triage);
    return;
  }
  const activeJob = state.analysisJob;
  const triage = state.analysisResults?.triage;
  const analyses = state.analysisResults?.analyses || {};
  const count = triage?.observations.length ?? 0;
  if (badge) {
    badge.textContent = activeJob
      ? `Running ${activeJob.completed.size}/${activeJob.total}`
      : triage ? `${count} flag${count === 1 ? "" : "s"}` : "Pending";
    badge.className = `ml-2 text-[10px] px-2 py-0.5 rounded font-mono ${activeJob ? "badge-neutral" : triage ? (count ? "badge-warning" : "badge-clean") : "badge-neutral"}`;
  }
  const oldBar = mount.querySelector(".triage-coverage-bar");
  if (oldBar) oldBar.replaceWith(buildTriageCoverageBar());
  const countsRow = mount.querySelector(".triage-counts");
  if (countsRow) {
    countsRow.textContent = activeJob
      ? `Analyzing ${activeJob.completed.size}/${activeJob.total}${activeJob.sweep ? ` · JPEG sweep ${activeJob.sweep.done}/${activeJob.sweep.total}` : ""}`
      : triage ? `${triage.completed} completed · ${triage.unavailable} unavailable · ${triage.failed} failed` : "";
  }
  const note = mount.querySelector(".triage-summary .triage-note");
  if (note) {
    note.textContent = activeJob
      ? (triage ? "Updating live as modules finish." : activeJob.sweep ? `Running analyses · JPEG sweep ${activeJob.sweep.done}/${activeJob.sweep.total}` : `Running ${activeJob.completed.size} of ${activeJob.total} modules…`)
      : triage ? (count ? "Measurements support manual review and do not establish authenticity." : "No review flags raised. Edits can leave no signal these checks detect.") : "Review flags appear as analysis modules finish.";
  }
  for (const row of list.querySelectorAll(".triage-module-row")) {
    const key = row.dataset.triageKey;
    if (!key) continue;
    const entry = analyses[key];
    const running = Boolean(activeJob?.runningKeys?.has(key));
    const queued = !running && Boolean(activeJob?.pending?.has(key));
    const statusKey = running ? "running" : queued ? "queued" : entry?.status || "pending";
    const sweep = running && key === "jpeg-compression" ? activeJob?.sweep : null;
    const statusText = running
      ? (sweep ? `Sweep ${sweep.done}/${sweep.total}` : "Running")
      : queued ? "Queued"
      : entry ? (statusLabels[entry.status] || entry.status) : "Pending";
    row.className = `triage-module-row is-${statusKey}`;
    const meta = row.querySelector(".triage-module-meta");
    if (meta) {
      meta.textContent = !running && !queued && entry?.seconds != null && entry.status === "complete"
        ? `${entry.seconds.toFixed(2)}s`
        : statusText;
    }
    const flagBadge = row.querySelector(".triage-module-flag");
    if (flagBadge) flagBadge.hidden = running || queued;
  }
}

function renderExecutiveTriage(triage) {
  const mount = document.getElementById("executive-triage-mount");
  const badge = document.getElementById("findings-selected-badge");
  if (!mount) return;
  const focusedKey = mount.contains(document.activeElement) ? document.activeElement?.dataset?.triageKey : null;
  const restoreTriageFocus = () => {
    if (!focusedKey) return;
    mount.querySelector(`.triage-module-row[data-triage-key="${CSS.escape(focusedKey)}"]`)?.focus({ preventScroll: true });
  };
  const count = triage?.observations.length ?? 0;
  syncExecutiveTriageToggle(triage);

  if (!state.currentImage) {
    if (badge) {
      badge.textContent = "No target";
      badge.className = "ml-2 text-[10px] px-2 py-0.5 rounded font-mono badge-neutral";
    }
    mount.innerHTML = `<div class="triage-empty">Open an image to populate review flags and module status.</div>`;
    return;
  }

  const activeJob = state.analysisJob;
  if (!triage) {
    if (badge) {
      badge.textContent = activeJob ? `Running ${activeJob.completed.size}/${activeJob.total}` : "Pending";
      badge.className = "ml-2 text-[10px] px-2 py-0.5 rounded font-mono badge-neutral";
    }
    mount.replaceChildren();
    const summary = document.createElement("div");
    summary.className = "triage-summary";
    summary.append(buildTriageCoverageBar());
    const note = document.createElement("p");
    note.className = "triage-note";
    note.textContent = activeJob
      ? (activeJob.sweep ? `Running analyses · JPEG sweep ${activeJob.sweep.done}/${activeJob.sweep.total}` : `Running ${activeJob.completed.size} of ${activeJob.total} modules…`)
      : "Review flags appear as analysis modules finish.";
    summary.append(note);
    mount.append(summary);
    const modulesSection = buildTriageModuleSection(null);
    if (modulesSection) mount.append(modulesSection);
    return;
  }

  if (badge) {
    badge.textContent = activeJob
      ? `Running ${activeJob.completed.size}/${activeJob.total}`
      : `${count} flag${count === 1 ? "" : "s"}`;
    badge.className = `ml-2 text-[10px] px-2 py-0.5 rounded font-mono ${activeJob ? "badge-neutral" : count ? "badge-warning" : "badge-clean"}`;
  }
  const toolToTab = {
    [moduleLabels.metadata]: { tab: "tab-metadata" },
    [moduleLabels.ela]: { tab: "tab-ela" },
    [moduleLabels.statistical]: { tab: "tab-statistical" },
    [moduleLabels["jpeg-compression"]]: { tab: "tab-jpeg-compression" },
    [moduleLabels.keypoint]: { tab: "tab-keypoint", mode: "copy-move" },
    [moduleLabels["keypoint-pairwise"]]: { tab: "tab-keypoint", mode: "pairwise" },
    [moduleLabels.prnu]: { tab: "tab-prnu" },
    [moduleLabels.shadow]: { tab: "tab-shadow" },
  };

  mount.replaceChildren();
  const summary = document.createElement("div");
  summary.className = "triage-summary";
  summary.append(buildTriageCoverageBar());
  const countsRow = document.createElement("div");
  countsRow.className = "triage-counts";
  countsRow.textContent = activeJob
    ? `Analyzing ${activeJob.completed.size}/${activeJob.total}${activeJob.sweep ? ` · JPEG sweep ${activeJob.sweep.done}/${activeJob.sweep.total}` : ""}`
    : `${triage.completed} completed · ${triage.unavailable} unavailable · ${triage.failed} failed`;
  const disclaimer = document.createElement("p");
  disclaimer.className = "triage-note";
  disclaimer.textContent = activeJob
    ? "Updating live as modules finish."
    : count
      ? "Measurements support manual review and do not establish authenticity."
      : "No review flags raised. Edits can leave no signal these checks detect.";
  summary.append(countsRow, disclaimer);
  mount.append(summary);

  if (count) {
    const flagsSection = document.createElement("section");
    flagsSection.className = "triage-section";
    flagsSection.innerHTML = `
      <div class="triage-section-head">
        <h4>Review flags</h4>
        <span class="triage-section-meta">${count}</span>
      </div>
      <ul class="triage-flags-list">
        ${triage.observations.map(({ id, label, description, tool }) => {
          const subtab = reviewFlagSubtabs.get(id);
          const subtabLabel = subtab && document.getElementById(subtab)?.firstChild?.textContent.trim();
          const dest = toolToTab[tool];
          return `
            <li class="triage-flag-card">
              <div class="triage-flag-head">
                <span class="triage-flag-title">${escapeHtml(label)}</span>
                ${tool ? `<span class="triage-flag-tool">${escapeHtml(tool)}</span>` : ""}
              </div>
              <p class="triage-flag-desc">${escapeHtml(description)}</p>
              ${dest ? `<button type="button" class="triage-flag-action" data-triage-goto="${dest.tab}" ${subtab ? `data-triage-subtab="${subtab}"` : ""} ${dest.mode ? `data-triage-mode="${dest.mode}"` : ""}>${subtabLabel ? `Inspect ${escapeHtml(subtabLabel)}` : "Open module"}</button>` : ""}
            </li>`;
        }).join("")}
      </ul>
    `;
    mount.append(flagsSection);
  }

  const modulesSection = buildTriageModuleSection(triage);
  if (modulesSection) mount.append(modulesSection);
  restoreTriageFocus();
}
