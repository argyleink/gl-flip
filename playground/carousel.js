/**
 * DEMO 7: Full-bleed 3D carousel.
 *
 * Every card is real DOM (focus, a11y, hit-testing, raster source). With WebGL2 each card is
 * handed to the glass layer through `flip.drive()` and bent per-vertex by the custom `c3d`
 * shader pair below. All tracks share one virtual rect centred on the stage, so they also share
 * one perspective camera; each card's world offset, focus, speed and mode arrive via uParams.
 * Without WebGL2 the cards fall back to CSS 3D transforms; with reduced motion they lay flat.
 */
import { flip } from "./app.js";
import { VERTEX_PRESETS, FRAGMENT_PRESETS } from "../src/index.js";

// --------------------------------------------------------------------------------------------
// Shaders
// uParams[0] = (world x offset px, focus [+2 when focus ring], signed speed px/s, curve 0..1)
// uParams[1] = (modeA * 8 + modeB, mode blend 0..1, drum radius px, band half-height px)
// --------------------------------------------------------------------------------------------
const FOV = 950; // must match the engine's vertex projection
const MODES = ["drum", "cinema", "ribbon", "tide", "fold"];

VERTEX_PRESETS.c3d = /* glsl */ `
  out vec3 vC3dWorld;
  out vec2 vC3dScreen;

  float c3dFocus() { float f = uParams[0].y; return f > 1.5 ? f - 2.0 : f; }
  float c3dSpeed() { return clamp(uParams[0].z / 2400.0, -1.0, 1.0); }

  vec3 c3dMode(float mode, vec2 l, vec2 size) {
    float x = uParams[0].x + l.x;
    float curve = uParams[0].w;
    float sv = c3dSpeed();
    if (mode < 0.5) {
      // Drum: convex ring; with loop on the circumference equals the strip, so it closes
      float R = uParams[1].z;
      float th = x / R;
      return vec3(R * sin(th), l.y, R * (cos(th) - 1.0));
    } else if (mode < 1.5) {
      // Cinema: concave wall wrapping around the viewer
      float R = mix(9000.0, max(uResolution.x * 0.62, size.x * 1.7), curve);
      float th = clamp(x / R, -1.25, 1.25);
      return vec3(R * sin(th), l.y, R * (1.0 - cos(th)) * 0.8 - 160.0 * curve);
    } else if (mode < 2.5) {
      // Ribbon: the strip twists around its horizontal axis; fling speed winds it up
      float ph = x * (0.0012 * curve + sv * 0.0024);
      return vec3(x, l.y * cos(ph), l.y * sin(ph) - abs(x) * 0.1 * curve);
    } else if (mode < 3.5) {
      // Tide: plates ride a standing swell that rolls with speed
      float ph = x * 6.2831853 / (size.x * 3.6) + sv * 1.4;
      float A = 170.0 * curve + abs(sv) * 110.0;
      return vec3(x, l.y + A * 0.42 * sin(ph), A * (cos(ph) - 1.0));
    }
    // Fold: every plate creases along its spine like a folded print; speed squeezes it
    float a = clamp(1.0 * curve + abs(sv) * 0.55, 0.0, 1.3);
    float hw = size.x * 0.5;
    float ax = abs(l.x);
    return vec3(uParams[0].x + sign(l.x) * ax * cos(a), l.y, (hw - ax) * sin(a) - hw * sin(a) * 0.5);
  }

  vec3 c3dPos(vec2 l, vec2 size) {
    float m = uParams[1].x;
    float mA = floor(m / 8.0 + 0.01);
    float mB = m - mA * 8.0;
    vec3 p = mix(c3dMode(mA, l, size), c3dMode(mB, l, size), uParams[1].y);
    // Focused plate turns to face the camera and lifts forward
    float f = c3dFocus();
    p = mix(p, vec3(uParams[0].x + l.x, l.y, 0.0), f * 0.88);
    p.z += f * 120.0;
    // Speed bends every plate like a sail; top and bottom edges trail behind
    float sv = c3dSpeed();
    float u = l.x / (size.x * 0.5);
    float v = l.y / (size.y * 0.5);
    p.z += abs(sv) * 80.0 * (1.0 - u * u);
    p.x -= sv * 34.0 * v * v;
    return p;
  }

  vec3 applyVertexEffect(vec2 aPos, vec2 local, vec2 size, vec2 vel, float mixVal, float time, float effect, out vec3 normal) {
    vec3 p = c3dPos(local, size);
    vec2 e = size / 28.0;
    vec3 px = c3dPos(local + vec2(e.x, 0.0), size) - p;
    vec3 py = c3dPos(local + vec2(0.0, e.y), size) - p;
    normal = normalize(cross(px, py));
    vC3dWorld = p;
    vec2 center = uRect.xy + uRect.zw * 0.5;
    vC3dScreen = center + p.xy * (${FOV.toFixed(1)} / max(100.0, ${FOV.toFixed(1)} - p.z));
    return p;
  }
`;

FRAGMENT_PRESETS.c3d = /* glsl */ `
  in vec3 vC3dWorld;
  in vec2 vC3dScreen;

  vec4 applyFragmentEffect(sampler2D tFrom, sampler2D tTo, vec2 uv, vec3 normal, vec2 vel, float mixVal, float time, float sdf, float effect) {
    // Clip to the stage band so nothing spills over the page
    vec2 center = uRect.xy + uRect.zw * 0.5;
    float band = uParams[1].w;
    float clipA = 1.0 - smoothstep(band - 1.5, band, abs(vC3dScreen.y - center.y));
    if (clipA <= 0.0) return vec4(0.0);

    vec3 n = normalize(normal);
    bool back = n.z < 0.0;
    vec4 base;
    if (back) {
      // Reverse of the plate: its own paper, unprinted and in shadow (no mirrored text)
      base = texture(tTo, vec2(0.03, 0.5));
      n = -n;
    } else {
      base = sampleBase(tFrom, tTo, uv, vel, mixVal);
    }

    // Key light from the upper left, a hard specular and a grazing falloff
    vec3 L = normalize(vec3(-0.42, -0.5, 0.9));
    float diff = max(dot(n, L), 0.0) / L.z;
    float lit = mix(0.5, 1.0, clamp(diff, 0.0, 1.12));
    vec3 H = normalize(L + vec3(0.0, 0.0, 1.0));
    float spec = pow(max(dot(n, H), 0.0), 70.0) * 0.22;
    float graze = pow(1.0 - clamp(n.z, 0.0, 1.0), 3.0);
    vec3 rgb = base.rgb * lit * (back ? 0.72 : 1.0) * (1.0 - graze * 0.35) + vec3(spec) * base.a;

    // Atmospheric depth: far plates sink into the stage colour
    float fog = clamp(-vC3dWorld.z / 1500.0, 0.0, 0.62);
    rgb = mix(rgb, vec3(0.914, 0.914, 0.906) * base.a, fog);

    // Keyboard focus ring drawn in the shader, contrasting with the plate tone
    if (uParams[0].y > 1.5) {
      float ring = smoothstep(-8.5, -7.0, sdf) * (1.0 - smoothstep(-4.0, -2.5, sdf));
      float lum = dot(base.rgb, vec3(0.299, 0.587, 0.114));
      vec3 rc = lum > 0.5 ? vec3(0.067) : vec3(0.97, 0.965, 0.95);
      rgb = mix(rgb, rc * base.a, ring);
    }
    return vec4(rgb, base.a) * clipA;
  }
`;

