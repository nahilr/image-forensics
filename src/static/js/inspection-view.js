import { bindOptions, resetInspectionOptions } from "./inspection-options.js";
// Display-only geometry. Never resize the source canvas or write into image data.
const views = new WeakMap();
const byRoot = new WeakMap();

const preferences = new Map();
// Gallery cards may be recreated as other workers finish. Retain the focus
// point for the current target only, never in persistent storage.
const centers = new Map();
let targetId = null;
let zoom = 0; // Fit is recalculated for each viewport.

function layoutVisibleViews() {
  for (const root of document.querySelectorAll(".inspection-view")) {
    if (root.clientWidth) byRoot.get(root)?.layout();
  }
}

export function setInspectionTarget(id) {
  resetInspectionOptions();
  targetId = id;
  zoom = id ? readZoom(id) : 0;
  centers.clear();
  for (const root of document.querySelectorAll(".inspection-view")) {
    const view = byRoot.get(root);
    if (view) {
      view.cx = view.cy = 0.5;
      view.clearRegion();
      view.resetOptions();
    }
  }
  layoutVisibleViews();
}

export function clearInspectionTargets(images) {
  setInspectionTarget(null);
  preferences.clear();
  for (const { id } of images) forgetInspectionTarget(id);
}

export function forgetInspectionTarget(id) {
  preferences.delete(id);
  try { localStorage.removeItem(prefix + id); } catch { /* Storage may be blocked. */ }
}
const clamp = (n, low, high) => Math.max(low, Math.min(high,n));
const prefix = "studio.zoom.image.";

function readZoom(key) {
  if (preferences.has(key)) return preferences.get(key);
  try {
    const value = Number(localStorage.getItem(prefix + key));
    if (value > 0 && value <= 64) return value;
  } catch { /* Storage may be blocked. Keep the in-memory preference. */ }
  return 0;
}

export function inspectionView(media, key = media.id) {
  if (!views.has(media)) views.set(media,new InspectionView(media,key));
  return views.get(media);
}

export function magnifierLayout(width, height, x, y) {
  const margin = 6, clearance = 20;
  const size = Math.max(1, Math.floor(Math.min(196, Math.min(width, height) - 2 * margin,
    Math.max(width, height) / 2 - clearance - margin)));
  // Measure from the circular rim, not the corner of its bounding box.
  const radius = size / 2;
  const distance = radius + clearance;
  const diagonal = distance / Math.SQRT2;
  const offset = (pos, extent, step) => {
    const min = radius + margin, max = extent - min;
    if (pos + step <= max) return Math.max(min, pos + step);
    if (pos - step >= min) return Math.min(max, pos - step);
    return pos <= extent / 2 ? max : min;
  };
  // When the shorter axis is cramped, leave extra room on the longer axis.
  const remaining = delta => Math.max(diagonal, Math.sqrt(Math.max(0, distance ** 2 - delta ** 2)));
  const dx = width >= height ? remaining(offset(y, height, diagonal) - y) : diagonal;
  const dy = height > width ? remaining(offset(x, width, diagonal) - x) : diagonal;
  const left = offset(x, width, dx) - radius;
  const top = offset(y, height, dy) - radius;
  return { size, left, top };
}

