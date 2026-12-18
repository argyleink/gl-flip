// Lab for the two opt-in modules: gl-flip/graph and gl-flip/slug.
// Checks run in any WebGL2 browser: open this page and call `await verifyAll()`.
// The benches are driven by tests/run-benchmarks.mjs. Nothing here ships.
import { GlassLayer } from "../src/core/GlassLayer.js";
import { Parking } from "../src/core/Parking.js";
import { SpringRect } from "../src/core/Physics.js";
import { RenderGraph, createTrailEffect, createBloomEffect, createGlobalGooEffect } from "../src/graph.js";
import { loadTtf, SlugCardRenderer, SlugSurface, packRGBA8 } from "../src/slug.js";
import { frame, now, SHADOW, fixed, makeTextures, meter } from "./lab-kit.js";

const hud = document.querySelector("#hud");
const stage = document.querySelector("#stage");
const FONT = "./assets/PlusJakartaSans.ttf";
const FAMILY = '"Plus Jakarta Sans Lab"';
let active = null;

function reset() {
  active?.dispose();
  active = null;
  stage.innerHTML = "";
}

function makeGlass() {
  const glass = new GlassLayer();
  glass.pipeline.prewarm = () => {};
  glass.pipeline.parallelExt = null;
  return glass;
}

// K fullscreen passes that each copy their input unchanged. The picture is
// the same as drawing straight to the canvas (verifyGraph() checks that), so
// the difference in cost is what a pass costs by itself.
const COPY = `#version 300 es
  precision highp float;
  in vec2 vUv;
  uniform sampler2D uSrc;
  out vec4 fragColor;
  void main() { fragColor = texture(uSrc, vUv); }`;

function copyChain(graph, scene, passes) {
  let prev = scene;
  for (let i = 0; i < passes; i++) prev = graph.shader(COPY, {}, { name: `Copy${i + 1}` }).connect("uSrc", prev);
  graph.output(prev);
}

const EFFECTS = {
  chain: (graph, scene, passes) => copyChain(graph, scene, passes),
  trail: (graph, scene) => graph.output(createTrailEffect(graph, { decay: 0.85 }).connect("scene", scene)),
  bloom: (graph, scene) => graph.output(createBloomEffect(graph, { threshold: 0.6, intensity: 0.45 }).connectScene(scene)),
  globalGoo: (graph, scene) => graph.output(createGlobalGooEffect(graph, { spread: 2.2, cutoff: 0.44 }).connectScene(scene)),
  pairwiseGoo: (graph, scene) => graph.output(scene),
};

// ---------------------------------------------------------------------------
// Bench: the glass layer's cards through a render graph
// ---------------------------------------------------------------------------
window.graphSetup = async ({ effect = "chain", passes = 0, n = 48 } = {}) => {
  reset();
  const glass = makeGlass();
  const { gl } = glass;
  const goo = effect.endsWith("Goo");
  const tex = makeTextures(gl, n, 144, 84);
  const items = Array.from({ length: n }, (_, i) => {
    const x = 14 + (i % 12) * 108;
    const spring = new SpringRect({ x, y: 24 + Math.floor(i / 12) * 86, w: 96, h: 64, radius: 16 });
    spring.mix.snap(1);
    return {
      baseX: x, zIndex: i + 1, spring, texEntry: tex[i],
      vertexEffect: effect === "pairwiseGoo" ? "goo" : goo ? "none" : "cloth",
      fragmentEffect: goo ? "none" : "liquidGlass",
      shadow: goo ? null : SHADOW,
    };
  });
  const graph = new RenderGraph(gl);
  const scene = graph.scene((t) => glass.renderItems(items, t, goo ? 0 : 0.65, effect === "pairwiseGoo" ? 28 : 0));
  EFFECTS[effect](graph, scene, passes);

  let f = 0;
  const render = () => graph.render(f / 60);
  const advance = () => {
    for (const it of items) {
      if (!(f % 16)) it.spring.x.retarget(it.baseX + (f % 32 ? 0 : 70));
      it.spring.step(1 / 60);
    }
    f++;
  };
  for (let i = 0; i < 4; i++) { advance(); render(); }
  await frame();
  const info = { effect, passes, n, px: `${glass.canvas.width}x${glass.canvas.height}`, targetMB: +(graph.vramBytes / 1048576).toFixed(2), glError: gl.getError() };
  active = { ...meter(gl, render, advance), info: () => info, dispose: () => { graph.dispose(); glass.dispose(); } };
  hud.textContent = JSON.stringify(info);
  return info;
};

