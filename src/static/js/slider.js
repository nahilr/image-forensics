/**
 * slider.js
 * Interactive split curtain before/after comparison slider.
 * Uses hardware-accelerated CSS clip-path to ensure pixel-perfect image alignment
 * without horizontal squishing, aspect ratio distortion, or displacement bugs.
 */

class ComparisonSlider {
  constructor(containerId, options = {}) {
    this.container = document.getElementById(containerId);
    if (!this.container) return;

    this.options = Object.assign({
      initialPosition: 50, // 50%
      onSlide: null,
    }, options);

    this.position = this.options.initialPosition;
    this.isDragging = false;
    this.initDOM();
    this.bindEvents();
  }

  initDOM() {
    this.container.classList.add("comparison-slider-container");
    this.container.innerHTML = `
      <div class="slider-wrapper">
        <!-- Underlayer: Forensic Analysis Proof Image -->
        <div class="slider-layer slider-layer-under">
          <img class="slider-img slider-img-under" alt="Forensic Analysis Layer" />
          <span class="slider-badge slider-badge-under">Forensic Proof</span>
        </div>
        <!-- Overlayer: Original Image (Clipped via clip-path) -->
        <div class="slider-layer slider-layer-over">
          <img class="slider-img slider-img-over" alt="Original Image" />
          <span class="slider-badge slider-badge-over">Original Image</span>
        </div>
        <!-- Center Divider Handle -->
        <div class="slider-handle">
          <div class="slider-line"></div>
          <div class="slider-circle">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5">
              <polyline points="15 18 9 12 15 6"></polyline>
              <polyline points="9 18 3 12 9 6" transform="translate(12, 0) scale(-1, 1)"></polyline>
            </svg>
          </div>
        </div>
      </div>
    `;

    this.wrapper = this.container.querySelector(".slider-wrapper");
    this.layerOver = this.container.querySelector(".slider-layer-over");
    this.imgOver = this.container.querySelector(".slider-img-over");
    this.imgUnder = this.container.querySelector(".slider-img-under");
    this.handle = this.container.querySelector(".slider-handle");
    this.badgeUnder = this.container.querySelector(".slider-badge-under");
    this.badgeOver = this.container.querySelector(".slider-badge-over");

    this.setPosition(this.position);
  }

  setImages(originalUrl, layerUrl, layerLabel = "Forensic Proof") {
    if (this.imgOver) this.imgOver.src = originalUrl;
    if (this.imgUnder) this.imgUnder.src = layerUrl;
    if (this.badgeUnder) this.badgeUnder.textContent = layerLabel;
    this.setPosition(this.position);
  }

  bindEvents() {
    const onStart = (e) => {
      this.isDragging = true;
      this.container.classList.add("dragging");
      this.updatePositionFromEvent(e);
      if (e.cancelable) e.preventDefault();
    };

    const onMove = (e) => {
      if (!this.isDragging) return;
      this.updatePositionFromEvent(e);
    };

    const onEnd = () => {
      if (this.isDragging) {
        this.isDragging = false;
        this.container.classList.remove("dragging");
      }
    };

    this.wrapper.addEventListener("mousedown", onStart);
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onEnd);

    this.wrapper.addEventListener("touchstart", onStart, { passive: false });
    window.addEventListener("touchmove", onMove, { passive: false });
    window.addEventListener("touchend", onEnd);
  }

  updatePositionFromEvent(e) {
    const rect = this.wrapper.getBoundingClientRect();
    if (!rect || rect.width <= 0) return;
    const clientX = e.touches ? e.touches[0].clientX : e.clientX;
    const offsetX = clientX - rect.left;
    let pct = (offsetX / rect.width) * 100;
    pct = Math.max(0, Math.min(100, pct));
    this.setPosition(pct);
  }

  setPosition(pct) {
    this.position = pct;
    const clipVal = `inset(0 calc(100% - ${pct}%) 0 0)`;
    if (this.layerOver) {
      this.layerOver.style.clipPath = clipVal;
      this.layerOver.style.webkitClipPath = clipVal;
    }
    if (this.handle) {
      this.handle.style.left = `${pct}%`;
    }
    if (this.options.onSlide) {
      this.options.onSlide(pct);
    }
  }
}

window.ComparisonSlider = ComparisonSlider;
