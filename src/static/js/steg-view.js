import { imageDownloadName } from "./download-name.js";
import { setRunButtonBusy, setToolBusy } from "./tool-activity.js";
import {hexDump} from "./steg-planes.js";

const el = id => document.getElementById("steg-" + id);
const sections = {
  scan: ["overview", "stats", "embedded"],
  plane: ["planes"],
  range: ["hex"],
  steghide: ["carrier"],
};
const actions = Object.keys(sections);
let item, worker, page = 0, manualHexNavigation = false;
let clearEntropySelection;
const links = ["save","save-image","image"];

function clearOutput() {
  for (const id of links) {
    const node = el(id), key = id === "image" ? "src" : "href";
    if (node.hasAttribute(key)) URL.revokeObjectURL(node[key]);
    node.removeAttribute(key);
    node.hidden = true;
  }
  el("preview").textContent = el("info").textContent = "";
  el("output").hidden = true;
}

function stop(message) {
  worker?.terminate();
  worker = null;
  setToolBusy("steg", false);
  el("cancel").disabled = true;
  setRunButtonBusy(el("scan"), false);
  for (const action of actions) el(action).disabled = false;
  el("status").textContent = message;
  el("pass").value = "";
}

async function showPage(offset) {
  const source = item?.file;
  if (!source) return;
  if (!Number.isInteger(offset) || offset < 0 || offset >= source.size) {
    page = -1;
    el("hex").textContent = "Offset outside file.";
    el("prev").disabled = el("next").disabled = true;
    return;
  }
  page = offset;
  el("prev").disabled = page === 0;
  el("next").disabled = page + 256 >= source.size;
  const bytes = await source.slice(offset,offset+256).arrayBuffer();
  if (source === item?.file && page === offset) el("hex").textContent = hexDump(new Uint8Array(bytes),offset);
}

function showScan(available) {
  el("prompt").hidden = available;
  el("results").hidden = !available;
  for (const section of document.querySelectorAll("[data-steg-scan]")) section.hidden = !available;
}

function openSection(name) {
  const tab = el("tab-" + name);
  tab.click();
  tab.focus();
}

