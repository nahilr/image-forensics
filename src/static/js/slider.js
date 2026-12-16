// Share the displayed output's frame. Only the original needs a second layer.
export class ComparisonSlider {
  constructor(view, url, label, split = 50) {
    this.view = view;
    this.original = new Image();
    this.original.alt = "Original";
    this.original.className = "inspection-original";
    this.original.draggable = false;
    this.original.src = url;
    this.line = document.createElement("div");
    this.line.className = "inspection-divider";
    this.handle = document.createElement("span");
    this.handle.tabIndex = 0;
    this.handle.className = "inspection-handle";
    this.handle.textContent = "↔";
    this.line.append(this.handle);
    this.handle.setAttribute("role","slider");
    this.handle.setAttribute("aria-label","Original on left, " + label + " on right");
    this.line.title = "Drag to compare. Use arrow keys for fine adjustment.";
    this.handle.addEventListener("keydown", event => {
      const step = event.shiftKey ? 10 : 1;
      const value = {ArrowLeft:this.split-step, ArrowRight:this.split+step,
        ArrowUp:this.split+step, ArrowDown:this.split-step, Home:0, End:100}[event.key];
      if (value == null) return;
      event.preventDefault();
      event.stopPropagation();
      this.setPosition(value);
    });
    view.frame.append(this.original);
    this.original.addEventListener("load", () => {
      if (view.slider === this) this.layout();
    });
    view.port.append(this.line);
    view.activate();
    view.slider = this;
    this.setPosition(split);
  }

  setOverlay(opacity) {
    this.opacity = opacity;
    this.overlay = true;
    this.line.hidden = true;
    this.layout();
  }

  setPosition(value) {
    this.split = Math.min(100, Math.max(0, Math.round(value)));
    this.handle.setAttribute("aria-valuenow", this.split);
    this.handle.setAttribute("aria-valuetext", this.split + "% original, " + (100-this.split) + "% analysis");
    this.layout();
  }

  layout() {
    const {x,y,width,height,port,media} = this.view;
    if (!width || !port.clientWidth) return;
    // Keep the handle reachable even when the image is larger than the viewport.
    this.start = Math.max(0,x);
    this.span = Math.min(width,port.clientWidth);
    this.edge = this.start + this.span * this.split / 100;
    const cut = this.edge - x;
    this.view.root.classList.toggle("original-loaded", !this.overlay && this.original.complete && this.original.naturalWidth > 0);
    if (this.overlay) {
      this.original.style.clipPath = "";
      this.original.style.opacity = (100 - this.opacity) / 100;
      media.style.removeProperty("--analysis-cut");
      return;
    }
    this.original.style.clipPath = "inset(0 " + (width-cut) + "px 0 0)";
    media.style.setProperty("--analysis-cut",cut+"px");
    this.line.style.left = this.edge + "px";
    this.line.style.top = Math.max(0,y) + "px";
    this.line.style.height = Math.min(height,port.clientHeight) + "px";
  }

  remove() {
    this.view.media.style.removeProperty("--analysis-cut");
    this.view.root.classList.remove("original-loaded");
    this.view.slider = null;
    this.line.remove();
    this.original.remove();
  }
}