// ---------------------------------------------------------------------------
// Bench: the same text cards three ways
//   raster  DOM cards through the Canvas2D rasterizer (Tier 2)
//   hic     DOM cards parked in the canvas (Tier 1, HTML-in-Canvas)
//   slug    no DOM: SDF shells and Slug glyphs
// ---------------------------------------------------------------------------
window.textSetup = async ({ backend = "slug", n = 48 } = {}) => {
  reset();
  await document.fonts.load(`400 13px ${FAMILY}`);
  const cardW = 124, cardH = 52;
  const specs = Array.from({ length: n }, (_, i) => ({ x: 14 + (i % 10) * 132, y: 14 + Math.floor(i / 10) * 60, title: `Order #${1000 + i}`, sub: "Shipped \u00b7 AV To" }));
  const springs = specs.map((s) => new SpringRect({ x: s.x, y: s.y, w: cardW, h: cardH, radius: 12 }));
  let f = 0;
  const advance = () => {
    springs.forEach((spring, i) => {
      if (!(f % 16)) spring.x.retarget(specs[i].x + (f % 32 ? 0 : 90));
      spring.step(1 / 60);
    });
    f++;
  };
  const t0 = now();
  let gl, render, update, vram, draws, dispose;

  if (backend === "slug") {
    const canvas = document.createElement("canvas");
    Object.assign(canvas.style, { position: "fixed", inset: "0", width: "100%", height: "100%", pointerEvents: "none" });
    document.body.append(canvas);
    const dpr = Math.min(devicePixelRatio || 1, 2);
    canvas.width = Math.round(innerWidth * dpr);
    canvas.height = Math.round(innerHeight * dpr);
    gl = canvas.getContext("webgl2", { alpha: true, premultipliedAlpha: true, antialias: false });
    gl.viewport(0, 0, canvas.width, canvas.height);
    const font = await loadTtf(FONT);
    const slug = new SlugCardRenderer(gl, font);
    const ink = packRGBA8(0.067, 0.067, 0.067, 1), muted = packRGBA8(0.333, 0.333, 0.333, 1);
    const FILL = [1, 1, 1, 1], STROKE = [0.85, 0.85, 0.85];
    slug.begin();
    const titles = specs.map((s, i) => {
      slug.addShell(i);
      const range = slug.addLaidText(font.layoutText(s.title, 13), 10, 8, ink, i);
      slug.addLaidText(font.layoutText(s.sub, 11), 10, 27, muted, i);
      return range;
    });
    render = () => {
      for (let i = 0; i < n; i++) {
        const r = springs[i].current;
        slug.setCard(i, r.x, r.y, r.w, r.h, 12, FILL, STROKE, 1);
      }
      slug.draw(innerWidth, innerHeight, canvas.width, canvas.height);
    };
    update = (i, text) => slug.patchLaidText(titles[i], font.layoutText(text, 13), 10, 8, ink, i);
    vram = () => slug.activeVramBytes;
    draws = 1;
    dispose = () => { slug.dispose(); canvas.remove(); };
  } else {
    const els = specs.map((s) => {
      const el = document.createElement("div");
      el.className = "lab-card flat";
      Object.assign(el.style, { left: `${s.x}px`, top: `${s.y}px`, width: `${cardW}px`, height: `${cardH}px` });
      el.innerHTML = `<div class="title">${s.title}</div><div class="sub">${s.sub}</div>`;
      stage.append(el);
      return el;
    });
    const glass = makeGlass();
    gl = glass.gl;
    if (backend === "hic") {
      if (!glass.pool.supportsHtmlInCanvas) throw new Error("HTML-in-Canvas is not available in this browser");
      glass.parking = new Parking(glass.canvas);
      const rejected = glass.parking.parkMany(els);
      if (rejected.size) throw new Error(`Parking rejected ${rejected.size} cards: ${glass.parking.stats.lastReject}`);
      await new Promise((resolve) => {
        glass.canvas.onpaint = () => { glass.canvas.onpaint = null; resolve(); };
        glass.canvas.requestPaint();
      });
      for (const el of els) if (!glass.pool.uploadParked(el)) throw new Error("uploadParked failed");
      // Uploads the snapshot Chrome already holds: the upload cost without waiting a frame for the new paint
      update = (i, text) => { els[i].firstChild.textContent = text; glass.pool.uploadParked(els[i]); };
    } else {
      for (const el of els) glass.pool.upload(el, { force: true, raster: true, upgrade: false });
      for (const el of els) el.style.opacity = "0";
      update = (i, text) => { els[i].firstChild.textContent = text; glass.pool.upload(els[i], { force: true, raster: true, upgrade: false }); };
    }
    const items = els.map((el, i) => ({
      el, parked: backend === "hic", zIndex: i + 1, spring: springs[i], texEntry: glass.pool.entries.get(el),
      vertexEffect: "none", fragmentEffect: "none", shadow: null,
    }));
    for (const spring of springs) spring.mix.snap(1);
    // For parked cards this also moves each native hit box, which is part of what Tier 1 does per frame
    render = () => glass.renderItems(items, f / 60, 0, 0);
    vram = () => glass.pool.totalBytes;
    draws = n;
    dispose = () => glass.dispose();
  }

  render();
  gl.finish();
  const coldMs = now() - t0;
  await frame();
  const info = { backend, n, draws, coldMs: +coldMs.toFixed(1), vramMB: +(vram() / 1048576).toFixed(3), glError: gl.getError() };
  let serial = 0;
  active = {
    ...meter(gl, render, advance),
    info: () => info,
    dispose,
    /** µs to change one card's title and have it ready to draw. */
    async update(frames) {
      const per = [];
      for (let i = 0; i < frames; i++) {
        await frame();
        const t = now();
        update(serial % n, `Order #${2000 + serial++}`);
        per.push((now() - t) * 1000);
        render();
      }
      return per.sort((a, b) => a - b)[per.length >> 1];
    },
  };
  hud.textContent = JSON.stringify(info);
  return info;
};

