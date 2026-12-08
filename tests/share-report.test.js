import assert from "node:assert/strict";
import test from "node:test";
import { makeReportLink, readSharedReport } from "../src/static/js/share-report.js";

test("report links round-trip text safely without sending it in the request URL", () => {
  const report = "# Evidence\nImage: café.jpg\n<script>alert(1)</script>";
  const link = makeReportLink("https://example.com/app?case=1#old", report);
  const url = new URL(link);
  assert.equal(`${url.origin}${url.pathname}${url.search}`, "https://example.com/app?case=1");
  assert.equal(readSharedReport(link), report);
  assert.equal(readSharedReport("https://example.com/#other"), null);
});

test("report links reject invalid, empty, and overlong content", () => {
  assert.throws(() => makeReportLink("https://example.com/", ""));
  assert.throws(() => makeReportLink("https://example.com/", "x".repeat(8000)), /too long/);
  assert.throws(() => readSharedReport("https://example.com/#report=%zz"), /malformed/);
  assert.throws(() => readSharedReport("https://example.com/#report="), /empty/);
  assert.throws(() => readSharedReport("https://example.com/#report=" + "x".repeat(8000)), /too long/);
});
