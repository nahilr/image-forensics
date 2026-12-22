import {sha256} from "hash-wasm";
import {readHiddenPng} from "./hidden-pixels.js";
import {extractPlane, readBmpSamples, hexDump} from "./steg-planes.js";
import {inspectStructure, scanSignatures} from "./steg-structure.js";
import {pngStegStats, jpegStegStats} from "./steg-stats.js";
import {bmpCarrierLayout, extractSteghide} from "./steg-compat.js";

async function samples(file, bytes) {
  if (bytes[0] === 66 && bytes[1] === 77) return readBmpSamples(bytes);
  const image = await readHiddenPng(file, {storedSamples:true, preserveAlpha:true, bytes});
  return {...image, alpha:bytes[25] === 6};
}

async function processRequest({file, action, settings, passphrase, sha256: knownSha256}) {
  const source = new Uint8Array(await file.arrayBuffer());
  if (action === "scan") {
    const structure = inspectStructure(source);
    const bmp = structure.format === "BMP";
    let stats = [], planes = false, alpha = false, carrier = false, carrierReason;
    try {
      if (structure.format === "PNG" || bmp) {
        const raw = await samples(file,source);
        planes = true;
        alpha = raw.alpha;
        stats = [["Stored samples", (bmp ? "BMP" : "PNG") + " · " + raw.width + " × " + raw.height], ...pngStegStats(raw)];
      } else if (structure.format === "JPEG") {
        stats = jpegStegStats(source);
        carrier = true;
      }
    } catch (error) {
      structure.warnings.push(error.message);
      if (structure.format === "JPEG") carrierReason = error.message;
    }
    if (bmp) {
      try {
        bmpCarrierLayout(source);
        carrier = true;
      } catch (error) {
        carrierReason = error.message;
      }
    }
    const digest = typeof knownSha256 === "string" && /^[0-9a-f]{64}$/.test(knownSha256)
      ? knownSha256
      : await sha256(source);
    return {structure, stats, planes, alpha, carrier, carrierReason, sha256:digest};
  }
  let bytes, preview, details;
  if (action === "plane") {
    const plane = extractPlane(await samples(file,source), settings);
    bytes = plane.bytes;
    try {
      const canvas = new OffscreenCanvas(plane.width,plane.height);
      canvas.getContext("2d").putImageData(new ImageData(plane.pixels,plane.width,plane.height),0,0);
      preview = await canvas.convertToBlob({type:"image/png"});
    } catch {
      // Canvas dimension limits must never change the packed stream.
      preview = null;
    }
    details = {settings, previewAvailable:Boolean(preview), ones:plane.ones, bits:plane.bits, discardedBits:plane.bits % 8};
  } else if (action === "steghide") {
    const result = await extractSteghide(source,passphrase);
    bytes = result.bytes;
    details = {checksumVerified:result.checksumVerified, encryption:result.encryption, compressed:result.compressed};
  } else if (action === "range") {
    const {offset,length} = settings;
    if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || offset < 0 || length <= 0 ||
        offset + length > source.length) throw new Error("Select a nonempty range within the original file.");
    bytes = source.subarray(offset,offset+length);
    details = {offset,length};
  } else throw new Error("Unknown inspection.");
  const {signatures,total} = scanSignatures(bytes);
  const record = {action, ...details, size:bytes.length, sha256:await sha256(bytes), signatures, total};
  return {record, preview, blob:new Blob([bytes], {type:"application/octet-stream"}), hex:hexDump(bytes.subarray(0,256))};
}

self.onmessage = async ({data}) => {
  try {
    const result = await processRequest(data);
    self.postMessage(result);
  } catch (error) {
    self.postMessage({error:error.message || "Inspection failed."});
  }
};
