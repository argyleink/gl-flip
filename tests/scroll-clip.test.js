import assert from "node:assert/strict";
import test from "node:test";
import { GlFlip } from "../src/index.js";
import { SpringRect } from "../src/core/Physics.js";

// Just enough DOM for the scroll container walk and its geometry
const body = { name: "body" };
globalThis.document ??= { body, documentElement: {} };
globalThis.getComputedStyle ??= (el) => ({ position: "static", overflowX: "visible", overflowY: "visible", ...el.css });

const box = (css, parentElement, offsetParent = parentElement) => ({ css, parentElement, offsetParent });
const flip = Object.assign(Object.create(GlFlip.prototype), { glass: {} });
const scrollerOf = (el) => flip._scrollerOf(el, getComputedStyle(el), new Map());

function scroller({ scale = 1, scrollTop = 0 } = {}) {
  return {
    isConnected: true, scrollLeft: 0, scrollTop,
    clientLeft: 2, clientTop: 2, clientWidth: 296, clientHeight: 196, offsetWidth: 300, offsetHeight: 200,
    getBoundingClientRect: () => ({ left: 100, top: 50, width: 300 * scale, height: 200 * scale }),
  };
}

test("finds the scroll container an element is really clipped by", () => {
  const dialog = box({ position: "fixed" }, box({ overflowY: "auto" }, document.body));
  const list = box({ overflowY: "auto" }, dialog);
  assert.equal(scrollerOf(box({}, box({}, list))), list, "a list inside a fixed dialog still clips");
  assert.equal(scrollerOf(box({}, dialog)), null, "a fixed box escapes the containers around it");
  assert.equal(scrollerOf(box({ position: "fixed" }, list)), null);
  assert.equal(scrollerOf(box({ position: "absolute" }, list, document.body)), null, "contained outside the list");
  assert.equal(scrollerOf(box({ position: "absolute" }, box({}, list), list)), list);
});

test("clip box and scroll shift follow a scaled container", () => {
  const sc = scroller({ scale: 0.5 });
  const { x, y, w, h } = flip._clipRectOf(sc);
  assert.deepEqual({ x, y, w, h }, { x: 101, y: 51, w: 148, h: 98 });
  const track = { scroller: sc, scrollL: 0, scrollT: 0, clipRect: {}, spring: new SpringRect({ x: 0, y: 80, w: 9, h: 9 }) };
  assert.equal(flip._followScroller(track, new Map()), false);
  sc.scrollTop = 40;
  assert.equal(flip._followScroller(track, new Map()), true);
  assert.equal(track.spring.current.y, 60);
});

test("a flight coming in from outside is not clipped until it is inside", () => {
  const sc = scroller();
  const at = (y, extra) => ({ scroller: sc, clipRect: null, spring: new SpringRect({ x: 110, y, w: 50, h: 40 }), ...extra });
  assert.equal(flip._clippedIn(at(400)), null);
  assert.equal(flip._clippedIn(at(100)), sc);
  assert.equal(flip._clippedIn(at(400, { clipRect: {} })), sc, "already clipped: stays clipped");
  assert.equal(flip._clippedIn(at(100, { scroller: null })), null, "dropped by a drag: free");
});
