import { GlassLayer } from "../src/core/GlassLayer.js";
import { ShaderPipeline, SHADER_FLAGS } from "../src/core/ShaderPipeline.js";
import { Parking } from "../src/core/Parking.js";
import { SpringRect } from "../src/core/Physics.js";
import {
  RenderGraph,
  buildSequentialChain,
  createTrailEffect,
  createBloomEffect,
  createGlobalGooEffect,
} from "../src/graph.js";
import { loadTtf, SlugCardRenderer, SlugSurface, packRGBA8 } from "../src/slug.js";

const hud = document.querySelector("#hud");
const stage = document.querySelector("#stage");
const frame = () => new Promise(requestAnimationFrame);
const now = () => performance.now();

function median(arr) {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length & 1 ? s[m] : (s[m - 1] + s[m]) * 0.5;
}

function p95(arr) {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil(s.length * 0.95) - 1)];
}

async function collectGpuQueries(gl, ext, queries) {
  if (!ext || !queries.length) return { medianUs: 0, p95Us: 0, samples: 0, disjoint: false };
  // Drain asynchronously across rAFs until the GPU completes all queries
  for (let attempt = 0; attempt < 180; attempt++) {
    let allReady = true;
    for (let i = 0; i < queries.length; i++) {
      if (!gl.getQueryParameter(queries[i], gl.QUERY_RESULT_AVAILABLE)) {
        allReady = false;
        break;
      }
    }
    if (allReady) break;
    await frame();
  }
  const disjoint = Boolean(gl.getParameter(ext.GPU_DISJOINT_EXT));
  const us = [];
  for (const q of queries) {
    if (gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE)) {
      us.push(gl.getQueryParameter(q, gl.QUERY_RESULT) / 1000);
    }
    gl.deleteQuery(q);
  }
  return { medianUs: median(us), p95Us: p95(us), samples: us.length, disjoint };
}

function createSyntheticTextures(gl, count, tw = 144, th = 80) {
  const c = document.createElement("canvas");
  c.width = tw;
  c.height = th;
  const ctx = c.getContext("2d");
  const entries = [];
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
  for (let i = 0; i < count; i++) {
    const mk = (hueShift) => {
      ctx.clearRect(0, 0, tw, th);
      ctx.fillStyle = `hsl(${(i * 47 + hueShift) % 360} 70% 92%)`;
      ctx.fillRect(0, 0, tw, th);
      ctx.strokeStyle = "rgba(17,17,17,0.16)";
      ctx.lineWidth = 2;
      ctx.strokeRect(1, 1, tw - 2, th - 2);
      ctx.fillStyle = "#111";
      ctx.font = "600 18px sans-serif";
      ctx.fillText(`Card #${i + 1}`, 12, 32);
      ctx.fillStyle = "#444";
      ctx.font = "13px sans-serif";
      ctx.fillText(`Order ${1000 + i} · Active`, 12, 56);

      const tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, c);
      return { texture: tex, w: tw, h: th, bytes: tw * th * 4 };
    };
    entries.push({ texFrom: mk(120), texTo: mk(0) });
  }
  return entries;
}

function makeShadow() {
  return { r: 0, g: 0, b: 0, a: 0.14, ox: 0, oy: 6, blur: 14, spread: 0, pad: 29 };
}

function instrumentGl(gl) {
  const counts = {
    useProgram: 0,
    bindVertexArray: 0,
    activeTexture: 0,
    bindTexture: 0,
    uniforms: 0,
    draws: 0,
  };
  const orig = {};
  const wrap = (name, key) => {
    orig[name] = gl[name].bind(gl);
    gl[name] = (...args) => {
      counts[key]++;
      return orig[name](...args);
    };
  };
  wrap("useProgram", "useProgram");
  wrap("bindVertexArray", "bindVertexArray");
  wrap("activeTexture", "activeTexture");
  wrap("bindTexture", "bindTexture");
  wrap("drawElements", "draws");
  wrap("drawArrays", "draws");
  wrap("drawArraysInstanced", "draws");
  for (const u of ["uniform1f", "uniform2f", "uniform3f", "uniform4f", "uniform4fv", "uniform1i"]) {
    wrap(u, "uniforms");
  }
  return {
    counts,
    reset() { for (const k of Object.keys(counts)) counts[k] = 0; },
    restore() { for (const [k, fn] of Object.entries(orig)) gl[k] = fn; },
  };
}

