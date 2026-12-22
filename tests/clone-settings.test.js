import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cloneSettings } from '../src/static/js/clone-settings.js';

const defaults = { blockExponent: 4, maxImageSize: 1024 };

test('copy-move keeps only the block size and image sampling settings', () => {
  assert.deepEqual(cloneSettings(), defaults);
  assert.deepEqual(cloneSettings({ detail: 45, difference: 0, cluster: 99 }), defaults);
  assert.deepEqual(cloneSettings({ blockExponent: 0, maxImageSize: 3000 }),
    { blockExponent: 1, maxImageSize: 2048 });
  assert.deepEqual(cloneSettings({ minContrast: 140, minSeparation: -5, minPairs: 80 }),
    { ...defaults, minContrast: 100, minSeparation: 0, minPairs: 50 });
});
