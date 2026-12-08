import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { deflateSync } from 'node:zlib';
import { instantiate } from 'lcms-wasm';
import { embeddedIcc, convertIcc, parseIccHeader } from '../src/static/js/icc-profile.js';

const fixture = () => readFile(new URL('./fixtures/srgb.icc', import.meta.url));
const u32 = (n) => { const bytes = Buffer.alloc(4); bytes.writeUInt32BE(n); return bytes; };
const chunk = (type, data) => Buffer.concat([u32(data.length), Buffer.from(type), data, Buffer.alloc(4)]);
const segment = (index, total, data) => {
  const contents = Buffer.concat([Buffer.from('ICC_PROFILE\0'), Buffer.from([index, total]), data]);
  const length = Buffer.alloc(2); length.writeUInt16BE(contents.length + 2);
  return Buffer.concat([Buffer.from([255, 226]), length, contents]);
};

test('extracts ordered JPEG, PNG and WebP profiles and rejects incomplete JPEG sequences', async () => {
  const icc = await fixture(), mid = Math.floor(icc.length / 2);
  const jpeg = Buffer.concat([Buffer.from([255,216]), segment(2, 2, icc.subarray(mid)), segment(1, 2, icc.subarray(0, mid)), Buffer.from([255,217])]);
  assert.deepEqual(Buffer.from(await embeddedIcc(jpeg)), icc);
  await assert.rejects(embeddedIcc(Buffer.concat([Buffer.from([255,216]), segment(2, 2, icc), Buffer.from([255,217])])), /Incomplete/);
  await assert.rejects(embeddedIcc(Buffer.concat([Buffer.from([255,216]), segment(1, 2, icc), segment(1, 2, icc), Buffer.from([255,217])])), /sequence/);
  const png = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('iCCP', Buffer.concat([Buffer.from('profile\0\0'), deflateSync(icc)])), chunk('IEND', Buffer.alloc(0))]);
  assert.deepEqual(Buffer.from(await embeddedIcc(png)), icc);
  const oversized = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('iCCP', Buffer.concat([Buffer.from('profile\0\0'), deflateSync(Buffer.alloc(4 * 1024 * 1024 + 1))])), chunk('IEND', Buffer.alloc(0))]);
  await assert.rejects(embeddedIcc(oversized), /exceeds/);
  const len = Buffer.alloc(4); len.writeUInt32LE(icc.length);
  const body = Buffer.concat([Buffer.from('WEBPICCP'), len, icc, Buffer.alloc(icc.length % 2)]);
  const riffLen = Buffer.alloc(4); riffLen.writeUInt32LE(body.length);
  assert.deepEqual(Buffer.from(await embeddedIcc(Buffer.concat([Buffer.from('RIFF'), riffLen, body]))), icc);
});

test('LittleCMS converts a real sRGB profile back to sRGB and rejects invalid profiles', async () => {
  const wasmBinary = await readFile(new URL('../node_modules/lcms-wasm/dist/lcms.wasm', import.meta.url));
  const lcms = await instantiate({ wasmBinary });
  const pixels = Uint8Array.from([12, 128, 240, 255, 0, 40]);
  const icc = await fixture();
  assert.deepEqual([...convertIcc(lcms, icc, pixels)], [...pixels]);
  const modified = Buffer.from(icc);
  const count = modified.readUInt32BE(128);
  for (let i = 0; i < count; i++) {
    const entry = 132 + i * 12;
    if (modified.toString('ascii', entry, entry + 4) === 'rXYZ') {
      const offset = modified.readUInt32BE(entry + 4);
      modified.writeInt32BE(Math.round(modified.readInt32BE(offset + 8) * 0.6), offset + 8);
      break;
    }
  }
  assert.notDeepEqual([...convertIcc(lcms, modified, pixels)], [...pixels]);
  assert.throws(() => convertIcc(lcms, new Uint8Array(128), pixels), /invalid/);
});

test('parseIccHeader extracts color space, intent, and profile description', async () => {
  const info = parseIccHeader(await fixture());
  assert.equal(info.colorSpace, 'RGB');
  assert.equal(info.pcs, 'XYZ');
  assert.ok(info.description);
  assert.equal(parseIccHeader(new Uint8Array(10)), null);
});
