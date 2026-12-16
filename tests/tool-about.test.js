import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { renderAboutTool, toolAboutEntries } from "../src/static/js/tool-about.js";

test("every toolAboutEntries item provides scope, summary, guidance, and limits", () => {
  for (const [key, entry] of Object.entries(toolAboutEntries)) {
    assert.ok(entry.scope && entry.scope.trim().length > 0, `${key} missing scope`);
    assert.ok(entry.summary && entry.summary.trim().length > 40, `${key} summary too brief`);
    assert.ok(Array.isArray(entry.howToRead) && entry.howToRead.length > 0, `${key} missing howToRead`);
    assert.ok(Array.isArray(entry.limits) && entry.limits.length > 0, `${key} missing limits`);
  }
});

test("renderAboutTool populates structured summary, guidance, limits, and scope", () => {
  class FakeNode {
    constructor(tag) {
      this.tag = tag;
      this.className = "";
      this.textContent = "";
      this.children = [];
      this.parent = null;
    }
    append(...nodes) {
      for (const node of nodes) {
        if (node instanceof FakeFragment) {
          this.append(...node.children);
        } else {
          node.parent = this;
          this.children.push(node);
        }
      }
    }
    replaceChildren(...nodes) {
      this.children = [];
      this.append(...nodes);
    }
    closest(selector) {
      if (selector === ".dock-description-card") return this.card ?? null;
      return null;
    }
    querySelector(selector) {
      if (selector === ".dock-about-scope") return this.scopeNode ?? null;
      return null;
    }
  }
  class FakeFragment {
    constructor() { this.children = []; }
    append(...nodes) { this.children.push(...nodes); }
  }

  const original = globalThis.document;
  const scopeNode = new FakeNode("span");
  const card = new FakeNode("div");
  card.scopeNode = scopeNode;
  const host = new FakeNode("div");
  host.card = card;

  globalThis.document = {
    getElementById: (id) => (id === "ela-about-text" ? host : null),
    createElement: (tag) => new FakeNode(tag),
    createDocumentFragment: () => new FakeFragment(),
  };
  try {
    renderAboutTool("ela-about-text", "ela-view-ela");
    assert.equal(scopeNode.textContent, toolAboutEntries["ela-view-ela"].scope);
    assert.equal(host.children[0].className, "dock-about-summary");
    assert.equal(host.children[0].textContent, toolAboutEntries["ela-view-ela"].summary);
    assert.equal(host.children[1].children[0].textContent, "How to read & use");
    assert.equal(host.children[2].children[0].textContent, "Limits & caveats");
  } finally {
    globalThis.document = original;
  }
});

test("right sidebars contain only controls and about cards, with outputs moved to main view", async () => {
  const html = await readFile(new URL("../src/static/index.html", import.meta.url), "utf8");
  const docks = [...html.matchAll(/<aside class="studio-dock"[\s\S]*?<\/aside>/g)].map((m) => m[0]);
  assert.equal(docks.length, 13);
  for (const dock of docks) {
    assert.ok(dock.includes("dock-description-card"), "each studio-dock includes an About this tool card");
    assert.ok(!dock.includes("outputs-"), "outputs mounts are not inside studio-dock");
    assert.ok(!dock.includes("magnifier-hud"), "magnifier-hud is not inside studio-dock");
    assert.ok(!dock.includes("histogram-preview-canvas"), "histogram-preview-canvas is not inside studio-dock");
    assert.ok(!dock.includes("color-statistics"), "color-statistics is not inside studio-dock");
    assert.ok(!dock.includes("noise-regions"), "noise-regions is not inside studio-dock");
    assert.ok(!dock.includes("ela-regions"), "ela-regions is not inside studio-dock");
    assert.ok(!dock.includes("ela-curve-box"), "ela-curve-box is not inside studio-dock");
    assert.ok(!dock.includes("pca-metrics"), "pca-metrics is not inside studio-dock");
  }
});

