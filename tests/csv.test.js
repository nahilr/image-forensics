import assert from "node:assert/strict";
import test from "node:test";
import { escapeCsvCell, formatCsv } from "../src/static/js/csv.js";

test("escapeCsvCell quotes special characters and formats nulls and objects", () => {
  assert.equal(escapeCsvCell("plain"), "plain");
  assert.equal(escapeCsvCell(null), "");
  assert.equal(escapeCsvCell(undefined), "");
  assert.equal(escapeCsvCell(42), "42");
  assert.equal(escapeCsvCell("a,b"), '"a,b"');
  assert.equal(escapeCsvCell('say "hi"'), '"say ""hi"""');
  assert.equal(escapeCsvCell("line1\nline2"), '"line1\nline2"');
  assert.equal(escapeCsvCell({ k: "v" }), '"{""k"":""v""}"');
});

test("formatCsv emits RFC 4180 CRLF lines", () => {
  const csv = formatCsv(["Tag", "Value"], [
    ["ifd0.Make", "Canon"],
    ["xmp.Note", 'Hello, "world"'],
  ]);
  assert.equal(csv, 'Tag,Value\r\nifd0.Make,Canon\r\nxmp.Note,"Hello, ""world"""');
});