class InspectionView {
  constructor(media,key) {
    this.media = media;
    this.key = key;
    [this.cx,this.cy] = centers.get(key) ?? [0.5,0.5];
    const host = media.closest(".evidence-card-preview, .canvas-wrapper") || media;
    const root = this.root = document.createElement("div");
    root.className = "inspection-view";
    root.innerHTML = `
      <div class="inspection-tools" role="group" aria-label="Image view">
        <div class="zoom-stepper" role="group" aria-label="Zoom">
          <button class="view-btn" type="button" data-view="out" aria-label="Zoom out" title="Zoom out (−)">
            <svg aria-hidden="true" viewBox="0 0 24 24"><path d="M5 12h14"/></svg>
          </button>
          <label class="inspection-scale" title="Enter zoom percentage (1–6400)"><input type="number" min="1" max="6400" step="any" aria-label="Zoom percentage">%</label>
          <button class="view-btn" type="button" data-view="in" aria-label="Zoom in" title="Zoom in (+)">
            <svg aria-hidden="true" viewBox="0 0 24 24"><path d="M5 12h14M12 5v14"/></svg>
          </button>
        </div>
        <button class="view-btn" type="button" data-view="fit" aria-label="Fit image to viewport" title="Fit image to viewport (F)">
          <svg aria-hidden="true" viewBox="0 0 24 24"><path d="M8 4H4v4m12-4h4v4M4 16v4h4m12-4v4h-4"/><rect x="8" y="9" width="8" height="6" rx="1"/></svg>
          <span>Fit</span>
        </button>
        <button class="view-btn" type="button" data-view="actual" title="One image pixel per CSS pixel (1 when focused)">1:1</button>
        <div class="lens-control">
          <button class="view-btn" type="button" data-view="lens" aria-label="Lens" aria-pressed="false" title="Magnify under the pointer (M · Scroll to change magnification)">
            <svg aria-hidden="true" viewBox="0 0 24 24"><circle cx="10" cy="10" r="6.5"/><path d="m15 15 6 6M7 10h6m-3-3v6"/></svg>
            <span>Lens</span>
          </button>
          <button hidden type="button" class="lens-value" aria-label="Change lens magnification, 4×" title="Change lens magnification">
            <svg aria-hidden="true" viewBox="0 0 12 12"><path d="m2 4 4 4 4-4"/></svg>
          </button>
          <div popover="auto" class="lens-levels" role="group" aria-label="Lens magnification">
            ${[2,4,8,16,32,64].map(level => `<button type="button" data-level="${level}" aria-pressed="${level === 4}">${level}×</button>`).join("")}
          </div>
        </div>
      </div>
      <div class="inspection-port" tabindex="0" role="group" aria-label="Image viewport. Plus or minus to zoom, arrows to pan.">
        <div class="inspection-frame"></div>
        <div class="inspection-loupe" hidden aria-hidden="true">
          <svg class="magnifier-point" width="15" height="15" viewBox="0 0 15 15" fill="none">
            <circle cx="7.5" cy="7.5" r="5.5" stroke="black" stroke-opacity=".75" stroke-width="4"/>
            <circle cx="7.5" cy="7.5" r="5.5" stroke="white" stroke-width="2"/>
            <path d="M6 7.5h3M7.5 6v3" stroke="white"/>
          </svg>
          <div class="magnifier-lens">
            <canvas class="inspection-lens"></canvas>
            <div class="magnifier-crosshair"></div>
          </div>
        </div>
      </div>`;
    byRoot.set(root,this);
    this.tools = root.querySelector(".inspection-tools");
    this.tools.remove();
    this.frame = root.querySelector(".inspection-frame");
    const port = this.port = root.querySelector(".inspection-port");
    this.loupe = root.querySelector(".inspection-loupe");
    this.point = this.loupe.querySelector(".magnifier-point");
    this.lens = this.loupe.querySelector("canvas");
    port.title = "Alt + wheel to zoom at pointer · Drag to pan";
    const percent = this.scaleText = this.tools.querySelector(".inspection-scale input");
    percent.onfocus = () => percent.select();
    percent.onkeydown = event => {
      if (event.key === "Escape") percent.value = percent.defaultValue;
      if (event.key === "Enter" || event.key === "Escape") {
        event.preventDefault();
        percent.blur();
      }
    };
    percent.onblur = () => {
      if (percent.value && percent.value !== percent.defaultValue) this.changeZoom(clamp(percent.valueAsNumber,1,6400)/100);
      percent.value = percent.defaultValue;
    };
    host.before(root);
    this.frame.append(host);
    media.draggable = false;
    const lensButton = this.tools.querySelector('[data-view="lens"]');
    this.lensLevel = 4;
    const lensLabel = lensButton.querySelector("span");
    const value = this.tools.querySelector(".lens-value");
    const levels = this.tools.querySelector(".lens-levels");
    if (key === "magnifier-canvas") lensButton.parentElement.remove();
    value.popoverTargetElement = levels;
    levels.addEventListener("beforetoggle", event => {
      if (event.newState !== "open") return;
      const anchor = value.getBoundingClientRect();
      levels.style.left = clamp(anchor.right - 184, 8, window.innerWidth - 192) + "px";
      levels.style.top = anchor.bottom + 6 + "px";
    });
    const setLevel = choice => {
      if (!choice) return;
      this.lensLevel = Number(choice.dataset.level);
      lensLabel.textContent = choice.textContent;
      value.setAttribute("aria-label", "Change lens magnification, " + choice.textContent);
      for (const button of levels.children) button.setAttribute("aria-pressed", String(button === choice));
      if (!this.loupe.hidden) this.drawLens(this.lensX, this.lensY);
    };
    levels.onclick = event => {
      setLevel(event.target.closest("[data-level]"));
      levels.hidePopover();
      value.focus({preventScroll:true});
    };
    this.tools.onclick = event => {
      const action = event.target.closest("[data-view]")?.dataset.view;
      if (action === "lens") {
        this.magnify = !this.magnify;
        lensButton.setAttribute("aria-pressed",String(this.magnify));
        if (levels.matches(":popover-open")) levels.hidePopover();
        value.hidden = !this.magnify;
        lensLabel.textContent = this.magnify ? this.lensLevel+"×" : "Lens";
        port.classList.toggle("with-lens",this.magnify);
        this.loupe.hidden = true;
        // M can enable the lens without a pointermove to paint the first frame.
        if (this.magnify && this.hoverPoint && port.matches(":hover")) {
          const rect = port.getBoundingClientRect();
          this.drawLens(this.hoverPoint.x - rect.left, this.hoverPoint.y - rect.top);
        }
      } else if (action) this.changeZoom(action);
    };
    port.onkeydown = event => {
      if (event.target !== port) return;
      const command = {"+":"in","=":"in","-":"out","0":"fit","1":"actual"}[event.key];
      const motion = {ArrowLeft:[-48,0],ArrowRight:[48,0],ArrowUp:[0,-48],ArrowDown:[0,48]}[event.key];
      if (!command && !motion) return;
      event.preventDefault();
      if (command) this.changeZoom(command);
      else this.pan(...motion);
    };
    port.addEventListener("wheel",event => {
      if (!event.deltaY || event.ctrlKey || event.shiftKey) return;
      if (!event.altKey && (this.magnify || this.scrollMagnifier)) {
        event.preventDefault();
        const direction = Math.sign(-event.deltaY);
        if (this.scrollMagnifier) this.scrollMagnifier(direction);
        else setLevel(levels.children[clamp(Math.log2(this.lensLevel)-1+direction,0,levels.children.length-1)]);
        return;
      }
      if (!event.altKey) return;
      event.preventDefault();
      const rect = port.getBoundingClientRect();
      this.changeZoom(event.deltaY < 0 ? "in" : "out",event.clientX-rect.left,event.clientY-rect.top);
    },{passive:false});
    port.addEventListener("pointerenter", () => {
      if (levels.matches(":popover-open")) levels.hidePopover();
      this.activate();
    });
    port.addEventListener("focusin", () => this.activate());
    bindOptions(this);
    this.bindPointer();
    const layout = () => {
      root.hidden = media.hidden || host.classList.contains("hidden") ||
        (media instanceof HTMLImageElement && !media.hasAttribute("src"));
      this.layout();
    };
    const observer = new MutationObserver(layout);
    observer.observe(media,{attributes:true,attributeFilter:["width","height","hidden","src","data-comparable"]});
    if (host !== media) observer.observe(host,{attributes:true,attributeFilter:["class"]});
    media.addEventListener("load",layout);
    new ResizeObserver(layout).observe(port);
    layout();
  }