// --------------------------------------------------------------------------------------------
// Content
// --------------------------------------------------------------------------------------------
const PLATES = [
  ["Eclipse", "paper", "Two discs, one shadow. The plate that started the series."],
  ["Meridian", "ink", "A single hairline divides the field; everything else waits."],
  ["Lattice", "signal", "Sixteen cells, one missing. The gap is the subject."],
  ["Monolith", "bone", "Mass against air. A slab, a moon, a horizon."],
  ["Tessellate", "ink", "Triangles locked edge to edge without a seam."],
  ["Orbit", "paper", "Rings at fixed intervals around a point that never moves."],
  ["Fracture", "bone", "A square broken along three lines, then reassembled."],
  ["Cadence", "ink", "Bars set to a rhythm you can almost hear."],
  ["Prism", "signal", "Light enters one face and leaves as five lines."],
  ["Halftone", "paper", "Dots grow toward the corner like ink soaking in."],
  ["Axis", "ink", "A cross and a tilted square. Order, then doubt."],
  ["Strata", "bone", "Sediment drawn as six waves of decreasing weight."],
  ["Vessel", "paper", "A bowl reduced to the arc that holds it."],
  ["Signal", "ink", "Three arcs radiating from a single dot."],
  ["Drift", "signal", "Scattered discs, each a little further from home."],
  ["Keystone", "bone", "The arch stands because one stone refuses to fall."],
];
const TONE = {
  paper: { fg: "#111111", ac: "#ff3d1f", bg: "#f7f6f2" },
  ink: { fg: "#ededeb", ac: "#ff3d1f", bg: "#121212" },
  signal: { fg: "#111111", ac: "#f7f6f2", bg: "#ff3d1f" },
  bone: { fg: "#111111", ac: "#ff3d1f", bg: "#d9d5cb" },
};

function art(i, { fg, ac, bg }) {
  const s = (d) => `<svg viewBox="0 0 100 100" class="c3d-art" aria-hidden="true">${d}</svg>`;
  const c = (x, y, r, f, extra = "") => `<circle cx="${x}" cy="${y}" r="${r}" fill="${f}" ${extra}/>`;
  const ring = (x, y, r, col, w = 1.5) => `<circle cx="${x}" cy="${y}" r="${r}" fill="none" stroke="${col}" stroke-width="${w}"/>`;
  const rect = (x, y, w, h, f) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${f}"/>`;
  const line = (x1, y1, x2, y2, col, w = 1.5) => `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${col}" stroke-width="${w}"/>`;
  const path = (d, f, st = "none", w = 1.5) => `<path d="${d}" fill="${f}" stroke="${st}" stroke-width="${w}"/>`;
  switch (i % 16) {
    case 0: return s(c(44, 50, 30, fg) + c(60, 46, 26, ac));
    case 1: return s(ring(50, 50, 38, fg) + line(50, 4, 50, 96, ac, 2) + c(50, 50, 4, fg));
    case 2: {
      let d = "";
      for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) if (!(x === 2 && y === 1)) d += rect(8 + x * 22, 8 + y * 22, 18, 18, x === 1 && y === 2 ? ac : fg);
      return s(d);
    }
    case 3: return s(rect(30, 18, 30, 76, fg) + c(72, 26, 10, ac) + line(4, 94, 96, 94, fg));
    case 4: return s(path("M10 86 L50 14 L90 86 Z", fg) + path("M30 50 L50 86 L70 50 Z", ac));
    case 5: return s(ring(50, 50, 44, fg, 1) + ring(50, 50, 32, fg, 1) + ring(50, 50, 20, fg, 1) + c(50, 50, 7, ac) + c(82, 50, 4, fg));
    case 6: return s(path("M12 12 L60 12 L44 52 L12 40 Z", fg) + path("M66 14 L88 14 L88 58 L50 56 Z", ac) + path("M12 48 L46 60 L54 88 L12 88 Z", fg) + path("M58 62 L88 64 L88 88 L62 88 Z", fg));
    case 7: return s([40, 70, 25, 85, 55, 35, 75].map((h, k) => rect(8 + k * 12.5, 92 - h, 7, h, k === 3 ? ac : fg)).join(""));
    case 8: return s(path("M50 10 L88 82 L12 82 Z", "none", fg, 2) + [0, 1, 2, 3, 4].map((k) => line(62, 46, 98, 30 + k * 8, k === 2 ? fg : ac, 1.5)).join("") + line(2, 54, 40, 46, fg, 2));
    case 9: {
      let d = "";
      for (let y = 0; y < 6; y++) for (let x = 0; x < 6; x++) d += c(10 + x * 16, 10 + y * 16, 1.2 + (x + y) * 0.62, (x + y) === 10 ? ac : fg);
      return s(d);
    }
    case 10: return s(line(50, 6, 50, 94, fg, 2) + line(6, 50, 94, 50, fg, 2) + path("M50 22 L78 50 L50 78 L22 50 Z", "none", ac, 2.5));
    case 11: return s([0, 1, 2, 3, 4, 5].map((k) => path(`M4 ${20 + k * 13} Q27 ${12 + k * 13} 50 ${20 + k * 13} T96 ${20 + k * 13}`, "none", k === 2 ? ac : fg, 4 - k * 0.5)).join(""));
    case 12: return s(path("M14 40 A36 36 0 0 0 86 40 Z", fg) + c(50, 24, 8, ac) + line(14, 40, 86, 40, fg, 2));
    case 13: return s(c(22, 78, 6, ac) + [24, 44, 64].map((r) => path(`M${22 + r} 78 A${r} ${r} 0 0 0 22 ${78 - r}`, "none", fg, 3)).join(""));
    case 14: return s([[24, 30, 12], [58, 22, 7], [76, 54, 10], [40, 64, 15], [70, 84, 5], [18, 84, 6]].map(([x, y, r], k) => c(x, y, r, k === 3 ? ac : fg)).join(""));
    default: return s(path("M18 92 L18 46 A32 32 0 0 1 82 46 L82 92 L66 92 L66 48 A16 16 0 0 0 34 48 L34 92 Z", fg) + path("M42 14 L58 14 L55 28 L45 28 Z", ac) + rect(4, 92, 92, 3, fg));
  }
}

