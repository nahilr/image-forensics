import { outputInfo } from './output-info.js';

let sdkPromise;

export function clearContentCredentials() {
  const section = document.getElementById('content-credentials');
  if (section) section.remove();
}

export async function readContentCredentials(file, sdk, anchors = '') {
  const { createC2pa, Reader, Context, wasmSrc } = sdk;
  const c2pa = await createC2pa({ wasmSrc });
  let reader;
  try {
    const context = new Context({
      verify: { remoteManifestFetch: false, ocspFetch: false, verifyTrust: Boolean(anchors) },
      ...(anchors ? { trust: { userAnchors: anchors } } : {}),
    });
    reader = await Reader.fromBlob(c2pa, file.type, file, context);
    return await reader.manifestStore();
  } finally {
    try { if (reader) await reader.free(); } finally { c2pa.dispose(); }
  }
}

export function showContentCredentials(item) {
  const container = document.getElementById('meta-panel-c2pa-mount') || document.getElementById('metadata-content-container');
  if (!container) return;
  let section = document.getElementById('content-credentials');
  if (!section) {
    section = document.createElement('section');
    section.id = 'content-credentials';
    section.className = 'panel-card space-y-4';
    section.innerHTML = '<div class="panel-toolbar"><div><h3 class="panel-heading">Content credentials (C2PA)</h3><p class="panel-subtext">Read embedded claims locally. Optionally supply trusted PEM certificates to check signer trust against your own policy. Remote manifests and revocation checks are disabled.</p></div><button type="button" class="case-tool-btn">Read credentials</button></div><div><label class="field-label" for="c2pa-anchors">Trust anchors (optional PEM file)</label><input id="c2pa-anchors" type="file" accept=".pem,.crt,.cer" class="block text-xs text-zinc-300 mt-1.5"></div><pre class="report-preview-pre" tabindex="0" aria-live="polite"></pre>';
    section.querySelector('h3').append(' ', outputInfo('content credentials', 'Displays embedded provenance claims and validation results. Trust depends on the supplied certificates; signatures cannot establish that the claims are true.'));
    container.append(section);
  }
  const button = section.querySelector('button.case-tool-btn');
  const output = section.querySelector('pre');
  output.textContent = '';
  button.disabled = false;
  button.onclick = async () => {
    button.disabled = true;
    output.textContent = 'Reading embedded credentials…';
    try {
      const anchorFile = section.querySelector('#c2pa-anchors').files[0];
      if (anchorFile && anchorFile.size > 1024 * 1024) throw new Error('Trust anchor file exceeds 1 MiB.');
      const anchors = anchorFile ? await anchorFile.text() : '';
      if (anchorFile && !/-----BEGIN CERTIFICATE-----[\s\S]+-----END CERTIFICATE-----/.test(anchors)) throw new Error('Select a PEM file containing one or more certificates.');
      sdkPromise ||= Promise.all([
        import('@contentauth/c2pa-web'),
        import('@contentauth/c2pa-web/resources/c2pa.wasm?url'),
      ]).then(([sdk, wasm]) => ({ ...sdk, wasmSrc: wasm.default }));
      const file = item.file.slice(0, item.file.size, item.inspection?.metadata?.mime_type || item.file.type);
      const result = await readContentCredentials(file, await sdkPromise, anchors);
      if (button.onclick !== handler) return;
      output.textContent = result ? JSON.stringify(result, null, 2) : 'No embedded content credentials found.';
    } catch (error) {
      sdkPromise = null;
      if (button.onclick !== handler) return;
      output.textContent = `Could not read content credentials: ${error.message}`;
    } finally {
      if (button.onclick === handler) button.disabled = false;
    }
  };
  const handler = button.onclick;
}
