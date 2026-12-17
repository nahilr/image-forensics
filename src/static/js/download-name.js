// Keep output IDs intact for tab lookup, caches and analysis reports.
export function imageDownloadName(source, output) {
  const stem = source?.replace(/\.[^.]+$/, "") || source || "image";
  return stem + "_" + output.replace(/^browser_/, "");
}
