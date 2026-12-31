import test from "node:test";
import assert from "node:assert/strict";
import { GlFlip } from "../src/index.js";
import { SpringRect } from "../src/core/Physics.js";
import { TexturePool } from "../src/core/TexturePool.js";

const BOX = { x: 0, y: 0, w: 70, h: 80, radius: 0 };

/** A card in flight on the raster tier. The clock moves 16ms per frame(). */
function flying(t, { keepAlive = false } = {}) {
  let now = 1000;
  t.mock.method(performance, "now", () => now);
  const el = { style: {} };
  const calls = [];
  const box = { ...BOX, angle: 0 };
  const entry = { texTo: { w: 70 }, texFrom: null, hold: null };
  const track = {
    el, spring: new SpringRect({ ...BOX, x: 300 }), texEntry: entry, keepAlive,
    opaqueBg: true, inTransition: true, handoffOpacity: 1,
  };
  track.spring.retarget({ ...BOX });
  track.spring.mix.snap(1);
  const flip = Object.assign(Object.create(GlFlip.prototype), {
    active: new Map([[el, track]]),
    options: { physics: "snappy", vertexEffect: "none", fragmentEffect: "none" },
    stats: { frames: 0 },
    glass: {
      isWebGL2: true,
      syncViewport() {},
      pool: {
        entries: new Map([[el, entry]]),
        hasTexture: () => true,
        snapshotToFrom: () => calls.push("copy"),
        upload: () => (calls.push("upload"), entry),
      },
    },
    _lastTime: now, _lastScrollX: 0, _lastScrollY: 0, _layoutDirty: false, _clipMemo: new Map(),
    _toRender: [], _toReveal: [], _toFinish: [], _toDelete: [],
    _parking: () => null,
    _liveRect: () => ({ ...box }),
    _measureBox: () => ({ ...box }),
    _measure: () => ({ ...box, radius: 0, corners: null }),
    _outOfReach: () => false,
    _scrollClamp: () => ({ dx: 0, dy: 0 }),
  });
  for (const name of ["_homeTrack", "_carryScroll", "_hide", "_unhide", "_drawSoon", "_wake"]) flip[name] = () => {};
  for (const name of ["_canPreserve", "_clippedIn", "_scrollerOf", "_readFade", "_shouldRender"]) flip[name] = () => null;
  flip._isOnScreen = () => true;
  globalThis.window = { scrollX: 0, scrollY: 0 };
  globalThis.getComputedStyle = () => ({ opacity: "1", borderTopLeftRadius: "0px" });
  t.after(() => {
    delete globalThis.window;
    delete globalThis.getComputedStyle;
  });
  return {
    el, flip, track, entry, calls,
    /** Runs frames as the browser would: a loop that went to sleep gets no more. */
    frames(ms) {
      for (const end = now + ms; now < end; ) {
        now += 16;
        flip._again = false;
        flip._step(now);
        for (const list of [flip._toRender, flip._toReveal, flip._toFinish, flip._toDelete]) list.length = 0;
        if (!flip._again) return false;
      }
      return true;
    },
    grow() {
      box.w = 140;
      flip._layoutDirty = true;
    },
  };
}

test("a flight keeps its size and picture until play(), then fades from it", (t) => {
  const { el, flip, track, calls, frames, grow } = flying(t);
  const snapshot = flip.capture(el);
  grow();
  // Longer than the flight has left: it must not land on the new content either
  assert.equal(frames(900), true);
  assert.equal(flip.active.get(el), track);
  assert.equal(track.inHandoff, undefined);
  assert.equal(track.spring.w.target, 70);
  assert.deepEqual(calls, []);
  flip.play(snapshot, { contentChanged: true });
  assert.deepEqual(calls, ["copy", "upload"]);
  assert.equal(track.spring.mix.value, 0);
  assert.equal(track.spring.w.target, 140);
});

test("a flight nobody plays takes its new size when the wait ends, and lands", (t) => {
  const { el, flip, track, calls, frames, grow } = flying(t);
  flip.capture(el);
  grow();
  frames(960);
  assert.equal(track.spring.w.target, 70);
  frames(100);
  assert.equal(track.spring.w.target, 140);
  assert.deepEqual(calls, ["copy", "upload"]);
  assert.equal(frames(5000), false);
  assert.equal(flip.active.size, 0);
});

test("a resting keepAlive card stays awake until the wait ends", (t) => {
  const { el, flip, track, frames, grow } = flying(t, { keepAlive: true });
  track.spring.effect = 1;
  assert.equal(frames(5000), false); // at rest, loop asleep
  flip.capture(el);
  grow(); // the resize wakes it
  assert.equal(frames(960), true);
  frames(100);
  assert.equal(track.spring.w.target, 140);
});

