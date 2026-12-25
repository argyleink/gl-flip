import test from "node:test";
import assert from "node:assert/strict";
import { GlFlip } from "../src/index.js";
import { SpringRect } from "../src/core/Physics.js";

const FROM = { x: 0, y: 0, w: 70, h: 80, radius: 0 };

/** Interrupts one flying card. Counts texture copies up to play() and in all, and reads the fade it starts. */
function interrupt({ parked = false, resized = false, hasTexture = true, captureOpts = {}, playOpts = captureOpts }) {
  const el = { style: {} };
  const track = { el, spring: new SpringRect(FROM), inTransition: true, texEntry: {} };
  const calls = [];
  const box = { x: 40, y: 0, w: resized ? 140 : 70, h: 80, angle: 0 };
  const flip = Object.assign(Object.create(GlFlip.prototype), {
    active: new Map([[el, track]]),
    options: { physics: "snappy", vertexEffect: "cloth", fragmentEffect: "dissolve" },
    glass: {
      isWebGL2: true,
      syncViewport() {},
      pool: {
        entries: new Map(),
        hasTexture: () => hasTexture,
        snapshotToFrom: () => calls.push("copy"),
        register: () => ({}),
        upload: () => (calls.push("upload"), {}),
      },
    },
    _parking: () => (parked ? { canTry: () => true } : null),
    _measureBox: () => box,
    _measure: () => ({ ...box, radius: 0 }),
    _scrollClamp: () => ({ dx: 0, dy: 0 }),
  });
  for (const name of ["_homeTrack", "_carryScroll", "_hide", "_parkTracks", "_drawSoon", "_wake"]) flip[name] = () => {};
  for (const name of ["_canPreserve", "_clippedIn", "_scrollerOf", "_readFade"]) flip[name] = () => null;
  flip._isOnScreen = () => true;

  globalThis.window = { scrollX: 0, scrollY: 0 };
  globalThis.getComputedStyle = () => ({ opacity: "1", borderTopLeftRadius: "0px" });
  try {
    const snapshot = flip.capture(el, captureOpts);
    const early = calls.length;
    flip.play(snapshot, playOpts);
    return { early, calls: calls.join(), fades: track.spring.mix.target === 1 && track.spring.mix.value === 0 };
  } finally {
    delete globalThis.window;
    delete globalThis.getComputedStyle;
  }
}

test("interrupting an ordinary move copies no texture", () => {
  assert.deepEqual(interrupt({ parked: true }), { early: 0, calls: "", fades: false });
  assert.deepEqual(interrupt({}), { early: 0, calls: "upload", fades: false });
});

test("a parked resize copies nothing, a raster one copies before its upload and fades", () => {
  assert.deepEqual(interrupt({ parked: true, resized: true }), { early: 0, calls: "", fades: false });
  assert.deepEqual(interrupt({ resized: true }), { early: 0, calls: "copy,upload", fades: true });
});

test("changed content is copied once, before the mutation", () => {
  const captureOpts = { contentChanged: true };
  assert.deepEqual(interrupt({ parked: true, captureOpts }), { early: 1, calls: "copy", fades: true });
  assert.deepEqual(interrupt({ captureOpts }), { early: 1, calls: "copy,upload", fades: true });
});

test("changed content that only play() hears of is still copied", () => {
  const playOpts = { contentChanged: true };
  assert.deepEqual(interrupt({ parked: true, playOpts }), { early: 0, calls: "copy", fades: true });
  assert.deepEqual(interrupt({ playOpts }), { early: 0, calls: "copy,upload", fades: true });
});

test("without a texture there is nothing to copy", () => {
  assert.equal(interrupt({ parked: true, hasTexture: false, captureOpts: { contentChanged: true } }).calls, "");
});
