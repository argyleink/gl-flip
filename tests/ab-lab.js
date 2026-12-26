// A/B lab for the glass layer. Loads GlassLayer from the working tree ("wt")
// or from another git ref mounted by tests/run-ab.mjs at /<name>/, so both
// builds draw the same items in the same page. Nothing here ships.
import { SpringRect } from "../src/core/Physics.js";
import { frame, SHADOW, fixed, makeTextures, meter } from "./lab-kit.js";

const out = document.querySelector("output");
const impls = new Map();

async function load(impl) {
  if (!impls.has(impl)) {
    const root = impl === "wt" ? "../src" : `/${impl}/src`;
    impls.set(impl, import(`${root}/core/GlassLayer.js`));
  }
  return (await impls.get(impl)).GlassLayer;
}

// Compile on demand and in the calling task, so no sample ever measures a
// fallback program or a background link.
async function makeGlass(impl) {
  if (impl === "wt+copy") return makeCopy();
  const GlassLayer = await load(impl);
  const glass = new GlassLayer();
  glass.pipeline.prewarm = () => {};
  glass.pipeline.parallelExt = null;
  return glass;
}

// The working tree as a page uses attachGraph(): GlFlip's own draw, through one
// pass that copies its input. It has to come out as if nothing was attached.
async function makeCopy() {
  const { createGlFlip } = await import("../src/index.js");
  const { RenderGraph } = await import("../src/graph.js");
  const flip = createGlFlip();
  const { glass } = flip;
  flip.setReducedMotionOverride(false);
  glass.pipeline.prewarm = () => {};
  glass.pipeline.parallelExt = null;
  flip.attachGraph((gl, cards) => {
    const graph = new RenderGraph(gl);
    return graph.output(graph.shader(`#version 300 es
      precision highp float;
      in vec2 vUv;
      uniform sampler2D uSrc;
      out vec4 fragColor;
      void main() { fragColor = texture(uSrc, vUv); }`).connect("uSrc", graph.scene(cards)));
  });
  return {
    gl: glass.gl,
    canvas: glass.canvas,
    renderItems(items, time, blur, goo) {
      Object.assign(flip.options, { motionBlur: blur, gooDistance: goo });
      flip._draw(items, time * 1000);
      if (!flip._graph.vramBytes) throw new Error("the copy pass did not run");
    },
    dispose() { flip.dispose(); glass.dispose(); },
  };
}

// ---------------------------------------------------------------------------
// Workloads. Every one is a list of items for GlassLayer.renderItems() plus a
// per-frame update, identical for each build.
// ---------------------------------------------------------------------------
const WORKLOADS = {
  // Flat snapshots: Word Rack chrome, reduced motion, driven goo dots
  flat: { v: "none", f: "none" },
  flatShadow: { v: "none", f: "none", shadow: true, blur: 0.65 },
  // What idle parked tracks and settle dissolves draw: the default effects at effect 0
  rest: { v: "cloth", f: "liquidGlass", blur: 0.65, still: true },
  restShadow: { v: "cloth", f: "liquidGlass", blur: 0.65, still: true, shadow: true },
  // Worst case for a second program: resting and flying cards alternate in z order
  interleaved: { v: "cloth", f: "liquidGlass", blur: 0.65, alternate: true },
  // The defaults in flight
  rich: { v: "cloth", f: "liquidGlass", blur: 0.65, shadow: true },
  richBare: { v: "cloth", f: "liquidGlass", blur: 0.65 },
  heavy: { v: "cloth", f: "dissolve", blur: 0.65, shadow: true, fade: true },
  bigFlat: { v: "none", f: "none", big: true },
  bigRich: { v: "cloth", f: "liquidGlass", blur: 0.65, shadow: true, big: true },
};

