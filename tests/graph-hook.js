// Checks for GlFlip.attachGraph(). tests/run-graph.mjs drives them in Chrome.
// In any WebGL2 browser: open this page and call `await verifyHook()`, or use the
// buttons to look at each effect. Nothing here ships.
import { createGlFlip } from "../src/index.js";

const stage = document.querySelector("#stage");
const out = document.querySelector("output");
const params = new URLSearchParams(location.search);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const frame = () => new Promise(requestAnimationFrame);

const loaded = () => performance.getEntriesByType("resource").some((r) => r.name.includes("RenderGraph.js"));
window.graphLoadedByImport = loaded();
const { RenderGraph, createTrailEffect, createBloomEffect, createGlobalGooEffect } = await import("../src/graph.js");

const GRAPHS = {
  trail: (gl, cards) => {
    const graph = new RenderGraph(gl);
    return graph.output(createTrailEffect(graph, { decay: 0.9 }).connect("scene", graph.scene(cards)));
  },
  bloom: (gl, cards) => {
    const graph = new RenderGraph(gl);
    return graph.output(createBloomEffect(graph, { threshold: 0.4, intensity: 0.7 }).connectScene(graph.scene(cards)));
  },
  goo: (gl, cards) => {
    const graph = new RenderGraph(gl);
    return graph.output(createGlobalGooEffect(graph).connectScene(graph.scene(cards)));
  },
};

const flip = createGlFlip({ htmlInCanvas: params.get("hic") !== "0", parkIdleMs: 200, physics: "snappy" });
flip.setReducedMotionOverride(false);
const { glass } = flip;
const { gl } = glass;

const COLORS = ["#d6336c", "#1c7ed6", "#2b8a3e", "#e8590c"];
const cards = COLORS.map((color, i) => {
  const el = document.createElement("div");
  el.className = "card";
  el.textContent = `Card ${i + 1}`;
  el.style.top = `${i * 100}px`;
  el.style.background = color;
  return stage.appendChild(el);
});
const move = (els = cards) => flip.transition(els, () => { for (const el of els) el.classList.toggle("there"); });

// Every render, with the GL error it left and, when `probe` is on, what is on the glass
const log = { renders: 0, errors: [], lit: 0, probe: false };
const renderNow = flip._renderNow;
let buffer = null;
const lit = () => {
  const { width, height } = glass.canvas;
  if (buffer?.length !== width * height * 4) buffer = new Uint8Array(width * height * 4);
  gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, buffer);
  let n = 0;
  for (let i = 0; i < buffer.length; i++) if (buffer[i]) n++;
  return n;
};
flip._renderNow = function (...args) {
  const draws = renderNow.apply(this, args);
  log.renders++;
  const error = gl.getError();
  if (error && error !== gl.CONTEXT_LOST_WEBGL) log.errors.push(error);
  if (log.probe) log.lit = lit();
  return draws;
};
let asked = 0;
const raf = window.requestAnimationFrame;
window.requestAnimationFrame = function (fn) { asked++; return raf.call(window, fn); };

const cardsHome = () => cards.every((el) => el.parentElement === stage && el.style.opacity !== "0");

/** Waits until nothing is on the glass and it stopped rendering, then watches a second of sleep. */
async function sleep({ probe = true } = {}) {
  let count = -1;
  const t0 = performance.now();
  for (let same = 0; same < 6;) {
    if (performance.now() - t0 > 8000) return { slept: false };
    await wait(50);
    if (flip.active.size) { count = -1; same = 0; continue; }
    same = log.renders === count ? same + 1 : 0;
    count = log.renders;
  }
  const before = { renders: log.renders, asked };
  await wait(1000);
  return {
    slept: log.renders === before.renders && asked === before.asked,
    clear: !probe || log.lit === 0,
    home: cardsHome(),
    mb: (flip._graph?.vramBytes ?? 0) / 1048576,
  };
}
const good = (s) => s.slept && s.clear && s.home && s.mb === 0;

