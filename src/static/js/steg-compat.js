// Independent reader for Steghide 0.5.1 image carriers. Format references:
// https://deb.debian.org/debian/pool/main/s/steghide/steghide_0.5.1.orig.tar.gz
// https://deb.debian.org/debian/pool/main/m/mhash/mhash_0.9.9.9.orig.tar.gz
import { createMD5 } from "hash-wasm";
import { readBaselineCoefficients } from "./jpeg-coefficients.js";

const MAX_OUTPUT = 32 * 1024 * 1024;
const NATURAL = [
  0,1,5,6,14,15,27,28, 2,4,7,13,16,26,29,42,
  3,8,12,17,25,30,41,43, 9,11,18,24,31,40,44,53,
  10,19,23,32,39,45,52,54, 20,22,33,38,46,51,55,60,
  21,34,37,47,50,56,59,61, 35,36,48,49,57,58,62,63,
];

function jpegCarrier(bytes) {
  // libjpeg presents blocks in component-major raster order, without MCU padding.
  const planes = [];
  let count = 0;
  readBaselineCoefficients(bytes, null, (block, component, x, y, cols, rows) => {
    const plane = planes[component] ??= new Uint8Array(cols * rows * 64);
    let offset = (y * cols + x) * 64;
    for (const index of NATURAL) {
      const c = block[index];
      if (c) {
        plane[offset] = 2 | (c & 1);
        count++;
      }
      offset++;
    }
  });
  const samples = new Uint8Array(count);
  let at = 0;
  for (const plane of planes) for (const value of plane) if (value) samples[at++] = value & 1;
  return { samples, group: 3, bits: 1 };
}

export function bmpCarrierLayout(bytes) {
  const unsupported = "Steghide requires an uncompressed bottom-up 1/4/8/24-bit Windows BMP (up to 40 MP).";
  if (bytes.length < 54 || bytes[0] !== 66 || bytes[1] !== 77) throw new Error(unsupported);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const start = view.getUint32(10, true), width = view.getInt32(18, true), height = view.getInt32(22, true);
  const depth = view.getUint16(28, true), stride = Math.ceil(width * depth / 32) * 4;
  if (view.getUint32(14, true) !== 40 || view.getUint16(26, true) !== 1 || view.getUint32(30, true) ||
      ![1, 4, 8, 24].includes(depth) || start < 54 || width <= 0 || height <= 0 ||
      width * height > 40_000_000 || start + height * stride > bytes.length) {
    throw new Error(unsupported);
  }
  return { start, width, height, depth, stride };
}

function bmpCarrier(bytes) {
  const { start, width, height, depth, stride } = bmpCarrierLayout(bytes);
  const samples = new Uint8Array(width * height);
  for (let y = 0, pos = 0; y < height; y++) {
    const row = start + stride * y;
    for (let x = 0; x < width; x++) {
      if (depth === 24) {
        const i = row + 3 * x, red = bytes[i + 2];
        samples[pos++] = (((red ^ bytes[i + 1]) & 1) << 1) | ((red ^ bytes[i]) & 1);
      } else {
        const bit = x * depth;
        samples[pos++] = (bytes[row + (bit >> 3)] >> (8 - depth - (bit % 8))) & (depth === 8 ? 3 : 1);
      }
    }
  }
  return { samples, group: depth === 8 ? 3 : 2, bits: depth < 8 ? 1 : 2 };
}

function checkLength(valid) {
  if (!valid) throw new Error("Invalid or truncated Steghide payload.");
}

function carrierReader({ samples, group, bits }, digest) {
  const words = new DataView(digest.buffer, digest.byteOffset, 16);
  let state = 0, index = 0, value = 0, available = 0;
  for (let i = 0; i < 16; i += 4) state ^= words.getUint32(i, true);
  // Permute the disposable sample plane in place, never the source file.
  function sample() {
    state = (Math.imul(1367208549, state) + 1) >>> 0;
    const k = index + Math.floor((state / 2 ** 32) * (samples.length - index));
    const value = samples[k];
    samples[k] = samples[index++];
    return value;
  }
  return (n) => {
    let result = 0;
    for (let i = 0; i < n; i++) {
      if (!available) {
        checkLength(index + group <= samples.length);
        value = 0;
        for (let j = 0; j < group; j++) value += sample();
        available = bits;
      }
      result |= (value & 1) << i;
      value >>= 1;
      available--;
    }
    return result >>> 0;
  };
}

function bitReader(bytes, length) {
  let offset = 0;
  return {
    remaining: () => length - offset,
    read(n) {
      checkLength(offset + n <= length);
      let value = 0;
      for (let i = 0; i < n; i++, offset++) {
        value |= ((bytes[offset >> 3] >> (offset & 7)) & 1) << i;
      }
      return value >>> 0;
    },
  };
}

