import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";
import test from "node:test";
import { splitOpenCv } from "../scripts/opencv-asset.mjs";

test("the production asset matches the installed OpenCV loader byte for byte", () => {
  const source = readFileSync(createRequire(import.meta.url).resolve("@techstark/opencv-js"), "utf8");
  // Use the package's own decoder as an independent reference.
  const decode = source.slice(source.indexOf("function binaryDecode("), source.indexOf("var readyPromiseResolve"));
  const find = source.slice(source.indexOf("function findWasmBinary()"), source.indexOf("function getBinarySync("));
  const original = runInNewContext(decode + find + ";findWasmBinary()", { Uint8Array });
  const { code, bytes, filename } = splitOpenCv(source);
  assert.deepEqual(bytes, original);
  assert.ok(code.includes(filename));
  assert.ok(code.length < bytes.length / 10);
});

test("unexpected OpenCV packaging fails the build explicitly", () => {
  assert.throws(() => splitOpenCv("unknown"), /packaging changed/);
});