// A raster card's last frame on the glass is cleared by one more render
const LAST = 1;

/** Glass renders after the last card went home, until it sleeps. */
async function tail() {
  while (flip.active.size) await frame();
  await frame();
  const from = log.renders;
  const lit0 = log.lit;
  const s = await sleep();
  return { frames: log.renders - from, litAtRest: lit0, ...s, ok: good(s) };
}

/** A card that slides a little and then rests on the glass until it is released. */
function hold(el, { fragmentEffect = "none" } = {}) {
  const at = { x: 200, y: 200, w: 104, h: 72, radius: 14 };
  let vx = 900;
  flip.drive(el, {
    current: at, velocity: { vx: 0, vy: 0 }, mix: { value: 1 }, effect: 1,
    step(dt) { vx = Math.max(0, vx - dt * 3000); at.x += vx * dt; }, isResting: () => vx === 0,
    shiftPosition() {}, setConfig() {},
  }, { fragmentEffect, vertexEffect: "none" });
}

const CASES = {
  async "import loads no graph"() { return { ok: !window.graphLoadedByImport }; },

  async direct() {
    move();
    const t = await tail();
    return { ...t, ok: t.ok && t.frames <= LAST };
  },

  async "trail fades, then sleeps"() {
    const detach = flip.attachGraph(GRAPHS.trail);
    move();
    const t = await tail();
    // And again: the targets went with the last fade
    move();
    await wait(120);
    const mb = flip._graph.vramBytes / 1048576;
    const u = await tail();
    detach();
    return { ...t, again: u, mbInFlight: +mb.toFixed(1), ok: t.ok && u.ok && t.frames > 3 && t.litAtRest > 0 && mb > 0 };
  },

  async "bloom and goo sleep at once"() {
    const got = {};
    let ok = true;
    for (const name of ["bloom", "goo"]) {
      const detach = flip.attachGraph(GRAPHS[name]);
      move();
      got[name] = await tail();
      ok &&= got[name].ok && got[name].frames <= LAST;
      detach();
    }
    return { ...got, ok };
  },

  async "attach in flight"() {
    move();
    await wait(80);
    const detach = flip.attachGraph(GRAPHS.trail);
    await wait(60);
    const drawn = flip._graph.vramBytes > 0;
    const t = await tail();
    detach();
    return { ...t, ok: t.ok && drawn };
  },

  async "detach in flight"() {
    const detach = flip.attachGraph(GRAPHS.trail);
    move();
    await wait(150);
    const trail = log.lit;
    detach();
    flip._renderNow(); // the same springs, drawn direct: the cards without their trail
    const bare = log.lit;
    const t = await tail();
    return { ...t, trail, bare, ok: t.ok && t.frames <= LAST && bare > 0 && bare < trail };
  },

  async "detach while it fades"() {
    const detach = flip.attachGraph(GRAPHS.trail);
    move();
    while (flip.active.size) await frame();
    await frame();
    await frame();
    const ghost = log.lit;
    detach();
    detach(); // twice is harmless
    const s = await sleep();
    return { ghost, ...s, ok: ghost > 0 && good(s) };
  },

  async "interrupted flights"() {
    const detach = flip.attachGraph(GRAPHS.trail);
    for (let i = 0; i < 5; i++) { move(i % 2 ? cards.slice(0, 2) : cards); await wait(90); }
    const t = await tail();
    detach();
    return t;
  },

  async "a new flight while it fades"() {
    const detach = flip.attachGraph(GRAPHS.trail);
    move([cards[0]]);
    while (flip.active.size) await frame();
    await frame();
    move([cards[1]]);
    const t = await tail();
    detach();
    return t;
  },

  async "a resting card with a moving shader"() {
    // holo reads the time. The loop has to sleep with the card still on the glass.
    const detach = flip.attachGraph(GRAPHS.trail);
    hold(cards[0], { fragmentEffect: "holo" });
    await wait(1500);
    const before = { renders: log.renders, asked };
    await wait(1000);
    const slept = before.renders === log.renders && before.asked === asked;
    const shown = log.lit > 0;
    flip.release(cards[0]);
    const s = await sleep();
    detach();
    return { slept, shown, after: s, ok: slept && shown && good(s) };
  },

  async "a uniform changed at rest"() {
    let glow = null;
    const detach = flip.attachGraph((g, draw) => {
      const graph = new RenderGraph(g);
      glow = createBloomEffect(graph, { threshold: 0.1, intensity: 1 }).connectScene(graph.scene(draw));
      return graph.output(glow);
    });
    hold(cards[0]);
    await wait(1000);
    const on = log.lit;
    glow.setUniform("intensity", 0);
    flip.wake();
    await wait(300);
    const off = log.lit;
    flip.release(cards[0]);
    const s = await sleep();
    detach();
    return { on, off, ...s, ok: off > 0 && off < on && good(s) };
  },

  async "a card leaves while an answer is on its way"() {
    const detach = flip.attachGraph(GRAPHS.trail);
    const left = [];
    for (let frames = 0; frames < 4; frames++) {
      hold(cards[0]);
      await wait(1000);
      flip._drawSoon(); // the same picture, so the answer will be that nothing changed
      for (let i = 0; i < frames; i++) await frame();
      flip.release(cards[0]);
      const s = await sleep();
      left.push(log.lit);
      if (!good(s)) break;
    }
    detach();
    return { left, ok: left.length === 4 && left.every((n) => n === 0) };
  },

  async "reduced motion draws direct"() {
    const detach = flip.attachGraph(GRAPHS.trail);
    move();
    await wait(100);
    flip.setReducedMotionOverride(true);
    await frame();
    await frame();
    const mb = flip._graph.vramBytes;
    const t = await tail();
    // Turned on when only a trail is left
    flip.setReducedMotionOverride(false);
    move();
    while (flip.active.size) await frame();
    await frame();
    await frame();
    const ghost = log.lit;
    flip.setReducedMotionOverride(true);
    const s = await sleep();
    move();
    await wait(60);
    const direct = flip._graph.vramBytes === 0;
    const u = await tail();
    flip.setReducedMotionOverride(false);
    detach();
    return { mb, t, ghost, s, u, ok: mb === 0 && t.ok && t.frames <= LAST && ghost > 0 && good(s) && direct && u.ok };
  },

  async "lost and restored context"() {
    let builds = 0;
    const detach = flip.attachGraph((...args) => { builds++; return GRAPHS.trail(...args); });
    const ext = gl.getExtension("WEBGL_lose_context");
    move();
    await wait(100);
    ext.loseContext();
    await wait(120);
    const home = cardsHome();
    const lostBuilds = builds;
    ext.restoreContext();
    await wait(200);
    move();
    await wait(100);
    const drawn = flip._graph.vramBytes > 0 && log.lit > 0;
    const t = await tail();
    detach();
    return { home, lostBuilds, builds, drawn, ...t, ok: home && lostBuilds === 1 && builds === 2 && drawn && t.ok };
  },

  async "a picture that got stuck goes with its graph"() {
    // Without the floor() of createTrailEffect() the last levels never reach zero
    flip.attachGraph((g, draw) => {
      const graph = new RenderGraph(g);
      return graph.output(graph.feedback(`#version 300 es
        precision highp float;
        in vec2 vUv;
        uniform sampler2D uPrev, uScene;
        out vec4 fragColor;
        void main() { vec4 cur = texture(uScene, vUv); fragColor = cur + texture(uPrev, vUv) * 0.9 * (1.0 - cur.a); }
      `).connect("uScene", graph.scene(draw)));
    });
    move();
    const stuck = await sleep();
    const ghost = log.lit;
    const detach = flip.attachGraph(GRAPHS.bloom);
    const s = await sleep();
    detach();
    return { ghost, stuck, ...s, ok: stuck.slept && ghost > 0 && good(s) };
  },

  async "a second graph replaces the first"() {
    const first = flip.attachGraph(GRAPHS.trail);
    const second = flip.attachGraph(GRAPHS.bloom);
    const kept = flip._graph;
    first();
    const ok = flip._graph === kept;
    let threw = false;
    try { flip.attachGraph((g) => new RenderGraph(g).shader("#version 300 es\nnope")); } catch { threw = true; }
    const still = flip._graph === kept;
    second();
    return { ok: ok && threw && still && flip._graph === null };
  },
};

