import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cloneSettings } from '../src/static/js/clone-settings.js';

test('copy-move settings use defaults and clamp input to safe bounds', () => {
  assert.deepEqual(cloneSettings(), { detail: 45, difference: 7, cluster: 16 });
  assert.deepEqual(cloneSettings({ detail: '-2', difference: '99', cluster: '4.7' }), { detail: 0, difference: 30, cluster: 5 });
  assert.deepEqual(cloneSettings({ detail: 'bad', difference: '', cluster: null }), { detail: 45, difference: 7, cluster: 16 });
});
