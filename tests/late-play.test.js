import test from "node:test";
import assert from "node:assert/strict";
import { GlFlip } from "../src/index.js";
import { SpringRect } from "../src/core/Physics.js";
import { TexturePool } from "../src/core/TexturePool.js";

const BOX = { x: 0, y: 0, w: 70, h: 80, radius: 0 };
const soon = () => performance.now() + 1000;

/** One frame of a flying card whose element just grew, `held` or not. */
function grow(heldUntil) {
  const calls = [];
  const el = {};
  const track = { el, spring: new SpringRect(BOX), hovered: true, texEntry: { heldUntil } };
  const live = { ...BOX, w: 140, angle: 0 };
  const flip = Object.assign(Object.create(GlFlip.prototype), {
    active: new Map([[el, track]]),
    stats: { frames: 0 },
    glass: {
      isWebGL2: true,
      pool: { snapshotToFrom: () => calls.push("copy"), upload: () => (calls.push("upload"), track.texEntry) },
    },
    _lastTime: 0, _lastScrollX: 0, _lastScrollY: 0, _layoutDirty: true, _clipMemo: new Map(),
    _toRender: [], _toReveal: [], _toFinish: [], _toDelete: [],
    _liveRect: () => live,
    _measure: () => ({ ...live, radius: 0, corners: null }),
    _outOfReach: () => false,
    _shouldRender: () => false,
    _drawSoon() {},
  });
  globalThis.window = { scrollX: 0, scrollY: 0 };
  try {
    flip._step(16);
  } finally {
    delete globalThis.window;
  }
  return { calls: calls.join(), width: track.spring.w.target, looksAgain: flip._layoutDirty };
}

test("a captured card keeps its size and picture until play()", () => {
  assert.deepEqual(grow(soon()), { calls: "", width: 70, looksAgain: true });
});

test("a card nobody plays follows its new size once the wait is over", () => {
  assert.deepEqual(grow(0), { calls: "copy,upload", width: 140, looksAgain: false });
});

test("a sharper raster waits for a captured card without blocking the others", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const canvas = {};
  const ran = [];
  const job = (heldUntil) => {
    const el = { isConnected: true, parentElement: null };
    return { el, entry: { version: 1, heldUntil }, version: 1 };
  };
  const held = job(soon());
  const free = job(0);
  const pool = Object.assign(Object.create(TexturePool.prototype), {
    canvas, _foTimer: 0, _foreignObjectSupported: true, _foQueue: [held, free],
    entries: new Map([held, free].map((j) => [j.el, j.entry])),
    _runForeignObjectUpgrade: (el) => ran.push(el),
  });
  pool._pumpForeignObjectQueue();
  t.mock.timers.tick(16);
  assert.deepEqual(ran, [free.el]);
  held.entry.heldUntil = 0; // play()
  t.mock.timers.tick(16);
  assert.deepEqual(ran, [free.el, held.el]);
});

test("a fade covers its first frame with the old picture, not a clone of the new content", () => {
  const ghosted = (mix, texFrom) => {
    const el = {};
    const spring = new SpringRect(BOX);
    spring.mix.value = mix;
    spring.mix.target = 1;
    let ghosts = 0;
    const flip = Object.assign(Object.create(GlFlip.prototype), {
      stats: { frames: 0 },
      glass: { pool: { hasCover: () => false, hasTexture: () => true } },
      _parking: () => ({ parkMany: () => new Set(), ghost: () => ++ghosts, alignGhosts() {} }),
      _look: () => null,
    });
    flip._parkTracks([{ el, spring, texEntry: { texFrom } }]);
    return ghosts;
  };
  assert.equal(ghosted(0, {}), 0);
  assert.equal(ghosted(0, null), 1);
  assert.equal(ghosted(1, {}), 1);
});
