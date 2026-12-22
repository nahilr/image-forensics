import { metadataGroups } from "./metadata-sources.js";

function node(tag, text, className) {
  const el = document.createElement(tag);
  if (text != null) el.textContent = text;
  if (className) el.className = className;
  return el;
}

function facts(entries) {
  const grid = node("div", null, "inspection-facts");
  for (const [key, value] of entries) {
    if (value == null || value === "") continue;
    const cell = node("div", key);
    cell.append(node("strong", value));
    grid.append(cell);
  }
  return grid;
}

export function composition(meta) {
  const layout = meta.container_layout;
  if (!layout || !meta.image_end_found || meta.size_bytes <= 0) return [];
  const { image, metadata } = layout;
  const tail = meta.trailing_bytes || 0;
  return [
    [meta.format === "JPEG" ? "Scan data" : "Image / frame payloads", image],
    [meta.format === "JPEG" ? "APP / comments" : "Metadata payloads", metadata],
    ["Headers / other", meta.size_bytes - image - metadata - tail],
    ["Trailing", tail],
  ].filter(([, size]) => size > 0);
}

export function summary(meta, rows, root) {
  const dimensions = meta.dimensions;
  root.replaceChildren(facts([
    ["Format", meta.format], ["Decoded dimensions", dimensions && dimensions.width + " × " + dimensions.height + " px"],
    ["File size", meta.size_bytes?.toLocaleString() + " B"],
  ]));
  const parts = composition(meta);
  if (parts.length) {
    const bar = node("div", null, "byte-bar");
    const legend = node("div", null, "byte-key");
    for (const [name, size] of parts) {
      const segment = node("span");
      segment.style.width = size / meta.size_bytes * 100 + "%";
      const label = name + " · " + size.toLocaleString() + " B";
      segment.title = label;
      bar.append(segment);
      legend.append(node("span", label));
    }
    root.append(bar, legend);
  }
  const timeline = facts([["Original", meta.date_original || "Absent"], ["Modified", meta.date_modified || "Absent"]]);
  if (meta.date_original && meta.date_modified) timeline.classList.add("date-track");
  root.append(node("h4", "Recorded dates", "panel-heading"), timeline);
  if (meta.date_original && meta.date_modified) {
    root.append(node("p", "Tags may use different time zones. Modification can reflect a metadata update.", "panel-subtext"));
  }
  const groups = new Map();
  for (const [label, value] of rows) {
    const group = /^(Camera|GPS)/.test(label) ? "Capture" :
      /^(JPEG|Bytes|Container|Embedded|Metadata parsing)/.test(label) ? "Encoding and storage" : "Software and provenance";
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group).push([label, value]);
  }
  for (const [title, entries] of groups) {
    const grid = facts(entries);
    root.append(node("h4", title, "panel-heading"), grid);
  }
}

const aliases = new Map([
  ["Creator", ["artist", "creator", "byline"]],
  ["Copyright", ["copyright", "copyrightnotice", "rights"]],
  ["Description", ["imagedescription", "description", "caption"]],
  ["Title", ["objectname", "title"]],
  ["Software", ["software", "creatortool"]],
  ["Original date", ["datetimeoriginal"]],
  ["Modified date", ["modifydate", "datetime"]],
  ["Camera make", ["make"]], ["Camera model", ["model"]],
].flatMap(([label, names]) => names.map(name => [name, label])));

export function sharedTags(tags) {
  const fields = new Map();
  for (const {title, categories} of metadataGroups(tags)) {
    if (!["EXIF", "XMP", "IPTC"].includes(title)) continue;
    for (const {entries} of categories) for (const [path, value] of entries) {
      if (/^ifd1\./i.test(path)) continue;
      const field = aliases.get(path.split(".").pop().toLowerCase());
      if (!field) continue;
      if (!fields.has(field)) fields.set(field, []);
      fields.get(field).push({title, path, value});
    }
  }
  return [...fields].filter(([, items]) => new Set(items.map(i => i.title)).size > 1);
}

export function compareTags(tags) {
  const root = document.getElementById("shared-tags");
  const fields = sharedTags(tags);
  root.hidden = !fields.length;
  root.replaceChildren(node("h4", "Compare metadata sources", "panel-heading"),
    node("p", "These tags describe the same field in this image. Apps can update them separately or use different formats.", "panel-subtext"));
  const comparisons = fields.map(([name, items]) => {
    const differs = new Set(items.map(i => i.value.trim())).size > 1;
    const section = node("section", null, "space-y-2");
    const heading = node("h5", name, "tag-comparison-heading");
    heading.append(node("span", differs ? "Different text" : "Same text", differs ? "tag-difference" : ""));
    const values = facts(items.map(({title, path, value}) => [
      title + " · " + path.split(".").pop(), value || "(empty)",
    ]));
    items.forEach(({path}, index) => { values.children[index].title = path; });
    section.append(heading, values);
    root.append(section);
    return {section, text: items.map(i => [i.title, i.path, i.value].join(" ")).join(" ").toLowerCase()};
  });
  return query => {
    for (const row of comparisons) row.section.hidden = !row.text.includes(query);
    root.hidden = comparisons.every(row => row.section.hidden);
  };
}