  activate() {
    const workspace = this.root.closest(".studio-view, .evidence-lightbox");
    if (!workspace || !this.port.clientWidth) return;
    const slot = workspace.querySelector(".inspection-slot");
    if (slot.firstChild === this.tools) return;
    slot.replaceChildren(this.tools);
    workspace.querySelector(".options-slot")?.replaceChildren(this.optionsButton);
  }

  layout() {
    this._flushPan?.();
    const {media,port,frame} = this;
    const w = media.naturalWidth ?? media.width, h = media.naturalHeight ?? media.height;
    const pw = port.clientWidth, ph = port.clientHeight;
    if (!pw || !ph || !w || !h) {
      // A gallery can be rebuilt while another output is already visible.
      const workspace = this.tools.closest(".studio-view, .evidence-lightbox");
      this.tools.remove();
      if (this.optionsButton.parentElement !== this.tools) this.optionsButton.remove();
      if (workspace) {
        const next = [...workspace.querySelectorAll(".inspection-view")]
          .find(root => root !== this.root && root.clientWidth);
        byRoot.get(next)?.activate();
      }
      return;
    }
    if (!this.tools.isConnected) this.activate();
    this.aligned = media.dataset.comparable === "true" || media.id === "pca-preview-image" || media.id === "magnifier-canvas";
    [this.cx,this.cy] = centers.get(this.aligned ? "target" : this.key) ?? [0.5,0.5];
    this.fit = Math.min(pw/w,ph/h,64);
    this.scale = zoom || this.fit;
    frame.classList.toggle("pixel-grid",this.grid.checked && this.scale >= 8);
    frame.style.setProperty("--grid-step",this.scale+"px");
    this.width = w*this.scale;
    this.height = h*this.scale;
    this._portW = pw;
    this._portH = ph;
    const origin = (size,space,center) => size <= space ? (space-size)/2 : clamp(space/2-center*size,space-size,0);
    this.x = origin(this.width,pw,this.cx);
    this.y = origin(this.height,ph,this.cy);
    this.cx = (pw/2-this.x)/this.width;
    this.cy = (ph/2-this.y)/this.height;

    Object.assign(frame.style,{width:this.width+"px",height:this.height+"px",left:this.x+"px",top:this.y+"px"});
    frame.classList.toggle("pixelated",this.scale > 1);
    port.classList.toggle("can-pan",this.width > pw+0.01 || this.height > ph+0.01);
    this.scaleText.defaultValue = String(Number((this.scale*100).toFixed(2)));
    if (document.activeElement !== this.scaleText) this.scaleText.value = this.scaleText.defaultValue;
    const btns = (this._viewBtns ??= {
      actual: this.tools.querySelector('[data-view="actual"]'),
      fit: this.tools.querySelector('[data-view="fit"]'),
      in: this.tools.querySelector('[data-view="in"]'),
      out: this.tools.querySelector('[data-view="out"]'),
    });
    btns.actual.setAttribute("aria-pressed",String(zoom === 1));
    btns.fit.setAttribute("aria-pressed",String(!zoom));
    btns.in.disabled = this.scale >= 64;
    btns.out.disabled = this.scale <= Math.min(this.fit,0.01);
    this.slider?.layout();
    if (this.onLayout) this.onLayout();
    else this.loupe.hidden = true;
  }

