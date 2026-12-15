import { setToolBusy } from "./tool-activity.js";
import { outputInfo } from './output-info.js';

let sdkPromise;
let activeRequest = 0;
let currentState = null;

function isC2paPanelVisible() {
  const tab = document.getElementById('meta-tab-c2pa');
  if (tab) return tab.getAttribute('aria-selected') === 'true';
  const panel = document.getElementById('meta-panel-c2pa');
  return !panel || !panel.hasAttribute('hidden');
}

export function clearContentCredentials() {
  activeRequest += 1;
  setToolBusy("metadata", false, "c2pa");
  currentState = null;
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
    reader = await Reader.fromBlob(c2pa, file.type || undefined, file, context);
    return reader ? await reader.manifestStore() : null;
  } finally {
    try { if (reader) await reader.free(); } finally { c2pa.dispose(); }
  }
}

async function runCredentialRead(force = false) {
  const state = currentState;
  const section = document.getElementById('content-credentials');
  if (!state?.item || !section) return;
  if (!force && (state.loaded || state.pending)) return;
  const requestId = ++activeRequest;
  state.pending = true;
  setToolBusy("metadata", true, "c2pa", ["meta-tab-c2pa"]);
  state.onActivity?.();
  const output = section.querySelector('pre');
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
    const source = state.item.file;
    const file = source.slice(0, source.size, state.item.inspection?.metadata?.mime_type || source.type);
    const result = await readContentCredentials(file, await sdkPromise, anchors);
    if (requestId !== activeRequest) return;
    state.loaded = true;
    const trust = anchors ? 'Signer trust evaluation requested with the supplied policy. See the validation results below.' : 'Signer trust evaluation skipped. No local trust anchors supplied.';
    const scope = 'Remote manifests and certificate revocation were not checked.';
    output.textContent = result
      ? `${trust} ${scope}\n\n${JSON.stringify(result, null, 2)}`
      : `No readable embedded content credentials found. ${scope}`;
  } catch (error) {
    sdkPromise = null;
    if (requestId !== activeRequest) return;
    state.loaded = true;
    output.textContent = `Could not read content credentials: ${error.message}`;
  } finally {
    if (requestId === activeRequest) {
      state.pending = false;
      setToolBusy("metadata", false, "c2pa");
      state.onActivity?.();
    }
  }
}

export function ensureContentCredentials(force = false) {
  return runCredentialRead(force);
}

export function showContentCredentials(item, onActivity) {
  const container = document.getElementById('meta-panel-c2pa-mount') || document.getElementById('metadata-content-container');
  if (!container) return;
  let section = document.getElementById('content-credentials');
  if (!section) {
    section = document.createElement('section');
    section.id = 'content-credentials';
    section.className = 'panel-card space-y-4';
    section.innerHTML = '<div class="panel-toolbar"><div><h3 class="panel-heading">Content credentials (C2PA)</h3><p class="panel-subtext">Embedded claims are read automatically in your browser. Optionally supply trusted PEM certificates to check signer trust against your own policy; remote manifests and revocation checks are disabled.</p></div></div><div><label class="field-label" for="c2pa-anchors">Trust anchors (optional PEM file)</label><input id="c2pa-anchors" type="file" accept=".pem,.crt,.cer" class="block text-xs text-zinc-300 mt-1.5"></div><pre class="report-preview-pre" tabindex="0" aria-live="polite"></pre>';
    section.querySelector('h3').append(' ', outputInfo('content credentials', 'Displays embedded provenance claims and validation results. Trust depends on the supplied certificates; signatures cannot establish that the claims are true.'));
    container.append(section);
  }
  const output = section.querySelector('pre');
  output.textContent = '';
  section.querySelector('#c2pa-anchors').onchange = () => { void runCredentialRead(true); };
  currentState = { item, loaded: false, pending: false, onActivity };
  if (item?.inspection?.metadata?.c2pa_present || isC2paPanelVisible()) {
    void runCredentialRead(true);
  }
}
