import assert from "node:assert/strict";
import test from "node:test";
import { formatMetadataValue, metadataGroups } from "../src/static/js/metadata-sources.js";

test("metadata categories keep native EXIF and IPTC separate from XMP namespaces", () => {
  const groups = metadataGroups({
    "XMP.exif.DateTimeOriginal": "edited", "exif.DateTimeOriginal": "camera",
    "iptc.Caption": "caption", "XMP.iptc.Caption": "copy", "gps.GPSLatitude": [1, 2, 3],
    "ifd0.Orientation": 1, "ifd1.Compression": 6, "iptc.City": "Paris",
  });
  assert.deepEqual(groups.map(group => group.title), ["EXIF", "XMP", "IPTC"]);
  const [exif, xmp, iptc] = groups;
  assert.deepEqual(exif.categories, [
    { title: "Primary image (IFD0)", entries: [["ifd0.Orientation", "1"]] },
    { title: "Capture settings", entries: [["exif.DateTimeOriginal", "camera"]] },
    { title: "GPS", entries: [["gps.GPSLatitude", "[1,2,3]"]] },
    { title: "Thumbnail (IFD1)", entries: [["ifd1.Compression", "6"]] },
  ]);
  assert.deepEqual(xmp.categories, [
    { title: "exif", entries: [["XMP.exif.DateTimeOriginal", "edited"]] },
    { title: "iptc", entries: [["XMP.iptc.Caption", "copy"]] },
  ]);
  assert.deepEqual(iptc.categories, [
    { title: "Content", entries: [["iptc.Caption", "caption"]] },
    { title: "Location", entries: [["iptc.City", "Paris"]] },
  ]);
  assert.ok(groups.every(group => group.info.length > 0));
});

test("unknown sources and unqualified tags survive grouping", () => {
  assert.deepEqual(metadataGroups({}), []);
  const groups = metadataGroups({ "custom.field": "<tag>", Unnamed: 0, "constructor.field": false });
  assert.deepEqual(groups.map(group => group.categories[0].title), ["Tags", "Tags", "Tags"]);
  assert.deepEqual(groups.map(group => group.categories[0].entries[0][1]), ["<tag>", "0", "false"]);
});

test("formatMetadataValue formats known EXIF enums and byte arrays unless raw is true", () => {
  assert.equal(formatMetadataValue("ifd0.Orientation", 6, false), "Rotate 90° CW (6)");
  assert.equal(formatMetadataValue("ifd0.Orientation", 6, true), "6");
  const arr = Array.from({ length: 12 }, (_, i) => i);
  assert.equal(formatMetadataValue("icc.BlueMatrixColumn", arr, false), "Byte array (12 values)");
  assert.equal(formatMetadataValue("icc.BlueMatrixColumn", arr, true), JSON.stringify(arr));
});