  rememberCenter() {
    centers.set(this.aligned ? "target" : this.key,[this.cx,this.cy]);
  }

  highlightRegion({ x, y, width, height }) {
    const imageWidth = this.media.naturalWidth ?? this.media.width;
    const imageHeight = this.media.naturalHeight ?? this.media.height;
    if (!imageWidth || !imageHeight || x >= imageWidth || y >= imageHeight) return;
    width = Math.min(width, imageWidth - x);
    height = Math.min(height, imageHeight - y);
    if (!this.regionOutline) {
      this.regionOutline = document.createElement("div");
      this.regionOutline.className = "inspection-region-outline";
      this.regionOutline.setAttribute("aria-hidden", "true");
      this.frame.append(this.regionOutline);
    }
    Object.assign(this.regionOutline.style, {
      left: `${100 * x / imageWidth}%`, top: `${100 * y / imageHeight}%`,
      width: `${100 * width / imageWidth}%`, height: `${100 * height / imageHeight}%`,
    });
    this.cx = (x + width / 2) / imageWidth;
    this.cy = (y + height / 2) / imageHeight;
    this.rememberCenter();
    this.layout();
    this.port.scrollIntoView({ block: "nearest" });
  }

  clearRegion() {
    this.regionOutline?.remove();
    this.regionOutline = null;
  }

