import test from "node:test";
import assert from "node:assert/strict";
import { GlassLayer } from "../src/core/GlassLayer.js";

/** A glass layer in a window that can be resized. `sizes` lists every new canvas size. */
function layer(t, w, h, dpr = 1) {
  const before = globalThis.window;
  t.after(() => { globalThis.window = before; });
  const win = globalThis.window = { innerWidth: w, innerHeight: h, devicePixelRatio: dpr };
  const sizes = [];
  const style = { minWidth: "", minHeight: "" };
  let cw = 0;
  let ch = 0;
  const canvas = {
    style,
    getBoundingClientRect: () => ({
      left: 0, top: 0,
      width: Math.max(win.innerWidth, parseFloat(style.minWidth) || 0),
      height: Math.max(win.innerHeight, parseFloat(style.minHeight) || 0),
    }),
    get width() { return cw; },
    set width(v) { cw = v; },
    get height() { return ch; },
    set height(v) { ch = v; sizes.push(`${cw}x${ch}`); },
  };
  const glass = Object.assign(Object.create(GlassLayer.prototype), {
    canvas, isWebGL2: true, gl: { viewport() {}, clearColor() {}, clear() {} }, parking: { records: new Map([["card", { hit: {} }]]) },
    _cssRect: { left: 0, top: 0, width: 1, height: 1 }, _drawn: 0, _held: false, _dpr: dpr, _rawDpr: 0,
  });
  glass.syncViewport(true);
  sizes.length = 0;
  const resize = (iw, ih) => {
    win.innerWidth = iw;
    win.innerHeight = ih;
    glass._viewportDirty = true;
    glass.syncViewport();
  };
  return { glass, win, sizes, style, resize };
}

test("with nothing drawn, the canvas follows the window exactly", (t) => {
  const { glass, sizes, resize } = layer(t, 1000, 800);
  resize(990, 790);
  resize(1010, 810);
  assert.deepEqual(sizes, ["990x790", "1010x810"]);
  assert.equal(glass._held, false);
});

test("a window that shrinks under flying cards does not resize the canvas until they land", (t) => {
  const { glass, sizes, style, resize } = layer(t, 1000, 800);
  const rec = glass.parking.records.get("card");
  rec.hit = {};
  glass._drawn = 3;
  for (let i = 1; i <= 10; i++) resize(1000 - i * 10, 800 - i * 5);
  assert.deepEqual(sizes, []);
  assert.equal(glass._cssRect.width, 1000, "cards are placed on the canvas as it is");
  assert.ok(rec.hit, "hit boxes stay good on a canvas that did not change");
  glass._drawn = 0;
  glass.fitViewport();
  assert.deepEqual(sizes, ["900x750"]);
  assert.equal(style.minWidth + style.minHeight, "");
  assert.equal(glass._cssRect.width, 900);
  assert.equal(rec.hit, null);
  glass.fitViewport();
  assert.equal(sizes.length, 1);
});

test("a window that grows under flying cards resizes the canvas once for many events", (t) => {
  const { glass, sizes, resize } = layer(t, 1000, 800, 2);
  glass._drawn = 3;
  for (let i = 1; i <= 10; i++) resize(1000 + i * 10, 800);
  assert.deepEqual(sizes, ["2274x1600"]);
  assert.equal(glass._cssRect.width, 1137);
  assert.equal(glass._dpr, 2);
});

test("a turned phone, another screen or a restored context gets the exact size at once", (t) => {
  const { glass, win, sizes, resize } = layer(t, 402, 714, 3);
  glass._drawn = 3;
  resize(714, 402);
  assert.deepEqual(sizes, ["2142x1206"]);
  resize(700, 402);
  assert.equal(glass._held, true);
  win.devicePixelRatio = 1;
  resize(690, 402);
  assert.equal(sizes.at(-1), "690x402");
  assert.equal(glass._held, false);
  resize(680, 402);
  glass.resize();
  assert.equal(sizes.at(-1), "680x402");
  assert.equal(glass._held, false);
});

test("panning a zoomed page mid-flight holds nothing", (t) => {
  const { glass, sizes, resize } = layer(t, 1000, 800);
  glass._drawn = 3;
  resize(1000, 800);
  assert.deepEqual(sizes, []);
  assert.equal(glass._held, false);
});

test("a cleared layer (dispose() mid-flight) goes back to the window's size and stays with it", (t) => {
  const { glass, sizes, resize } = layer(t, 1000, 800);
  glass._drawn = 3;
  resize(900, 750);
  assert.deepEqual(sizes, []);
  glass.clear();
  resize(890, 740);
  assert.deepEqual(sizes, ["900x750", "890x740"]);
  assert.equal(glass._held, false);
});