window.labRun = (method, ...args) => active[method](...args);

// ---------------------------------------------------------------------------
// Picture: one card's raster stretched 4x beside the same card through Slug
// ---------------------------------------------------------------------------
window.renderZoomComparison = async () => {
  reset();
  await document.fonts.load(`400 13px ${FAMILY}`);
  const font = await loadTtf(FONT);
  const el = document.createElement("div");
  el.className = "lab-card flat";
  Object.assign(el.style, { left: "40px", top: "80px", width: "160px", height: "72px" });
  el.innerHTML = `<div class="title">Order #1042</div><div class="sub">Shipped \u00b7 AV To</div>`;
  stage.append(el);

  const glass = makeGlass();
  glass.pool.upload(el, { force: true, raster: true, upgrade: false });
  el.style.opacity = "0";
  glass.renderItems([{
    zIndex: 1, vertexEffect: "none", fragmentEffect: "none", shadow: null, texEntry: glass.pool.entries.get(el),
    spring: fixed({ x: 40, y: 120, w: 640, h: 288, radius: 48 }),
  }], 0, 0, 0);

  const slug = new SlugCardRenderer(glass.gl, font);
  const ink = packRGBA8(0.08, 0.08, 0.08, 1);
  const NONE = [0, 0, 0, 0], STROKE = [0.85, 0.85, 0.85];
  slug.begin();
  // Card 0 has no shell: it only places the two captions
  slug.setCard(0, 0, 0, 0, 0, 0, NONE, NONE);
  slug.addLaidText(font.layoutText("Tier 2 raster, stretched 4x", 20), 40, 68, ink, 0);
  slug.addLaidText(font.layoutText("Slug glyphs and an SDF shell at 4x", 20), 740, 68, ink, 0);
  slug.setCard(1, 740, 120, 640, 288, 48, [1, 1, 1, 1], STROKE, 4, 1, 4, 4);
  slug.addShell(1);
  slug.addLaidText(font.layoutText("Order #1042", 13), 10, 8, packRGBA8(0.067, 0.067, 0.067, 1), 1);
  slug.addLaidText(font.layoutText("Shipped \u00b7 AV To", 11), 10, 27, packRGBA8(0.333, 0.333, 0.333, 1), 1);
  slug.setCard(2, 740, 440, 640, 140, 18, [1, 1, 1, 1], STROKE, 1);
  slug.addShell(2);
  slug.addLaidText(font.layoutText(
    "Slug evaluates the font's quadratic curves per pixel from a curve table and a band table. No texture per card, and no HTML-in-Canvas.",
    16, { maxWidth: 600 }), 20, 20, packRGBA8(0.12, 0.12, 0.12, 1), 2);
  slug.draw(innerWidth, innerHeight, glass.canvas.width, glass.canvas.height, { clear: false });

  active = { dispose: () => { slug.dispose(); glass.dispose(); } };
  hud.textContent = "Left: one Tier 2 raster stretched 4x. Right: Slug glyphs and an SDF shell at 4x.";
  return { atlasKB: Math.round(slug.atlas.vramBytes / 1024), glyphs: slug.atlas.stats.packedGlyphs };
};

