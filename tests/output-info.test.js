import assert from 'node:assert/strict';
import test from 'node:test';
import { outputInfo } from '../src/static/js/output-info.js';

test('output help opens for hover and focus and closes with Escape', () => {
  class Element {
    constructor() { this.listeners = {}; this.attributes = {}; this.children = []; this.hidden = false; }
    setAttribute(name, value) { this.attributes[name] = value; }
    addEventListener(name, listener) { this.listeners[name] = listener; }
    append(...children) { this.children.push(...children); }
    matches() { return false; }
  }
  const original = globalThis.document;
  const listeners = {};
  globalThis.document = { createElement: () => new Element(), activeElement: null, addEventListener: (name, fn) => { listeners[name] = fn; } };
  try {
    const wrapper = outputInfo('ELA', 'Recompression differences');
    const [button, panel] = wrapper.children;
    assert.equal(panel.hidden, true);
    wrapper.listeners.pointerenter({ pointerType: 'mouse' });
    assert.equal(panel.hidden, false);
    assert.equal(button.attributes['aria-expanded'], 'true');
    listeners.keydown({ key: 'Escape', stopPropagation() {} });
    assert.equal(panel.hidden, true);
    button.listeners.focus();
    assert.equal(panel.hidden, false);
    button.listeners.blur({ relatedTarget: null });
    assert.equal(panel.hidden, true);
    wrapper.listeners.pointerenter({ pointerType: 'touch' });
    assert.equal(panel.hidden, true);
    button.listeners.click();
    assert.equal(panel.hidden, false);
  } finally { globalThis.document = original; }
});
