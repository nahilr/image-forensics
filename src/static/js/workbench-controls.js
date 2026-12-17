export function rememberTab(key, value) {
  try { localStorage.setItem("studio.tab." + key, value); } catch { /* session only */ }
}
export function lastTab(key) {
  try { return localStorage.getItem("studio.tab." + key); } catch { return null; }
}

function notify(input) {
  input.dispatchEvent(new Event("input", {bubbles:true}));
  input.dispatchEvent(new Event("change", {bubbles:true}));
}

function editRange(range) {
  const output = range.id ? document.querySelector('output[for="'+range.id+'"]') ||
    document.getElementById(range.id.replace(/-slider$/, "-val")) : range.nextElementSibling;
  if (!output || output === range) return;
  range.title = "Double-click to reset";
  range.addEventListener("dblclick", () => {
    if (range.disabled) return;
    range.value = range.defaultValue;
    notify(range);
  });
  output.tabIndex = 0;
  output.role = "button";
  output.classList.add("editable-value");
  output.title = "Edit value ("+range.min+" to "+range.max+")";
  function edit() {
    if (range.disabled || output.hidden) return;
    const editor = document.createElement("input");
    editor.type = "number";
    editor.className = "value-editor";
    editor.setAttribute("aria-label",range.getAttribute("aria-label") || range.labels?.[0]?.textContent || "Slider value");
    for (const key of ["min","max","step","value"]) editor[key] = range[key];
    output.hidden = true;
    output.after(editor);
    editor.focus();
    editor.select();
    editor.onkeydown = e => {
      if (e.key === "Escape" || e.key === "Enter") {
        e.preventDefault();
        e.stopPropagation();
        if (e.key === "Escape") editor.value = "";
        editor.blur();
        output.focus();
      }
    };
    editor.onblur = () => {
      if (editor.value && editor.value !== range.value) {
        range.value = editor.value;
        notify(range);
      }
      editor.remove();
      output.hidden = false;
    };
  }
  output.onclick = edit;
  output.onkeydown = e => {
    if (e.key === "Enter" || e.key === " ") { e.preventDefault(); edit(); }
  };
}

function baseline(input) {
  if (input.type === "checkbox" || input.type === "radio") return input.defaultChecked;
  if (input.tagName === "SELECT") return [...input.options].find(o => o.defaultSelected)?.value ?? input.options[0]?.value;
  return input.defaultValue;
}
function setting(input) {
  return typeof baseline(input) === "boolean" ? "checked" : "value";
}
function changed(input) {
  if (input.tagName === "SELECT" && !input.options.length) return false;
  if (input.type === "radio" && !input.checked) return false;
  if (input.id === "ela-scale-slider" && document.getElementById("ela-auto-gain").checked) return false;
  const current = input[setting(input)];
  const base = baseline(input);
  if ((input.type === "range" || input.type === "number") && current !== "" && base !== "") {
    return Number(current) !== Number(base);
  }
  return current !== base;
}

export function refreshSettings(scope = document) {
  for (const input of scope.querySelectorAll(".tracked-setting")) {
    input.classList.toggle("setting-changed",changed(input));
  }
  for (const reset of scope.querySelectorAll(".reset-settings")) {
    reset.disabled = !reset.closest(".dock-card, #steg-planes").querySelector(".setting-changed, [data-zoom].active:not([data-zoom='4'])");
  }
}

export function bindReset(card) {
  const inputs = [...card.querySelectorAll('input:is([type=range],[type=checkbox],[type=number],[type=radio]), select:not(#keypoint-reference-select)')];
  if (!inputs.length) return;
  for (const input of inputs) input.classList.add("tracked-setting");
  const reset = document.createElement("button");
  reset.type = "button";
  reset.disabled = true;
  reset.className = "reset-settings view-btn";
  reset.title = "Reset settings";
  reset.setAttribute("aria-label",reset.title);
  reset.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 11a9 9 0 1 1 2 7M3 4v7h7"/></svg>';
  const heading = card.querySelector(":scope > .dock-card-header, :scope > summary");
  if (heading) heading.append(reset);
  else card.prepend(reset);
  reset.onclick = e => {
    e.preventDefault();
    const auto = card.querySelector("#ela-auto-gain");
    // Apply dependent toggles last, so resetting gain cannot turn auto gain off.
    const updates = [];
    for (const input of inputs) {
      if (input.type === "radio" && !input.defaultChecked) continue;
      if (changed(input)) {
        input[setting(input)] = baseline(input);
        if (!(auto && input.id === "ela-scale-slider")) updates.push(input);
      }
    }
    if (card.querySelector("[data-zoom]")) card.querySelector('[data-zoom="4"]').click();
    const pca = card.querySelector("#pca-preview-form");
    if (pca) pca.dispatchEvent(new Event("change"));
    else for (const input of updates) notify(input);
    if (auto && !auto.checked) { auto.checked = true; notify(auto); }
    refreshSettings();
  };
}

export function addCopyButton(download, media, toast) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "evidence-action copy-image";
  button.textContent = "Copy";
  button.title = "Copy output image";
  button.setAttribute("aria-label",button.title);
  download.title = "Download output (E)";
  download.before(button);
  button.onclick = async () => {
    try {
      let canvas = media;
      if (!(media instanceof HTMLCanvasElement)) {
        if (!media.naturalWidth) throw new Error();
        canvas = document.createElement("canvas");
        canvas.width = media.naturalWidth;
        canvas.height = media.naturalHeight;
        canvas.getContext("2d").drawImage(media,0,0);
      }
      const png = new Promise((resolve,reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject()));
      await navigator.clipboard.write([new ClipboardItem({"image/png":png})]);
      toast("Copied output image.", "success", 1800);
    } catch { toast("Could not copy the image. Check clipboard permission or use Download."); }
  };
}

export function initWorkbenchControls(toast) {
  for (const range of document.querySelectorAll('input[type="range"]')) {
    if (!range.hasAttribute("value")) range.defaultValue = range.value;
    editRange(range);
  }
  for (const card of document.querySelectorAll(".studio-dock .dock-card:not(.dock-description-card), #steg-planes")) bindReset(card);
  let pending;
  const refresh = () => {
    if (!pending) pending = requestAnimationFrame(() => { pending = null; refreshSettings(); });
  };
  for (const type of ["input","change","reset","click"]) {
    document.addEventListener(type, event => {
      if (event.target.closest?.(".studio-dock, #steg-planes, .output-switcher, #ela-curve-canvas, .btn-toggle-compare")) refresh();
    },true);
  }
  refreshSettings();
  for (const id of ["hud-hex","hud-coords","hud-rgb","hud-luma"]) {
    const el = document.getElementById(id);
    el.role = "button";
    el.tabIndex = 0;
    el.title = "Copy pixel value";
    el.onclick = async () => {
      try {
        await navigator.clipboard.writeText(el.textContent);
        toast("Copied pixel value.", "success", 1600);
      } catch { toast("Clipboard access unavailable."); }
    };
    el.onkeydown = e => {
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); el.click(); }
    };
  }
  for (const link of document.querySelectorAll(".evidence-card-actions :is(a[download],button[id*='download']), #steg-save-image")) {
    const media = link.closest(".evidence-card")?.querySelector(".analysis-canvas, img.evidence-card-img");
    if (media) addCopyButton(link,media,toast);
  }
  for (const toggle of document.querySelectorAll("[data-show-overlay]")) toggle.parentElement.title = "Toggle overlay (O)";
  for (const button of document.querySelectorAll("[data-zoom]")) button.title = "Scroll over the image to adjust magnification";
}
