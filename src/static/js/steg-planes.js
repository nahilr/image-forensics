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
  const bits = width * height * indices.length;
  const bytes = new Uint8Array(Math.floor(bits / 8));
  const pixels = new Uint8ClampedArray(width * height * 4);
  let ones = 0, n = 0;
  for (let i = 0; i < width * height; i++) {
    const offset = (order === "row" ? i : (i % height) * width + Math.floor(i / height)) * 4;
    pixels[offset+3] = 255;
    for (const c of indices) {
      const v = (data[offset+c] >> bit) & 1;
      ones += v;
      if (n < bytes.length * 8) bytes[n >> 3] |= v << (packing === "msb" ? 7 - (n & 7) : n & 7);
      n++;
      if (indices.length === 1) pixels[offset] = pixels[offset+1] = pixels[offset+2] = v * 255;
      else if (c < 3) pixels[offset+c] = v * 255;
    }
  }
  return {bytes,pixels,width,height,ones,bits};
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