// ---------------------------------------------------------------------------
// Checks
// ---------------------------------------------------------------------------

/** The render graph on top of the glass layer: every frame draws, no GL error, targets are shared. */
window.verifyGraph = async () => {
  reset();
  const run = (build, { mix = 1, antialias = false, capture = false } = {}) => {
    let gl, canvas, draw, cleanup;
    if (antialias) {
      // What a DrawableSurface canvas looks like to a graph
      canvas = document.createElement("canvas");
      canvas.width = 400;
      canvas.height = 300;
      gl = canvas.getContext("webgl2", { alpha: true, premultipliedAlpha: true, antialias: true });
      draw = () => { gl.clearColor(1, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT); };
      cleanup = () => {};
    } else {
      const glass = makeGlass();
      gl = glass.gl;
      canvas = glass.canvas;
      const tex = makeTextures(gl, 1, 64, 64);
      // Opaque red, so the centre of the card reads back the same every frame it draws
      const red = document.createElement("canvas");
      red.width = red.height = 8;
      const ctx = red.getContext("2d");
      ctx.fillStyle = "#f00";
      ctx.fillRect(0, 0, 8, 8);
      for (const slot of [tex[0].texFrom, tex[0].texTo]) {
        gl.bindTexture(gl.TEXTURE_2D, slot.texture);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, red);
      }
      const items = [{
        zIndex: 1, vertexEffect: "cloth", fragmentEffect: "liquidGlass", texEntry: tex[0], shadow: SHADOW,
        spring: fixed({ x: 100, y: 100, w: 200, h: 120, radius: 0 }, { mix, effect: 0.5 }),
      }];
      draw = (t) => glass.renderItems(items, t, 0, 0);
      cleanup = () => glass.dispose();
    }
    const dpr = antialias ? 1 : Math.min(devicePixelRatio, 2);
    const graph = new RenderGraph(gl);
    build(graph, graph.scene(draw));
    const pixel = new Uint8Array(4);
    const frames = [];
    while (gl.getError()) { /* drain */ }
    for (let i = 0; i < 3; i++) {
      graph.render(i / 60);
      const glError = gl.getError();
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.readPixels(200 * dpr, canvas.height - 160 * dpr, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
      frames.push({ glError, alpha: pixel[3], red: pixel[0] });
    }
    const all = capture ? new Uint8Array(canvas.width * canvas.height * 4) : null;
    if (all) gl.readPixels(0, 0, canvas.width, canvas.height, gl.RGBA, gl.UNSIGNED_BYTE, all);
    const result = { frames, targetBytes: graph.vramBytes, full: canvas.width * canvas.height * 4, all, ok: frames.every((fr) => !fr.glError && fr.alpha === 255 && fr.red === 255) };
    graph.dispose();
    cleanup();
    return result;
  };

  const cases = {
    direct: run((g, s) => g.output(s), { capture: true }),
    copy1: run((g, s) => copyChain(g, s, 1)),
    copy4: run((g, s) => copyChain(g, s, 4), { capture: true }),
    trail: run((g, s) => EFFECTS.trail(g, s)),
    bloom: run((g, s) => EFFECTS.bloom(g, s)),
    globalGoo: run((g, s) => EFFECTS.globalGoo(g, s)),
    trailMidCrossfade: run((g, s) => EFFECTS.trail(g, s), { mix: 0.5 }),
    trailAntialiased: run((g, s) => EFFECTS.trail(g, s), { antialias: true }),
  };
  // Copy passes must not change the picture, or the chain bench is not like for like
  let copyDiff = 0;
  for (let i = 0; i < cases.direct.all.length; i++) copyDiff = Math.max(copyDiff, Math.abs(cases.direct.all[i] - cases.copy4.all[i]));
  const drew = Object.fromEntries(Object.entries(cases).map(([k, c]) => [k, c.ok]));
  const pooled = cases.copy4.targetBytes === 2 * cases.copy4.full;
  const pass = Object.values(drew).every(Boolean) && copyDiff === 0 && pooled;
  hud.textContent = `verifyGraph: ${pass ? "pass" : "FAIL"}`;
  return { pass, drew, copyChainMaxDiff: copyDiff, fourPassTargets: cases.copy4.targetBytes / cases.copy4.full, pooled };
};