  changeZoom(action,px=this.port.clientWidth/2,py=this.port.clientHeight/2) {
    if (!this.scale) return;
    this._flushPan?.();
    const next = typeof action === "number" ? action : action === "fit" ? 0 : action === "actual" ? 1 :
      clamp(this.scale * (action === "in" ? 1.5 : 1/1.5),Math.min(this.fit,0.01),64);
    const ratio = next/this.scale;
    this.cx = next ? (px-this.x+(this.port.clientWidth/2-px)/ratio)/this.width : 0.5;
    this.cy = next ? (py-this.y+(this.port.clientHeight/2-py)/ratio)/this.height : 0.5;
    this.rememberCenter();
    zoom = next;
    if (targetId) {
      preferences.set(targetId,next);
      try { localStorage.setItem(prefix+targetId,String(next)); } catch { /* session only */ }
    }
    layoutVisibleViews();
  }

  updatePosition() {
    const pw = this._portW || this.port.clientWidth;
    const ph = this._portH || this.port.clientHeight;
    if (!pw || !ph || !this.width || !this.height) return;
    const origin = (size, space, center) => size <= space ? (space - size) / 2 : clamp(space / 2 - center * size, space - size, 0);
    this.x = origin(this.width, pw, this.cx);
    this.y = origin(this.height, ph, this.cy);
    this.cx = (pw / 2 - this.x) / this.width;
    this.cy = (ph / 2 - this.y) / this.height;
    this.frame.style.left = this.x + "px";
    this.frame.style.top = this.y + "px";
    this.slider?.layout();
    if (this.onLayout) this.onLayout();
    else this.loupe.hidden = true;
  }

  pan(dx,dy) {
    if (!this.width) return;
    this.cx = clamp(this.cx + dx/this.width,0,1);
    this.cy = clamp(this.cy + dy/this.height,0,1);
    this.rememberCenter();
    this.updatePosition();
    if (!this.aligned && !this.key) return;
    for (const root of document.querySelectorAll(".inspection-view")) {
      const sibling = byRoot.get(root);
      if (!sibling || sibling === this || !root.clientWidth) continue;
      if ((this.aligned && sibling.aligned) || (this.key && sibling.key === this.key)) {
        sibling.cx = this.cx;
        sibling.cy = this.cy;
        sibling.updatePosition();
      }
    }
  }