function buildCards(gl, name, n) {
  const w = WORKLOADS[name];
  const count = w.big ? 24 : n;
  const cw = w.big ? 480 : 72;
  const ch = w.big ? 300 : 42;
  const tex = makeTextures(gl, count, Math.min(256, cw), Math.min(160, ch));
  const items = Array.from({ length: count }, (_, i) => {
    const x = w.big ? 100 + (i % 6) * 140 : 12 + (i % 16) * 82;
    const y = w.big ? 40 + Math.floor(i / 6) * 110 : 12 + Math.floor(i / 16) * 52;
    const rect = { x, y, w: cw, h: ch, radius: 12 };
    const still = w.still || (w.alternate && i % 2 === 0);
    const spring = still ? fixed(rect, { effect: 0 }) : new SpringRect(rect);
    if (!still) spring.mix.snap(1);
    return { baseX: x, still, zIndex: i + 1, spring, texEntry: tex[i], vertexEffect: w.v, fragmentEffect: w.f, shadow: w.shadow ? SHADOW : null };
  });
  const step = (f) => {
    if (w.still) return;
    for (const it of items) {
      if (it.still) continue;
      if (!(f % 16)) it.spring.x.retarget(it.baseX + (f % 32 ? 0 : 110));
      it.spring.step(1 / 60);
      if (w.fade) it.spring.mix.snap(0.2 + 0.6 * ((f % 30) / 30));
    }
  };
  return { items, step, blur: w.blur || 0 };
}

// A preserved resize as Promotion.js submits it: one analytical frame and
// four nested drawables per card, two of them clipped to the padding edge.
function buildPreserve(gl, groups) {
  const tex = makeTextures(gl, groups * 4, 96, 48);
  const items = [];
  const roots = [];
  for (let g = 0; g < groups; g++) {
    const rect = { x: 16 + (g % 8) * 176, y: 16 + Math.floor(g / 8) * 108, w: 160, h: 92, radius: 16 };
    const frame = {
      zIndex: g + 1, vertexEffect: "none", fragmentEffect: "preserve", texEntry: tex[g * 4], shadow: SHADOW,
      params: new Float32Array([0.97, 0.97, 0.98, 1, 0.8, 0.8, 0.82, 1]), spring: fixed(rect),
    };
    items.push(frame);
    const kids = [];
    for (let k = 0; k < 4; k++) {
      const local = { x: 10 + (k % 2) * 74, y: 8 + (k >> 1) * 42, w: 66, h: 34 };
      const params = new Float32Array(8);
      if (k < 2) params.set([1 - local.x, 1 - local.y, rect.w - 2, rect.h - 2, 15]);
      const r = { x: 0, y: 0, w: local.w, h: local.h, radius: 0 };
      kids.push({ r, local });
      items.push({ zIndex: g + 1, vertexEffect: "none", fragmentEffect: "preserve", texEntry: tex[g * 4 + k], params, spring: fixed(r) });
    }
    roots.push({ rect, baseX: rect.x, kids });
  }
  const step = (f) => {
    const dx = 24 * Math.sin(f / 9);
    for (const root of roots) {
      root.rect.x = root.baseX + dx;
      for (const { r, local } of root.kids) {
        r.x = root.rect.x + local.x;
        r.y = root.rect.y + local.y;
      }
    }
  };
  step(0);
  return { items, step, blur: 0 };
}

function countCalls(gl, fn) {
  const counts = { useProgram: 0, uniform: 0, bindTexture: 0, activeTexture: 0, draw: 0 };
  const saved = {};
  const wrap = (name, key) => {
    saved[name] = gl[name];
    gl[name] = function (...args) { counts[key]++; return saved[name].apply(gl, args); };
  };
  wrap("useProgram", "useProgram");
  wrap("bindTexture", "bindTexture");
  wrap("activeTexture", "activeTexture");
  for (const name of ["drawElements", "drawArrays"]) wrap(name, "draw");
  for (const name of ["uniform1f", "uniform2f", "uniform4f", "uniform4fv", "uniform1i"]) wrap(name, "uniform");
  try { fn(); } finally { for (const name of Object.keys(saved)) delete gl[name]; }
  return counts;
}

let active = null;

