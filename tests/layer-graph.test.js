import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { GlFlip } from "../src/index.js";
import { LayerGraph } from "../src/core/LayerGraph.js";

/** A layer and a graph that only take notes. `still`: how many settled() calls say no first. */
function setup({ still = 0, lost = false } = {}) {
  const calls = [];
  const state = { lost, left: still, builds: 0 };
  const glass = {
    isWebGL2: true,
    contextLost: false,
    canvas: new EventTarget(),
    gl: { isContextLost: () => state.lost },
    syncViewport: () => calls.push("size"),
    fitViewport() {},
    renderItems: (items, time, blur, goo) => (calls.push(["cards", items.length, time, blur, goo]), items.length),
  };
  const build = (gl, cards) => {
    state.builds++;
    return {
      render: (time) => { calls.push("graph"); cards(time); },
      settled: (changed) => { calls.push(["settled", changed]); return state.left-- <= 0; },
      release: () => calls.push("release"),
      dispose: () => calls.push("dispose"),
    };
  };
  const flip = Object.assign(Object.create(GlFlip.prototype), {
    glass, active: new Map(), options: { motionBlur: 0.5, gooDistance: 24 }, reducedMotion: false,
    _graph: null, _ready: [], _sleeping: true, _beforePaint: { request: () => calls.push("frame") },
  });
  const card = { texEntry: { texTo: { w: 70 } } };
  return { flip, glass, build, calls, state, card, take: () => calls.splice(0) };
}

test("gl-flip does not import the render graph", () => {
  const seen = new Set();
  const visit = (url) => {
    if (seen.has(url.href)) return;
    seen.add(url.href);
    for (const [, path] of readFileSync(url, "utf8").matchAll(/^(?:import|export)[^;]*?from\s+"(\.[^"]+)"/gm)) visit(new URL(path, url));
  };
  visit(new URL("../src/index.js", import.meta.url));
  assert.ok([...seen].some((href) => href.endsWith("/LayerGraph.js")));
  assert.ok(![...seen].some((href) => /RenderGraph\.js|graph\.js$/.test(href) && !href.endsWith("LayerGraph.js")));
});

test("with no graph the layer draws as before", () => {
  const { flip, card, take } = setup();
  assert.equal(flip._draw([card], 2000), 1);
  assert.deepEqual(take(), [["cards", 1, 2, 0.5, 24]]);
});

test("the canvas has its size before the graph takes it, and the cards draw inside", () => {
  const { flip, build, card, take } = setup();
  flip._sleeping = false;
  flip.attachGraph(build);
  assert.equal(flip._draw([card], 2000), 1);
  assert.deepEqual(take(), ["size", "graph", ["cards", 1, 2, 0.5, 24]]);
});

test("asleep, a graph that still fades gets frames until it settles, then frees its targets", () => {
  const { flip, build, take } = setup({ still: 2 });
  flip.attachGraph(build);
  flip._drawSoon();
  take();
  flip._draw([], 2000);
  assert.deepEqual(take(), ["size", "graph", ["cards", 0, 2, 0.5, 24], ["settled", true], "frame"]);
  // Nothing else asked for this one: the cards' time holds still
  flip._draw([], 2016);
  assert.deepEqual(take(), ["size", "graph", ["cards", 0, 2, 0.5, 24], ["settled", false], "frame"]);
  flip._draw([], 2032);
  assert.deepEqual(take(), ["size", "graph", ["cards", 0, 2, 0.5, 24], ["settled", false], "release"]);
});

test("a change while it fades is passed on, also from a frame that was not asked to settle", () => {
  const { flip, build, card, take } = setup({ still: 9 });
  flip.attachGraph(build);
  flip._draw([card], 1000);
  flip._sleeping = false;
  flip._drawSoon();
  flip._draw([card], 1016);
  flip._sleeping = true;
  take();
  flip._draw([card], 1032);
  assert.deepEqual(take().at(-2), ["settled", true]);
});

test("reduced motion draws direct and forgets the trail", () => {
  const { flip, build, card, take } = setup();
  flip.attachGraph(build);
  flip.reducedMotion = true;
  flip._draw([card], 2000);
  assert.deepEqual(take(), ["release", ["cards", 1, 2, 0, null]]);
});

test("a lost context drops the graph, and the next draw builds it again", () => {
  const { flip, glass, build, state, card, take } = setup();
  flip.attachGraph(build);
  glass.contextLost = state.lost = true;
  glass.canvas.dispatchEvent(new Event("webglcontextlost"));
  flip._draw([card], 1000);
  assert.deepEqual(take(), ["dispose", ["cards", 1, 1, 0.5, 24]]);
  glass.contextLost = state.lost = false;
  flip._draw([card], 1016);
  assert.equal(state.builds, 2);
  assert.ok(take().includes("graph"));
});

test("attached while the context is lost, it is built once there is one", () => {
  const { flip, glass, build, state, card } = setup({ lost: true });
  flip.attachGraph(build);
  assert.equal(state.builds, 0);
  state.lost = false;
  flip._draw([card], 1000);
  assert.equal(state.builds, 1);
  assert.equal(glass.contextLost, false);
});

test("a second graph replaces the first, whose detach then does nothing", () => {
  const { flip, build, take } = setup();
  const first = flip.attachGraph(build);
  const second = flip.attachGraph(build);
  assert.deepEqual(take(), ["frame", "dispose"]);
  const kept = flip._graph;
  first();
  assert.equal(flip._graph, kept);
  second();
  assert.equal(flip._graph, null);
  assert.deepEqual(take(), ["dispose", "frame"]);
});

test("a build that throws or returns nothing leaves the attached graph alone", () => {
  const { flip, glass, build } = setup();
  flip.attachGraph(build);
  const kept = flip._graph;
  assert.throws(() => flip.attachGraph(() => { throw new Error("shader"); }), /shader/);
  assert.throws(() => flip.attachGraph(() => {}), /must return/);
  assert.equal(flip._graph, kept);
  assert.ok(new LayerGraph(glass, build).vramBytes === 0);
});

test("without WebGL2 nothing is built", () => {
  const { flip, glass, build, state } = setup();
  glass.isWebGL2 = false;
  flip.attachGraph(build)();
  assert.equal(state.builds, 0);
  assert.equal(flip._graph, null);
});

test("the canvas waits for the trail before it takes the window's size again", () => {
  const { flip, glass, build } = setup({ still: 1 });
  let fits = 0;
  glass.fitViewport = () => fits++;
  flip.attachGraph(build);
  flip._sleeping = false; // release() of the last card between two frames
  flip._draw([], 1000);
  assert.equal(fits, 0);
  flip._sleeping = true;
  flip._draw([], 1016);
  assert.equal(fits, 0, "still fading");
  flip._draw([], 1032);
  assert.equal(fits, 1);
});
