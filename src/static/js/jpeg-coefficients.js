// Read quantized coefficients in entropy scan order (JPEG zigzag order).
export function readBaselineCoefficients(bytes, visit, visitComponent) {
  const fail = (reason) => { throw new Error(reason); };
  const invalid = () => fail("Malformed JPEG coefficient stream.");
  if (bytes[0] !== 255 || bytes[1] !== 216) invalid();
  const word = (offset) => bytes[offset] * 256 + bytes[offset + 1];
  const huffman = new Map(), quantization = new Map();
  let offset = 2, frame, restartInterval = 0;

  function marker() {
    if (bytes[offset++] !== 255) invalid();
    while (bytes[offset] === 255) offset++;
    if (!bytes[offset] || offset >= bytes.length) invalid();
    return bytes[offset++];
  }

  for (;;) {
    const code = marker();
    const length = word(offset);
    if (!(length >= 2) || offset + length > bytes.length) invalid();
    let at = offset + 2;
    const end = offset + length;
    offset = end;
    if (code === 0xdb) {
      while (at < end) {
        const id = bytes[at++];
        if (id > 3 || at + 64 > end) fail("The coefficient reader requires baseline 8-bit JPEG quantization tables.");
        const table = bytes.subarray(at, at + 64);
        if (table.includes(0)) invalid();
        quantization.set(id, table);
        at += 64;
      }
    } else if (code === 0xc4) {
      while (at < end) {
        const id = bytes[at++];
        if (at + 16 > end || (id >> 4) > 1 || (id & 15) > 3) invalid();
        const counts = bytes.subarray(at, at + 16);
        at += 16;
        const fastSym = new Int16Array(256).fill(-1);
        const fastLen = new Uint8Array(256);
        const maxCode = new Int32Array(17).fill(-1);
        const codeOffset = new Int32Array(17);
        const values = [];
        let prefix = 0;
        for (let bits = 1; bits <= 16; bits++) {
          const count = counts[bits - 1];
          codeOffset[bits] = values.length - prefix;
          for (let i = 0; i < count; i++) {
            if (at >= end || prefix >= (1 << bits) - 1) invalid();
            const sym = bytes[at++];
            values.push(sym);
            if (bits <= 8) {
              const shift = 8 - bits;
              const start = prefix << shift;
              const fillEnd = start + (1 << shift);
              fastSym.fill(sym, start, fillEnd);
              fastLen.fill(bits, start, fillEnd);
            }
            prefix++;
          }
          if (count) maxCode[bits] = prefix - 1;
          prefix <<= 1;
        }
        huffman.set(id, { fastSym, fastLen, maxCode, codeOffset, values: Uint8Array.from(values) });
      }
    } else if (code === 0xc0) {
      const height = word(at + 1), width = word(at + 3), count = bytes[at + 5];
      if (frame || bytes[at] !== 8 || !width || !height || width * height > 40_000_000 ||
          ![1, 3].includes(count) || at + 6 + 3 * count !== end) invalid();
      const channels = new Map();
      for (let i = at + 6; i < end; i += 3) {
        const id = bytes[i], h = bytes[i + 1] >> 4, v = bytes[i + 1] & 15;
        if (channels.has(id) || h < 1 || h > 4 || v < 1 || v > 4) invalid();
        channels.set(id, { id, h, v, index: channels.size, quant: bytes[i + 2] });
      }
      frame = { width, height, channels };
    } else if (code === 0xdd) {
      if (length !== 4) invalid();
      restartInterval = word(at);
    } else if (code === 0xda) {
      if (!frame) invalid();
      const count = bytes[at++];
      if (count !== frame.channels.size || at + count * 2 + 3 !== end) {
        fail("Stored coefficient analysis requires a single scan containing all JPEG components.");
      }
      const scan = [];
      for (let i = 0; i < count; i++) {
        const channel = frame.channels.get(bytes[at++]), tables = bytes[at++];
        const dc = huffman.get(tables >> 4), ac = huffman.get(16 | (tables & 15));
        const quant = quantization.get(channel?.quant);
        if (!channel || !dc || !ac || !quant || scan.some((other) => other.id === channel.id)) invalid();
        scan.push({ ...channel, dc, ac, quant });
      }
      if (bytes[at] !== 0 || bytes[at + 1] !== 63 || bytes[at + 2] !== 0) invalid();
      const first = frame.channels.values().next().value;
      const maxH = Math.max(...scan.map(({ h }) => h));
      const maxV = Math.max(...scan.map(({ v }) => v));
      if (first.h !== maxH || first.v !== maxV) fail("Stored coefficient analysis requires the first JPEG component at full resolution.");
      if (count === 1) scan[0].h = scan[0].v = 1;
      for (const channel of scan) {
        channel.predictor = 0;
        channel.cols = Math.ceil(frame.width * channel.h / (count === 1 ? 8 : maxH * 8));
        channel.rows = Math.ceil(frame.height * channel.v / (count === 1 ? 8 : maxV * 8));
      }
      const cols = Math.ceil(frame.width / (count === 1 ? 8 : maxH * 8));
      const rows = Math.ceil(frame.height / (count === 1 ? 8 : maxV * 8));
      const blockWidth = Math.ceil(frame.width / 8), blockHeight = Math.ceil(frame.height / 8);
      const len = bytes.length;
      let bitBuf = 0, bits = 0, restart = 0, streamBlocked = false;
      function fillBits() {
        while (bits <= 24 && !streamBlocked) {
          if (offset >= len) { streamBlocked = true; break; }
          const byte = bytes[offset];
          if (byte === 0xff) {
            if (offset + 1 >= len || bytes[offset + 1] !== 0) {
              streamBlocked = true;
              break;
            }
            offset += 2;
          } else {
            offset++;
          }
          bitBuf = (bitBuf << 8) | byte;
          bits += 8;
        }
      }
      function readBits(n) {
        if (bits < n) {
          fillBits();
          if (bits < n) invalid();
        }
        bits -= n;
        return (bitBuf >>> bits) & ((1 << n) - 1);
      }
      function symbol(table) {
        if (bits < 8) fillBits();
        if (bits >= 8) {
          const peek = (bitBuf >>> (bits - 8)) & 0xff;
          const symLen = table.fastLen[peek];
          if (symLen) {
            bits -= symLen;
            return table.fastSym[peek];
          }
        }
        if (bits < 16) fillBits();
        const { maxCode, codeOffset, values } = table;
        let code = 0;
        for (let length = 1; length <= 16; length++) {
          if (!bits) {
            fillBits();
            if (!bits) invalid();
          }
          code = (code << 1) | ((bitBuf >>> --bits) & 1);
          if (code <= maxCode[length]) return values[codeOffset[length] + code];
        }
        invalid();
      }
      const block = new Int16Array(64);
      for (let y = 0, unit = 0; y < rows; y++) {
        for (let x = 0; x < cols; x++, unit++) {
          if (restartInterval && unit && unit % restartInterval === 0) {
            bitBuf = 0;
            bits = 0;
            streamBlocked = false;
            for (const channel of scan) channel.predictor = 0;
            if (marker() !== 0xd0 + (restart++ & 7)) invalid();
          }
          for (const channel of scan) {
            const dcTable = channel.dc;
            const acTable = channel.ac;
            for (let v = 0; v < channel.v; v++) {
              for (let h = 0; h < channel.h; h++) {
                const dcSize = symbol(dcTable);
                if (dcSize > 11) invalid();
                let delta = 0;
                if (dcSize) {
                  delta = readBits(dcSize);
                  if (delta < (1 << (dcSize - 1))) delta -= (1 << dcSize) - 1;
                }
                channel.predictor += delta;
                block.fill(0);
                for (let k = 1; k < 64;) {
                  const ac = symbol(acTable);
                  if (ac === 0) break;
                  if (ac === 0xf0) {
                    k += 16;
                    if (k > 64) invalid();
                    continue;
                  }
                  const run = ac >> 4, size = ac & 15;
                  k += run;
                  if (k >= 64 || !size || size > 10) invalid();
                  const magnitude = readBits(size);
                  block[k++] = magnitude < (1 << (size - 1)) ? magnitude - (1 << size) + 1 : magnitude;
                }
                const bx = x * channel.h + h, by = y * channel.v + v;
                if (visitComponent && bx < channel.cols && by < channel.rows) {
                  block[0] = channel.predictor;
                  visitComponent(block, channel.index, bx, by, channel.cols, channel.rows);
                  block[0] = 0;
                }
                if (visit && channel.id === first.id && bx < blockWidth && by < blockHeight) {
                  visit(block, channel.quant, bx, by, frame.width, frame.height);
                }
              }
            }
          }
        }
      }
      if (marker() !== 0xd9) fail("Stored coefficient analysis requires one baseline scan followed by the JPEG end marker.");
      return;
    } else if (code >= 0xc0 && code <= 0xcf && code !== 0xc4) {
      fail("Stored coefficient analysis currently supports baseline Huffman JPEG only.");
    } else if (code !== 0xfe && (code < 0xe0 || code > 0xef)) {
      invalid();
    }
  }
}