// ── 1. Compile & Shader Size + Active Uniform Audit ─────────────────────────
window.benchCompileOne = async (specialize) => {
  const pairs = [
    ["none", "none", SHADER_FLAGS.NONE],
    ["none", "preserveFrame", SHADER_FLAGS.SHADOW],
    ["none", "preserveChild", SHADER_FLAGS.NONE],
    ["cloth", "liquidGlass", SHADER_FLAGS.BLUR | SHADER_FLAGS.SHADOW],
    ["cloth", "liquidGlass", SHADER_FLAGS.BLUR],
    ["cloth", "glassSheen", SHADER_FLAGS.BLUR | SHADER_FLAGS.SHADOW],
    ["cloth", "dissolve", SHADER_FLAGS.BLUR | SHADER_FLAGS.SHADOW | SHADER_FLAGS.CROSSFADE],
    ["cloth", "refraction", SHADER_FLAGS.BLUR | SHADER_FLAGS.SHADOW | SHADER_FLAGS.CROSSFADE],
    ["cloth", "holo", SHADER_FLAGS.BLUR | SHADER_FLAGS.SHADOW],
    ["jelly", "none", SHADER_FLAGS.BLUR],
    ["perspective3d", "liquidGlass", SHADER_FLAGS.BLUR | SHADER_FLAGS.SHADOW],
    ["rubberBand", "none", SHADER_FLAGS.NONE],
  ];

  const canvas = document.createElement("canvas");
  const gl = canvas.getContext("webgl2");
  const pipe = new ShaderPipeline(gl, { specialize });
  let totalChars = 0;
  let totalActiveUniforms = 0;
  const perProgram = [];

  const t0 = now();
  for (const [v, f, fl] of pairs) {
    const fName = !specialize && (f === "preserveFrame" || f === "preserveChild") ? "preserve" : f;
    const src = pipe._buildSources(v, fName, fl);
    const chars = src.vsSource.length + src.fsSource.length;
    totalChars += chars;
    const entry = pipe._createProgramSync(v, fName, fl);
    const activeUniforms = gl.getProgramParameter(entry.program, gl.ACTIVE_UNIFORMS);
    totalActiveUniforms += activeUniforms;
    perProgram.push({ key: `${v}::${fName}::${fl}`, chars, activeUniforms });
  }
  const elapsedMs = now() - t0;
  pipe.dispose();
  gl.getExtension("WEBGL_lose_context")?.loseContext();
  return { specialize, elapsedMs, totalChars, totalActiveUniforms, perProgram };
};

window.benchCompile = async () => {
  const mono = await window.benchCompileOne(false);
  const spec = await window.benchCompileOne(true);
  hud.textContent = `Compile audit: monolithic ${mono.elapsedMs.toFixed(1)}ms (${mono.totalActiveUniforms} uniforms, ${mono.totalChars} chars) vs specialized ${spec.elapsedMs.toFixed(1)}ms (${spec.totalActiveUniforms} uniforms, ${spec.totalChars} chars)`;
  return { monolithic: mono, specialized: spec };
};