// --------------------------------------------------------------------------------------------
// Small critically-tunable spring (index units need tighter rest thresholds than the engine's)
// --------------------------------------------------------------------------------------------
class S {
  constructor(v, k = 170, c = 24) {
    this.value = v; this.target = v; this.velocity = 0; this.k = k; this.c = c;
    const w0 = Math.sqrt(k);
    const zeta = c / (2 * w0);
    this._w0 = w0;
    this._zw = zeta * w0;
    this._under = zeta < 1 - 1e-5;
    if (this._under) {
      this._wd = w0 * Math.sqrt(1 - zeta * zeta);
      this._invWd = 1 / this._wd;
    } else if (zeta > 1 + 1e-5) {
      const sq = Math.sqrt(zeta * zeta - 1);
      this._r1 = -w0 * (zeta - sq);
      this._r2 = -w0 * (zeta + sq);
      this._invDr = 1 / (this._r1 - this._r2);
    }
  }
  step(dt) {
    if (dt <= 0) return;
    const u0 = this.value - this.target;
    const v0 = this.velocity;
    if (u0 === 0 && v0 === 0) return;
    let u, v;
    if (this._under) {
      const wd = this._wd, zw = this._zw;
      const decay = Math.exp(-zw * dt);
      const cos = Math.cos(wd * dt), sin = Math.sin(wd * dt);
      const b = (v0 + zw * u0) * this._invWd;
      u = decay * (u0 * cos + b * sin);
      v = decay * ((b * wd - u0 * zw) * cos - (u0 * wd + b * zw) * sin);
    } else if (this._r1 !== undefined) {
      const c1 = (v0 - this._r2 * u0) * this._invDr;
      const c2 = u0 - c1;
      const e1 = Math.exp(this._r1 * dt), e2 = Math.exp(this._r2 * dt);
      u = c1 * e1 + c2 * e2;
      v = c1 * this._r1 * e1 + c2 * this._r2 * e2;
    } else {
      const w0 = this._w0;
      const decay = Math.exp(-w0 * dt);
      const b = v0 + w0 * u0;
      u = decay * (u0 + b * dt);
      v = decay * (v0 - b * w0 * dt);
    }
    this.value = this.target + u;
    this.velocity = v;
  }
  snap(v) { this.value = this.target = v; this.velocity = 0; }
  resting(eps) { return Math.abs(this.value - this.target) < eps && Math.abs(this.velocity) < eps * 4; }
}

// --------------------------------------------------------------------------------------------
// State
// --------------------------------------------------------------------------------------------
const $ = (id) => document.getElementById(id);
const root = document.querySelector(".c3d");
const stage = $("c3d-stage");
const track = $("c3d-track");
const status = $("c3d-status");
const rail = $("c3d-rail");
const snaps = $("c3d-snaps");
const ui = {
  curve: $("c3d-curve"), size: $("c3d-size"), gap: $("c3d-gap"), count: $("c3d-count"),
  autoplay: $("c3d-autoplay"), loop: $("c3d-loop"), modes: $("c3d-modes"), snap: $("c3d-snap"), sound: $("c3d-sound"),
};

const st = {
  n: 10, W: 280, H: 370, openW: 532, gap: 28, curve: 0.6, loop: true, autoplay: true,
  mode: 0, modeFrom: 0, blend: new S(1, 90, 19),
  // Position in plate units. It is read from the stage's native scroll offset every frame:
  // stage.scrollLeft / pitch() is the single source of truth. `over` is only non-zero while a
  // mouse drag/fling rubber-bands past an end (loop off); `target` is a pending scrollTo.
  pos: 0, moved: false, target: null, over: 0, fling: null, slots: 1, loopBase: 0,
  speed: 0, dragging: false, visible: true, hovering: false, userAt: -1e9, prevStamp: null,
  snap: true, stageRect: null, lastFrame: -1, cards: [], gl: false, renderMode: "dom", lastIndex: -1,
};
const pitch = () => st.W + st.gap;
const wrap = (d) => (st.loop ? (((d + st.n / 2) % st.n) + st.n) % st.n - st.n / 2 : d);
const settling = () => st.target ?? st.pos;
const activeIndex = () => ((Math.round(settling()) % st.n) + st.n) % st.n;
const clampPos = (p) => Math.max(0, Math.min(st.slots - 1, p));

// --------------------------------------------------------------------------------------------
// Native scroll geometry. The stage is a real horizontal scroller; its rail is one viewport
// wide plus one pitch per plate position, and an invisible 1px snap marker sits on each
// position so "scroll snap center" is pure CSS. With Loop on, the rail repeats the plates
// enough times that no fling can reach an end, and is silently re-centred by whole laps
// (no visual change) whenever a scroll ends far from the middle.
// --------------------------------------------------------------------------------------------
const LOOP_SPAN_PX = 80000;
let railKey = "";
let stageRectDirty = true;
function getStageRect() {
  if (stageRectDirty || !st.stageRect) {
    st.stageRect = stage.getBoundingClientRect();
    stageRectDirty = false;
  }
  return st.stageRect;
}
function layoutRail(keep = settling()) {
  const vw = stage.clientWidth || innerWidth;
  const p = pitch();
  // Height-only resizes (mobile URL bar) must not touch scrollLeft: that would kill a fling
  const key = `${vw}|${p}|${st.n}|${st.loop}`;
  if (key === railKey) return;
  railKey = key;
  let laps = 1;
  if (st.loop) laps = Math.max(3, Math.ceil(LOOP_SPAN_PX / (st.n * p))) | 1; // odd: a true middle lap
  st.slots = st.n * laps;
  st.loopBase = st.loop ? ((laps - 1) / 2) * st.n : 0;
  root.style.setProperty("--c3d-vw", `${vw}px`);
  rail.style.width = `${vw + (st.slots - 1) * p}px`;
  const half = vw / 2 - 0.5;
  const existing = snaps.children.length;
  // Batch new snap markers in one DocumentFragment instead of N live appends
  if (existing < st.slots) {
    const frag = document.createDocumentFragment();
    for (let k = existing; k < st.slots; k++) {
      const marker = document.createElement("i");
      marker.style.left = `${half + k * p}px`;
      frag.appendChild(marker);
    }
    for (let k = 0; k < existing; k++) snaps.children[k].style.left = `${half + k * p}px`;
    snaps.appendChild(frag);
  } else {
    while (snaps.children.length > st.slots) snaps.lastChild.remove();
    for (let k = 0; k < st.slots; k++) snaps.children[k].style.left = `${half + k * p}px`;
  }
  stageRectDirty = true;
  // Keep the same plate (and fraction) in view across pitch, width, count and loop changes
  cancelFling();
  st.target = null;
  const local = ((keep % st.n) + st.n) % st.n; // looped positions run far past n
  jumpTo(st.loopBase + (st.loop ? local : Math.min(st.n - 1, local)));
}
// Move the scroller without it counting as motion (no speed spike, no animation)
function jumpTo(p) {
  stage.scrollLeft = clampPos(p) * pitch();
  st.over = 0;
  st.pos = stage.scrollLeft / pitch();
  kick();
}
// Re-centre a looping rail by whole laps once it comes to rest far from the middle
function recenter() {
  if (!st.loop || st.dragging || st.fling) return;
  const laps = Math.round((st.pos - st.loopBase) / st.n);
  if (Math.abs(laps) * st.n < st.slots / 4) return;
  const p = st.pos - laps * st.n;
  stage.scrollLeft = p * pitch();
  st.pos = stage.scrollLeft / pitch();
}
const drumR = (curve) => {
  const ring = (st.n * pitch()) / (2 * Math.PI);
  const r = Math.max(ring, st.W * 0.9, (stage.clientWidth || 1200) * 0.22);
  return r + (1 - curve) * (1 - curve) * 7000;
};

