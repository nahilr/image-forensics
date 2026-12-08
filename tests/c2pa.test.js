import assert from 'node:assert/strict';
import test from 'node:test';
import { readContentCredentials } from '../src/static/js/c2pa-view.js';

test('C2PA reading disables remote resources and releases the reader and worker', async () => {
  let settings, freed = false, disposed = false;
  const sdk = {
    wasmSrc: 'local.wasm',
    createC2pa: async () => ({ dispose() { disposed = true; } }),
    Context: class { constructor(value) { settings = value; } },
    Reader: { fromBlob: async () => ({ manifestStore: async () => ({ active_manifest: 'test' }), free: async () => { freed = true; } }) },
  };
  assert.deepEqual(await readContentCredentials(new Blob(['test'], { type: 'image/jpeg' }), sdk), { active_manifest: 'test' });
  assert.equal(settings.verify.remoteManifestFetch, false);
  assert.equal(settings.verify.ocspFetch, false);
  assert.equal(settings.verify.verifyTrust, false);
  assert.ok(freed && disposed);
  await readContentCredentials(new Blob(['test'], { type: 'image/jpeg' }), sdk, 'trusted PEM');
  assert.equal(settings.verify.verifyTrust, true);
  assert.equal(settings.trust.userAnchors, 'trusted PEM');
});