test("play() ends the wait, also for a card it has nothing to fly", (t) => {
  const { el, flip, entry } = flying(t);
  flip._finishTrack = () => {};
  const snapshot = flip.capture(el);
  assert.equal(entry.hold.until, performance.now() + 1000);
  flip._measureBox = () => ({ ...BOX, w: 0, h: 0, angle: 0 });
  flip.play(snapshot);
  assert.equal(entry.hold.until, 0);
});

test("play() ends the wait for what was captured in the same frame, not for a later capture", (t) => {
  const { el, flip, entry, frames } = flying(t);
  flip._finishTrack = () => {};
  const other = { style: {} };
  const { track } = flying(t);
  const hold = () => (flip.active.set(other, { ...track, el: other }), flip.capture(other), track.texEntry.hold);
  const snapshot = flip.capture(el);
  assert.equal(hold(), entry.hold);
  flip.active.delete(other);
  frames(16);
  assert.notEqual(hold(), entry.hold);
  flip.play(snapshot);
  assert.equal(entry.hold.until, 0);
  assert.notEqual(track.texEntry.hold.until, 0);
});

test("a sharper raster waits for a captured card without blocking the others", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const ran = [];
  const job = (until) => ({ el: { until, isConnected: true, parentElement: null }, entry: { version: 1, hold: { until } }, version: 1 });
  const held = job(performance.now() + 1000);
  const free = job(0);
  const pool = Object.assign(Object.create(TexturePool.prototype), {
    canvas: {}, _foTimer: 0, _foreignObjectSupported: true, _foQueue: [held, free],
    entries: new Map([held, free].map((j) => [j.el, j.entry])),
    _runForeignObjectUpgrade: (el) => ran.push(el),
  });
  pool._pumpForeignObjectQueue();
  t.mock.timers.tick(16);
  assert.deepEqual(ran, [free.el]);
  held.entry.hold.until = 0; // play()
  t.mock.timers.tick(16);
  assert.deepEqual(ran, [free.el, held.el]);
});

test("a captured card that comes on screen is not rasterized early", (t) => {
  const uploads = (hold) => {
    const el = {};
    let n = 0;
    const pool = Object.assign(Object.create(TexturePool.prototype), {
      entries: new Map([[el, { dirty: true, hold }]]),
      upload: () => n++,
    });
    globalThis.window = { requestIdleCallback: true };
    globalThis.requestIdleCallback = (run) => run();
    try {
      pool._schedulePrewarm(el);
    } finally {
      delete globalThis.window;
      delete globalThis.requestIdleCallback;
    }
    return n;
  };
  assert.equal(uploads({ until: performance.now() + 1000 }), 0);
  assert.equal(uploads(null), 1);
});

test("a fade covers its first frame with the old picture, not a clone of the new content", () => {
  const ghosted = (mix, texFrom) => {
    const spring = new SpringRect(BOX);
    spring.mix.value = mix;
    spring.mix.target = 1;
    let ghosts = 0;
    const flip = Object.assign(Object.create(GlFlip.prototype), {
      stats: { frames: 0 },
      glass: { _cssRect: { width: 400, height: 800 }, pool: { hasCover: () => false, hasTexture: () => true } },
      _parking: () => ({ parkMany: () => new Set(), ghost: () => ++ghosts, alignGhosts() {} }),
      _look: () => null,
    });
    flip._parkTracks([{ el: {}, spring, texEntry: { texFrom } }]);
    return ghosts;
  };
  assert.equal(ghosted(0, {}), 0);
  assert.equal(ghosted(0, null), 1);
  assert.equal(ghosted(1, {}), 1);
});

test("a card that starts off screen waits for its snapshot without a cover", () => {
  const park = (y, clonable = true) => {
    const made = [];
    const flip = Object.assign(Object.create(GlFlip.prototype), {
      stats: { frames: 0 },
      glass: {
        _cssRect: { width: 400, height: 800 },
        pool: { hasCover: () => false, hasTexture: () => false, upload: () => made.push("raster") },
      },
      _parking: () => ({
        parkMany: () => new Set(), ghost: () => clonable && made.push("ghost"), alignGhosts() {},
      }),
      _look: () => null,
    });
    const track = { el: {}, spring: new SpringRect({ ...BOX, y }), texEntry: {} };
    flip._parkTracks([track]);
    // ghost: not drawn before its snapshot, and rasterized if that never comes
    return [made.join(), Boolean(track.ghost)];
  };
  assert.deepEqual(park(700), ["ghost", true]);
  assert.deepEqual(park(700, false), ["raster", false]);
  assert.deepEqual(park(840), ["ghost", true], "its shadow can still show");
  assert.deepEqual(park(2000), ["", true]);
  assert.deepEqual(park(-2000, false), ["", true]);
});