// JS mirror of the shader's card-centre position (zero per-frame allocations)
const _mA = { x: 0, y: 0, z: 0, ry: 0, rx: 0 };
const _mB = { x: 0, y: 0, z: 0, ry: 0, rx: 0 };
const _pOut = { x: 0, y: 0, z: 0, ry: 0, rx: 0 };
const _relScratch = new Float64Array(32);
const _zScratch = new Float64Array(32);
const _zSorted = new Float64Array(32);

function modeCenterInto(out, mode, off, sv, dR, vw) {
  const c = st.curve;
  switch (mode) {
    case 0: {
      const th = off / dR;
      out.x = dR * Math.sin(th); out.y = 0; out.z = dR * (Math.cos(th) - 1); out.ry = th; out.rx = 0;
      return;
    }
    case 1: {
      const R = 9000 + (Math.max(vw * 0.62, st.W * 1.7) - 9000) * c;
      const th = Math.max(-1.25, Math.min(1.25, off / R));
      out.x = R * Math.sin(th); out.y = 0; out.z = R * (1 - Math.cos(th)) * 0.8 - 160 * c; out.ry = -th; out.rx = 0;
      return;
    }
    case 2:
      out.x = off; out.y = 0; out.z = -Math.abs(off) * 0.1 * c; out.ry = 0; out.rx = off * (0.0012 * c + sv * 0.0024);
      return;
    case 3: {
      const ph = (off * 2 * Math.PI) / (st.W * 3.6) + sv * 1.4, A = 170 * c + Math.abs(sv) * 110;
      out.x = off; out.y = A * 0.42 * Math.sin(ph); out.z = A * (Math.cos(ph) - 1); out.ry = 0; out.rx = 0;
      return;
    }
    default: {
      const a = Math.min(1.3, c + Math.abs(sv) * 0.55);
      out.x = off; out.y = 0; out.z = (st.W / 2) * Math.sin(a) * 0.5; out.ry = 0; out.rx = 0;
      return;
    }
  }
}
function centerOfInto(out, off, focus, sv, dR, vw) {
  const t = st.blend.value;
  if (t >= 0.999) {
    modeCenterInto(out, st.mode, off, sv, dR, vw);
  } else {
    modeCenterInto(_mA, st.modeFrom, off, sv, dR, vw);
    modeCenterInto(_mB, st.mode, off, sv, dR, vw);
    out.x = _mA.x + (_mB.x - _mA.x) * t;
    out.y = _mA.y + (_mB.y - _mA.y) * t;
    out.z = _mA.z + (_mB.z - _mA.z) * t;
    out.ry = _mA.ry + (_mB.ry - _mA.ry) * t;
    out.rx = _mA.rx + (_mB.rx - _mA.rx) * t;
  }
  const f88 = focus * 0.88;
  out.x += (off - out.x) * f88;
  out.y *= 1 - f88;
  out.z = out.z * (1 - f88) + focus * 120 + Math.abs(sv) * 80;
  out.ry *= 1 - focus;
  out.rx *= 1 - focus;
}

// --------------------------------------------------------------------------------------------
// Build
// --------------------------------------------------------------------------------------------
function makeBody(card) {
  return {
    current: { x: 0, y: 0, w: st.W, h: st.H, radius: 18 },
    velocity: { vx: 0, vy: 0 },
    mix: card.mix,
    step: (dt) => worldStep(dt),
    isResting: () => worldResting(),
    shiftPosition() {},
    setConfig() {},
  };
}

function build() {
  for (const c of st.cards) { if (c.track) flip.release(c.el); c.el.remove(); }
  st.cards = [];
  const frag = document.createDocumentFragment();
  for (let i = 0; i < st.n; i++) {
    const [name, tone, blurb] = PLATES[i % PLATES.length];
    const el = document.createElement("article");
    el.className = "c3d-card";
    el.dataset.tone = tone;
    el.tabIndex = -1;
    el.setAttribute("role", "group");
    el.setAttribute("aria-roledescription", "slide");
    el.setAttribute("aria-label", `${i + 1} of ${st.n}: ${name}`);
    const num = String(i + 1).padStart(2, "0");
    el.innerHTML = `
      <div class="c3d-meta"><span>PLATE ${num}</span><span>FORM STUDY</span></div>
      <div class="c3d-body">${art(i, TONE[tone])}<p class="c3d-detail">${blurb} Edition of 40, screen printed on 300gsm cotton.</p></div>
      <div class="c3d-foot"><h3>${name}</h3><span class="c3d-num">${num}</span></div>`;
    frag.appendChild(el);
    const card = {
      el, i, name, open: false,
      w: new S(st.W, 210, 26), mix: new S(1, 160, 24),
      track: null, params: new Float32Array(8), body: null,
      _lastW: -1, _lastZ: -99999, _lastTx: NaN, _lastTy: NaN, _lastTz: NaN, _lastRx: NaN, _lastRy: NaN,
    };
    card.body = makeBody(card);
    st.cards.push(card);
  }
  track.appendChild(frag);
  st.lastIndex = -1;
  applyRenderMode(true);
}

