import { imageDownloadName } from "./download-name.js";
import { addCopyButton, bindReset } from "./workbench-controls.js";
import { runAdvancedAnalysis } from "./local-mode.js";
import { setRunButtonBusy } from "./tool-activity.js";
import { inspectionView } from "./inspection-view.js";

const views = {
  statistical: [
    { id: "region-spectra", label: "Region spectrum comparison", demand: true, regions: 2,
      description: "Compare two equally sized regions using the same FFT power scale." },
    { id: "detail-map", label: "Multiscale detail map",
      description: "Compare local luminance differences at three pixel radii." },
    { id: "resampling-map", label: "Resampling periodicity map", demand: true,
      description: "Scan for periodic prediction residuals that can occur after resampling." },
  ],
  "jpeg-compression": [
    { id: "coefficient-histogram", label: "DCT coefficient histogram", demand: true, regions: 1,
      description: "Compare signed stored coefficients from the first component of a baseline JPEG." },
    { id: "regional-ghost", label: "JPEG Ghost region curves", demand: true, regions: 2,
      description: "Compare two regions across JPEG qualities on the same recompression grid." },
    { id: "quantization-comparison", label: "Quantization table comparison",
      description: "Compare the target’s stored table entries with those of another JPEG in the case." },
    { id: "shifted-jpeg", label: "Shifted double-JPEG map", demand: true,
      description: "Test all 64 block phases for stronger low-frequency DCT periodicity than on the current JPEG grid." },
  ],
};

function element(tag, className, content) {
  const node = document.createElement(tag);
  node.className = className;
  if (content != null) node.textContent = content;
  return node;
}

function labelField(label, field) {
  const wrapper = element("label", "dock-control");
  wrapper.append(element("span", "dock-label", label), field);
  return wrapper;
}

function numberField(name, value, min, max, step = 1) {
  const input = element("input", "field-input");
  Object.assign(input, { type: "number", name, defaultValue: value, min, max, step, required: true });
  return input;
}

