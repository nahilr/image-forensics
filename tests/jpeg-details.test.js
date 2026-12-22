import test from 'node:test';
import assert from 'node:assert/strict';
import { markerLabel } from '../src/static/js/jpeg-details.js';

test('JPEG marker names distinguish frame, table, restart and application codes', () => {
  for (const [code, name] of Object.entries({C2:'SOF2', C4:'DHT', EF:'APP15', D7:'RST7', DA:'SOS', D9:'EOI'})) {
    assert.equal(markerLabel(code).split(' ')[0], name);
  }
});