// --------------------------------------------------------------------------------------------
// Render mode: WebGL driven / CSS 3D fallback / reduced-motion flat
// --------------------------------------------------------------------------------------------
const pipelineReady = () => {
  const p = flip.glass.pipeline;
  return p.getProgram("c3d", "c3d") !== p._fallbackEntry;
};
let readyPoll = 0;
function applyRenderMode(force = false) {
  const reduced = flip.reducedMotion;
  const want = !flip.glass.isWebGL2 ? "css" : reduced ? "flat" : "gl";
  if (want === "gl" && !pipelineReady()) {
    // Shaders link off-thread; show the CSS version until they are ready
    cancelAnimationFrame(readyPoll);
    readyPoll = requestAnimationFrame(() => applyRenderMode(true));
    if (st.renderMode === "gl") return;
    setMode("css", force);
    return;
  }
  setMode(want, force);
}
function setMode(want, force) {
  if (want === st.renderMode && !force) return;
  st.renderMode = want;
  root.dataset.render = want;
  if (want === "gl") {
    for (const c of st.cards) {
      if (!c.track || flip.active.get(c.el) !== c.track) {
        c.track = flip.drive(c.el, c.body, {
          vertexEffect: "c3d",
          fragmentEffect: "c3d",
          params: c.params,
          cull: false,
          zIndex: 2,
          lazy: true,
          upgrade: false,
        });
      }
    }
  } else {
    for (const c of st.cards) { if (c.track) { flip.release(c.el); c.track = null; } }
  }
  kick();
}

// One loop for every mode: the engine steps us when cards are driven; otherwise we run our own rAF
let ownRaf = 0;
function kick() {
  if (st.renderMode === "gl" && st.cards.some((c) => c.track)) {
    flip.wake();
  } else if (!ownRaf) {
    let last = performance.now();
    const loop = (now) => {
      const dt = Math.min((now - last) / 1000, 0.033);
      last = now;
      worldStep(dt, now);
      ownRaf = worldResting() || st.renderMode === "gl" ? 0 : requestAnimationFrame(loop);
    };
    ownRaf = requestAnimationFrame(loop);
  }
}

// --------------------------------------------------------------------------------------------
// Per-frame world update (runs once per frame no matter how many bodies call it)
// --------------------------------------------------------------------------------------------
function worldStep(dt, stamp = document.timeline.currentTime) {
  if (stamp === st.lastFrame) return;
  st.lastFrame = stamp;

  // Mouse fling only (touch, touchpad, wheel and keyboard never get here): the old spring,
  // now writing the scroll offset instead of a private position
  if (st.fling) {
    st.fling.step(dt);
    if (st.fling.resting(0.0008)) { setScrollPos(st.fling.target); endFling(); }
    else setScrollPos(st.fling.value);
  }
  st.blend.step(dt);

  // Read this frame's native scroll offset. Position is never smoothed; only the speed that
  // feeds the bend/twist effects is low-passed so a single uneven frame doesn't flicker them.
  const fdt = st.prevStamp !== null && stamp - st.prevStamp > 0 && stamp - st.prevStamp < 60 ? (stamp - st.prevStamp) / 1000 : 1 / 60;
  st.prevStamp = stamp;
  const pos = stage.scrollLeft / pitch() + st.over;
  st.moved = pos !== st.pos;
  const rawSpeed = (-(pos - st.pos) * pitch()) / fdt;
  st.pos = pos;
  st.speed += (rawSpeed - st.speed) * Math.min(1, fdt * 14);
  if (Math.abs(st.speed) < 0.5 && Math.abs(rawSpeed) < 0.5) st.speed = 0;

  const r = getStageRect();
  const cx = r.left + r.width / 2;
  const cy = r.top + r.height / 2;
  const vw = r.width || innerWidth;
  const sv = Math.max(-1, Math.min(1, st.speed / 2400));
  const calm = 1 - Math.min(1, Math.abs(st.speed) / (pitch() * 3.2));
  const flat = st.renderMode === "flat";
  const isCss = st.renderMode === "css";
  const focusEl = document.activeElement;
  const ringOn = Boolean(focusEl && focusEl.classList?.contains("c3d-card") && focusEl.matches(":focus-visible"));
  const pPitch = pitch();
  const dR = drumR(st.curve);
  const modePacked = st.modeFrom * 8 + st.mode;
  const blendVal = st.blend.value;
  const halfBand = r.height / 2;
  const cards = st.cards;
  const nCards = cards.length;
  const pool = flip.glass.isWebGL2 ? flip.glass.pool : null;

  // Relative slot of each card; check once if any card is expanded to skip O(N^2) work at rest
  let anyExpanded = false;
  for (let k = 0; k < nCards; k++) {
    const c = cards[k];
    c.w.step(dt);
    c.mix.step(dt);
    _relScratch[k] = wrap(c.i - st.pos);
    if (c.w.value - st.W > 0.5) anyExpanded = true;
  }

  let uploads = 0;
  for (let k = 0; k < nCards; k++) {
    const c = cards[k];
    const relK = _relScratch[k];
    let off = relK * pPitch;
    if (anyExpanded) {
      for (let j = 0; j < nCards; j++) {
        if (j === k) continue;
        const extra = cards[j].w.value - st.W;
        if (extra > 0.5) off += Math.sign(relK - _relScratch[j]) * extra * 0.5;
      }
    }
    const d = Math.abs(relK);
    const focus = flat ? 0 : Math.max(0, 1 - d * 1.35) ** 2 * calm;
    const w = c.w.value;
    if (flat) {
      _pOut.x = off; _pOut.y = 0; _pOut.z = 0; _pOut.ry = 0; _pOut.rx = 0;
    } else {
      centerOfInto(_pOut, off, focus, sv, dR, vw);
    }
    const px = _pOut.x, py = _pOut.y, pz = _pOut.z, pry = _pOut.ry, prx = _pOut.rx;
    const persp = FOV / Math.max(100, FOV - pz);
    const ring = ringOn && focusEl === c.el;

    // Viewport culling in GL mode: skip offscreen cards horizontally (drum back-faces stay inside [0..vw])
    const screenCx = cx + px * persp;
    const halfSpan = w * 0.72 * persp + 60;
    const onScreen = st.visible && pz > -9000 && screenCx + halfSpan >= 0 && screenCx - halfSpan <= vw;

    // Only write DOM styles when values actually changed (avoids forcing style/layout on all 16 cards per frame)
    const desiredW = c.track ? c.w.target : w;
    if (Math.abs(desiredW - c._lastW) > 0.05) {
      c._lastW = desiredW;
      c.el.style.width = `${desiredW.toFixed(2)}px`;
    }
    _zScratch[k] = NaN;
    if (onScreen || isCss || flat) {
      const sx = r.width * 0.5 - w * 0.5;
      _zScratch[k] = Math.round(1000 + pz);
      if (isCss) {
        const tx = sx + px;
        if (Math.abs(tx - c._lastTx) > 0.1 || Math.abs(py - c._lastTy) > 0.1 || Math.abs(pz - c._lastTz) > 0.1 || Math.abs(pry - c._lastRy) > 0.0005 || Math.abs(prx - c._lastRx) > 0.0005) {
          c._lastTx = tx; c._lastTy = py; c._lastTz = pz; c._lastRy = pry; c._lastRx = prx;
          c.el.style.transform = `translate3d(${tx.toFixed(2)}px, ${py.toFixed(2)}px, ${pz.toFixed(2)}px) rotateY(${pry.toFixed(4)}rad) rotateX(${(-prx).toFixed(4)}rad)`;
        }
      } else {
        const tx = sx + px * persp;
        const ty = py * persp;
        if (Math.abs(tx - c._lastTx) > 0.25 || Math.abs(ty - c._lastTy) > 0.25) {
          c._lastTx = tx; c._lastTy = ty;
          c.el.style.transform = `translate3d(${tx.toFixed(2)}px, ${ty.toFixed(2)}px, 0)`;
        }
      }
    }

    if (c.track) {
      const cur = c.body.current;
      cur.x = cx - w * 0.5; cur.y = cy - st.H * 0.5; cur.w = w; cur.h = st.H;
      c.body.velocity.vx = st.speed;
      const params = c.params;
      params[0] = off; params[1] = focus + (ring ? 2 : 0); params[2] = st.speed; params[3] = st.curve;
      params[4] = modePacked; params[5] = blendVal; params[6] = dR; params[7] = halfBand;
      c.track.zIndex = 2 + (pz + 6000) / 12000;
      c.track.visible = onScreen;
      // Lazily rasterize visible cards first (or dirty ones), capped per frame to prevent spikes
      if (pool && onScreen) {
        const entry = pool.entries.get(c.el);
        if (entry && (entry.dirty || entry.texTo.w <= 1) && uploads < 4) {
          pool.upload(c.el, { upgrade: false });
          uploads++;
        }
      }
    }
  }

  // Stack order: write each card's depth as a dense rank, not its raw depth. A raw depth
  // changes on every frame of motion and every z-index write repaints the whole document
  // (measured: ~0.6ms/frame while scrolling); the rank only changes when two cards cross,
  // and the stacking and hit-test order it gives is identical.
  let ranked = 0;
  for (let k = 0; k < nCards; k++) if (_zScratch[k] === _zScratch[k]) _zSorted[ranked++] = _zScratch[k];
  if (ranked) {
    const sorted = _zSorted.subarray(0, ranked).sort();
    for (let k = 0; k < nCards; k++) {
      const z = _zScratch[k];
      if (z !== z) continue;
      let rank = 1; // 1 + the number of distinct depths below this one
      for (let j = 0; j < ranked && sorted[j] < z; j++) if (j === 0 || sorted[j] !== sorted[j - 1]) rank++;
      const c = cards[k];
      if (rank !== c._lastZ) {
        c._lastZ = rank;
        c.el.style.zIndex = String(rank);
      }
    }
  }

  const idx = activeIndex();
  if (idx !== st.lastIndex) {
    // Mouse drags/flings and the snap-off mode have no native snapping, so no scrollsnapchanging
    if (st.lastIndex !== -1 && (st.dragging || st.fling || !st.snap)) tick();
    st.lastIndex = idx;
    st.cards.forEach((c) => { c.el.tabIndex = c.i === idx ? 0 : -1; c.el.toggleAttribute("aria-current", c.i === idx); });
    const c = st.cards[idx];
    status.innerHTML = `<strong>${String(idx + 1).padStart(2, "0")}</strong> / ${st.n} · ${c.name}`;
    // Close any open plate that is no longer centred
    for (const o of st.cards) if (o.open && o.i !== idx) setOpen(o, false);
  }
}

