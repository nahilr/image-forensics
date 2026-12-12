import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deflateSync } from 'node:zlib';
import { readFile } from 'node:fs/promises';
import { expandJpegFrame, jpegWithoutExif, readHiddenPng, readHiddenWebp } from '../src/static/js/hidden-pixels.js';

function chunk(type, data) {
  const out = Buffer.alloc(data.length + 12);
  out.writeUInt32BE(data.length); out.write(type, 4); data.copy(out, 8);
  return out;
}
function png(rows, width, height) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width); header.writeUInt32BE(height, 4);
  header[8] = 8; header[9] = 6;
  return new Blob([Buffer.from([137,80,78,71,13,10,26,10]), chunk('IHDR', header), chunk('IDAT', deflateSync(Buffer.from(rows))), chunk('IEND', Buffer.alloc(0))]);
}

test('recovers transparent RGB and reverses PNG filters', async () => {
  const result = await readHiddenPng(png([0, 10,20,30,0, 4,5,6,255, 2, 1,2,3,0, 0,0,0,1], 2, 2));
  assert.equal(result.count, 3);
  assert.deepEqual([...result.data], [10,20,30,255, 0,0,0,255, 11,22,33,255, 4,5,6,255]);
});

test('rejects unsupported and malformed images', async () => {
  await assert.rejects(readHiddenPng(new Blob(['not png'])), /requires/);
  await assert.rejects(readHiddenPng(png([5, 0,0,0,0], 1, 1)), /filter/);
});

test('decodes interlaced indexed transparency without losing palette colors', async () => {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(2); header.writeUInt32BE(2, 4);
  header[8] = 1; header[9] = 3; header[12] = 1;
  // Adam7 visits (0,0), (1,0), then both pixels in the second row.
  const blob = new Blob([Buffer.from([137,80,78,71,13,10,26,10]), chunk('IHDR', header),
    chunk('PLTE', Buffer.from([10,20,30, 40,50,60])), chunk('tRNS', Buffer.from([0,255])),
    chunk('IDAT', deflateSync(Buffer.from([0,0, 0,128, 0,64]))), chunk('IEND', Buffer.alloc(0))]);
  const result = await readHiddenPng(blob);
  assert.equal(result.count, 2);
  assert.deepEqual([...result.data], [10,20,30,255, 0,0,0,255, 10,20,30,255, 0,0,0,255]);
});

test('decodes 16-bit grayscale transparency and scales the stored color', async () => {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(1); header.writeUInt32BE(1, 4); header[8] = 16; header[9] = 4;
  const blob = new Blob([Buffer.from([137,80,78,71,13,10,26,10]), chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.from([0, 0x80, 0x00, 0, 0]))), chunk('IEND', Buffer.alloc(0))]);
  const result = await readHiddenPng(blob);
  assert.equal(result.count, 1);
  assert.deepEqual([...result.data], [128,128,128,255]);
});

test('reveals baseline JPEG MCU bounds without changing the original bytes', async () => {
  const source = await readFile(new URL('./fixtures/forensic-target.jpg', import.meta.url));
  const original = Buffer.from(source);
  const frame = expandJpegFrame(source);
  assert.deepEqual([frame.width, frame.height, frame.paddedWidth, frame.paddedHeight], [1200, 900, 1200, 912]);
  assert.deepEqual(source, original);
  const second = expandJpegFrame(frame.bytes);
  assert.deepEqual([second.width, second.height], [1200, 912]);
  const progressive = Buffer.from(source);
  progressive[frame.offset - 1] = 0xc2;
  assert.throws(() => expandJpegFrame(progressive), /baseline/);
  const expandedProg = expandJpegFrame(progressive, { allowExtended: true });
  assert.equal(expandedProg.progressive, true);
  assert.deepEqual([expandedProg.paddedWidth, expandedProg.paddedHeight], [1200, 912]);
  await assert.rejects(readHiddenWebp(new Blob(['not webp'])), /WebP/);
});

test('preserves stored RGB for bit-plane analysis regardless of alpha', async () => {
  const source = png([0, 11, 22, 33, 0, 44, 55, 66, 128, 77, 88, 99, 255], 3, 1);
  const result = await readHiddenPng(source, { storedSamples: true });
  assert.deepEqual([...result.data], [11, 22, 33, 255, 44, 55, 66, 255, 77, 88, 99, 255]);
  const raw = await readHiddenPng(source, { storedSamples: true, preserveAlpha: true });
  assert.deepEqual([...raw.data], [11, 22, 33, 0, 44, 55, 66, 128, 77, 88, 99, 255]);
});

test('JPEG decode copy removes EXIF without modifying the original or compressed scan', async () => {
  const source = await readFile(new URL('./fixtures/forensic-target.jpg', import.meta.url));
  const copy = Buffer.from(await jpegWithoutExif(source).arrayBuffer());
  const exif = Buffer.from('Exif\0\0');
  assert.ok(source.includes(exif));
  assert.ok(!copy.includes(exif));
  const scan = Buffer.from([0xff, 0xda, 0, 12, 3]);
  assert.deepEqual(copy.subarray(copy.lastIndexOf(scan)), source.subarray(source.lastIndexOf(scan)));
  assert.ok(source.lastIndexOf(scan) > 0);
});
