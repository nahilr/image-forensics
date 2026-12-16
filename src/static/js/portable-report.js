const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (character) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[character]);

const isImageDataUrl = (value) => /^data:image\/(?:jpeg|png|webp|gif|bmp|x-icon|avif|heic|tiff);base64,[A-Za-z0-9+/]*={0,2}$/.test(value);

export async function collectPortableEvidence(analyses, fetchBlob = fetch, readBlob = imageDataUrl) {
  const files = Object.values(analyses || {}).flatMap((entry) => (entry.evidence_files || []).map((file) => ({ ...file, tool: entry.label })));
  return Promise.all(files.map(async (file) => {
    const { label, name, category, tool, description, unavailableReason, url } = file;
    const item = { label: label || name || 'Evidence', name, category, tool, description };
    if (unavailableReason || !url) return { ...item, unavailableReason: unavailableReason || 'No output was produced.' };
    try {
      if (!url.startsWith('blob:')) throw new Error('Not a local evidence URL');
      const response = await fetchBlob(url);
      if (!response.ok) throw new Error('Evidence could not be read');
      const dataUrl = await readBlob(await response.blob());
      if (!isImageDataUrl(dataUrl)) throw new Error('Unsupported evidence format');
      return { ...item, dataUrl };
    } catch {
      return { ...item, unavailableReason: 'Evidence could not be included in this export.' };
    }
  }));
}

export function portableReport(imageDataUrl, filename, markdown, report, evidence = [], previewDataUrl = imageDataUrl) {
  if (!isImageDataUrl(imageDataUrl)) {
    throw new Error('The original image cannot be embedded in this report.');
  }
  const name = escapeHtml(filename);
  const outputs = evidence.map((item) => {
    const label = escapeHtml(item.label || 'Evidence');
    const detail = [item.tool, item.category, item.description].filter(Boolean).map(escapeHtml).join(' · ');
    const body = isImageDataUrl(item.dataUrl || '') ? `<img src="${item.dataUrl}" alt="${label}">` : `<p>Unavailable: ${escapeHtml(item.unavailableReason || 'No image available.')}</p>`;
    return `<section><h3>${label}</h3><p>${detail}</p>${body}</section>`;
  }).join('');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"><title>Image inspection: ${name}</title><style>body{font:16px/1.5 system-ui,sans-serif;max-width:75rem;margin:2rem auto;padding:0 1rem;color:#222}img{max-width:100%;height:auto}pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#f4f4f5;padding:1rem}summary{cursor:pointer}</style></head><body><h1>Image inspection: ${name}</h1><p>This file contains the original image, evidence images and report. Anyone with this file can read or change them.</p><p><a href="${imageDataUrl}" download="${name}">Download original image</a></p><img src="${isImageDataUrl(previewDataUrl) ? previewDataUrl : imageDataUrl}" alt="Image preview: ${name}"><h2>Report</h2><pre>${escapeHtml(markdown)}</pre><h2>Evidence</h2>${outputs || '<p>No evidence outputs were available.</p>'}<details><summary>Complete structured report (JSON)</summary><pre>${escapeHtml(JSON.stringify(report, null, 2))}</pre></details></body></html>`;
}

export function imageDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error || new Error('Could not read the original image.'));
    reader.onabort = () => reject(new Error('Reading the original image was cancelled.'));
    reader.readAsDataURL(file);
  });
}

export function createPortableReportControl(button, status, download, readOriginal = imageDataUrl, renderPreviews = async () => []) {
  let current = { image: null, busy: false, message: '' };

  return (image, results) => {
    if (current.image !== image) {
      current.controller?.abort();
      current = { image, busy: false, message: '' };
    }
    const context = current;
    const hasReport = Boolean(image && results?.summary_md);
    button.disabled = !hasReport || context.busy;
    status.textContent = context.message;
    button.onclick = hasReport ? async () => {
      if (context.busy || current !== context) return;
      context.busy = true;
      context.controller = new AbortController();
      button.disabled = true;
      context.message = 'Preparing portable report…';
      status.textContent = context.message;
      try {
        const source = image.file.slice(0, image.file.size, image.inspection.metadata.mime_type);
        const [original, evidence, previews, previewDataUrl] = await Promise.all([
          readOriginal(source), collectPortableEvidence(results.analyses),
          renderPreviews(image, results.analyses, context.controller.signal).catch(error => [{
            label: 'Supplemental previews', unavailableReason: error.message || String(error),
          }]),
          image.inspection.previewBlob ? imageDataUrl(image.inspection.previewBlob) : undefined,
        ]);
        for (const { blob, ...preview } of previews) {
          try {
            evidence.push(blob ? { ...preview, dataUrl: await imageDataUrl(blob) }
              : { ...preview, unavailableReason: preview.unavailableReason || 'No image available.' });
          } catch {
            evidence.push({ ...preview, unavailableReason: 'Preview could not be embedded.' });
          }
        }
        if (current !== context) return;
        const html = portableReport(original, image.filename, results.summary_md, results.report, evidence, previewDataUrl);
        download(`${image.filename}_forensics_report.html`, html);
        context.message = 'Portable report downloaded.';
      } catch (error) {
        context.message = `Could not prepare portable report: ${error.message}`;
      } finally {
        context.controller.abort();
        context.controller = null;
        context.busy = false;
        if (current === context) {
          button.disabled = !button.onclick;
          status.textContent = context.message;
        }
      }
    } : null;
  };
}