function renderScan({structure,stats,planes,alpha,carrier,carrierReason,sha256}) {
  const {end, trailing, signatures, ancillary, entropy, blockSize, warnings} = structure;
  const size = item.file.size;
  showScan(true);
  el("jump").disabled = false;
  el("no-planes").hidden = planes;
  const noCarrier = el("no-carrier");
  noCarrier.hidden = carrier;
  noCarrier.textContent = carrierReason || "Steghide extraction requires a supported baseline JPEG or Windows BMP carrier.";
  el("no-stats").hidden = stats.length > 0;
  const details = el("details");
  details.replaceChildren();
  for (const [name,value] of [
    ["Format", structure.format],
    ["Stored samples", planes ? (alpha ? "RGBA" : "RGB") : "Bit planes unavailable"],
    ["Statistical analysis", planes ? "RS and sample pairs" : stats.length ? "JPEG coefficient counts" : "Unavailable"],
    ["Original SHA-256", sha256],
  ]) {
    const row = document.createElement("div");
    row.className = "metadata-digest-item";
    const label = document.createElement("dt");
    const description = document.createElement("dd");
    label.textContent = name;
    description.textContent = value;
    row.append(label,description);
    details.append(row);
  }
  el("summary").textContent = size.toLocaleString() + " bytes · " +
    (end === null ? "Container end unavailable" : "Container ends at byte offset " + end + " (exclusive) · " + trailing + " trailing bytes") +
    " · " + signatures.length + " signature candidates shown";
  el("warnings").textContent = warnings.join(" ");
  el("stats").replaceChildren();
  for (const [name,value] of stats) {
    const row = el("stats").insertRow();
    row.insertCell().textContent = name;
    row.insertCell().textContent = value;
  }
  const canvas = el("entropy");
  canvas.width = Math.max(1,entropy.length * 3);
  const ctx = canvas.getContext("2d");
  function drawBlocks(lo = -1, hi = -1) {
    ctx.fillStyle = "#213143";
    ctx.fillRect(0, 0, canvas.width, 96);
    entropy.forEach((value, i) => {
      ctx.fillStyle = i >= lo && i <= hi ? "#fbbf24" : "#45cfbe";
      ctx.fillRect(i * 3, 96, 3, -12 * value);
    });
  }
  drawBlocks();
  el("blocks").textContent = entropy.length + " consecutive blocks of up to " + blockSize +
    " bytes, left to right. Compressed images often have high entropy.";
  const manual = new Option("Custom byte range", "custom");
  manual.disabled = true;
  const output = el("selection");
  output.textContent = "Select a block or drag across blocks to inspect the corresponding bytes.";
  const blockAt = event => Math.max(0, Math.min(entropy.length - 1,
    Math.floor(event.offsetX / canvas.clientWidth * entropy.length)));
  let anchor = null;
  function select(first, last, commit) {
    const lo = Math.min(first, last), hi = Math.max(first, last);
    const start = lo * blockSize, end = Math.min(size, (hi + 1) * blockSize);
    const values = entropy.slice(lo, hi + 1);
    output.textContent = "Bytes " + start + "–" + (end - 1) + " · " + Math.min(...values).toFixed(3) +
      (hi > lo ? "–" + Math.max(...values).toFixed(3) : "") + " bits/byte";
    if (anchor == null && !commit) return;
    drawBlocks(lo, hi);
    if (!commit) return;
    manualHexNavigation = true;
    manual.selected = true;
    el("offset").value = start;
    el("length").value = end - start;
    void showPage(start);
  }
  canvas.onpointerdown = event => {
    canvas.setPointerCapture(event.pointerId);
    anchor = blockAt(event);
    select(anchor, anchor, false);
  };
  const prompt = output.textContent;
  let selectedText = prompt;
  clearEntropySelection = () => {
    anchor = null;
    drawBlocks();
    selectedText = output.textContent = prompt;
  };
  canvas.onpointermove = event => select(anchor ?? blockAt(event), blockAt(event), false);
  canvas.onpointerleave = () => { if (anchor === null) output.textContent = selectedText; };
  canvas.onpointercancel = clearEntropySelection;
  canvas.onpointerup = event => {
    if (anchor !== null) select(anchor, blockAt(event), true);
    selectedText = output.textContent;
    anchor = null;
  };
  const ranges = [new Option("Start of original", "0")];
  const list = el("range-list");
  list.replaceChildren();
  function add(label,offset,length) {
    const option = new Option(label + " · offset " + offset + (length == null ? "" : " · " + length + " bytes"),offset);
    if (length != null) option.dataset.length = length;
    const index = ranges.length;
    ranges.push(option);
    const row = list.insertRow();
    for (const value of [label,offset,length ?? "Unknown"]) row.insertCell().textContent = value;
    const button = document.createElement("button");
    button.className = "case-tool-btn";
    button.textContent = "View bytes";
    button.onclick = () => {
      manualHexNavigation = true;
      el("jump").selectedIndex = index;
      jump();
      openSection("hex");
    };
    row.insertCell().append(button);
  }
  if (trailing) add("Trailing data",end,trailing);
  for (const chunk of ancillary) add("PNG " + chunk.type,chunk.offset,chunk.length);
  for (const hit of signatures) add(hit.type + " signature",hit.offset);
  const filter = el("filter");
  filter.value = "";
  filter.hidden = ranges.length === 1;
  filter.oninput = () => {
    const query = filter.value.trim().toLowerCase();
    for (const row of list.rows) row.hidden = !row.cells[0].textContent.toLowerCase().includes(query);
  };
  el("ranges").hidden = ranges.length === 1;
  el("no-ranges").hidden = ranges.length > 1;
  el("jump").replaceChildren(...ranges, manual);
  manual.selected = manualHexNavigation;
  if (!manualHexNavigation) jump();
  el("planes").hidden = !planes;
  el("carrier").hidden = !carrier;
  el("channels").replaceChildren(...["RGB","BGR","R","G","B",...(alpha ? ["A","RGBA"] : [])].map(c=>new Option(c,c)));
}

function jump() {
  clearEntropySelection?.();
  const option = el("jump").selectedOptions[0];
  const offset = Number(option.value);
  el("offset").value = offset;
  el("length").value = option.dataset.length ?? Math.min(256,item.file.size-offset);
  void showPage(offset);
}

export function inspectStegOffset(offset, length = 256) {
  if (!item || offset >= item.file.size) return;
  manualHexNavigation = true;
  el("jump").value = "custom";
  el("offset").value = offset;
  el("length").value = Math.min(length, item.file.size - offset);
  clearEntropySelection?.();
  openSection("hex");
  void showPage(offset);
}

