import test from "node:test";
import assert from "node:assert/strict";
import { readContent, reuseContent } from "../src/core/ContentFit.js";

const STYLE = {
  backgroundColor: "rgb(255, 255, 255)", backgroundImage: "none", backgroundClip: "border-box",
  borderImageSource: "none", boxShadow: "none", borderTopWidth: "0px", overflow: "visible",
  borderTopLeftRadius: "8px", borderTopRightRadius: "8px", borderBottomRightRadius: "8px", borderBottomLeftRadius: "8px",
  transform: "none", translate: "none", scale: "none", rotate: "none", filter: "none", backdropFilter: "none",
  clipPath: "none", maskImage: "none", mixBlendMode: "normal", content: "none",
};
const BOX = { x: 10, y: 2000, w: 100, h: 50, angle: 0 };

class FakeElement {
  constructor(text, left, top) {
    this.childNodes = [{ nodeType: 3, data: text }];
    this.rect = { left, top, width: 50, height: 20 };
  }
  hasAttribute() { return false; }
  getBoundingClientRect() { return this.rect; }
}

function card() {
  const el = {
    className: "card",
    getAttribute() { return this.className; },
    kids: [new FakeElement("Title", 14, 2005), new FakeElement("Copy", 14, 2027)],
    get childNodes() { return this.kids; },
    get childElementCount() { return this.kids.length; },
    get textContent() { return this.kids.map((k) => k.childNodes[0].data).join(""); },
    matches: () => true,
  };
  for (const k of el.kids) k.parentElement = el;
  return el;
}

function withDom(run) {
  let textReads = 0;
  globalThis.HTMLElement = FakeElement;
  globalThis.NodeFilter = { SHOW_ELEMENT: 1 };
  globalThis.getComputedStyle = () => STYLE;
  globalThis.document = {
    createTreeWalker: (root) => {
      const left = [...root.kids];
      return { nextNode: () => left.shift() ?? null };
    },
    createRange: () => ({
      selectNodeContents(node) { this.node = node; },
      getClientRects() { textReads++; return [{ left: 14, top: 2005, width: this.node.data.length, height: 16 }]; },
    }),
  };
  try {
    run(() => { const n = textReads; textReads = 0; return n; });
  } finally {
    for (const name of ["HTMLElement", "NodeFilter", "getComputedStyle", "document"]) delete globalThis[name];
  }
}

// measureContent() keeps one Range per module, made from the first document it
// saw. All cases share one fake document for that reason.
test("an offscreen card is measured again only when it looks different", () => withDom((reads) => {
  const el = card();
  const first = reuseContent(el, BOX, STYLE);
  assert.equal(reads(), 2, "never measured: measure it");

  assert.equal(reuseContent(el, BOX, STYLE), first);
  assert.equal(reads(), 0, "same card: no text reads");

  // Another grid column: moved, 1/64px wider
  for (const k of el.kids) k.rect = { ...k.rect, left: k.rect.left + 300 };
  assert.equal(reuseContent(el, { ...BOX, x: 310, w: 100 + 1 / 64 }, STYLE), first);
  assert.equal(reads(), 0);
  for (const k of el.kids) k.rect = { ...k.rect, left: k.rect.left - 300 };

  // A display: none child has no box to compare, wherever the card is
  const menu = card();
  menu.kids[1].rect = { left: 0, top: 0, width: 0, height: 0 };
  const before = readContent(menu, BOX, STYLE);
  menu.kids[0].rect = { ...menu.kids[0].rect, left: menu.kids[0].rect.left + 300 };
  reads();
  assert.equal(reuseContent(menu, { ...BOX, x: BOX.x + 300 }, STYLE), before);
  assert.equal(reads(), 0);

  const changes = {
    size: () => reuseContent(el, { ...BOX, w: 140 }, STYLE),
    class: () => { el.className = "card hot"; return reuseContent(el, BOX, STYLE); },
    color: () => reuseContent(el, BOX, { ...STYLE, backgroundColor: "rgb(0, 0, 0)" }),
    text: () => { el.kids[0].childNodes[0].data = "Other"; return reuseContent(el, BOX, STYLE); },
    "a child's box": () => { el.kids[0].rect = { ...el.kids[0].rect, width: 60 }; return reuseContent(el, BOX, STYLE); },
    "an added child": () => {
      const kid = new FakeElement("More", 14, 2040);
      kid.parentElement = el;
      el.kids.push(kid);
      return reuseContent(el, BOX, STYLE);
    },
    "a removed child": () => { el.kids.pop(); return reuseContent(el, BOX, STYLE); },
  };
  for (const [name, change] of Object.entries(changes)) {
    readContent(el, BOX, STYLE);
    reads();
    change();
    assert.equal(reads(), el.kids.length, name + " changed: measure it");
  }
}));