/** Attached while the runner resizes the window. */
window.resizeStart = () => {
  window.__detach = flip.attachGraph(GRAPHS.trail);
  move();
};
window.resizeEnd = async () => {
  const size = [flip._graph._graph.width, flip._graph._graph.height];
  const fits = size[0] === glass.canvas.width && size[1] === glass.canvas.height;
  const t = await tail();
  window.__detach();
  return { size, fits, ...t, errors: log.errors.splice(0), ok: fits && t.ok && !log.errors.length };
};

/** Last: nothing draws after this. The runner looks at what is left on the screen. */
window.disposeInFlight = async () => {
  flip.attachGraph(GRAPHS.trail);
  move();
  await wait(120);
  flip.dispose();
  return cardsHome() && !flip._graph;
};
/** Right after the last card went home, before a paint showed that. */
window.disposeOnLanding = async () => {
  const other = createGlFlip({ htmlInCanvas: params.get("hic") !== "0", parkIdleMs: 0, physics: "snappy" });
  other.setReducedMotionOverride(false);
  other.transition(cards, () => { for (const el of cards) el.classList.toggle("there"); });
  while (other.active.size) await frame();
  other.dispose();
  return cardsHome();
};

/** The layer is shared, and a lost context only reaches the newest GlFlip through it. */
window.loseWithTwo = async () => {
  const options = { htmlInCanvas: params.get("hic") !== "0", physics: "snappy" };
  const first = createGlFlip(options);
  const second = createGlFlip(options);
  first.setReducedMotionOverride(false);
  let builds = 0;
  first.attachGraph((...args) => { builds++; return GRAPHS.trail(...args); });
  const ext = gl.getExtension("WEBGL_lose_context");
  ext.loseContext();
  await wait(120);
  ext.restoreContext();
  await wait(200);
  while (gl.getError());
  first.transition(cards, () => { for (const el of cards) el.classList.toggle("there"); });
  await wait(100);
  const drawn = first._graph.vramBytes > 0;
  const error = gl.getError();
  first.dispose();
  second.dispose();
  return { builds, drawn, error, ok: builds === 2 && drawn && error === 0 };
};

window.verifyHook = async (only) => {
  // Programs link in the background: a first flight would measure the fallback
  await wait(300);
  move();
  await sleep({ probe: false });
  const results = {};
  for (const [name, run] of Object.entries(CASES)) {
    if (only && !name.includes(only)) continue;
    log.errors.length = 0;
    log.probe = true;
    let r;
    try { r = await run(); } catch (e) { r = { ok: false, threw: String(e.stack || e) }; }
    log.probe = false;
    r.glErrors = [...log.errors];
    r.ok = r.ok && !r.glErrors.length;
    results[name] = r;
  }
  out.textContent = Object.entries(results).map(([k, r]) => `${r.ok ? "ok  " : "FAIL"} ${k}`).join("\n");
  return { tier: glass.pool.getStats().tier, results };
};

/** For the eye: one flight through a graph. */
window.look = (name) => {
  window.__off?.();
  window.__off = GRAPHS[name] ? flip.attachGraph(GRAPHS[name]) : null;
  move();
};
let shown = "none";
for (const b of document.querySelectorAll("[data-graph]")) b.onclick = () => { shown = b.dataset.graph; window.look(shown); };
document.querySelector("#move").onclick = () => move();
Object.assign(window, { flip, move, hookLog: log });
window.labReady = true;