function renderExtraction({record,preview,blob,hex}) {
  const {action,sha256,size,settings,total,signatures} = record;
  const detail = action === "plane"
    ? [settings.channels,"bit " + settings.bit,settings.order,settings.packing,"ones " + record.ones + "/" + record.bits, record.discardedBits + " final bits omitted"]
    : action === "range" ? ["Original offset " + record.offset]
    : ["Steghide",record.encryption,record.compressed ? "compressed" : "uncompressed",record.checksumVerified ? "CRC verified" : "no checksum supplied"];
  if (record.previewAvailable === false) detail.push("PNG preview unavailable at full size");
  if (total > signatures.length) detail.push("Showing first " + signatures.length + " matches");
  el("info").textContent = [...detail,size + " bytes","SHA-256 " + sha256,total + " signature candidates"].join(" · ");
  el("preview").textContent = [hex,...signatures.map(s=>s.type + " at output offset " + s.offset)].join("\n");
  el("save").href = URL.createObjectURL(blob);
  el("save").download = action + "-" + sha256.slice(0,12) + ".bin";
  el("save").hidden = false;
  el("output").hidden = false;
  if (preview) {
    const url = URL.createObjectURL(preview);
    el("image").src = el("save-image").href = url;
    const output = ["plane", settings.channels, "bit"+settings.bit, settings.order, settings.packing, sha256.slice(0,12)].join("-") + ".png";
    el("save-image").download = imageDownloadName(item.filename, output);
    el("image").hidden = el("save-image").hidden = false;
  }
  el("output").scrollIntoView({block:"nearest"});
}

const automaticScans = new WeakSet();

export function ensureStegScan() {
  if (!item || item.stego || worker || automaticScans.has(item)) return;
  automaticScans.add(item);
  el("scan").click();
}

export function selectStegTarget(target) {
  stop("");
  clearOutput();
  clearEntropySelection = null;
  item = target;
  page = 0;
  manualHexNavigation = false;
  el("scan").disabled = !item;
  showScan(false);
  el("name").textContent = item?.filename ?? "";
  el("range-list").replaceChildren();
  el("details").replaceChildren();
  for (const id of ["stats","hex","jump","summary","warnings","blocks"]) el(id).replaceChildren();
  el("jump").disabled = true;
  el("offset").value = 0;
  el("length").value = "";
  el("prev").disabled = el("next").disabled = true;
  el("entropy").width = 1;
  if (item?.stego) renderScan(item.stego);
}

export function initSteg(refresh) {
  el("bit").replaceChildren(...Array.from({length:8},(_,i)=>new Option(String(i),i)));
  el("jump").onchange = () => { manualHexNavigation = true; jump(); };
  for (const field of ["offset", "length"]) {
    el(field).oninput = () => {
      manualHexNavigation = true;
      el("jump").value = "custom";
      clearEntropySelection?.();
      if (field === "offset") void showPage(el("offset").valueAsNumber);
    };
  }
  el("prev").onclick = () => { manualHexNavigation = true; void showPage(Math.max(0,page-256)); };
  el("next").onclick = () => { manualHexNavigation = true; void showPage(page+256); };
  el("cancel").onclick = () => stop("Cancelled.");
  for (const action of actions) el(action).onclick = () => {
    if (!item || worker) return;
    if (action === "range") manualHexNavigation = true;
    clearOutput();
    const settings = action === "plane" ? {
      channels: el("channels").value,
      bit: Number(el("bit").value),
      order: el("order").querySelector(":checked").value,
      packing: el("packing").querySelector(":checked").value,
    } : {offset:el("offset").valueAsNumber,length:el("length").valueAsNumber};
    el("status").textContent = "Inspecting…";
    for (const key of actions) el(key).disabled = true;
    el("cancel").disabled = false;
    setRunButtonBusy(el("scan"), action === "scan");
    setToolBusy("steg", true, "analysis", sections[action].map(name => "steg-tab-" + name));
    try {
      const current = worker = new Worker(new URL("./steg.worker.js",import.meta.url), {type:"module"});
      current.onerror = event => { if (worker === current) stop(event.message || "Inspection worker failed."); };
      current.onmessage = ({data}) => {
        if (worker !== current) return;
        if (data.error) return stop(data.error);
        stop("Complete.");
        if (action === "scan") {
          item.stego = {...data, version:1, extractions:item.stego?.extractions ?? {}};
          renderScan(item.stego);
        } else {
          item.stego.extractions[action] = data.record;
          renderExtraction(data);
        }
        refresh();
      };
      current.postMessage({action,settings,file:item.file,passphrase:action === "steghide" ? el("pass").value : undefined});
      el("pass").value = "";
    } catch (error) { stop(error.message); }
  };
}