/** SlugSurface: text patches in place, hit testing follows the drawn card, z order and opacity hold. */
window.verifySlugSurface = async () => {
  reset();
  const font = await loadTtf(FONT, { axes: { wght: 700 } });
  const surface = new SlugSurface(stage, font, { physics: "snappy" });
  surface.setReducedMotionOverride(true);
  const read = (x, y) => {
    const { gl } = surface;
    const p = new Uint8Array(4);
    gl.readPixels(Math.round(x * surface._dpr), surface.canvas.height - Math.round(y * surface._dpr) - 1, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, p);
    return [...p];
  };
  const findInk = (x0, x1, y0, y1) => {
    for (let x = x0; x < x1; x += 2) for (let y = y0; y < y1; y += 2) { const p = read(x, y); if (p[0] < 40 && p[3] > 250) return { x, y }; }
    return null;
  };

  const cards = [];
  for (let i = 0; i < 6; i++) {
    cards.push(surface.add({
      x: 40 + (i % 3) * 240, y: 40 + Math.floor(i / 3) * 120, w: 210, h: 92, radius: 16,
      fill: "#ffffff", stroke: "rgba(17,17,17,0.16)", strokeWidth: 1.5, zIndex: i,
      lines: [
        { text: `Tile #${i + 1} (wght 700)`, size: 15, color: "#111111", x: 14, y: 14, reserve: 24 },
        { text: "SlugSurface \u00b7 AV To", size: 12, color: "#555555", x: 14, y: 42 },
      ],
    }));
  }
  surface.renderNow();
  const rebuilds = surface.stats.rebuilds;
  surface.setText(cards[0], 0, "Patched #1042");
  surface.renderNow();
  const patchedInPlace = surface.stats.patches === 1 && surface.stats.rebuilds === rebuilds;

  surface.moveTo(cards[0], { x: 40, y: 300, scale: 2.2 });
  surface.renderNow();
  const hitScaled = surface.hitTest(150, 380) === cards[0];
  const hitMiss = surface.hitTest(1200, 800) === null;
  const painted = read(100, 350)[3] > 200;
  const draws = surface.stats.draws / surface.stats.frames;

  // A card above another hides the text under it
  const under = surface.add({ x: 40, y: 560, w: 300, h: 120, fill: "#ffffff", zIndex: 10, lines: [{ text: "HHHHHHHH", size: 60, color: "#000000", x: 10, y: 20 }] });
  surface.renderNow();
  const ink = findInk(60, 300, 590, 650);
  const cover = surface.add({ x: 30, y: 550, w: 330, h: 150, fill: "#ffffff", zIndex: 11 });
  surface.renderNow();
  const covered = ink ? read(ink.x, ink.y) : null;
  const zOrder = Boolean(covered) && covered.every((c) => c === 255);

  // A card's opacity fades its text with it
  surface.remove(cover);
  surface.setStyle(under, { opacity: 0 });
  surface.renderNow();
  const faded = ink ? read(ink.x, ink.y) : null;
  const opacity = Boolean(faded) && faded[3] === 0;
  surface.setStyle(under, { opacity: 1 });
  surface.renderNow();

  const result = { patchedInPlace, hitScaled, hitMiss, painted, zOrder, opacity, drawsPerFrame: draws, vramKB: +(surface.vramBytes / 1024).toFixed(1) };
  result.pass = patchedInPlace && hitScaled && hitMiss && painted && zOrder && opacity && draws === 1;
  active = { dispose: () => surface.dispose() };
  hud.textContent = `verifySlugSurface: ${result.pass ? "pass" : "FAIL"}`;
  return result;
};