export const chunkDescriptions = new Map(Object.entries({
  IHDR: "Image header", PLTE: "Palette", IDAT: "Image data", IEND: "Image end",
  iCCP: "ICC profile", ICCP: "ICC profile", sRGB: "Standard RGB", gAMA: "Gamma",
  cHRM: "Chromaticities", tRNS: "Transparency", pHYs: "Pixel density", tIME: "Modification time",
  iTXt: "International text", tEXt: "Text", zTXt: "Compressed text", eXIf: "EXIF metadata",
  caBX: "JUMBF container", C2PA: "Content credentials", EXIF: "EXIF metadata", XMP: "XMP metadata",
  VP8: "Lossy image", VP8L: "Lossless image", VP8X: "Extended header", ALPH: "Alpha channel",
  ANIM: "Animation control", ANMF: "Animation frame", acTL: "Animation control", fcTL: "Frame control", fdAT: "Frame data",
}));

export function chunkExplorer(root, meta) {
  const {count, chunks: entries} = meta.container_layout;
  const filter = node("input", null, "field-input");
  filter.type = "search";
  filter.placeholder = "Filter chunks by type, description or offset";
  filter.setAttribute("aria-label", filter.placeholder);
  const status = node("p");
  const list = node("div", null, "table-scroll-box");
  function render() {
    const table = node("table", null, "data-table");
    const heading = table.createTHead().insertRow();
    for (const name of ["Type", "Description", "Offset (B)", "Payload (B)"]) heading.append(node("th", name));
    const body = table.createTBody();
    const query = filter.value.trim().toLowerCase();
    for (const {type, offset, length} of entries) {
      const description = chunkDescriptions.get(type.trim()) || "Other chunk";
      if (![type, description, String(offset)].some(s => s.toLowerCase().includes(query))) continue;
      const row = body.insertRow();
      for (const value of [type, description, offset, length.toLocaleString()]) row.insertCell().textContent = value;
    }
    status.textContent = body.rows.length + " of " + count + " top-level chunks" +
      (entries.length < count ? " · first 4,096 retained" : "") + " · offsets include the chunk header";
    list.replaceChildren(table);
  }
  filter.oninput = render;
  root.append(filter, status, list);
  if (meta.structure_warning) root.prepend(node("p", meta.structure_warning, "text-amber-400"));
  render();
}

export function thumbnailFacts(m) {
  const root = document.getElementById("thumbnail-facts");
  root.replaceChildren();
  if (!m?.thumbnail_width) return;
  const ratio = m.thumbnail_width * m.thumbnail_height / (m.primary_width * m.primary_height);
  root.append(facts([
    ["Aligned thumbnail", m.thumbnail_width + " × " + m.thumbnail_height],
    ["Primary", m.primary_width + " × " + m.primary_height],
    ["Pixel count vs primary", (ratio * 100).toPrecision(3) + "%"],
    ["Aspect ratio change", ((m.thumbnail_aspect_ratio / m.primary_aspect_ratio - 1) * 100).toFixed(2) + "%"],
  ]));
}

export function profileFacts({profileInfo, sums, visible, changed}) {
  const root = document.getElementById("icc-facts");
  const info = profileInfo || {};
  root.replaceChildren(facts([
    ["Profile", info.description], ["Version", info.version], ["Profile intent", info.intent],
    ["Creator", info.creator], ["Platform", info.platform],
    ["Visible pixels changed", visible ? changed.toLocaleString() + " / " + visible.toLocaleString() + " (" + (100 * changed / visible).toFixed(2) + "%)" : "No visible pixels"],
  ]));
  if (info.colorSpace) root.append(node("p", info.colorSpace + " → " + info.pcs + " (profile connection space) → sRGB", "panel-subtext"));
  if (!visible) return;
  root.append(node("p", "Mean absolute channel change · visible pixels, 0–255 before amplification", "panel-subtext"));
  sums.forEach((sum, i) => {
    const mean = sum / visible;
    const row = node("label", "RGB"[i], "channel-change");
    const meter = node("meter");
    meter.max = 255;
    meter.value = mean;
    row.append(meter, node("code", mean.toFixed(3)));
    root.append(row);
  });
}

export function stringChart(distribution, size, inspect) {
  const root = document.getElementById("string-chart");
  root.replaceChildren();
  if (!distribution?.length || !size) return;
  const chart = node("div", null, "string-bars");
  const peak = Math.max(...distribution, 1);
  const caption = node("p", "All printable string starts by file position · select a bar to inspect its byte range.", "panel-subtext");
  distribution.forEach((count, i) => {
    const start = Math.ceil(i * size / distribution.length);
    const end = Math.ceil((i + 1) * size / distribution.length);
    if (start >= end) return;
    const button = node("button");
    const bar = node("span");
    bar.style.height = count / peak * 100 + "%";
    button.append(bar);
    button.title = count + " string starts · bytes " + start + "–" + (end - 1);
    button.setAttribute("aria-label", button.title);
    button.onfocus = button.onmouseenter = () => { caption.textContent = button.title; };
    button.onclick = () => inspect(start, end - start);
    chart.append(button);
  });
  root.append(chart, caption);
}
