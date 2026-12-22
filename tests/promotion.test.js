import test from "node:test";
import assert from "node:assert/strict";
import { Promotion } from "../src/core/Promotion.js";

// Two child layers inside a card that lands at 100,100 400x200
function card({ liveLayout = false, clip = false } = {}) {
  const calls = [];
  const root = { id: "root" };
  const layer = (id, surface) => ({
    el: { id }, surface, synced: null,
    hit: { canvasTransform: {}, canvasClip: clip ? {} : undefined },
    item: { spring: { current: { x: 0, y: 0, w: surface.w, h: surface.h } } },
  });
  const axis = (target) => ({ target, velocity: 0 });
  const current = { x: 0, y: 0, w: 200, h: 100 };
  const spring = {
    x: axis(100), y: axis(100), w: axis(400), h: axis(200), magX: axis(0), magY: axis(0), current,
    geometryResting: () => [spring.x, spring.y, spring.w, spring.h].every((a) => Math.abs(a.velocity) < 1),
  };
  const layers = [layer("a", { x: 10, y: 10, w: 80, h: 30 }), layer("b", { x: 300, y: 150, w: 80, h: 30 })];
  const records = new Map([[root, { hit: null }]]);
  const promotion = Object.assign(Object.create(Promotion.prototype), {
    track: { spring }, root, matrix: {}, liveLayout, frame: { spring: { current } },
    plan: { last: { w: 400, h: 200, border: 1, clip }, layers },
    glass: {
      _cssRect: { left: 0, top: 0 }, parking: { records },
      canvas: { updateElementGeometry: (el, g) => calls.push([el.id, { ...g.canvasTransform }, { ...g.canvasClip }]) },
    },
  });
  const move = (dx) => {
    current.x += dx;
    for (const p of layers) p.item.spring.current.x += dx;
  };
  // Runs one frame, returns the synced ids in call order
  const frame = () => {
    calls.length = 0;
    promotion.syncGeometry();
    return calls.map(([id]) => id).join();
  };
  return { spring, layers, records, root, calls, move, frame, promotion };
}

test("a fast card syncs once, on its landing layout", () => {
  const c = card();
  c.spring.x.velocity = 2000;
  assert.equal(c.frame(), "root,a,b");
  assert.deepEqual(c.calls.map((call) => call[1]), [
    { a: 1, d: 1, e: 100, f: 100 }, { a: 1, d: 1, e: 110, f: 110 }, { a: 1, d: 1, e: 400, f: 250 },
  ]);
  for (let i = 0; i < 5; i++) {
    c.move(30);
    assert.equal(c.frame(), "");
  }
});

test("a slow card trails by 2px, then rests on the exact spot", () => {
  const c = card();
  c.spring.x.velocity = 100;
  assert.equal(c.frame(), "root,a,b");
  c.move(1.5);
  assert.equal(c.frame(), "");
  c.move(1);
  assert.equal(c.frame(), "root,a,b");
  c.move(1);
  assert.equal(c.frame(), "");
  c.spring.x.velocity = 0;
  assert.equal(c.frame(), "root,a,b");
  assert.deepEqual(c.calls.map((call) => call[1].e), [3.5, 3.5, 3.5]);
  assert.equal(c.frame(), "");
});

test("a fast clipped card lands with the final padding box as its clip", () => {
  const c = card({ clip: true });
  c.spring.x.velocity = 2000;
  c.frame();
  assert.deepEqual(c.calls[1][2], { x: -9, y: -9, width: 398, height: 198 });
  assert.deepEqual(c.calls[2][2], { x: -299, y: -149, width: 398, height: 198 });
});

test("a fast card retargeted to another size follows the drawn boxes", () => {
  const c = card();
  c.spring.w.target = 600;
  c.spring.x.velocity = 2000;
  c.move(30);
  assert.equal(c.frame(), "root,a,b");
  assert.deepEqual(c.calls.map((call) => call[1].e), [30, 30, 30]);
  c.move(30);
  assert.equal(c.frame(), "root,a,b");
});

test("a moved canvas reaches the children of a resting card", () => {
  const c = card();
  c.frame();
  c.promotion.glass._cssRect.left = 40;
  c.records.get(c.root).hit = null;
  assert.equal(c.frame(), "root,a,b");
  assert.deepEqual(c.calls.map((call) => call[1].e), [-40, -40, -40]);
  assert.equal(c.frame(), "");
});

test("one child out of budget raises the whole card in order", () => {
  const c = card();
  c.spring.w.velocity = 100;
  c.frame();
  c.layers[1].item.spring.current.x += 3;
  assert.equal(c.frame(), "root,a,b");
});

test("a dropped parking hit box forces a sync", () => {
  const c = card();
  c.frame();
  assert.equal(c.frame(), "");
  c.records.get(c.root).hit = null;
  assert.equal(c.frame(), "root,a,b");
});

test("live layouts stay on the drawn boxes every frame", () => {
  const c = card({ liveLayout: true });
  c.spring.x.velocity = 2000;
  assert.equal(c.frame(), "root,a,b");
  assert.deepEqual(c.calls.map((call) => call[1].e), [0, 0, 0]);
  assert.equal(c.frame(), "root,a,b");
});