/**
 * The font parser against this browser's own text stack, at four weights:
 * line widths against measureText() (advances, kerning and their variation
 * deltas) and coverage against Canvas2D fillText() (outlines and gvar).
 */
window.verifySlugText = async () => {
  reset();
  const base = await loadTtf(FONT);
  const W = 1400, H = 300;
  const c2d = document.createElement("canvas");
  c2d.width = W;
  c2d.height = H;
  const ctx = c2d.getContext("2d", { willReadFrequently: true });
  const glc = document.createElement("canvas");
  glc.width = W;
  glc.height = H;
  const gl = glc.getContext("webgl2", { alpha: true, premultipliedAlpha: true, antialias: false });
  gl.viewport(0, 0, W, H);

  const plain = ["Order #1042", "The quick brown box jumps over the lazy dog", "0123456789 $%&@"];
  const kerned = ["AVATAR To Yo We Ty", "LT P. r, y. \u201CA\u201D"];
  // GSUB ligatures are not shaped: this one is expected to come out wider
  const ligatures = "office fjord waffle";
  const rows = [];
  for (const wght of [200, 400, 700, 800]) {
    await document.fonts.load(`${wght} 100px ${FAMILY}`);
    const font = base.withAxes({ wght });
    ctx.font = `${wght} 100px ${FAMILY}`;
    const gap = (s) => Math.abs(font.measureLine(s, 100) - ctx.measureText(s).width);
    const row = { wght, plainPx: Math.max(...plain.map(gap)), kernedPx: Math.max(...kerned.map(gap)), ligaturePx: font.measureLine(ligatures, 100) - ctx.measureText(ligatures).width };

    const text = "Rag&8@Qs";
    const slug = new SlugCardRenderer(gl, font);
    slug.begin();
    slug.setCard(0, 0, 0, 0, 0, 0, [0, 0, 0, 0], [0, 0, 0, 0]);
    slug.addLaidText(font.layoutText(text, 160), 20, 20, packRGBA8(0, 0, 0, 1), 0);
    slug.draw(W, H, W, H);
    const a = new Uint8Array(W * H * 4);
    gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, a);
    slug.dispose();
    ctx.clearRect(0, 0, W, H);
    ctx.font = `${wght} 160px ${FAMILY}`;
    ctx.textBaseline = "alphabetic";
    ctx.fillStyle = "#000";
    ctx.fillText(text, 20, 20 + font.ascender * 160);
    const b = ctx.getImageData(0, 0, W, H).data;
    let inter = 0, union = 0, ours = 0, theirs = 0;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const s = a[((H - 1 - y) * W + x) * 4 + 3], c = b[(y * W + x) * 4 + 3];
      ours += s;
      theirs += c;
      if (s > 127 && c > 127) inter++;
      if (s > 127 || c > 127) union++;
    }
    row.iou = +(inter / union).toFixed(4);
    row.inkRatio = +(ours / theirs).toFixed(4);
    for (const k of ["plainPx", "kernedPx", "ligaturePx"]) row[k] = +row[k].toFixed(2);
    rows.push(row);
  }
  // Within a pixel per 100px line (Firefox rounds), and the same shapes
  const pass = rows.every((r) => r.plainPx <= 1 && r.kernedPx <= 1 && r.iou >= 0.85);
  hud.textContent = `verifySlugText: ${pass ? "pass" : "FAIL"}`;
  return { pass, rows };
};

window.verifyAll = async () => {
  const graph = await window.verifyGraph();
  const surface = await window.verifySlugSurface();
  const text = await window.verifySlugText();
  reset();
  const pass = graph.pass && surface.pass && text.pass;
  hud.textContent = `verifyAll: ${pass ? "pass" : "FAIL"}`;
  return { pass, graph, surface, text };
};

window.labReady = true;
hud.textContent = "Ready. await verifyAll(), or run node tests/run-benchmarks.mjs";
