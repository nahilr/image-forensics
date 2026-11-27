export class ComparisonSlider {
  constructor(containerId) {
    this.container = document.getElementById(containerId);
    this.container.classList.add("comparison-slider-container");
    this.container.innerHTML = `
      <div class="slider-captions">
        <span>Original</span>
        <span class="slider-caption-analysis">Analysis</span>
      </div>
      <div class="slider-wrapper">
        <img class="slider-img slider-img-original" alt="Original image">
        <img class="slider-img slider-img-analysis" alt="Analysis image">
        <div class="slider-line" aria-hidden="true"></div>
        <div class="slider-circle" aria-hidden="true">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <path d="m9 7-5 5 5 5m6-10 5 5-5 5"></path>
          </svg>
        </div>
        <input class="slider-range" type="range" min="0" max="100" step="1" value="50" aria-label="Original and analysis image split">
      </div>
    `;
    this.wrapper = this.container.querySelector(".slider-wrapper");
    this.original = this.container.querySelector(".slider-img-original");
    this.analysis = this.container.querySelector(".slider-img-analysis");
    this.caption = this.container.querySelector(".slider-caption-analysis");
    this.range = this.container.querySelector(".slider-range");
    this.original.addEventListener("load", () => this.updateSize());
    this.range.addEventListener("input", () => this.setPosition(this.range.valueAsNumber));
    this.setPosition(50);
  }

  updateSize() {
    if (!this.original.naturalWidth || !this.original.naturalHeight) return;
    const ratio = this.original.naturalWidth / this.original.naturalHeight;
    this.wrapper.style.setProperty("--slider-aspect", ratio);
  }

  setImages(originalUrl, analysisUrl, label = "Analysis") {
    if (this.original.getAttribute("src") !== originalUrl) this.original.src = originalUrl;
    if (this.analysis.getAttribute("src") !== analysisUrl) this.analysis.src = analysisUrl;
    this.analysis.alt = label;
    this.caption.textContent = label;
    this.updateSize();
  }

  setPosition(position) {
    this.range.valueAsNumber = position;
    const original = this.range.valueAsNumber;
    this.wrapper.style.setProperty("--slider-position", `${original}%`);
    this.range.setAttribute("aria-valuetext", `${original}% original, ${100 - original}% analysis`);
  }
}
