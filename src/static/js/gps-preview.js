/**
 * Build validated OpenStreetMap embed and external map URLs from metadata GPS coordinates.
 */
export function openStreetMapUrls(gps) {
  const latitude = Number(gps?.latitude);
  const longitude = Number(gps?.longitude);
  if (
    !Number.isFinite(latitude)
    || !Number.isFinite(longitude)
    || Math.abs(latitude) > 90
    || Math.abs(longitude) > 180
  ) {
    return null;
  }

  const latStr = latitude.toFixed(6);
  const lonStr = longitude.toFixed(6);
  const latDelta = 0.008;
  const lonDelta = latDelta / Math.max(Math.cos((latitude * Math.PI) / 180), 0.25);

  const bbox = [
    Math.max(-180, longitude - lonDelta),
    Math.max(-90, latitude - latDelta),
    Math.min(180, longitude + lonDelta),
    Math.min(90, latitude + latDelta),
  ].map((value) => value.toFixed(6)).join(",");

  const marker = `${latStr},${lonStr}`;
  const embed = new URL("https://www.openstreetmap.org/export/embed.html");
  embed.searchParams.set("bbox", bbox);
  embed.searchParams.set("layer", "mapnik");
  embed.searchParams.set("marker", marker);

  const external = new URL("https://www.openstreetmap.org/");
  external.searchParams.set("mlat", latStr);
  external.searchParams.set("mlon", lonStr);
  external.hash = `#map=15/${latStr}/${lonStr}`;

  return {
    latitude,
    longitude,
    formatted: gps?.formatted || `${latStr}, ${lonStr}`,
    embedUrl: embed.toString(),
    externalUrl: external.toString(),
  };
}