function worldResting() {
  if (st.dragging || st.fling) return false;
  if (st.moved || Math.abs(st.speed) > 0.5 || !st.blend.resting(0.002)) return false;
  for (const c of st.cards) {
    if (!c.w.resting(0.2) || !c.mix.resting(0.003)) return false;
    if (c.track && c.track.visible) {
      const e = flip.glass.pool.entries.get(c.el);
      if (e && (e.dirty || e.texTo.w <= 1)) return false;
    }
  }
  return true;
}

// --------------------------------------------------------------------------------------------
// Actions
// --------------------------------------------------------------------------------------------
// Programmatic moves (buttons, keys, autoplay, clicks) are native scrolls too: the browser
// animates scrollLeft and the carousel follows it like any other scroll.
function goTo(target) {
  cancelFling();
  target = clampPos(target);
  if (!st.loop) target = Math.round(target);
  const left = target * pitch();
  if (Math.abs(left - stage.scrollLeft) < 0.5) { st.target = null; return; }
  st.target = target;
  stage.scrollTo({ left, behavior: flip.reducedMotion ? "instant" : "smooth" });
  kick();
}
const step = (dir) => goTo(Math.round(settling()) + dir);
function goToIndex(i) {
  // Shortest way round when looping
  const cur = Math.round(settling());
  goTo(cur + wrap(i - cur));
}

function setOpen(card, open) {
  if (card.open === open) return;
  card.open = open;
  const pool = flip.glass.isWebGL2 ? flip.glass.pool : null;
  if (card.track && pool) pool.snapshotToFrom(card.el); // FLIP: old face becomes texFrom
  card.el.classList.toggle("is-open", open);
  card.el.setAttribute("aria-expanded", String(open));
  if (card.track && pool) {
    card._lastW = open ? st.openW : st.W;
    card.el.style.width = `${card._lastW.toFixed(2)}px`;
    pool.upload(card.el, { force: true, upgrade: false }); // new face (at final width) becomes texTo
    card.mix.snap(0);
    card.mix.target = 1;
  }
  card.w.target = open ? st.openW : st.W;
  kick();
}
function toggleActive() {
  const c = st.cards[activeIndex()];
  setOpen(c, !c.open);
}