/** Builds one workload on one build and primes its shaders. */
window.abSetup = async ({ impl = "wt", workload = "rich", n = 128 } = {}) => {
  active?.dispose();
  const glass = await makeGlass(impl);
  const { gl } = glass;
  const scene = workload === "preserve" ? buildPreserve(gl, n) : buildCards(gl, workload, n);
  let f = 0;
  const render = () => glass.renderItems(scene.items, f / 60, scene.blur, 0);
  const advance = () => scene.step(f++);
  for (let i = 0; i < 4; i++) { advance(); render(); }
  await frame();

  active = {
    ...meter(gl, render, advance),
    dispose: () => glass.dispose(),
    info: () => ({ impl, workload, items: scene.items.length, programs: glass.pipeline.cache.size, isolated: crossOriginIsolated }),

    /** GL calls for one frame in the middle of a flight. */
    calls() {
      advance();
      return countCalls(gl, render);
    },
  };
  out.textContent = JSON.stringify(active.info());
  return active.info();
};

window.abRun = (method, ...args) => active[method](...args);

// ---------------------------------------------------------------------------
// Pixel parity: the same items through both builds, compared by readback.
// ---------------------------------------------------------------------------
const VERTEX = ["none", "jelly", "cloth", "perspective3d", "pageCurl", "shatter", "rubberBand"];
const FRAGMENT = ["none", "liquidGlass", "glassSheen", "dissolve", "glitch", "refraction", "holo", "ripple"];
const STATES = {
  flight: { effect: 1, mix: 1, shadow: true, blur: 0.65, vx: 600, vy: -320 },
  fading: { effect: 0.5, mix: 0.48, shadow: true, blur: 0.5, vx: 220, vy: 180 },
  bare: { effect: 1, mix: 1, blur: 0, vx: 400, vy: 100 },
  rest: { effect: 0, mix: 1, blur: 0.65 },
  restShadow: { effect: 0, mix: 1, shadow: true, blur: 0.65 },
  restFading: { effect: 0, mix: 0.3, shadow: true, blur: 0.65 },
  waking: { effect: 0.0005, mix: 1, blur: 0.65, vx: 30, vy: 10 },
  handoff: { effect: 0, mix: 1, shadow: true, blur: 0.65, inHandoff: true, handoffOpacity: 0.5 },
};

