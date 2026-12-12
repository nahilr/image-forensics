import assert from "node:assert/strict";
import test from "node:test";
import { metadataGroups } from "../src/static/js/metadata-sources.js";

test("metadata grouping preserves native and XMP fields with the same names", () => {
  const groups = metadataGroups({
    "XMP.exif.DateTimeOriginal":"edited", "exif.DateTimeOriginal":"camera",
    "iptc.Caption":"caption", "XMP.iptc.Caption":"copy", "gps.GPSLatitude":[1,2,3],
  });
  assert.equal(groups.length,4);
  const xmp = groups.find(group => group.title === "XMP");
  assert.deepEqual(xmp.entries, [["XMP.exif.DateTimeOriginal","edited"],["XMP.iptc.Caption","copy"]]);
  assert.equal(groups.find(group => group.title.startsWith("EXIF · Capture")).entries[0][1],"camera");
  assert.equal(groups.find(group => group.title === "IPTC").entries.length,1);
  assert.equal(groups.find(group => group.title.includes("GPS")).entries[0][1],"[1,2,3]");
  assert.ok(groups.every(group => group.info.length > 0));
});

test("unknown sections and unqualified tags survive grouping", () => {
  assert.deepEqual(metadataGroups({}),[]);
  const groups = metadataGroups({"custom.field":"<tag>",Unnamed:0,"constructor.field":false});
  assert.deepEqual(groups.map(group=>group.entries[0][1]),["<tag>","0","false"]);
});
