import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cloneSettings } from '../src/static/js/clone-settings.js';

const defaults = { detail: 20, difference: 7, cluster: 8, blockExponent: 4, maxImageSize: 1024 };

test('copy-move settings use defaults and clamp input to safe bounds', () => {
  assert.deepEqual(cloneSettings(), defaults);
  assert.deepEqual(cloneSettings({ detail: '-2', difference: '99', cluster: '4.7' }), { ...defaults, detail: 0, difference: 30, cluster: 5 });
  assert.deepEqual(cloneSettings({ detail: 'bad', difference: '', cluster: null }), defaults);
  assert.deepEqual(cloneSettings({ blockExponent: 0, maxImageSize: 3000, cluster: 1 }),
    { ...defaults, blockExponent: 1, maxImageSize: 2048, cluster: 1 });
});