// ── 2. Pixel-for-Pixel Shader Visual Parity Check ───────────────────────────
window.verifyShaderParity = async () => {
  const results = [];
  const cases = [
    { name: "flat_none", v: "none", f: "none", blur: 0, mix: 1, shadow: null, eff: 1, vx: 0, vy: 0 },
    { name: "cloth_liquidGlass_shadow_blur", v: "cloth", f: "liquidGlass", blur: 0.65, mix: 1, shadow: makeShadow(), eff: 0.85, vx: 600, vy: -320 },
    { name: "cloth_dissolve_crossfade", v: "cloth", f: "dissolve", blur: 0.5, mix: 0.48, shadow: makeShadow(), eff: 0.9, vx: 220, vy: 180 },
    { name: "jelly_glitch_noshadow", v: "jelly", f: "glitch", blur: 0, mix: 1, shadow: null, eff: 0.8, vx: 400, vy: 100 },
    { name: "resting_effect_zero", v: "cloth", f: "liquidGlass", blur: 0.65, mix: 1, shadow: null, eff: 0, vx: 0, vy: 0 },
    { name: "preserve_frame", v: "none", f: "preserve", blur: 0, mix: 1, shadow: makeShadow(), eff: 1, vx: 0, vy: 0,
      params: new Float32Array([0.96, 0.96, 0.98, 2, 0.1, 0.1, 0.15, 1]) },
    { name: "preserve_child_clipped", v: "none", f: "preserve", blur: 0, mix: 1, shadow: null, eff: 1, vx: 0, vy: 0,
      params: new Float32Array([-10, -10, 160, 90, 12, 0.95, 0.95, 0]) },
  ];

  const renderCase = (specialize, c) => {
    const g = new GlassLayer({ specialize });
    const gl = g.gl;
    // Force sync compilation so fallback never interferes with parity check
    g.pipeline.parallelExt = null;
    const textures = createSyntheticTextures(gl, 1, 200, 120);
    const spring = new SpringRect({ x: 80, y: 60, w: 200, h: 120, radius: 18 });
    spring.x.velocity = c.vx;
    spring.y.velocity = c.vy;
    spring.mix.snap(c.mix);
    spring.effect = c.eff;
    const item = {
      zIndex: 1,
      spring,
      texEntry: textures[0],
      vertexEffect: c.v,
      fragmentEffect: c.f,
      shadow: c.shadow,
      params: c.params || null,
    };
    g.renderItems([item], 1.25, c.blur, 0);
    const w = 360, h = 260;
    const pixels = new Uint8Array(w * h * 4);
    gl.readPixels(0, g.canvas.height - h, w, h, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    gl.deleteTexture(textures[0].texFrom.texture);
    gl.deleteTexture(textures[0].texTo.texture);
    g.dispose();
    return pixels;
  };

  for (const c of cases) {
    const a = renderCase(false, c);
    const b = renderCase(true, c);
    let maxDiff = 0;
    let diffPixels = 0;
    for (let i = 0; i < a.length; i += 4) {
      const d = Math.max(
        Math.abs(a[i] - b[i]),
        Math.abs(a[i + 1] - b[i + 1]),
        Math.abs(a[i + 2] - b[i + 2]),
        Math.abs(a[i + 3] - b[i + 3])
      );
      if (d > maxDiff) maxDiff = d;
      if (d > 1) diffPixels++;
    }
    results.push({ name: c.name, maxDiff, diffPixels, pass: maxDiff <= 1 });
  }
  hud.textContent = "Parity: " + results.map((r) => `${r.name}=${r.pass ? "OK" : "FAIL(" + r.maxDiff + ")"}`).join(" | ");
  return results;
};

// ── 3. Experiment 1A: Monolithic vs Specialized Shader Runtime Benchmark ────
window.setupShaderBench = async ({ specialize = true, variant = "rich", n = 128 } = {}) => {
  if (window._activeCleanup) window._activeCleanup();
  const glass = new GlassLayer({ specialize });
  const gl = glass.gl;
  glass.pipeline.parallelExt = null; // compile deterministically during setup
  const ext = gl.getExtension("EXT_disjoint_timer_query_webgl2");

  const isOverdraw = variant === "overdraw-flat" || variant === "overdraw-rich";
  const cardW = isOverdraw ? 480 : 72;
  const cardH = isOverdraw ? 300 : 42;
  const count = isOverdraw ? 24 : n;
  const textures = createSyntheticTextures(gl, count, Math.min(256, cardW), Math.min(160, cardH));

  const vFx = (variant === "flat" || variant === "overdraw-flat") ? "none" : "cloth";
  const fFx = (variant === "flat" || variant === "overdraw-flat")
    ? "none"
    : (variant === "heavy" ? "dissolve" : "liquidGlass");
  const blur = (variant === "flat" || variant === "overdraw-flat") ? 0 : 0.65;
  const shadow = (variant === "flat" || variant === "overdraw-flat") ? null : makeShadow();
  const mixVal = variant === "heavy" ? 0.5 : 1;

  const items = Array.from({ length: count }, (_, i) => {
    const x = isOverdraw ? 120 + (i % 6) * 140 : 12 + (i % 16) * 82;
    const y = isOverdraw ? 60 + Math.floor(i / 6) * 110 : 12 + Math.floor(i / 16) * 52;
    const spring = new SpringRect({ x, y, w: cardW, h: cardH, radius: 12 });
    spring.mix.snap(mixVal);
    return {
      baseX: x,
      zIndex: i + 1,
      spring,
      texEntry: textures[i],
      vertexEffect: vFx,
      fragmentEffect: fFx,
      shadow,
    };
  });

  // Prime shader compilation outside measured loop
  glass.renderItems(items, 0.01, blur, 0);
  await frame();

  window._runShaderFrames = async ({ frames = 60, timer = false, countCalls = false, repeat = 1 } = {}) => {
    const queries = [];
    const probe = countCalls ? instrumentGl(gl) : null;
    let submitMs = 0;
    const intervals = [];
    let lastT = await frame();

    for (let f = 0; f < frames; f++) {
      if (!(f % 16)) {
        const dx = f % 32 === 0 ? 110 : 0;
        for (let i = 0; i < count; i++) items[i].spring.x.retarget(items[i].baseX + dx);
      }
      for (let i = 0; i < count; i++) {
        items[i].spring.step(1 / 60);
        if (variant === "heavy") items[i].spring.mix.snap(0.2 + 0.6 * ((f % 30) / 30));
      }
      let q = null;
      if (timer && ext) {
        q = gl.createQuery();
        gl.beginQuery(ext.TIME_ELAPSED_EXT, q);
      }
      const t0 = now();
      for (let rep = 0; rep < repeat; rep++) {
        glass.renderItems(items, (f + 1) * (1 / 60), blur, 0);
      }
      submitMs += now() - t0;
      if (q) {
        gl.endQuery(ext.TIME_ELAPSED_EXT);
        queries.push(q);
      }
      const curT = await frame();
      intervals.push(curT - lastT);
      lastT = curT;
    }

    const calls = probe ? { ...probe.counts } : null;
    if (probe) probe.restore();
    const rawGpu = timer ? await collectGpuQueries(gl, ext, queries) : null;
    const gpu = rawGpu
      ? { ...rawGpu, medianUs: rawGpu.medianUs / repeat, p95Us: rawGpu.p95Us / repeat }
      : null;
    return {
      specialize,
      variant,
      n: count,
      frames,
      submitMs,
      p95IntervalMs: p95(intervals),
      gpu,
      callsPerFrame: calls
        ? Object.fromEntries(Object.entries(calls).map(([k, v]) => [k, +(v / (frames * repeat)).toFixed(1)]))
        : null,
      programs: glass.pipeline.cache.size,
    };
  };

  window._activeCleanup = () => {
    for (const t of textures) {
      gl.deleteTexture(t.texFrom.texture);
      gl.deleteTexture(t.texTo.texture);
    }
    glass.dispose();
  };
  hud.textContent = `Shader bench ready: specialize=${specialize} variant=${variant} n=${count}`;
  return { ok: true, count };
};

// ── 4. Experiment 1B & 3: Sequential Multi-Pass FBOs / mini-gl Node Graph ──
window.setupMultipassBench = async ({ passes = 0, effect = "chain", n = 48 } = {}) => {
  if (window._activeCleanup) window._activeCleanup();
  const glass = new GlassLayer({ specialize: true });
  const gl = glass.gl;
  glass.pipeline.parallelExt = null;
  const ext = gl.getExtension("EXT_disjoint_timer_query_webgl2");

  const textures = createSyntheticTextures(gl, n, 144, 84);
  const shadow = makeShadow();
  const isPairwiseGoo = effect === "pairwiseGoo";
  const items = Array.from({ length: n }, (_, i) => {
    const x = 14 + (i % 12) * 108;
    const y = 24 + Math.floor(i / 12) * 86;
    const spring = new SpringRect({ x, y, w: 96, h: 64, radius: 16 });
    spring.mix.snap(1);
    return {
      baseX: x,
      zIndex: i + 1,
      spring,
      texEntry: textures[i],
      vertexEffect: isPairwiseGoo ? "goo" : "cloth",
      fragmentEffect: isPairwiseGoo || effect === "globalGoo" ? "none" : "liquidGlass",
      shadow: isPairwiseGoo || effect === "globalGoo" ? null : shadow,
    };
  });

  const graph = new RenderGraph(gl);
  const gooDist = isPairwiseGoo ? 28 : 0;
  const blur = isPairwiseGoo || effect === "globalGoo" ? 0 : 0.65;
  const scene = graph.scene((t) => {
    glass.renderItems(items, t, blur, gooDist);
  }, { name: "GlFlipScene" });

  let activeNodes = 1;
  if (effect === "trail") {
    const trail = createTrailEffect(graph, { decay: 0.85 });
    trail.connect("scene", scene);
    graph.output(trail);
    activeNodes = 2;
  } else if (effect === "bloom") {
    const bloom = createBloomEffect(graph, { threshold: 0.6, intensity: 0.45, scale: 0.5 });
    bloom.connectScene(scene);
    graph.output(bloom);
    activeNodes = 5;
  } else if (effect === "globalGoo") {
    const goo = createGlobalGooEffect(graph, { spread: 2.2, cutoff: 0.44 });
    goo.connectScene(scene);
    graph.output(goo);
    activeNodes = 4;
  } else if (effect === "pairwiseGoo") {
    graph.output(scene);
    activeNodes = 1;
  } else {
    const res = buildSequentialChain(graph, scene, passes);
    activeNodes = res.passes;
  }

  // Prime FBOs + shaders
  graph.render(0.01);
  await frame();

  window._runMultipassFrames = async ({ frames = 60, timer = false, repeat = 1 } = {}) => {
    const queries = [];
    let submitMs = 0;
    const intervals = [];
    let lastT = await frame();

    for (let f = 0; f < frames; f++) {
      if (!(f % 16)) {
        const dx = f % 32 === 0 ? 70 : 0;
        for (let i = 0; i < n; i++) items[i].spring.x.retarget(items[i].baseX + dx);
      }
      for (let i = 0; i < n; i++) items[i].spring.step(1 / 60);

      let q = null;
      if (timer && ext) {
        q = gl.createQuery();
        gl.beginQuery(ext.TIME_ELAPSED_EXT, q);
      }
      const t0 = now();
      for (let rep = 0; rep < repeat; rep++) {
        graph.render((f + 1) * (1 / 60));
      }
      submitMs += now() - t0;
      if (q) {
        gl.endQuery(ext.TIME_ELAPSED_EXT);
        queries.push(q);
      }
      const curT = await frame();
      intervals.push(curT - lastT);
      lastT = curT;
    }

    const rawGpu = timer ? await collectGpuQueries(gl, ext, queries) : null;
    const gpu = rawGpu
      ? { ...rawGpu, medianUs: rawGpu.medianUs / repeat, p95Us: rawGpu.p95Us / repeat }
      : null;
    return {
      effect,
      passes,
      activeNodes,
      n,
      pxW: glass.canvas.width,
      pxH: glass.canvas.height,
      dpr: glass._dpr,
      fboVramMB: +(graph.vramBytes / (1024 * 1024)).toFixed(2),
      submitMs,
      p95IntervalMs: p95(intervals),
      gpu,
    };
  };

  window._activeCleanup = () => {
    graph.dispose();
    for (const t of textures) {
      gl.deleteTexture(t.texFrom.texture);
      gl.deleteTexture(t.texTo.texture);
    }
    glass.dispose();
  };
  hud.textContent = `Multipass ready: effect=${effect} passes=${passes} nodes=${activeNodes} FBO VRAM=${(graph.vramBytes / 1048576).toFixed(2)} MB (${glass.canvas.width}x${glass.canvas.height})`;
  return { ok: true, vramMB: +(graph.vramBytes / (1024 * 1024)).toFixed(2) };
};

// ── 5. Experiment 2: Slug + TtfParser vs Tier 2 DOM Raster vs Tier 1 HIC ────
window.setupTextCardBench = async ({ backend = "slug", n = 48, dynamicText = false, zoomDemo = false } = {}) => {
  if (window._activeCleanup) window._activeCleanup();
  stage.innerHTML = "";
  await document.fonts.ready;

  const cardW = zoomDemo ? 160 : 124;
  const cardH = zoomDemo ? 76 : 52;
  const cols = zoomDemo ? 2 : 10;
  const count = zoomDemo ? 2 : n;

  const cardSpecs = Array.from({ length: count }, (_, i) => {
    const x = zoomDemo ? (i === 0 ? 40 : 720) : 14 + (i % cols) * 132;
    const y = zoomDemo ? 40 : 14 + Math.floor(i / cols) * 60;
    return {
      baseX: x,
      baseY: y,
      title: zoomDemo ? "Order #1042" : `Order #${1000 + i}`,
      sub: zoomDemo ? "Shipped AV To" : "Shipped · AV To",
      hue: (i * 53) % 360,
    };
  });

  const tSetup0 = now();
  let glass = null;
  let gl = null;
  let slug = null;
  let font = null;
  let fontParseMs = 0;
  let atlasPackMs = 0;
  let coldUploadMs = 0;
  let items = [];
  let els = [];
  let vramBytes = 0;

  if (backend === "slug") {
    const canvas = document.createElement("canvas");
    Object.assign(canvas.style, {
      position: "fixed", inset: "0", width: "100%", height: "100%", pointerEvents: "none",
    });
    document.body.append(canvas);
    const dpr = Math.min(devicePixelRatio || 1, 2);
    canvas.width = Math.round(innerWidth * dpr);
    canvas.height = Math.round(innerHeight * dpr);
    gl = canvas.getContext("webgl2", { alpha: true, premultipliedAlpha: true, antialias: false });
    gl.viewport(0, 0, canvas.width, canvas.height);

    const tF0 = now();
    font = await loadTtf("./assets/PlusJakartaSans.ttf");
    fontParseMs = now() - tF0;

    const tA0 = now();
    slug = new SlugCardRenderer(gl, font, { maxCards: Math.max(256, count), maxGlyphs: Math.max(1024, count * 28) });
    slug.atlas.prepackAscii();

    const titleCol = packRGBA8(0.067, 0.067, 0.067, 1);
    const subCol = packRGBA8(0.333, 0.333, 0.333, 1);
    // Pack static card-local glyphs ONCE into GPU VBO; animation only updates 16B/card transforms!
    slug.beginGlyphs();
    items = cardSpecs.map((spec, idx) => {
      const titleLaid = font.layoutText(spec.title, 13);
      const subLaid = font.layoutText(spec.sub, 11);
      const titleRange = slug.addLaidText(titleLaid, 10, 8, titleCol, idx);
      slug.addLaidText(subLaid, 10, 27, subCol, idx);
      return {
        idx,
        spec,
        spring: new SpringRect({ x: spec.baseX, y: spec.baseY, w: cardW, h: cardH, radius: 12 }),
        titleRange,
        titleCol,
        fill: [1, 1, 1, 1],
      };
    });
    atlasPackMs = now() - tA0;
    coldUploadMs = fontParseMs + atlasPackMs;

    const drawSlug = (scale = 1) => {
      slug.beginCards();
      for (let i = 0; i < count; i++) {
        const it = items[i];
        const r = it.spring.current;
        const sx = (r.w / cardW) * scale;
        const sy = (r.h / cardH) * scale;
        slug.addCard(r.x, r.y, r.w * scale, r.h * scale, 12 * sx, it.fill, [0.85, 0.85, 0.85, 1 * sx], 1, sx, sy);
      }
      return slug.draw(innerWidth, innerHeight, canvas.width, canvas.height, { clear: true });
    };

    drawSlug(zoomDemo ? 3.8 : 1);
    vramBytes = slug.activeVramBytes;
    const ext = gl.getExtension("EXT_disjoint_timer_query_webgl2");

    window._runTextFrames = async ({ frames = 60, timer = false, repeat = 1 } = {}) => {
      const queries = [];
      let submitMs = 0;
      let updateMs = 0;
      const intervals = [];
      let lastT = await frame();

      for (let f = 0; f < frames; f++) {
        if (!(f % 16)) {
          const dx = f % 32 === 0 ? 90 : 0;
          for (let i = 0; i < count; i++) items[i].spring.x.retarget(items[i].spec.baseX + dx);
        }
        for (let i = 0; i < count; i++) items[i].spring.step(1 / 60);

        const tu0 = now();
        if (dynamicText) {
          const target = items[f % count];
          const nextLaid = font.layoutText(`Order #${2000 + f}`, 13);
          slug.patchLaidText(target.titleRange, nextLaid, 10, 8, target.titleCol, target.idx);
        }
        updateMs += now() - tu0;

        let q = null;
        if (timer && ext) {
          q = gl.createQuery();
          gl.beginQuery(ext.TIME_ELAPSED_EXT, q);
        }
        const t0 = now();
        for (let rep = 0; rep < repeat; rep++) {
          drawSlug(1);
        }
        submitMs += now() - t0;
        if (q) {
          gl.endQuery(ext.TIME_ELAPSED_EXT);
          queries.push(q);
        }
        const curT = await frame();
        intervals.push(curT - lastT);
        lastT = curT;
      }

      const rawGpu = timer ? await collectGpuQueries(gl, ext, queries) : null;
      const gpu = rawGpu
        ? { ...rawGpu, medianUs: rawGpu.medianUs / repeat, p95Us: rawGpu.p95Us / repeat }
        : null;
      return {
        backend,
        n: count,
        dynamicText,
        drawsPerFrame: 2,
        glyphCount: slug.glyphCount,
        fontParseMs: +fontParseMs.toFixed(2),
        atlasPackMs: +atlasPackMs.toFixed(2),
        coldUploadMs: +coldUploadMs.toFixed(2),
        atlasVramKB: +(slug.atlas.vramBytes / 1024).toFixed(1),
        vramMB: +(slug.activeVramBytes / (1024 * 1024)).toFixed(3),
        updateMs,
        submitMs,
        p95IntervalMs: p95(intervals),
        gpu,
      };
    };

    window._activeCleanup = () => {
      slug.dispose();
      canvas.remove();
    };
  } else {
    // DOM cards for tier2-raster or tier1-hic
    for (let i = 0; i < count; i++) {
      const spec = cardSpecs[i];
      const el = document.createElement("div");
      el.className = "lab-card flat";
      el.style.left = `${spec.baseX}px`;
      el.style.top = `${spec.baseY}px`;
      el.style.width = `${cardW}px`;
      el.style.height = `${cardH}px`;
      const tEl = document.createElement("div");
      tEl.className = "title";
      tEl.textContent = spec.title;
      const sEl = document.createElement("div");
      sEl.className = "sub";
      sEl.textContent = spec.sub;
      el.append(tEl, sEl);
      stage.append(el);
      els.push({ el, tEl, spec });
    }

    glass = new GlassLayer({ specialize: true });
    gl = glass.gl;
    glass.pipeline.parallelExt = null;
    const ext = gl.getExtension("EXT_disjoint_timer_query_webgl2");

    if (backend === "tier1-hic") {
      if (!("requestPaint" in HTMLCanvasElement.prototype) || !gl.texElementSubImage2D) {
        throw new Error("HTML-in-Canvas not available");
      }
      glass.parking = new Parking(glass.canvas);
      const tU0 = now();
      const rejected = glass.parking.parkMany(els.map((e) => e.el));
      if (rejected.size) throw new Error(`Parking rejected ${rejected.size} cards: ${glass.parking.stats.lastReject}`);
      await new Promise((resolve) => {
        glass.canvas.onpaint = () => { glass.canvas.onpaint = null; resolve(); };
        glass.canvas.requestPaint();
      });
      for (const { el } of els) {
        if (!glass.pool.uploadParked(el)) throw new Error("uploadParked failed");
      }
      coldUploadMs = now() - tU0;
    } else {
      // Tier 2 DOM Rasterizer (Canvas2D + optional foreignObject upgrade)
      const tU0 = now();
      for (const { el } of els) {
        glass.pool.upload(el, { force: true, raster: true, upgrade: false });
      }
      coldUploadMs = now() - tU0;
      for (const { el } of els) el.style.opacity = "0";
    }

    items = els.map(({ el, tEl, spec }, i) => {
      const spring = new SpringRect({ x: spec.baseX, y: spec.baseY, w: cardW, h: cardH, radius: 12 });
      spring.mix.snap(1);
      return {
        el,
        tEl,
        spec,
        parked: backend === "tier1-hic",
        zIndex: i + 1,
        spring,
        texEntry: glass.pool.entries.get(el),
        vertexEffect: "none",
        fragmentEffect: "none",
        shadow: null,
      };
    });

    if (zoomDemo) {
      items[0].spring.w.snap(cardW * 3.8);
      items[0].spring.h.snap(cardH * 3.8);
      items[0].spring.radius.snap(12 * 3.8);
    }
    glass.renderItems(items, 0, 0, 0);
    vramBytes = glass.pool.totalBytes;

    window._runTextFrames = async ({ frames = 60, timer = false, repeat = 1 } = {}) => {
      const queries = [];
      let submitMs = 0;
      let updateMs = 0;
      const intervals = [];
      let lastT = await frame();

      for (let f = 0; f < frames; f++) {
        if (!(f % 16)) {
          const dx = f % 32 === 0 ? 90 : 0;
          for (let i = 0; i < count; i++) items[i].spring.x.retarget(items[i].spec.baseX + dx);
        }
        for (let i = 0; i < count; i++) items[i].spring.step(1 / 60);

        const tu0 = now();
        if (dynamicText) {
          const target = items[f % count];
          target.tEl.textContent = `Order #${2000 + f}`;
          if (backend === "tier1-hic") {
            glass.pool.uploadParked(target.el);
          } else {
            glass.pool.upload(target.el, { force: true, raster: true, upgrade: false });
          }
        }
        updateMs += now() - tu0;

        let q = null;
        if (timer && ext) {
          q = gl.createQuery();
          gl.beginQuery(ext.TIME_ELAPSED_EXT, q);
        }
        const t0 = now();
        for (let rep = 0; rep < repeat; rep++) {
          glass.renderItems(items, (f + 1) * (1 / 60), 0, 0);
        }
        submitMs += now() - t0;
        if (q) {
          gl.endQuery(ext.TIME_ELAPSED_EXT);
          queries.push(q);
        }
        const curT = await frame();
        intervals.push(curT - lastT);
        lastT = curT;
      }

      const rawGpu = timer ? await collectGpuQueries(gl, ext, queries) : null;
      const gpu = rawGpu
        ? { ...rawGpu, medianUs: rawGpu.medianUs / repeat, p95Us: rawGpu.p95Us / repeat }
        : null;
      return {
        backend,
        n: count,
        dynamicText,
        drawsPerFrame: count,
        coldUploadMs: +coldUploadMs.toFixed(2),
        vramMB: +(glass.pool.totalBytes / (1024 * 1024)).toFixed(3),
        updateMs,
        submitMs,
        p95IntervalMs: p95(intervals),
        gpu,
      };
    };

    window._activeCleanup = () => {
      glass.dispose();
      stage.innerHTML = "";
    };
  }

  hud.textContent = `Text bench ready: backend=${backend} n=${count} coldUpload=${coldUploadMs.toFixed(1)}ms VRAM=${(vramBytes / 1048576).toFixed(3)}MB`;
  return { ok: true, coldUploadMs, vramMB: +(vramBytes / (1024 * 1024)).toFixed(3), totalSetupMs: now() - tSetup0 };
};

// ── 6. Side-by-Side 4x Zoom Sharpness Visual Comparison (Bitmap vs Slug) ───
window.renderZoomComparison = async () => {
  if (window._activeCleanup) window._activeCleanup();
  stage.innerHTML = "";
  await document.fonts.ready;

  // Load font FIRST so both bitmap (left) and Slug (right) draw in the exact same WebGL frame
  const font = await loadTtf("./assets/PlusJakartaSans.ttf");

  // Left card: Tier 2 bitmap raster captured at native DPR then stretched 4x (as happens on resize/zoom)
  const el = document.createElement("div");
  el.className = "lab-card flat";
  el.style.left = "40px";
  el.style.top = "80px";
  el.style.width = "160px";
  el.style.height = "72px";
  el.innerHTML = `<div class="title">Order #1042</div><div class="sub">Shipped · AV To</div>`;
  stage.append(el);

  const glass = new GlassLayer({ specialize: true });
  const gl = glass.gl;
  glass.pipeline.parallelExt = null;
  glass.pool.upload(el, { force: true, raster: true, upgrade: false });
  el.style.opacity = "0";

  const sp = new SpringRect({ x: 40, y: 120, w: 640, h: 288, radius: 48 });
  sp.mix.snap(1);
  const item = {
    zIndex: 1,
    spring: sp,
    texEntry: glass.pool.entries.get(el),
    vertexEffect: "none",
    fragmentEffect: "none",
    shadow: null,
  };
  glass.renderItems([item], 0, 0, 0);

  // Right card: Pure WebGL2 Slug + SDF shell drawn onto the SAME canvas at 4x scale
  const slug = new SlugCardRenderer(gl, font, { maxCards: 16, maxGlyphs: 1024 });
  slug.atlas.prepackAscii();

  const titleLaid = font.layoutText("Order #1042", 13);
  const subLaid = font.layoutText("Shipped · AV To", 11);
  const labelL = font.layoutText("Tier 2 Bitmap Texture (scaled 4x)", 20);
  const labelR = font.layoutText("WebGL2 Slug + SDF (4x resolution-independent)", 20);

  slug.begin();
  // Slot 0: zero-size invisible anchor at (0,0) for screen-space 1x overlay labels
  const labelAnchor = slug.addCard(0, 0, 0, 0, 0, [0, 0, 0, 0], [0, 0, 0, 0], 0, 1, 1);
  slug.addLaidText(labelL, 40, 68, packRGBA8(0.08, 0.08, 0.08, 1), labelAnchor);
  slug.addLaidText(labelR, 740, 68, packRGBA8(0.08, 0.08, 0.08, 1), labelAnchor);

  // Card 1: 4x zoomed Slug card
  const zoomCardIdx = slug.addCard(740, 120, 640, 288, 48, [1, 1, 1, 1], [0.85, 0.85, 0.85, 4], 1, 4, 4);
  slug.addLaidText(titleLaid, 10, 8, packRGBA8(0.067, 0.067, 0.067, 1), zoomCardIdx);
  slug.addLaidText(subLaid, 10, 27, packRGBA8(0.333, 0.333, 0.333, 1), zoomCardIdx);

  // Card 2: small crisp 16px body paragraph rendered via Slug below
  const para = font.layoutText(
    "Slug evaluates exact quadratic Bezier curves on the GPU per pixel via RGBA16F curve + RG16UI band textures. Zero per-card texture allocation, zero HTML-in-Canvas flag, works on Safari/Firefox/Chrome.",
    16,
    { maxWidth: 600 }
  );
  const paraCardIdx = slug.addCard(740, 440, 640, 140, 18, [1, 1, 1, 1], [0.85, 0.85, 0.85, 1], 1, 1, 1);
  slug.addLaidText(para, 20, 20, packRGBA8(0.12, 0.12, 0.12, 1), paraCardIdx);

  slug.draw(innerWidth, innerHeight, glass.canvas.width, glass.canvas.height, { clear: false });
  hud.textContent = "4x Zoom Comparison: Left = Tier 2 Bitmap (scaled 4x) | Right = WebGL2 Slug + Analytical SDF";
  window._activeCleanup = () => {
    slug.dispose();
    glass.dispose();
    stage.innerHTML = "";
  };
  return { ok: true, slugVramKB: +(slug.atlas.vramBytes / 1024).toFixed(1), packedGlyphs: slug.atlas.stats.packedGlyphs };
};

// ── 7. SlugSurface End-to-End Test (Spring Physics + Variable Weight + Live Patch + HitTest) ──
window.verifySlugSurface = async () => {
  if (window._activeCleanup) window._activeCleanup();
  stage.innerHTML = "";
  const font400 = await loadTtf("./assets/PlusJakartaSans.ttf", { axes: { wght: 400 } });
  const font700 = font400.withAxes({ wght: 700 });

  const surface = new SlugSurface(stage, font700, { physics: "snappy", opticalWeight: 0.15 });
  const cards = [];
  for (let i = 0; i < 6; i++) {
    cards.push(surface.add({
      x: 40 + (i % 3) * 240,
      y: 40 + Math.floor(i / 3) * 120,
      w: 210,
      h: 92,
      radius: 16,
      fill: "#ffffff",
      stroke: "rgba(17,17,17,0.16)",
      strokeWidth: 1.5,
      zIndex: i,
      lines: [
        { text: `Tile #${i + 1} (wght 700)`, size: 15, color: "#111111", x: 14, y: 14, reserve: 24 },
        { text: "SlugSurface · AV To", size: 12, color: "#555555", x: 14, y: 42 },
      ],
    }));
  }
  surface.renderNow();

  // Exercise in-place sub-buffer setText patch (must NOT trigger full VBO rebuild)
  const rebuildsBefore = surface.stats.rebuilds;
  surface.setText(cards[0], 0, "Patched #1042");
  surface.renderNow();
  const patchedInPlace = surface.stats.patches === 1 && surface.stats.rebuilds === rebuildsBefore;

  // Exercise moveTo + scale + hitTest
  surface.setReducedMotionOverride(true);
  surface.moveTo(cards[0], { x: 40, y: 300, scale: 2.2 });
  surface.renderNow();
  const hitScaled = surface.hitTest(150, 380) === cards[0];
  const hitMiss = surface.hitTest(1200, 800) === null;

  // Verify non-empty canvas pixels where the scaled card sits
  const gl = surface.gl;
  const px = new Uint8Array(4);
  const dpr = surface._dpr;
  gl.readPixels(Math.round(100 * dpr), surface.canvas.height - Math.round(350 * dpr), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
  const painted = px[3] > 200;

  window._activeCleanup = () => surface.dispose();
  hud.textContent = `SlugSurface verify: patched=${patchedInPlace} hitScaled=${hitScaled} hitMiss=${hitMiss} painted=${painted} vramKB=${(surface.vramBytes / 1024).toFixed(1)}`;
  return {
    patchedInPlace,
    hitScaled,
    hitMiss,
    painted,
    vramKB: +(surface.vramBytes / 1024).toFixed(1),
    draws: surface.stats.draws,
    pass: patchedInPlace && hitScaled && hitMiss && painted,
  };
};

window.labReady = true;
hud.textContent = "Pipeline Lab ready. Use window.benchCompile / verifyShaderParity / setupShaderBench / setupMultipassBench / setupTextCardBench / renderZoomComparison";