// --------------------------------------------------------------------------------------------
// Input. Touch, touchpad, wheel (Shift+wheel or a tilt wheel for sideways; a plain vertical
// wheel keeps scrolling the page) and native smooth scrolling all arrive as scroll offset
// changes on the stage. Only mouse grab-and-fling is handled here, and it writes scrollLeft.
// --------------------------------------------------------------------------------------------
function setScrollPos(p) {
  const c = clampPos(p);
  stage.scrollLeft = c * pitch();
  st.over = p - c; // rubber band past an end (loop off), mouse only
}
function endFling() {
  st.fling = null;
  stage.classList.remove("is-flinging");
}
function cancelFling() {
  if (!st.fling) return;
  endFling();
  st.over = 0;
}
// Any native gesture takes over from whatever we were animating
function nativeInput() {
  st.userAt = performance.now();
  cancelFling();
  st.target = null;
}
// A plain vertical wheel scrolls the page, so it isn't carousel input
stage.addEventListener("wheel", (e) => { if (e.deltaX || e.shiftKey) nativeInput(); }, { passive: true });
stage.addEventListener("touchstart", nativeInput, { passive: true });
function scrollEnded() {
  if (st.dragging || st.fling) return;
  st.target = null;
  recenter();
  kick();
}
let scrollEndTimer = 0;
stage.addEventListener("scroll", () => {
  kick();
  // Browsers without scrollend (Safari): treat 150ms without a scroll event as the end
  if (!("onscrollend" in window)) { clearTimeout(scrollEndTimer); scrollEndTimer = setTimeout(scrollEnded, 150); }
}, { passive: true });
stage.addEventListener("scrollend", scrollEnded);

let drag = null;
stage.addEventListener("pointerdown", (e) => {
  if (e.button !== 0) return;
  drag = { id: e.pointerId, x0: e.clientX, y0: e.clientY, pos0: 0, live: false, samples: [[e.timeStamp, e.clientX]], type: e.pointerType };
});
stage.addEventListener("pointermove", (e) => {
  if (!drag || e.pointerId !== drag.id) return;
  // Touch and pen pan the scroller natively (pointercancel ends them); only a mouse drags
  if (drag.type !== "mouse") return;
  const dx = e.clientX - drag.x0, dy = e.clientY - drag.y0;
  if (!drag.live) {
    if (Math.abs(dx) < 6 || Math.abs(dx) < Math.abs(dy)) return;
    drag.live = true;
    drag.x0 = e.clientX;
    nativeInput();
    drag.pos0 = stage.scrollLeft / pitch();
    st.dragging = true;
    try { stage.setPointerCapture(e.pointerId); } catch {}
    stage.classList.add("is-dragging");
  }
  drag.samples.push([e.timeStamp, e.clientX]);
  if (drag.samples.length > 8) drag.samples.shift();
  let p = drag.pos0 - (e.clientX - drag.x0) / pitch();
  if (!st.loop) { // rubber band past the ends
    if (p < 0) p = -(1 - 1 / (1 - p * 0.9)) ;
    else if (p > st.n - 1) p = st.n - 1 + (1 - 1 / (1 + (p - st.n + 1) * 0.9));
  }
  setScrollPos(p);
  kick();
});
function endDrag(e, cancelled) {
  if (!drag || e.pointerId !== drag.id) return;
  const d = drag;
  drag = null;
  if (!d.live) {
    if (!cancelled) {
      const hit = e.target.closest?.(".c3d-card");
      const c = hit && st.cards.find((o) => o.el === hit);
      if (c) { if (c.i === activeIndex()) toggleActive(); else goToIndex(c.i); }
    }
    return;
  }
  st.dragging = false;
  stage.classList.remove("is-dragging");
  // Release velocity from the last ~100ms of samples, projected with friction, then settled
  // on a plate by the same spring as before (it now drives scrollLeft)
  const now = d.samples[d.samples.length - 1][0];
  const s0 = d.samples.find(([t]) => now - t < 100) || d.samples[0];
  const dtS = Math.max(0.016, (now - s0[0]) / 1000);
  const vIdx = flip.reducedMotion ? 0 : -((d.samples[d.samples.length - 1][1] - s0[1]) / dtS) / pitch();
  const from = stage.scrollLeft / pitch() + st.over;
  const projected = from + vIdx * 0.3;
  const to = clampPos(Math.round(Math.max(from - 6, Math.min(from + 6, projected))));
  st.fling = new S(from, 120, 19.5);
  st.fling.target = st.loop ? to : Math.min(st.n - 1, to);
  st.fling.velocity = vIdx;
  stage.classList.add("is-flinging");
  kick();
}
stage.addEventListener("pointerup", (e) => endDrag(e, false));
stage.addEventListener("pointercancel", (e) => endDrag(e, true));
stage.addEventListener("lostpointercapture", (e) => { if (drag && drag.live) endDrag(e, true); });
stage.addEventListener("dragstart", (e) => e.preventDefault());

stage.addEventListener("keydown", (e) => {
  const keys = { ArrowLeft: -1, ArrowRight: 1, PageUp: -1, PageDown: 1 };
  if (e.altKey || e.ctrlKey || e.metaKey) return; // browser/OS shortcuts (Alt+Left = back)
  if (e.key in keys) {
    e.preventDefault();
    // A held key repeats at ~30Hz: keep stepping, but only move focus + roving tabindex once
    // per settled plate so a repeat never restarts a full focus/ring refresh each tick.
    step(keys[e.key]);
    if (!e.repeat) focusActive(); else kick();
  }
  else if (e.key === "Home") { e.preventDefault(); goToIndex(0); focusActive(); }
  else if (e.key === "End") { e.preventDefault(); goToIndex(st.n - 1); focusActive(); }
  else if ((e.key === "Enter" || e.key === " ") && e.target.classList.contains("c3d-card")) { e.preventDefault(); toggleActive(); }
  else if (e.key === "Escape") { const c = st.cards[activeIndex()]; if (c.open) setOpen(c, false); }
});
// --------------------------------------------------------------------------------------------
// Snap feedback. `scrollsnapchanging` fires while a scroll is still travelling, the moment the
// plate it will land on changes, so the tick lands with the motion (not after it). The tick is a
// short synthesised click (no asset), the AudioContext only starts after a real user gesture,
// and the whole thing sits behind a checkbox. `scrollsnapchange` fires once it has settled; the
// settled plate is promoted (`is-snapped`) next to the CSS `scroll-state(snapped)` styling on
// its snap marker.
// --------------------------------------------------------------------------------------------
let audio = null, lastTick = 0, lastTickTarget = null;
function unlockAudio() {
  if (!ui.sound.checked) return;
  if (!audio) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    audio = new AC();
  }
  if (audio.state === "suspended") audio.resume().catch(() => {});
}
for (const type of ["pointerdown", "keydown", "wheel", "touchstart"]) stage.addEventListener(type, unlockAudio, { passive: true });
ui.sound.addEventListener("change", unlockAudio);
function tick(strength = 1) {
  if (!ui.sound.checked || !audio || audio.state !== "running") return;
  const now = audio.currentTime;
  if (now - lastTick < 0.035) return; // fast flings: at most ~28 ticks/s
  lastTick = now;
  const osc = audio.createOscillator();
  const gain = audio.createGain();
  osc.type = "triangle";
  osc.frequency.setValueAtTime(1500, now);
  osc.frequency.exponentialRampToValueAtTime(420, now + 0.03);
  gain.gain.setValueAtTime(0.0001, now);
  gain.gain.exponentialRampToValueAtTime(0.05 * strength, now + 0.002);
  gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.045);
  osc.connect(gain).connect(audio.destination);
  osc.start(now);
  osc.stop(now + 0.06);
}
const snapIndex = (marker) => (marker ? ((Array.prototype.indexOf.call(snaps.children, marker) % st.n) + st.n) % st.n : -1);
stage.addEventListener("scrollsnapchanging", (e) => {
  const t = e.snapTargetInline;
  if (!t || t === lastTickTarget) return;
  lastTickTarget = t;
  tick();
});
stage.addEventListener("scrollsnapchange", (e) => {
  const t = e.snapTargetInline;
  lastTickTarget = t;
  const idx = snapIndex(t);
  st.cards.forEach((c) => c.el.classList.toggle("is-snapped", c.i === idx));
});

