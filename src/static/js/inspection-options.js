// Measurements use decoded target coordinates, never display pixels.
let source, holding, sharedRegion = null;
const registeredViews = new Set();
const regionListeners = new Set();

export function getSharedRegion() {
  return sharedRegion ? { ...sharedRegion } : null;
}

export function onSharedRegionChange(listener) {
  regionListeners.add(listener);
  return () => regionListeners.delete(listener);
}

function notifyRegionListeners() {
  const snapshot = getSharedRegion();
  for (const listener of regionListeners) {
    try { listener(snapshot); } catch { /* Listener errors must not break sampling. */ }
  }
}

export function resetInspectionOptions() {
  releaseOriginal();
  source = null;
  sharedRegion = null;
  for (const view of registeredViews) {
    if (!view.root.isConnected) {
      registeredViews.delete(view);
      continue;
    }
    view.boxEl && (view.boxEl.hidden = true);
    view.stats && (view.stats.hidden = true);
  }
  notifyRegionListeners();
}

export function setInspectionSource(image, pixels) { source = { image, pixels }; }

function syncSharedRegionToView(view) {
  if (!view.boxEl || !view.stats) return;
  if (!sharedRegion || !source || !view.aligned) {
    view.boxEl.hidden = true;
    view.stats.hidden = true;
    return;
  }
  place(view.boxEl, sharedRegion);
  displayStats(view, sharedRegion);
}

export function setSharedRegion(box) {
  sharedRegion = box ? { ...box } : null;
  for (const view of registeredViews) {
    if (!view.root.isConnected) {
      registeredViews.delete(view);
      continue;
    }
    syncSharedRegionToView(view);
  }
  notifyRegionListeners();
}

export function regionStats({ data, width, height }, box) {
  const bins = Array.from({ length: 3 }, () => new Uint32Array(256));
  const x0 = Math.max(0, box.x);
  const y0 = Math.max(0, box.y);
  const x1 = Math.min(width, box.x + box.width);
  const y1 = height != null ? Math.min(height, box.y + box.height) : box.y + box.height;
  let count = 0;
  for (let y = y0; y < y1; y++) {
    let i = 4 * (y * width + x0);
    for (let x = x0; x < x1; x++, i += 4) {
      if (!data[i + 3]) continue;
      count++;
      bins[0][data[i]]++;
      bins[1][data[i+1]]++;
      bins[2][data[i+2]]++;
    }
  }
  return bins.map(histogram => {
    const mean = histogram.reduce((sum,n,i) => sum + n*i, 0) / (count || 1);
    const variance = histogram.reduce((sum,n,i) => sum + n*(i-mean)**2, 0) / (count || 1);
    return { count, mean, variance, histogram };
  });
}

function showOriginal(view, show) {
  if (!source || !view.aligned) show = false;
  if (show && !view.original) {
    const original = view.original = new Image();
    original.className = "inspection-original original-flash";
    original.alt = "Original";
    original.src = source.image.src;
    view.frame.append(original);
  }
  if (view.original) view.original.hidden = !show;
  view.root.classList.toggle("show-original", show);
  if (view.magnify && !view.loupe.hidden) view.drawLens(view.lensX, view.lensY);
}

export function releaseOriginal() {
  if (holding) showOriginal(holding, false);
  holding = null;
}
export function holdOriginal(workspace, repeat) {
  if (repeat) return Boolean(holding);
  const view = workspace.querySelector(".inspection-tools")?.viewer;
  if (!view?.aligned || !source) return false;
  releaseOriginal();
  holding = view;
  showOriginal(view, true);
  return true;
}

function displayStats(view, box) {
  const results = regionStats(source.pixels, box);
  const panel = view.stats;
  panel.hidden = false;
  panel.querySelector("strong").textContent = "Original · " + box.width + " × " + box.height + " px";
  const rows = panel.querySelector("pre");
  rows.textContent = results[0].count ? "      Mean   Variance\n" + results.map(({mean,variance},i) =>
    "RGB"[i] + mean.toFixed(2).padStart(9) + variance.toFixed(2).padStart(11)).join("\n") : "Fully transparent";
  const canvas = panel.querySelector("canvas");
  const ctx = canvas.getContext("2d");
  ctx.clearRect(0,0,256,60);
  ctx.globalCompositeOperation = "lighter";
  const max = Math.max(1,...results.map(r => Math.max(...r.histogram)));
  results.forEach(({histogram},i) => {
    ctx.fillStyle = ["#ef4343","#29bd55","#3976ed"][i];
    histogram.forEach((n,x) => ctx.fillRect(x,60,1,-Math.ceil(n*60/max)));
  });
}

