const MAX_LINK_LENGTH = 8000;
const PREFIX = "#report=";

export function makeReportLink(baseUrl, report) {
  if (typeof report !== "string" || !report) throw new Error("There is no report to share.");
  const url = new URL(baseUrl);
  url.hash = PREFIX + encodeURIComponent(report);
  if (url.href.length > MAX_LINK_LENGTH) throw new Error("This report is too long for a share link. Download the report instead.");
  return url.href;
}

export function readSharedReport(urlString) {
  const url = new URL(urlString);
  if (!url.hash.startsWith(PREFIX)) return null;
  if (url.href.length > MAX_LINK_LENGTH) throw new Error("The shared report link is too long.");
  let report;
  try { report = decodeURIComponent(url.hash.slice(PREFIX.length)); }
  catch { throw new Error("The shared report link is malformed."); }
  if (!report) throw new Error("The shared report is empty.");
  return report;
}