function focusActive() {
  const c = st.cards[activeIndex()];
  st.lastIndex = -1; // refresh roving tabindex now
  worldStep(0, -2 - performance.now());
  c.el.focus({ preventScroll: true });
  kick();
}
stage.addEventListener("focusin", () => kick());
stage.addEventListener("focusout", () => kick());
$("c3d-prev").addEventListener("click", () => step(-1));
$("c3d-next").addEventListener("click", () => step(1));

// --------------------------------------------------------------------------------------------
// Autoplay (pauses on hover, focus, drag, offscreen, hidden tab, reduced motion)
// --------------------------------------------------------------------------------------------
stage.addEventListener("pointerenter", (e) => { if (e.pointerType === "mouse") st.hovering = true; });
stage.addEventListener("pointerleave", () => { st.hovering = false; });
setInterval(() => {
  if (!st.autoplay || !st.visible || document.hidden || st.dragging || st.fling || st.hovering || flip.reducedMotion) return;
  if (performance.now() - st.userAt < 3400) return; // just swiped/scrolled: leave it there
  if (stage.contains(document.activeElement) || st.cards.some((c) => c.open)) return;
  if (!st.loop && Math.round(settling()) >= st.n - 1) goTo(0);
  else step(1);
}, 3400);

new IntersectionObserver(([entry]) => {
  st.visible = entry.isIntersecting;
  stageRectDirty = true;
  for (const c of st.cards) if (c.track) c.track.visible = st.visible;
  if (st.visible) kick(); else flip.wake(); // one more frame clears the glass
}, { rootMargin: "80px" }).observe(stage);

// --------------------------------------------------------------------------------------------
// Controls (all safe mid-motion: springs keep their velocity, modes morph in the shader)
// --------------------------------------------------------------------------------------------
function setModeIndex(m) {
  if (m === st.mode) return;
  // Freeze the current blend as the new "from" pose (approximate when interrupted mid-morph)
  st.modeFrom = st.blend.value < 0.5 ? st.modeFrom : st.mode;
  st.mode = m;
  st.blend.snap(0);
  st.blend.target = 1;
  for (const b of ui.modes.querySelectorAll("[data-mode]")) {
    const on = b.dataset.mode === MODES[m];
    b.classList.toggle("active", on);
    b.setAttribute("aria-pressed", String(on));
  }
  root.dataset.mode = MODES[m];
  kick();
}
ui.modes.addEventListener("click", (e) => {
  const b = e.target.closest("[data-mode]");
  if (b) setModeIndex(MODES.indexOf(b.dataset.mode));
});

function readSizes() {
  const vw = stage.clientWidth || innerWidth;
  st.W = Math.round(Math.min(+ui.size.value, vw * 0.6));
  st.H = Math.round(st.W * 1.32);
  st.openW = Math.round(Math.min(st.W * 1.9, vw - 32));
  root.style.setProperty("--c3d-w", `${st.W}px`);
  root.style.setProperty("--c3d-open-w", `${st.openW}px`);
  for (const c of st.cards) c.w.target = c.open ? st.openW : st.W;
  layoutRail(st.pos);
}
const bindRange = (input, outId, fn) => {
  const out = $(outId);
  out.textContent = input.value;
  input.addEventListener("input", () => { out.textContent = input.value; fn(+input.value); kick(); });
};
bindRange(ui.curve, "c3d-curve-out", (v) => { st.curve = v / 100; });
bindRange(ui.size, "c3d-size-out", () => readSizes());
bindRange(ui.gap, "c3d-gap-out", (v) => {
  // Keep the visible plate centred while the pitch changes under it
  st.gap = v;
  layoutRail(st.pos);
});
bindRange(ui.count, "c3d-count-out", (v) => {
  if (v === st.n) return;
  const keep = activeIndex();
  st.n = v;
  build();
  layoutRail(Math.min(keep, st.n - 1));
});
const toggle = (btn, key) => btn.addEventListener("click", () => {
  st[key] = !st[key];
  btn.classList.toggle("active", st[key]);
  btn.setAttribute("aria-pressed", String(st[key]));
  if (key === "loop") layoutRail(st.pos); // same plate in view, new scroll extent
  kick();
});
toggle(ui.autoplay, "autoplay");
toggle(ui.loop, "loop");
// Native CSS scroll snapping (x mandatory, align center) for every native input
function applySnap() {
  st.snap = ui.snap.checked;
  stage.classList.toggle("is-snap", st.snap);
}
ui.snap.addEventListener("change", applySnap);

// Reduced motion can flip at runtime (OS setting or the toolbar override button)
matchMedia("(prefers-reduced-motion: reduce)").addEventListener("change", () => queueMicrotask(() => applyRenderMode()));
$("btn-reduced")?.addEventListener("click", () => queueMicrotask(() => applyRenderMode()));
addEventListener("scroll", () => { stageRectDirty = true; if (st.visible) kick(); }, { passive: true });
addEventListener("resize", () => { stageRectDirty = true; readSizes(); kick(); }, { passive: true });
if (window.visualViewport) {
  window.visualViewport.addEventListener("resize", () => { stageRectDirty = true; if (st.visible) kick(); }, { passive: true });
}

// --------------------------------------------------------------------------------------------
// Boot
// --------------------------------------------------------------------------------------------
st.curve = +ui.curve.value / 100;
st.gap = +ui.gap.value;
st.n = +ui.count.value;
applySnap();
readSizes(); // also lays out the scroll rail and parks plate 01 in the middle lap
root.dataset.mode = MODES[st.mode];
if (flip.glass.isWebGL2) flip.glass.pipeline.getProgram("c3d", "c3d"); // start the async link now
build();
