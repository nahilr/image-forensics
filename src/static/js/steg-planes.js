// BMP BI_RGB has BGR triplets and 4-byte aligned rows. The fourth byte of
// 32-bit BI_RGB is reserved, so never present it as a stored alpha sample.
export function readBmpSamples(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 54 || view.getUint16(0) !== 0x424d) throw new Error("Expected a BMP file.");
  const start = view.getUint32(10, true), dib = view.getUint32(14, true);
  const width = view.getInt32(18, true), signed = view.getInt32(22, true), height = Math.abs(signed);
  const stride = view.getUint16(28, true) / 8;
  const rowSize = Math.ceil(width * stride / 4) * 4;
  if (![40,52,56,108,124].includes(dib) || start < 14 + dib || view.getUint16(26,true) !== 1 ||
      ![3,4].includes(stride) || view.getUint32(30,true) || width <= 0 || !height ||
      width * height > 40000000 || start + rowSize * height > bytes.length) {
    throw new Error("Requires a complete, uncompressed 24/32-bit Windows BMP up to 40 MP.");
  }
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0, out = 0; y < height; y++) {
    let pos = start + (signed > 0 ? height - 1 - y : y) * rowSize;
    for (let x = 0; x < width; x++, pos += stride) {
      data[out++] = bytes[pos+2];
      data[out++] = bytes[pos+1];
      data[out++] = bytes[pos];
      data[out++] = 255;
    }
  }
  return {width, height, data, alpha:false};
}

export function extractPlane({width,height,data,alpha}, {channels, bit, order, packing}) {
  if (!["R","G","B","A","RGB","BGR","RGBA"].includes(channels) || (!alpha && channels.includes("A")) ||
      !Number.isInteger(bit) || bit < 0 || bit > 7 || !["row","column"].includes(order) ||
      !["msb","lsb"].includes(packing)) throw new Error("Invalid bit-plane settings.");
  const indices = [...channels].map(c => "RGBA".indexOf(c));
  const totalPixels = width * height;
  const chCount = indices.length;
  const bits = totalPixels * chCount;
  const outBits = Math.floor(bits / 8) * 8;
  const bytes = new Uint8Array(outBits >> 3);
  const pixels = new Uint8ClampedArray(totalPixels * 4);
  const msb = packing === "msb";
  let ones = 0;

  if (order === "row" && chCount === 1) {
    const c = indices[0];
    let n = 0;
    let acc = 0;
    for (let i = 0, offset = 0; i < totalPixels; i++, offset += 4) {
      const v = (data[offset + c] >> bit) & 1;
      ones += v;
      const pv = v ? 255 : 0;
      pixels[offset] = pv;
      pixels[offset + 1] = pv;
      pixels[offset + 2] = pv;
      pixels[offset + 3] = 255;
      if (msb) acc = (acc << 1) | v;
      else acc |= v << (n & 7);
      n++;
      if ((n & 7) === 0) {
        bytes[(n >> 3) - 1] = acc;
        acc = 0;
      }
    }
    return { bytes, pixels, width, height, ones, bits };
  }

  if (order === "row" && chCount === 3) {
    const c0 = indices[0], c1 = indices[1], c2 = indices[2];
    let n = 0;
    let acc = 0;
    for (let i = 0, offset = 0; i < totalPixels; i++, offset += 4) {
      const v0 = (data[offset + c0] >> bit) & 1;
      const v1 = (data[offset + c1] >> bit) & 1;
      const v2 = (data[offset + c2] >> bit) & 1;
      ones += v0 + v1 + v2;
      pixels[offset + c0] = v0 ? 255 : 0;
      pixels[offset + c1] = v1 ? 255 : 0;
      pixels[offset + c2] = v2 ? 255 : 0;
      pixels[offset + 3] = 255;
      if (msb) {
        acc = (acc << 1) | v0; n++; if ((n & 7) === 0) { bytes[(n >> 3) - 1] = acc; acc = 0; }
        acc = (acc << 1) | v1; n++; if ((n & 7) === 0) { bytes[(n >> 3) - 1] = acc; acc = 0; }
        acc = (acc << 1) | v2; n++; if ((n & 7) === 0) { bytes[(n >> 3) - 1] = acc; acc = 0; }
      } else {
        acc |= v0 << (n & 7); n++; if ((n & 7) === 0) { bytes[(n >> 3) - 1] = acc; acc = 0; }
        acc |= v1 << (n & 7); n++; if ((n & 7) === 0) { bytes[(n >> 3) - 1] = acc; acc = 0; }
        acc |= v2 << (n & 7); n++; if ((n & 7) === 0) { bytes[(n >> 3) - 1] = acc; acc = 0; }
      }
    }
    return { bytes, pixels, width, height, ones, bits };
  }

  let n = 0;
  let acc = 0;
  const single = chCount === 1;
  const isRow = order === "row";
  for (let i = 0; i < totalPixels; i++) {
    const offset = (isRow ? i : (i % height) * width + ((i / height) | 0)) * 4;
    pixels[offset + 3] = 255;
    for (let k = 0; k < chCount; k++) {
      const c = indices[k];
      const v = (data[offset + c] >> bit) & 1;
      ones += v;
      if (msb) acc = (acc << 1) | v;
      else acc |= v << (n & 7);
      n++;
      if ((n & 7) === 0) {
        bytes[(n >> 3) - 1] = acc;
        acc = 0;
      }
      if (single) pixels[offset] = pixels[offset + 1] = pixels[offset + 2] = v ? 255 : 0;
      else if (c < 3) pixels[offset + c] = v ? 255 : 0;
    }
  }
  return { bytes, pixels, width, height, ones, bits };
}

export function hexDump(bytes, start = 0) {
  const hex = n => n.toString(16).padStart(2,"0");
  const lines = [];
  for (let i = 0; i < bytes.length; i += 16) {
    const row = [...bytes.subarray(i,i+16)];
    lines.push((start+i).toString(16).padStart(8,"0") + "  " + row.map(hex).join(" ").padEnd(47) +
      "  " + row.map(n => n >= 32 && n <= 126 ? String.fromCharCode(n) : ".").join(""));
  }
  return lines.join("\n");
}
