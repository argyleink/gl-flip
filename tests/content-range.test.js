import test from "node:test";
import assert from "node:assert/strict";
import { measureContent } from "../src/core/ContentFit.js";

class FakeElement {
  constructor(text) {
    this.childNodes = [{ nodeType: 3, data: text }];
  }
  hasAttribute() { return false; }
  getBoundingClientRect() { return { left: 14, top: 9, width: 50, height: 20 }; }
}

function card(text) {
  const child = new FakeElement(text);
  return { child, childElementCount: 1, childNodes: [child], matches: () => true };
}

const STYLE = {
  backgroundColor: "rgb(255, 255, 255)", backgroundImage: "none", backgroundClip: "border-box",
  borderImageSource: "none", boxShadow: "none", borderTopWidth: "0px", overflow: "visible",
  borderTopLeftRadius: "8px", borderTopRightRadius: "8px", borderBottomRightRadius: "8px", borderBottomLeftRadius: "8px",
  transform: "none", translate: "none", scale: "none", rotate: "none", filter: "none", backdropFilter: "none",
  clipPath: "none", maskImage: "none", mixBlendMode: "normal", content: "none",
};

// Each live Range is work for every later DOM change until it is collected
test("measuring many cards creates one Range, and each card gets its own text box", () => {
  let created = 0;
  globalThis.HTMLElement = FakeElement;
  globalThis.NodeFilter = { SHOW_ELEMENT: 1 };
  globalThis.getComputedStyle = () => STYLE;
  globalThis.document = {
    createTreeWalker: (root) => {
      const left = [root.child];
      return { nextNode: () => left.shift() ?? null };
    },
    createRange: () => {
      created++;
      return {
        selectNodeContents(node) { this.node = node; },
        getClientRects() { return [{ left: 15, top: 10, width: this.node.data.length, height: 16 }]; },
      };
    },
  };
  try {
    const box = { x: 10, y: 5, w: 100, h: 50, angle: 0 };
    const widths = ["a", "bbb", "cc"].map((text) => {
      const el = card(text);
      return measureContent(el, box, STYLE).parts.get(el.child).text;
    });
    assert.deepEqual(widths, [1, 3, 2].map((w) => ({ x: 5, y: 5, w, h: 16 })));
    assert.equal(created, 1);
  } finally {
    for (const name of ["HTMLElement", "NodeFilter", "getComputedStyle", "document"]) delete globalThis[name];
  }
});