window.abParity = async ({ a = "base", b = "wt" } = {}) => {
  active?.dispose();
  active = null;
  const dpr = Math.min(devicePixelRatio, 2);
  const box = { x: 0, y: 0, w: 520, h: 380 };
  const [pw, ph] = [box.w * dpr, box.h * dpr];
  const sides = [];
  for (const impl of [a, b]) {
    const glass = await makeGlass(impl);
    sides.push({ glass, tex: makeTextures(glass.gl, 12, 200, 120), buf: new Uint8Array(pw * ph * 4) });
  }

  const shoot = (side, build, blur, goo = 0) => {
    const { glass, buf } = side;
    const items = build(side.tex);
    // Twice: the second frame runs against every cached uniform and binding
    glass.renderItems(items, 1.25, blur, goo);
    glass.renderItems(items, 1.25, blur, goo);
    glass.gl.readPixels(box.x * dpr, glass.canvas.height - (box.y + box.h) * dpr, pw, ph, glass.gl.RGBA, glass.gl.UNSIGNED_BYTE, buf);
    return buf;
  };

  const results = [];
  const check = (name, build, blur = 0, goo = 0) => {
    const p = shoot(sides[0], build, blur, goo);
    const q = shoot(sides[1], build, blur, goo);
    let max = 0, off = 0, lit = 0, at = null;
    for (let i = 0; i < p.length; i += 4) {
      const d = Math.max(Math.abs(p[i] - q[i]), Math.abs(p[i + 1] - q[i + 1]), Math.abs(p[i + 2] - q[i + 2]), Math.abs(p[i + 3] - q[i + 3]));
      if (p[i + 3]) lit++;
      if (d > 1) off++;
      if (d > max) {
        max = d;
        const px = i / 4;
        at = { x: px % pw, y: ph - 1 - Math.floor(px / pw), a: [...p.subarray(i, i + 4)], b: [...q.subarray(i, i + 4)] };
      }
    }
    results.push({ name, max, off, lit, at });
  };

  const card = (tex, s, v, f, extra = {}) => ({
    zIndex: 1, vertexEffect: v, fragmentEffect: f, texEntry: tex[0], shadow: s.shadow ? SHADOW : null,
    inHandoff: s.inHandoff, handoffOpacity: s.handoffOpacity,
    spring: fixed({ x: 160, y: 130, w: 200, h: 120, radius: 18 }, s), ...extra,
  });

  for (const [state, s] of Object.entries(STATES)) {
    for (const v of VERTEX) for (const f of FRAGMENT) check(`${v}/${f}/${state}`, (tex) => [card(tex, s, v, f)], s.blur);
  }

  // Analytical frame, with and without a border and shadow
  for (const [name, border, shadow] of [["frame", 0, true], ["frameBorder", 2, true], ["frameBare", 1.5, false]]) {
    const params = new Float32Array([0.96, 0.96, 0.98, border, 0.1, 0.1, 0.15, 1]);
    check(`preserve/${name}`, (tex) => [card(tex, { shadow }, "none", "preserve", { params })]);
  }
  // Nested drawable: unclipped, clipped to a curve, and sampling part of a reserved texture
  for (const [name, params] of [
    ["child", [0, 0, 0, 0, 0, 0, 0, 0]],
    ["childClip", [-10, -10, 160, 90, 12, 0, 0, 0]],
    ["childClipCorner", [40, 30, 150, 80, 22, 0, 0, 0]],
    ["childUv", [0, 0, 0, 0, 0, 0.6, 0.75, 0]],
    ["childClipUv", [-10, -10, 160, 90, 12, 0.95, 0.95, 0]],
  ]) {
    const item = (tex) => [{ ...card(tex, {}, "none", "preserve", { params: new Float32Array(params) }), spring: fixed({ x: 160, y: 130, w: 200, h: 120, radius: 0 }) }];
    check(`preserve/${name}`, item);
  }

  // Goo bridges read two snapshots each and switch blend state
  check("goo/three", (tex) => [0, 1, 2].map((i) => ({
    zIndex: i, vertexEffect: "goo", fragmentEffect: "none", texEntry: tex[i], shadow: null,
    spring: fixed({ x: 60 + i * 138, y: 120 + i * 20, w: 120, h: 90, radius: 30 }),
  })), 0, 26);

  // One frame that changes program, mesh, texture unit and shadow between
  // neighbours: every per-program uniform cache has to hold
  const mixed = [
    ["none", "none", STATES.rest], ["cloth", "liquidGlass", STATES.flight], ["none", "none", STATES.restShadow],
    ["cloth", "dissolve", STATES.fading], ["jelly", "none", STATES.bare], ["cloth", "liquidGlass", STATES.rest],
    ["none", "none", STATES.handoff], ["perspective3d", "refraction", STATES.fading], ["cloth", "liquidGlass", STATES.flight],
    ["rubberBand", "none", STATES.flight], ["cloth", "holo", STATES.waking], ["none", "none", STATES.flight],
  ];
  check("mixed/twelve", (tex) => mixed.map(([v, f, s], i) => ({
    ...card(tex, s, v, f), zIndex: i, texEntry: tex[i],
    spring: fixed({ x: 20 + (i % 4) * 124, y: 20 + Math.floor(i / 4) * 118, w: 104, h: 84, radius: 14 }, s),
  })), 0.65);

  for (const side of sides) side.glass.dispose();
  const worst = results.reduce((m, r) => Math.max(m, r.max), 0);
  const failed = results.filter((r) => r.max > 1);
  const blank = results.filter((r) => !r.lit).map((r) => r.name);
  out.textContent = `parity ${a} vs ${b} @${dpr}x: ${results.length} cases, worst ${worst}, ${failed.length} over 1/255`;
  return { dpr, cases: results.length, worst, exact: results.filter((r) => r.max === 0).length, blank, failed };
};

window.labReady = true;
out.textContent = `ready, crossOriginIsolated=${crossOriginIsolated}`;
