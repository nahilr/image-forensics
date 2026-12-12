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
        const symbols = new Map();
        let prefix = 0;
        for (let bits = 1; bits <= 16; bits++) {
          for (let i = 0; i < counts[bits - 1]; i++) {
            if (at >= end || prefix >= (1 << bits) - 1) invalid();
            symbols.set((1 << bits) | prefix++, bytes[at++]);
          }
          prefix <<= 1;
        }
        huffman.set(id, symbols);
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
      let bits = 0, entropyByte, restart = 0;
      function bit() {
        if (!bits) {
          if (offset >= bytes.length) invalid();
          entropyByte = bytes[offset++];
          if (entropyByte === 255 && bytes[offset++] !== 0) invalid();
          bits = 8;
        }
        return (entropyByte >> --bits) & 1;
      }
      function symbol(table) {
        let prefix = 1;
        for (let i = 0; i < 16; i++) {
          prefix = (prefix << 1) | bit();
          const value = table.get(prefix);
          if (value !== undefined) return value;
        }
        invalid();
      }
      const block = new Int16Array(64);
      for (let y = 0, unit = 0; y < rows; y++) {
        for (let x = 0; x < cols; x++, unit++) {
          if (restartInterval && unit && unit % restartInterval === 0) {
            bits = 0;
            for (const channel of scan) channel.predictor = 0;
            if (marker() !== 0xd0 + (restart++ & 7)) invalid();
          }
          for (const channel of scan) {
            for (let v = 0; v < channel.v; v++) {
              for (let h = 0; h < channel.h; h++) {
                const dcSize = symbol(channel.dc);
                if (dcSize > 11) invalid();
                let delta = 0;
                for (let i = 0; i < dcSize; i++) delta = 2 * delta + bit();
                if (dcSize && delta < (1 << (dcSize - 1))) delta -= (1 << dcSize) - 1;
                channel.predictor += delta;
                block.fill(0);
                for (let k = 1; k < 64;) {
                  const ac = symbol(channel.ac), run = ac >> 4, size = ac & 15;
                  if (ac === 0) break;
                  if (ac === 0xf0) {
                    k += 16;
                    if (k > 64) invalid();
                    continue;
                  }
                  k += run;
                  if (k >= 64 || !size || size > 10) invalid();
                  let magnitude = 0;
                  for (let i = 0; i < size; i++) magnitude = (magnitude << 1) | bit();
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