function drawChart(chart, suffix, toast, sourceName) {
  const figure = element("figure", "panel-card space-y-2");
  const head = element("div", "panel-toolbar");
  const caption = element("figcaption", "text-sm", chart.series.map(series => series.label).join(" · "));
  const canvas = element("canvas", "advanced-chart");
  canvas.width = 840;
  canvas.height = 330;
  canvas.setAttribute("role", "img");
  canvas.setAttribute("aria-label", `${chart.yLabel} by ${chart.xLabel}. ${caption.textContent}`);
  const downloadBtn = element("button", "evidence-action", "Download PNG");
  downloadBtn.type = "button";
  downloadBtn.onclick = () => {
    canvas.toBlob((blob) => {
      if (!blob) return;
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = imageDownloadName(sourceName, `${chart.yLabel.toLowerCase().replace(/[^a-z0-9]+/g, "_")}${suffix}.png`);
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }, "image/png");
  };
  head.append(caption, downloadBtn);
  addCopyButton(downloadBtn,canvas,toast);
  const ctx = canvas.getContext("2d");
  const { x, series } = chart;
  const colors = ["#67e8de", "#fbbf24"];
  const min = chart.min ?? 0;
  const max = Math.max(min + 0.001, ...series.flatMap(line => line.values));
  const from = x[0], to = x.at(-1);
  const left = 75, right = 813, top = 32, bottom = 264;
  ctx.fillStyle = "#101827";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.font = "13px sans-serif";
  const format = value => Number(value.toPrecision(4)).toString();
  for (let i = 0; i <= 4; i++) {
    const y = bottom - (bottom - top) * i / 4;
    ctx.fillStyle = "#e5edf7";
    ctx.fillText(format(min + (max - min) * i / 4), 14, y + 4);
    ctx.fillStyle = "#344259";
    ctx.fillRect(left, y, right - left, 1);
    const axisX = left + (right - left) * i / 4;
    ctx.fillStyle = "#e5edf7";
    ctx.fillText(format(from + (to - from) * i / 4), axisX - 12, bottom + 19);
  }
  ctx.fillStyle = "#e5edf7";
  ctx.fillText(chart.yLabel, left, 20);
  ctx.fillText(chart.xLabel, left, 316);
  series.forEach(({ label, values }, index) => {
    ctx.fillStyle = ctx.strokeStyle = colors[index];
    ctx.fillText(label, right - 240 + index * 121, 20);
    ctx.lineWidth = 2;
    ctx.beginPath();
    values.forEach((value, i) => {
      const px = to === from ? (left + right) / 2 : left + (right - left) * (x[i] - from) / (to - from);
      const py = bottom - (bottom - top) * (value - min) / (max - min);
      if (chart.bars) ctx.fillRect(px - 1 + index, py, 1, bottom - py);
      else if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    if (!chart.bars) ctx.stroke();
  });
  figure.append(head, canvas);
  return figure;
}

function showResult(host, { result, options }, toast, sourceName) {
  const parts = [];
  if (options.size) parts.push("size"+options.size);
  if (options.band) parts.push("band"+options.band);
  if (options.tool === "regional-ghost") parts.push("offset"+options.offset.join("-"));
  for (const point of options.points) parts.push(point.map(v => Math.round(v*1000)/10).join("-"));
  const suffix = parts.length ? "_"+parts.join("_") : "";
  const section = element("section", "advanced-result space-y-4");
  for (const image of result.images ?? []) {
    const fileName = `${(image.label || result.title || "analysis").toLowerCase().replace(/[^a-z0-9]+/g, "_")}${suffix}.png`;
    const card = element("article", "evidence-card");
    const body = element("div", "evidence-card-body");
    const main = element("div", "evidence-card-main");
    main.append(element("div", "evidence-card-title", image.label || result.title));
    const actions = element("div", "evidence-card-actions");
    const download = element("a", "evidence-action", "Download");
    download.href = image.url;
    download.download = imageDownloadName(sourceName, fileName);
    actions.append(download);
    body.append(main, actions);
    const preview = element("div", "evidence-card-preview");
    const img = element("img", "evidence-card-img advanced-output-image");
    img.src = image.url;
    img.alt = image.label;
    preview.append(img);
    card.append(body, preview);
    addCopyButton(download,img,toast);
    inspectionView(img, fileName);
    section.append(card);
  }
  for (const chart of result.charts ?? []) section.append(drawChart(chart, suffix, toast, sourceName));
  const summaryCard = element("div", "result-summary");
  summaryCard.append(element("h3", "panel-heading", result.title), element("p", "panel-subtext", result.summary));
  section.append(summaryCard);
  host.replaceChildren(section);
}

function regionPicker(preview, tool, points) {
  const section = element("section", "space-y-3");
  const rows = element("div", "space-y-2");
  const label = tool === "regional-ghost" ? ["Candidate", "Reference"] : ["Region A", "Region B"];
  const frame = element("div", "advanced-image-picker");
  const img = element("img", "");
  img.src = preview;
  img.alt = "Target image. Click to set the selected region center.";
  img.classList.toggle("native-jpeg", tool !== "region-spectra");
  frame.append(img);
  let active = 0;
  const markers = [];
  const controls = points.map(([x, y], index) => {
    const row = element("div", "advanced-region-row");
    const xInput = numberField(`x${index}`, +(100 * x).toFixed(1), 0, 100, 0.1);
    const yInput = numberField(`y${index}`, +(100 * y).toFixed(1), 0, 100, 0.1);
    const marker = element("span", `advanced-region-marker${index === active ? " is-active" : ""}`, String(index + 1));
    marker.setAttribute("aria-hidden", "true");
    markers.push(marker);
    const update = () => {
      marker.style.left = `${xInput.valueAsNumber}%`;
      marker.style.top = `${yInput.valueAsNumber}%`;
    };
    update();
    for (const input of [xInput, yInput]) input.addEventListener("input", update);
    const button = element("button", "view-btn", `Set ${label[index]} on image`);
    button.type = "button";
    button.setAttribute("aria-pressed", String(index === active));
    button.onclick = () => {
      active = index;
      controls.forEach((region, i) => region.button.setAttribute("aria-pressed", String(i === active)));
      markers.forEach((item, i) => item.classList.toggle("is-active", i === active));
    };
    row.append(labelField(`${label[index]} X (%)`, xInput), labelField(`${label[index]} Y (%)`, yInput), button);
    rows.append(row);
    frame.append(marker);
    return { button, xInput, yInput, update };
  });
  img.onclick = event => {
    const box = img.getBoundingClientRect();
    const { xInput, yInput, update } = controls[active];
    xInput.value = (100 * (event.clientX - box.left) / box.width).toFixed(1);
    yInput.value = (100 * (event.clientY - box.top) / box.height).toFixed(1);
    update();
  };
  const hint = element("p", "dock-description-text", "Select a point button above or click directly on the image to place the active numbered marker.");
  section.append(rows, hint, frame);
  return { section, selectFirst: ([x, y]) => {
    controls[0].xInput.value = (100 * x).toFixed(1);
    controls[0].yInput.value = (100 * y).toFixed(1);
    controls[0].update();
  } };
}

function renderPeaks(host, controls, frequency, showLocalSpectra, frame, item, previousIndex) {
  const fft = frequency?.metrics?.fft;
  const image = frequency?.evidence_files?.find(file => file.name === "browser_2d_fft_spectrum.png");
  if (!fft || !image?.url) {
    host.append(element("p", "evidence-empty", fft?.reason ?? "Waiting for the 2D FFT spectrum."));
    return;
  }
  if (!fft.peaks?.length) {
    host.append(element("p", "evidence-empty", "No distinct frequency peaks were measured."));
    return;
  }
  const select = element("select", "select-input");
  const marker = element("span", "advanced-region-marker fft-peak-marker", "+");
  marker.setAttribute("aria-hidden", "true");
  frame.append(marker);
  const original = element("article", "evidence-card");
  const tileHead = element("div", "evidence-card-body");
  const tileMain = element("div", "evidence-card-main");
  tileMain.append(element("h4", "evidence-card-title", "Strongest sampled tile"));
  tileHead.append(tileMain);
  const preview = element("div", "evidence-card-preview peak-source-preview");
  const img = element("img", "evidence-card-img");
  img.alt = "Original image with the strongest sampled tile highlighted";
  img.src = item.image_url;
  const tile = element("span", "peak-source-tile");
  tile.setAttribute("aria-hidden", "true");
  preview.append(img, tile);
  original.append(tileHead, preview);
  const positionTile = ([x, y]) => {
    if (!img.naturalWidth || !img.naturalHeight) return;
    tile.style.left = `${100 * x / img.naturalWidth}%`;
    tile.style.top = `${100 * y / img.naturalHeight}%`;
    tile.style.width = `${100 * fft.sample_width / img.naturalWidth}%`;
    tile.style.height = `${100 * fft.sample_height / img.naturalHeight}%`;
  };
  const readout = element("p", "text-sm");
  readout.setAttribute("role", "status");
  for (let i = 0; i < fft.peaks.length; i++) select.add(new Option(`Peak ${i + 1}`, i));
  const choose = index => {
    select.value = index;
    const peak = fft.peaks[index];
    const x = peak.x - 256, y = peak.y - 256;
    const radius = Math.hypot(x, y);
    const angle = (Math.atan2(y, x) * 180 / Math.PI + 360) % 180;
    marker.style.left = `${100 * (peak.x + 0.5) / 512}%`;
    marker.style.top = `${100 * (peak.y + 0.5) / 512}%`;
    positionTile(peak.tile);
    readout.textContent = `${(radius / 512).toFixed(4)} cycles/pixel · ${(512 / radius).toFixed(2)} px repeat spacing · ${angle.toFixed(1)}° direction of intensity change · strongest sampled tile near this peak starts at (${peak.tile.join(", ")}).`;
  };
  select.onchange = () => choose(Number(select.value));
  img.addEventListener("load", () => positionTile(fft.peaks[Number(select.value)].tile));
  choose(Math.min(previousIndex, fft.peaks.length - 1));
  const local = element("button", "view-btn", "Open Local spectra");
  local.type = "button";
  local.onclick = showLocalSpectra;
  controls.append(labelField("Measured peak", select), local);
  host.append(original, readout);
}

function renderQuantization(host, controls, target, references) {
  const targetStructure = target.inspection.metadata.jpeg_structure;
  const targetTables = targetStructure?.quantization_tables ?? [];
  if (!targetTables.length) {
    host.append(element("p", "evidence-empty", "The target has no readable JPEG quantization tables."));
    return;
  }
  const available = references.filter(reference => reference.inspection.metadata.jpeg_structure?.quantization_tables?.length);
  if (!available.length) {
    host.append(element("p", "evidence-empty", "Open another JPEG target or add a JPEG in Pairwise matching to compare quantization tables."));
    return;
  }
  const selector = element("select", "select-input");
  for (const reference of available) selector.add(new Option(reference.filename, reference.id));
  const output = element("div", "space-y-4");
  const render = () => {
    const reference = available.find(reference => reference.id === selector.value).inspection.metadata.jpeg_structure;
    const tables = reference.quantization_tables;
    const frames = [targetStructure.frame_components, reference.frame_components];
    const hasComponents = frames.every(frame => frame?.length);
    const ids = hasComponents
      ? new Set(frames.flat().map(component => component.id))
      : new Set([...targetTables, ...tables].map(table => table.id));
    output.replaceChildren();
    for (const id of ids) {
      const getTableId = index => hasComponents ? frames[index].find(component => component.id === id)?.table_id : id;
      const first = targetTables.find(table => table.id === getTableId(0));
      const second = tables.find(table => table.id === getTableId(1));
      const card = element("section", "panel-card space-y-3");
      const changes = first && second ? first.table.filter((value, i) => value !== second.table[i]).length : null;
      card.append(element("h3", "panel-heading", hasComponents ? `JPEG component ${id}` : `Table ${id}`), element("p", "text-sm",
        changes == null ? "The corresponding table is available for only one image." :
          `${changes} of 64 entries differ. Values shown in stored zigzag order.`));
      const row = element("div", "advanced-inputs");
      for (const [label, table] of [["Target", first], ["Reference", second]]) {
        if (!table) continue;
        const column = element("div", "jpeg-dqt-card");
        const grid = element("div", "jpeg-dqt-matrix");
        table.table.forEach((value, i) => grid.append(element("span",
          first && second && first.table[i] !== second.table[i] ? "advanced-table-change" : "", value)));
        column.append(element("h4", "text-sm", `${label} · Table ${table.id}`), grid);
        row.append(column);
      }
      card.append(row);
      output.append(card);
    }
  };
  selector.onchange = render;
  render();
  controls.append(labelField("Comparison JPEG", selector));
  host.append(output);
}

export function createAdvancedViews({ getContext, onStatus, showLocalSpectra, toast }) {
  let target, running = null, entries = new Map();
  const cachedResults = new Map();

  function reset(nextTarget) {
    running?.controller.abort();
    running = null;
    if (target) cachedResults.set(target.id, new Map(
      [...entries].filter(([, entry]) => entry.result).map(([id, entry]) => [id, { result: entry.result, options: entry.options }]),
    ));
    if (!nextTarget) {
      for (const results of cachedResults.values()) {
        for (const entry of results.values()) {
          for (const image of entry.result.images ?? []) URL.revokeObjectURL(image.url);
        }
      }
      cachedResults.clear();
    }
    target = nextTarget;
    entries = cachedResults.get(nextTarget?.id) ?? new Map();
    cachedResults.delete(nextTarget?.id);
  }

  function tabs(tool) {
    const unavailable = tool === "jpeg-compression" && target?.inspection.metadata.format !== "JPEG";
    return (views[tool] ?? []).map(view => {
      const entry = entries.get(view.id);
      return {
        ...view, advanced: true, unavailable, pending: !!entry?.running,
        onDemand: !unavailable && !!view.demand && !entry?.result && !entry?.running,
      };
    });
  }

  function render(view, host, controls, actions, active) {
    const { item, references, jpeg, canRun } = getContext();
    if (!item) return;
    if (target !== item) reset(item);
    const entry = entries.get(view.id) ?? {};
    entries.set(view.id, entry);
    const jpegOnly = views["jpeg-compression"].some(candidate => candidate.id === view.id);
    const eligible = !jpegOnly || item.inspection.metadata.format === "JPEG";
    const dependency = view.id === "quantization-comparison" ? references.map(reference => reference.id).join(",") : "";
    if (entry.host !== host || entry.dependency !== dependency) {
      const panel = element("section", "panel-card space-y-4 advanced-analysis-view");
      entry.host = host;
      entry.panel = panel;
      entry.dependency = dependency;
      host.replaceChildren(panel);
    const settings = element("div", "dock-card space-y-3");
      entry.settings = settings;
      const head = element("div", "dock-card-header");
      head.append(element("span", "", view.label));
      settings.append(head);
      if (!eligible) {
        panel.append(element("p", "evidence-empty", "Select a JPEG target to use this analysis."));
      } else if (view.id === "quantization-comparison") {
        renderQuantization(panel, settings, item, references);
      } else {
        const form = element("form", "space-y-4");
        const output = element("div", "space-y-3");
        const status = element("p", "text-sm");
        status.setAttribute("role", "status");
        entry.status = status;
        if (view.regions) {
          const ghostCenter = jpeg?.metrics?.ghost?.candidate_center;
          const defaultPoint = view.id === "regional-ghost" && ghostCenter ? ghostCenter : [0.3, 0.5];
          const picker = regionPicker(item.image_url, view.id, entry.options?.points ?? [defaultPoint, [0.7, 0.5]].slice(0, view.regions));
          form.append(picker.section);
          if (view.id === "regional-ghost") {
            const useCandidate = element("button", "view-btn", "Use Ghost sweep candidate");
            useCandidate.type = "button";
            entry.useCandidate = useCandidate;
            useCandidate.onclick = () => {
              const ghost = getContext().jpeg?.metrics?.ghost;
              if (!ghost?.candidate_center) return;
              picker.selectFirst(ghost.candidate_center);
              const [x, y] = ghost.candidate_grid_offset;
              form.elements.namedItem("dx").value = x;
              form.elements.namedItem("dy").value = y;
            };
            form.append(useCandidate);
          }
          form.append(labelField("Region size (pixels)", numberField("size", entry.options?.size ?? 256, 16, view.id === "region-spectra" ? 512 : 2048)));
        }
        if (view.id === "coefficient-histogram") form.append(labelField("AC band (JPEG zigzag index)", numberField("band", entry.options?.band ?? 1, 1, 63)));
        if (view.id === "regional-ghost") {
          const [x, y] = entry.options?.offset ?? jpeg?.metrics?.ghost?.candidate_grid_offset ?? [0, 0];
          const offsets = element("div", "advanced-inputs");
          offsets.append(labelField("JPEG grid X offset", numberField("dx", x, 0, 7)),
            labelField("JPEG grid Y offset", numberField("dy", y, 0, 7)));
          form.append(offsets);
        }
        const submitForm = () => {
          if (form.isConnected && !form.reportValidity()) return;
          const fields = new FormData(form);
          const points = Array.from({ length: view.regions ?? 0 }, (_, i) => [
            Number(fields.get(`x${i}`)) / 100, Number(fields.get(`y${i}`)) / 100,
          ]);
          void runView(view, entry, {
            tool: view.id, points, size: Number(fields.get("size")), band: Number(fields.get("band")),
            offset: [Number(fields.get("dx")), Number(fields.get("dy"))],
            levels: getContext().jpeg?.metrics?.ghost?.browser_quality_levels ?? Array.from({ length: 19 }, (_, i) => 10 + 5 * i),
          });
        };
        const run = element("button", "view-btn", "Run analysis");
        const cancel = element("button", "view-btn", "Cancel");
        run.type = "button";
        run.onclick = () => (form.isConnected ? form.requestSubmit() : submitForm());
        cancel.type = "button";
        cancel.onclick = () => { if (running?.id === view.id) running.controller.abort(); };
        entry.runButton = run;
        entry.cancelButton = cancel;
        entry.output = output;
        settings.append(form);
        bindReset(settings);
        panel.append(output, status);
        form.onsubmit = event => {
          event.preventDefault();
          submitForm();
        };
        if (entry.result) showResult(output, entry, toast, item.filename);
      }
    }
    if (!host.contains(entry.panel)) host.replaceChildren(entry.panel);
    const hasControlInputs = Boolean(entry.settings.querySelector("input, select, button, textarea"));
    if (!hasControlInputs) controls.replaceChildren();
    else if (!controls.contains(entry.settings)) controls.replaceChildren(entry.settings);
    if (entry.runButton && !actions.contains(entry.runButton)) actions.replaceChildren(entry.runButton, entry.cancelButton);
    else if (!entry.runButton) actions.replaceChildren();
    if (!entry.runButton) return;
    if (entry.useCandidate) entry.useCandidate.disabled = !jpeg?.metrics?.ghost?.candidate_center;
    entry.runButton.disabled = Boolean(running) || !canRun;
    setRunButtonBusy(entry.runButton, entry.running);
    entry.cancelButton.hidden = !entry.running;
    entry.status.hidden = Boolean(!entry.running && !entry.error && entry.result);
    entry.status.textContent = entry.running ? "Processing…" : entry.error ?? (entry.result ? "Analysis complete."
      : "Waiting to process.");
    if (active && canRun && !entry.result && !entry.error && !running) {
      entry.runButton.click();
    }
  }

  async function runView(view, entry, options) {
    const { item, canRun } = getContext();
    if (running || !canRun || !item || item !== target) return;
    const controller = new AbortController();
    const job = { id: view.id, controller };
    running = job;
    entry.running = true;
    entry.error = null;
    onStatus();
    try {
      const result = await runAdvancedAnalysis(item, controller.signal, options);
      if (running !== job) return;
      for (const image of entry.result?.images ?? []) URL.revokeObjectURL(image.url);
      for (const image of result.images ?? []) image.url = URL.createObjectURL(image.blob);
      entry.result = result;
      entry.options = options;
      showResult(entry.output, entry, toast, item.filename);
    } catch (error) {
      if (running === job) entry.error = controller.signal.aborted ? "Analysis cancelled." : error.message;
    } finally {
      if (running === job) {
        entry.running = false;
        running = null;
        onStatus();
      }
    }
  }

  function renderPeakInspector(host, controls, frequency, previous) {
    const frame = host.querySelector(".inspection-frame");
    if (!frame) return;
    const spectrum = frequency?.evidence_files?.find(file => file.name === "browser_2d_fft_spectrum.png");
    const sameSpectrum = spectrum?.url && previous?.dataset.spectrum === spectrum.url;
    if (sameSpectrum && frame.querySelector(".fft-peak-marker")) {
      host.append(previous);
      return;
    }
    frame.querySelector(".fft-peak-marker")?.remove();
    const panel = element("section", "panel-card space-y-3");
    panel.dataset.peakInspector = "";
    panel.dataset.spectrum = spectrum?.url ?? "";
    const selected = sameSpectrum ? Number(controls.querySelector("select")?.value ?? 0) : 0;
    const settings = element("div", "dock-card space-y-3");
    const head = element("div", "dock-card-header");
    head.append(element("span", "", "Peak inspector"));
    settings.append(head);
    renderPeaks(panel, settings, frequency, showLocalSpectra, frame, target, selected);
    controls.replaceChildren(settings);
    host.append(panel);
  }

  function forgetTarget(id) {
    for (const entry of cachedResults.get(id)?.values() ?? []) {
      for (const image of entry.result.images ?? []) URL.revokeObjectURL(image.url);
    }
    cachedResults.delete(id);
  }

  return { tabs, render, renderPeakInspector, reset, forgetTarget, active: () => Boolean(running) };
}
