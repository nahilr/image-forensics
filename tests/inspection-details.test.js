import assert from "node:assert/strict";
import test from "node:test";
import { sharedTags, composition } from "../src/static/js/inspection-details.js";
import { extractStrings, parseJPEGStructure, parseNonJPEGStructure, readWebP } from "../src/static/js/local-inspector.worker.js";

test("compare equivalent named fields across sources, excluding thumbnail and ICC", () => {
  const result = sharedTags({
    "ifd0.Artist": "Alice", "iptc.Byline": "Bob", "XMP.dc.creator": "Alice",
    "ifd1.Software": "Thumbnail", "XMP.xmp.CreatorTool": "Editor",
    "icc.ModifyDate": "Yesterday", "ifd0.ModifyDate": "Today",
  });
  assert.deepEqual(result.map(([label, entries]) => [label, entries.length]), [["Creator", 3]]);
});

test("JPEG composition includes stuffed bytes and restart markers and excludes trailer", () => {
  const bytes = Buffer.from("ffd8ffe100046162ffda000211ff0022ffd033ffd9abcd", "hex");
  const parsed = parseJPEGStructure(bytes);
  const meta = {format: "JPEG", size_bytes: bytes.length, image_end_found: true,
    container_layout: {image: parsed.image_bytes, metadata: parsed.metadata_bytes}, trailing_bytes: parsed.trailing_bytes};
  assert.deepEqual(composition(meta).map(([,n]) => n), [7, 2, 12, 2]);
  assert.deepEqual(composition({...meta, image_end_found:false}), []);
});

test("WebP chunk offsets account for odd padding and reject incomplete chunks", () => {
  const bytes = Buffer.from("524946461800000057454250584d502001000000610056503820020000006162","hex");
  const webp = readWebP(bytes);
  assert.deepEqual(webp.chunks.map(c => [c.offset,c.length]), [[12,1],[22,2]]);
  assert.equal(webp.image_bytes, 2);
  assert.equal(webp.metadata_bytes, 1);
  bytes.writeUInt32LE(3, 26);
  assert.equal(readWebP(bytes).chunk_count, 1);
});

test("PNG chunk list is bounded while payload totals include all complete chunks", () => {
  const header = Buffer.from("89504e470d0a1a0a0000000d494844520000000100000001080200000000000000","hex");
  const data = Buffer.from("00000001494441540100000000", "hex");
  const parsed = parseNonJPEGStructure(Buffer.concat([header, ...Array(4100).fill(data)]));
  assert.equal(parsed.chunk_count, 4101);
  assert.equal(parsed.chunks.length, 4096);
  assert.equal(parsed.image_bytes, 4100);
  assert.equal(parsed.eoi_offset, -1);
});

test("string distribution includes matches beyond the first page", () => {
  const strings = extractStrings(Buffer.from("abcd\0".repeat(201)));
  assert.equal(strings.distribution.reduce((a,b) => a+b, 0), 201);
  assert.equal(strings.initial_page.length, 100);
});