function place(el, box) {
  const { width, height } = source.pixels;
  Object.assign(el.style, { left: box.x/width*100+"%", top: box.y/height*100+"%",
    width: box.width/width*100+"%", height: box.height/height*100+"%" });
  el.hidden = false;
}

export function bindOptions(view) {
  const {tools, port, frame} = view;
  tools.viewer = view;
  const menu = document.createElement("div");
  menu.className = "view-options";
  menu.popover = "auto";
  menu.innerHTML = `
    <label><input type="checkbox" checked data-grid> Pixel grid at 8× zoom</label>
    <div class="aligned-tools">
      <button type="button" data-region>Measure region</button>
    </div>`;
  const toggle = document.createElement("button");
  toggle.type = "button";
  toggle.className = "view-btn";
  toggle.title = "View options";
  toggle.setAttribute("aria-label",toggle.title);
  toggle.textContent = "•••";
  toggle.popoverTargetElement = menu;
  view.optionsButton = toggle;
  tools.append(toggle,menu);
  view.grid = menu.querySelector("[data-grid]");
  view.grid.onchange = () => view.layout();
  const stats = view.stats = document.createElement("div");
  stats.className = "region-readout";
  stats.innerHTML = '<button type="button" aria-label="Close region statistics">×</button><strong></strong><pre></pre><canvas width="256" height="60" aria-label="RGB histograms"></canvas><small>Excludes fully transparent pixels</small>';
  stats.hidden = true;
  port.before(stats);
  const boxEl = view.boxEl = document.createElement("div");
  boxEl.className = "sample-box";
  boxEl.hidden = true;
  frame.append(boxEl);
  for (const existing of registeredViews) {
    if (!existing.root.isConnected) registeredViews.delete(existing);
  }
  registeredViews.add(view);
  syncSharedRegionToView(view);
  const indicator = document.createElement("span");
  indicator.className = "original-label";
  indicator.textContent = "Original";
  port.before(indicator);
  const hint = document.createElement("button");
  hint.className = "sample-hint view-btn";
  hint.type = "button";
  hint.hidden = true;
  port.before(hint);
  let start;
  function cancel() {
    start = null;
    hint.hidden = true;
    port.classList.remove("sampling");
  }
  view.clearSample = () => {
    cancel();
    setSharedRegion(null);
  };
  stats.querySelector("button").onclick = hint.onclick = view.clearSample;
  view.resetOptions = () => {
    cancel();
    boxEl.hidden = stats.hidden = true;
    view.original?.remove();
    view.original = null;
    if (menu.matches(":popover-open")) menu.hidePopover();
  };
  function begin() {
    releaseOriginal();
    menu.hidePopover();
    if (view.magnify) tools.querySelector('[data-view="lens"]').click();
    cancel();
    hint.textContent = "Drag a rectangle · Cancel ×";
    hint.hidden = false;
    view.loupe.hidden = true;
    port.classList.add("sampling");
    port.focus({preventScroll:true});
  }
  port.addEventListener("keydown", e => { if (e.key === "Escape") view.clearSample(); });
  menu.querySelector("[data-region]").onclick = begin;
  menu.addEventListener("beforetoggle", e => {
    if (e.newState !== "open") return;
    const anchor = toggle.getBoundingClientRect();
    menu.style.left = Math.max(4,anchor.right-220)+"px";
    menu.style.top = Math.max(4,Math.min(innerHeight-145,anchor.bottom+5))+"px";
    menu.querySelector(".aligned-tools").hidden = !view.aligned || !source;
  });
  function location(e) {
    const rect = frame.getBoundingClientRect();
    const pixel = (offset,size,length) => Math.max(0,Math.min(length-1, Math.floor(offset/size*length)));
    return {x:pixel(e.clientX-rect.left,rect.width,source.pixels.width),
      y:pixel(e.clientY-rect.top,rect.height,source.pixels.height)};
  }
  function sample(e) {
    if (hint.hidden || !source || !e.isPrimary) return;
    e.stopImmediatePropagation();
    if (e.type === "pointercancel") return view.clearSample();
    if (e.type === "pointerdown") {
      if (e.button || !frame.contains(e.target)) return;
      start = location(e);
      port.setPointerCapture(e.pointerId);
    }
    if (!start) return;
    const end = location(e);
    const box = { x:Math.min(start.x,end.x), y:Math.min(start.y,end.y),
      width:Math.abs(end.x-start.x)+1, height:Math.abs(end.y-start.y)+1 };
    place(boxEl,box);
    if (e.type !== "pointerup") return;
    setSharedRegion(box);
    cancel();
  }
  for (const name of ["pointerdown","pointermove","pointerup","pointercancel"]) port.addEventListener(name,sample,true);
}