function unpack(read, bits) {
  const data = new Uint8Array(Math.ceil(bits / 8));
  for (let i = 0; i < data.length; i++) data[i] = read(Math.min(8, bits - 8 * i));
  return data;
}

async function decrypt(data, md5, password, digest) {
  if (!globalThis.crypto?.subtle) throw new Error("Encrypted Steghide extraction requires Web Crypto on HTTPS or localhost.");
  const secret = new Uint8Array(32);
  secret.set(digest);
  secret.set(md5.init().update(password).update(digest).digest("binary"), 16);
  const key = await crypto.subtle.importKey("raw", secret, "AES-CBC", false, ["encrypt", "decrypt"]);
  // Steghide uses random padding. WebCrypto requires PKCS#7, so append an
  // encrypted, complete padding block chained to the last ciphertext block.
  const padding = await crypto.subtle.encrypt({ name: "AES-CBC", iv: data.slice(-16) }, key, new Uint8Array());
  const ciphertext = new Uint8Array(data.length);
  ciphertext.set(data.subarray(16));
  ciphertext.set(new Uint8Array(padding), data.length - 16);
  return new Uint8Array(await crypto.subtle.decrypt({ name: "AES-CBC", iv: data.slice(0, 16) }, key, ciphertext));
}

async function inflate(reader) {
  const length = reader.read(32);
  if (length > MAX_OUTPUT * 8) throw new Error("Steghide decompression exceeds the 32 MiB output limit.");
  checkLength(reader.remaining() % 8 === 0);
  const stream = new Blob([unpack(reader.read, reader.remaining())]).stream().pipeThrough(new DecompressionStream("deflate"));
  const output = new Uint8Array(Math.ceil(length / 8));
  let position = 0;
  const source = stream.getReader();
  try {
    while (true) {
      const { value, done } = await source.read();
      if (done) break;
      checkLength(position + value.length <= output.length);
      output.set(value, position);
      position += value.length;
    }
  } finally {
    await source.cancel().catch(() => {});
  }
  checkLength(position === output.length);
  return bitReader(output, length);
}

// mhash CRC32 uses the non-reflected polynomial, unlike ZIP or PNG.
const MHASH_CRC32_TABLE = Uint32Array.from({ length: 256 }, (_, index) => {
  let crc = index << 24;
  for (let i = 0; i < 8; i++) crc = (crc << 1) ^ (crc < 0 ? 0x04c11db7 : 0);
  return crc >>> 0;
});

function checksum(data) {
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i++) {
    crc = ((crc << 8) ^ MHASH_CRC32_TABLE[((crc >>> 24) ^ data[i]) & 0xff]) >>> 0;
  }
  return (~crc) >>> 0;
}

export async function extractSteghide(bytes, passphrase) {
  let carrier;
  if (bytes[0] === 255 && bytes[1] === 216) carrier = jpegCarrier(bytes);
  else if (bytes[0] === 66 && bytes[1] === 77 && bytes.length >= 54) carrier = bmpCarrier(bytes);
  else throw new Error("Steghide extraction supports baseline JPEG and Windows BMP carriers.");
  const md5 = await createMD5();
  const password = new TextEncoder().encode(passphrase);
  const digest = md5.init().update(password).digest("binary");
  const read = carrierReader(carrier, digest);
  if (read(24) !== 0x73688d) throw new Error("No Steghide header matched this passphrase. This does not rule out hidden data.");
  if (read(1)) throw new Error("Unsupported Steghide version.");
  const algorithm = read(5), mode = read(3), length = read(32);
  if (algorithm && (algorithm !== 2 || mode !== 1)) throw new Error("Unsupported Steghide encryption. Only Rijndael-128/CBC and unencrypted data are supported.");
  const size = algorithm ? 128 + Math.ceil(length / 128) * 128 : length;
  checkLength(length >= 10 && size + 65 <= Math.floor(carrier.samples.length / carrier.group) * carrier.bits);
  const payload = unpack(read, size);
  const plain = algorithm ? await decrypt(payload, md5, password, digest) : payload;
  let reader = bitReader(plain, length);
  const compressed = Boolean(reader.read(1));
  if (compressed) reader = await inflate(reader);
  const hasChecksum = Boolean(reader.read(1));
  const expected = hasChecksum ? reader.read(32) : null;
  const name = [];
  for (let c = reader.read(8); c; c = reader.read(8)) {
    checkLength(name.length < 4096);
    name.push(c);
  }
  checkLength(reader.remaining() % 8 === 0);
  const result = unpack(reader.read, reader.remaining());
  if (hasChecksum && checksum(result) !== expected) throw new Error("Steghide checksum mismatch. Extracted bytes failed integrity verification.");
  return {
    bytes: result, filename: new TextDecoder().decode(new Uint8Array(name)),
    checksumVerified: hasChecksum, encryption: algorithm ? "Rijndael-128/CBC (AES-256)" : "none", compressed,
  };
}
