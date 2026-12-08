import test from "node:test";
import assert from "node:assert/strict";

import { openStreetMapUrls } from "../src/static/js/gps-preview.js";

test("openStreetMapUrls builds embed and external URLs centered on valid coordinates", () => {
  const result = openStreetMapUrls({
    latitude: 48.8584,
    longitude: 2.2945,
    formatted: "48.858400, 2.294500",
  });

  assert.ok(result);
  assert.equal(result.formatted, "48.858400, 2.294500");

  const embed = new URL(result.embedUrl);
  assert.equal(embed.origin, "https://www.openstreetmap.org");
  assert.equal(embed.pathname, "/export/embed.html");
  assert.equal(embed.searchParams.get("layer"), "mapnik");
  assert.equal(embed.searchParams.get("marker"), "48.858400,2.294500");

  const [minLon, minLat, maxLon, maxLat] = embed.searchParams.get("bbox").split(",").map(Number);
  assert.ok(minLon < 2.2945 && maxLon > 2.2945);
  assert.ok(minLat < 48.8584 && maxLat > 48.8584);

  const external = new URL(result.externalUrl);
  assert.equal(external.searchParams.get("mlat"), "48.858400");
  assert.equal(external.searchParams.get("mlon"), "2.294500");
  assert.equal(external.hash, "#map=15/48.858400/2.294500");
});

test("openStreetMapUrls clamps high-latitude and dateline bounding boxes", () => {
  const polar = openStreetMapUrls({ latitude: 89.999, longitude: 179.999 });
  assert.ok(polar);
  const [minLon, minLat, maxLon, maxLat] = new URL(polar.embedUrl).searchParams.get("bbox").split(",").map(Number);
  assert.ok(minLon >= -180 && maxLon <= 180);
  assert.ok(minLat >= -90 && maxLat <= 90);
});

test("openStreetMapUrls returns null for missing or out-of-range coordinates", () => {
  assert.equal(openStreetMapUrls(null), null);
  assert.equal(openStreetMapUrls({ latitude: 95, longitude: 0 }), null);
  assert.equal(openStreetMapUrls({ latitude: 0, longitude: -181 }), null);
  assert.equal(openStreetMapUrls({ latitude: Number.NaN, longitude: 10 }), null);
});