  bindPointer() {
    const {port} = this;
    let drag, moved = false;
    let lensRaf = 0, pendingLensX = 0, pendingLensY = 0;
    let panRaf = 0, pendingPanDx = 0, pendingPanDy = 0;
    let hoverRect = null;
    const flushPan = () => {
      if (!panRaf) return;
      cancelAnimationFrame(panRaf);
      panRaf = 0;
      const pdx = pendingPanDx, pdy = pendingPanDy;
      pendingPanDx = 0;
      pendingPanDy = 0;
      if (pdx || pdy) this.pan(pdx, pdy);
    };
    this._flushPan = flushPan;
    port.addEventListener("pointerenter", () => {
      if (this.magnify) hoverRect = port.getBoundingClientRect();
    });
    port.onpointerdown = event => {
      if (!event.isPrimary || event.button !== 0) return;
      moved = false;
      const split = this.slider && !this.slider.overlay && (this.slider.line.contains(event.target) || (!this.magnify && !port.classList.contains("can-pan")));
      if (!split && !port.classList.contains("can-pan") && !this.magnify) return;
      drag = {x:event.clientX,y:event.clientY,split,rect:port.getBoundingClientRect()};
      if (split || this.magnify) port.onpointermove(event);
    };
    port.onpointermove = event => {
      if (!event.isPrimary || !this.width) return;
      if (event.pointerType !== "touch") this.hoverPoint = {x:event.clientX, y:event.clientY};
      const rect = drag?.rect ?? hoverRect ?? (hoverRect = port.getBoundingClientRect());
      const x = event.clientX-rect.left, y = event.clientY-rect.top;
      if (drag && event.buttons) {
        const dx = drag.x-event.clientX, dy = drag.y-event.clientY;
        if (drag.split && this.slider) {
          this.slider.setPosition(100*(x-this.slider.start)/this.slider.span);
        } else if (!this.magnify && (moved || Math.hypot(dx,dy)>3)) {
          pendingPanDx += dx;
          pendingPanDy += dy;
          if (!panRaf) {
            panRaf = requestAnimationFrame(() => {
              panRaf = 0;
              const pdx = pendingPanDx, pdy = pendingPanDy;
              pendingPanDx = 0;
              pendingPanDy = 0;
              if (pdx || pdy) this.pan(pdx, pdy);
            });
          }
          drag.x = event.clientX;
          drag.y = event.clientY;
          moved = true;
        }
        if (drag.split) this.slider?.line.setPointerCapture(event.pointerId);
        else if (moved || this.magnify) port.setPointerCapture(event.pointerId);
      }
      if (this.magnify) {
        if (drag) {
          this.drawLens(x,y);
        } else {
          pendingLensX = x;
          pendingLensY = y;
          if (!lensRaf) {
            lensRaf = requestAnimationFrame(() => {
              lensRaf = 0;
              hoverRect = null;
              if (this.magnify) this.drawLens(pendingLensX, pendingLensY);
            });
          }
        }
      }
    };
    port.onpointerup = port.onpointercancel = () => {
      flushPan();
      drag = null;
    };
    port.onpointerleave = () => {
      this.hoverPoint = null;
      flushPan();
      if (lensRaf) { cancelAnimationFrame(lensRaf); lensRaf = 0; }
      hoverRect = null;
      if (this.magnify) this.loupe.hidden = true;
      drag = null;
    };
    port.addEventListener("click",event => {
      if (event.detail && (moved || this.magnify || this.slider)) {
        event.preventDefault();
        event.stopPropagation();
      }
    },true);
  }

  positionLoupe(px, py) {
    const { size, left, top } = magnifierLayout(this._portW, this._portH, px, py);
    this.point.style.left = px + "px";
    this.point.style.top = py + "px";
    const shell = this.lens.parentElement;
    shell.style.transform = `translate3d(${left}px,${top}px,0)`;
    if (this.lens.width !== size) {
      this.lens.width = this.lens.height = size;
      shell.style.width = shell.style.height = size + "px";
    }
    // Clear the previous crop even when the new sample falls outside the image.
    const ctx = (this.lensCtx ??= this.lens.getContext("2d"));
    ctx.clearRect(0, 0, size, size);
    this.loupe.hidden = px < 0 || py < 0 || px > this._portW || py > this._portH;
    return size;
  }

  drawLens(px,py) {
    const {slider} = this;
    this.lensX = px;
    this.lensY = py;
    const x = px-this.x, y = py-this.y;
    const size = this.positionLoupe(px, py), span = size/this.lensLevel;
    if (x<0 || x>=this.width || y<0 || y>=this.height) return;
    const flash = this.original && !this.original.hidden;
    const source = flash ? this.original : slider && !slider.overlay && px<slider.edge ? slider.original : this.media;
    if (source instanceof HTMLImageElement && !source.naturalWidth) { this.loupe.hidden = true; return; }
    const ctx = this.lensCtx;
    const sx = (source.naturalWidth ?? source.width)/this.width;
    const sy = (source.naturalHeight ?? source.height)/this.height;

    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(source,(x-span/2)*sx,(y-span/2)*sy,span*sx,span*sy,0,0,size,size);
    if (!flash && slider?.overlay && slider.original.naturalWidth) {
      const ox = slider.original.naturalWidth / this.width;
      const oy = slider.original.naturalHeight / this.height;
      ctx.globalAlpha = (100 - slider.opacity) / 100;
      ctx.drawImage(slider.original, (x-span/2)*ox, (y-span/2)*oy, span*ox, span*oy, 0, 0, size, size);
      ctx.globalAlpha = 1;
    }
  }
}
