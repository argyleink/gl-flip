/**
 * GlassLayer.js
 * Strict Singleton fixed full-screen WebGL2 overlay.
 * Guarantees 1 shared drawing space across the entire page.
 */

import { ShaderPipeline } from "./ShaderPipeline.js";
import { TexturePool } from "./TexturePool.js";
import { Parking, supportsHtmlInCanvas } from "./Parking.js";
import { boundsOf, setRotatedMatrix } from "./Rotation.js";

let _singleton = null;
const ZERO_PARAMS = new Float32Array(8);
const NO_SHADOW = { pad: 0, ox: 0, oy: 0, blur: 0, spread: 0, r: 0, g: 0, b: 0, a: 0 };
// CSS px a parked element's hit box may trail its drawn quad (see _syncGeometryXYWH)
const HIT_SLACK = 0.5;
// While it moves, the hit box may trail the drawn quad by up to HIT_TRAIL px,
// and above HIT_FAST px/s (any edge) it sits at the landing spot (see _syncHit)
export const HIT_TRAIL = 2;
const HIT_FAST = 480;
// Where the hit box of a fully clipped element waits, off any screen
const HIT_AWAY = -1e5;
const TURN_RAD = Math.PI / 180;
const _hitMatrix = typeof DOMMatrix !== "undefined" ? new DOMMatrix() : null;

/**
 * How far (px) the hit box of a moving element may trail its drawn quad, or 0
 * while it moves too fast to aim at: then it belongs on the spring target (see
 * GlassLayer._syncHit).
 */
export function hitSlack(s) {
  const mx = Math.abs(s.magX.velocity);
  const my = Math.abs(s.magY.velocity);
  const speed = Math.max(Math.abs(s.x.velocity + s.magX.velocity), Math.abs(s.y.velocity + s.magY.velocity),
    Math.abs(s.w.velocity), Math.abs(s.h.velocity));
  if (speed > HIT_FAST) return 0;
  // Resting geometry (what SpringRect.isResting allows), so resting keepAlive
  // or hovered tracks, which never snap to 0, get exact boxes too
  const still = typeof s.geometryResting === "function"
    ? mx < 1 && my < 1 && s.geometryResting()
    : speed < 1 && mx < 1 && my < 1 && Math.abs(s.x.velocity) < 1 && Math.abs(s.y.velocity) < 1;
  return still ? HIT_SLACK : HIT_TRAIL;
}

export class GlassLayer {
  static getInstance(opts = {}) {
    if (!_singleton) _singleton = new GlassLayer(opts);
    return _singleton;
  }

  constructor({ segments = 28, maxVramMB = 128 } = {}) {
    this.canvas = document.createElement("canvas");
    this.canvas.id = "glflip-glass-layer";
    // Use inset: 0 with 100% sizing instead of 100vw/100vh so iOS Safari's dynamic
    // viewport toolbar and desktop scrollbars never stretch or displace WebGL coordinates.
    Object.assign(this.canvas.style, {
      position: "fixed",
      inset: "0",
      width: "100%",
      height: "100%",
      pointerEvents: "none",
      zIndex: "900",
    });
    document.body.appendChild(this.canvas);

    this._cssRect = { left: 0, top: 0, width: 1, height: 1 };
    this._dpr = this._pickDpr(window.innerWidth, window.innerHeight);
    this._viewportDirty = true;
    this._drawn = 0; // cards in the last frame
    this._held = false; // the canvas is larger than the window: see _holdSize()
    this._rawDpr = 0;
    this._lastInnerW = 0;
    this._lastInnerH = 0;

    // Premultiplied alpha = true eliminates dark/gray scrims around rounded borders
    this.gl = this.canvas.getContext("webgl2", {
      alpha: true,
      premultipliedAlpha: true,
      antialias: false,
      powerPreference: "high-performance",
    });

    this.isWebGL2 = Boolean(this.gl);
    if (!this.isWebGL2) {
      this._cssRect = null; // no canvas to measure: culling uses the window
      return;
    }

    this.pipeline = new ShaderPipeline(this.gl);
    this.pool = new TexturePool(this.gl, this.canvas, {
      maxBytes: maxVramMB * 1024 * 1024,
    });

    this._initMesh(segments);
    this._segments = segments;
    this._maxVramMB = maxVramMB;
    this.contextLost = false;
    this.onContextLostCallback = null;

    this._onContextLost = (e) => {
      e.preventDefault();
      this.contextLost = true;
      this._drawn = 0;
      if (this.onContextLostCallback) this.onContextLostCallback();
    };
    this._onContextRestored = () => {
      this.contextLost = false;
      this.pipeline._disposed = true; // ends its pre-warm: those programs are gone
      this.pipeline = new ShaderPipeline(this.gl);
      this.pool = new TexturePool(this.gl, this.canvas, {
        maxBytes: this._maxVramMB * 1024 * 1024,
      });
      this._initMesh(this._segments);
      this.resize();
    };
    this.canvas.addEventListener("webglcontextlost", this._onContextLost);
    this.canvas.addEventListener("webglcontextrestored", this._onContextRestored);

    this.syncViewport(true);
    this._onResize = () => {
      this._viewportDirty = true;
      this.syncViewport();
    };
    window.addEventListener("resize", this._onResize, { passive: true });
    if (window.visualViewport) {
      window.visualViewport.addEventListener("resize", this._onResize, { passive: true });
      window.visualViewport.addEventListener("scroll", this._onResize, { passive: true });
    }

    // Compile the common pairs when the page is idle, not during startup
    const prewarm = () => this.pipeline?.prewarm([
      ...(this.pool.supportsHtmlInCanvas ? ["preserveFrame", "preserveChild"] : []),
      ["cloth", "liquidGlass"],
      ["cloth", "glassSheen"],
      ["cloth", "dissolve"],
      ["cloth", "refraction"],
      ["cloth", "holo"],
      ["jelly", "none"],
      ["perspective3d", "liquidGlass"],
      ["perspective3d", "glassSheen"],
      ["perspective3d", "refraction"],
      ["pageCurl", "liquidGlass"],
      ["rubberBand", "liquidGlass"],
      ["rubberBand", "none"],
    ]);
    if ("requestIdleCallback" in window) requestIdleCallback(prewarm, { timeout: 2000 });
    else setTimeout(prewarm, 200);
  }

  /**
   * The HTML-in-Canvas parking lot for this layer, created on first use.
   * Null when the browser lacks HTML-in-Canvas (the rasterizer tier is used).
   */
  getParking(hooks) {
    if (!this.isWebGL2 || !supportsHtmlInCanvas()) return null;
    if (!this.parking) this.parking = new Parking(this.canvas, hooks);
    return this.parking;
  }

  _initMesh(seg) {
    const gl = this.gl;
    const verts = [];
    const indices = [];
    for (let y = 0; y <= seg; y++) {
      for (let x = 0; x <= seg; x++) verts.push(x / seg, y / seg);
    }
    for (let y = 0; y < seg; y++) {
      for (let x = 0; x < seg; x++) {
        const i = y * (seg + 1) + x;
        indices.push(i, i + 1, i + seg + 1, i + 1, i + seg + 2, i + seg + 1);
      }
    }
    this.indexCount = indices.length;

    this.vao = gl.createVertexArray();
    gl.bindVertexArray(this.vao);

    const vbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(verts), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    const ebo = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ebo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(indices), gl.STATIC_DRAW);

    // 2-triangle quad VAO fast-path for flat / resting / reduced-motion draws
    this.quadIndexCount = 6;
    this.quadVao = gl.createVertexArray();
    gl.bindVertexArray(this.quadVao);
    const qVbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, qVbo);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    const qEbo = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, qEbo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array([0, 1, 2, 1, 3, 2]), gl.STATIC_DRAW);

    // Premultiplied alpha, restored after drawing goo behind the snapshots
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.clearColor(0, 0, 0, 0);
  }

  _pickDpr(cssW, cssH) {
    const raw = window.devicePixelRatio || 1;
    if (raw <= 2) return raw;
    // Allow full 3x DPR on phone viewports (e.g. 402x714@3x = 2.6M px, half of 2x desktop)
    // while keeping large high-DPI monitors bounded to 2x.
    const capped = Math.min(raw, 3);
    return cssW * cssH * capped * capped <= 6_000_000 ? capped : 2;
  }

  syncViewport(force = false) {
    if (!this.isWebGL2) return false;
    const iw = window.innerWidth;
    const ih = window.innerHeight;
    const dpr = this._pickDpr(iw, ih);
    if (!force && !this._viewportDirty && iw === this._lastInnerW && ih === this._lastInnerH && dpr === this._dpr) {
      return false;
    }
    this._viewportDirty = false;
    this._lastInnerW = iw;
    this._lastInnerH = ih;

    const box = this._cssRect;
    const raw = window.devicePixelRatio || 1;
    let rect = this.canvas.getBoundingClientRect();
    const held = !force && this._drawn > 0 && raw === this._rawDpr ? this._holdSize(rect, iw, ih) : null;
    if (!held && this._held) {
      this._held = false;
      this.canvas.style.minWidth = this.canvas.style.minHeight = "";
      rect = this.canvas.getBoundingClientRect();
    }
    this._rawDpr = raw;
    const cssW = held ? held.w : Math.max(1, rect.width || iw || 1);
    const cssH = held ? held.h : Math.max(1, rect.height || ih || 1);
    const effectiveDpr = held ? this._dpr : this._pickDpr(cssW, cssH);
    const pxW = Math.max(1, Math.round(cssW * effectiveDpr));
    const pxH = Math.max(1, Math.round(cssH * effectiveDpr));

    // A resized, moved or restored canvas may not keep element geometry: re-sync
    // every parked hit box on its next draw instead of trusting the skip cache
    if (this.parking && (force || rect.left !== box.left || rect.top !== box.top ||
        cssW !== box.width || cssH !== box.height || effectiveDpr !== this._dpr)) {
      for (const rec of this.parking.records.values()) rec.hit = null;
    }

    box.left = rect.left;
    box.top = rect.top;
    box.width = cssW;
    box.height = cssH;
    this._dpr = effectiveDpr;

    if (this.canvas.width !== pxW || this.canvas.height !== pxH) {
      this.canvas.width = pxW;
      this.canvas.height = pxH;
      this.gl.viewport(0, 0, pxW, pxH);
      return true;
    }
    return false;
  }

  /**
   * Resizing a WebGL canvas waits for the GPU to catch up, and with cards in the
   * air it has uploads and draws to get through first, on every resize event. So
   * while cards are drawn, the canvas keeps its size when the window shrinks (the
   * rest hangs off the edge) and grows with room to spare. fitViewport() ends it.
   * Returns the canvas's CSS size, or null for the window's.
   */
  _holdSize(rect, iw, ih) {
    const { width, height } = this._cssRect;
    if (!this._held && rect.width === width && rect.height === height) return null;
    const grow = (need, has) => (need > has ? Math.ceil(need * 1.125) : has);
    const w = grow(rect.width, width);
    const h = grow(rect.height, height);
    if (w * h > 1.5 * iw * ih) return null; // a turned phone, or a much smaller window
    this._held = true;
    this.canvas.style.minWidth = `${w}px`;
    this.canvas.style.minHeight = `${h}px`;
    return { w, h };
  }

  /** The canvas back at the window's size, once nothing is drawn on it. */
  fitViewport() {
    if (this._held) this.syncViewport(true);
  }

  resize() {
    this.syncViewport(true);
  }

  clear() {
    if (!this.isWebGL2) return;
    const gl = this.gl;
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    this._drawn = 0;
    this.fitViewport();
  }

  renderItems(items, nowSec, motionBlur = 0.6, gooDistance = 0) {
    if (!this.isWebGL2 || this.contextLost) return 0;
    this.syncViewport();
    const gl = this.gl;
    gl.clear(gl.COLOR_BUFFER_BIT);
    const count = items.length;
    this._drawn = count;
    if (count === 0) return 0;

    // Sort only when out-of-order (common case: already in z order)
    if (count > 1) {
      let ordered = true;
      for (let i = 1; i < count; i++) {
        if (items[i - 1].zIndex > items[i].zIndex) { ordered = false; break; }
      }
      if (!ordered) items.sort((a, b) => a.zIndex - b.zIndex);
    }

    const resW = this._cssRect.width;
    const resH = this._cssRect.height;
    const offX = this._cssRect.left;
    const offY = this._cssRect.top;
    const dpr = this._dpr;

    const pipeline = this.pipeline;
    let lastProg = null;
    // The preset pair lastProg was looked up for, or null for an internal program
    let pairVertex = null;
    let pairFragment = null;
    let lastVao = null;
    // Uploads and Goo can change the active unit between passes.
    let activeUnit = null;
    let lastTex0 = null;
    let lastTex1 = null;
    let draws = 0;
    // Tracks inside a scroll container carry its padding box as clipRect
    let lastClip = null;
    const bufH = gl.drawingBufferHeight;

    for (let i = 0; i < count; i++) {
      const item = items[i];
      const goo = item.vertexEffect === "goo";
      if (goo && item.glassGoo) {
        const r = item.spring.current;
        const rawEff = item.spring.effect;
        const eff = rawEff === undefined ? 1 : (rawEff < 0 ? 0 : rawEff > 1 ? 1 : rawEff);
        const reach = gooDistance === null ? 0 : eff * (item.gooDistance ?? gooDistance);
        pipeline.goo.addGlass(
          r.x - offX, r.y - offY, r.w, r.h, r.radius,
          item.texEntry.texTo.texture, reach, item.glassGoo
        );
        continue;
      }
      const clip = item.clipRect || null;
      if (clip !== lastClip) {
        if (clip) {
          if (!lastClip) gl.enable(gl.SCISSOR_TEST);
          const x0 = Math.max(0, Math.floor((clip.x - offX) * dpr));
          const y0 = Math.max(0, Math.floor((clip.y - offY) * dpr));
          const x1 = Math.max(x0, Math.ceil((clip.x + clip.w - offX) * dpr));
          const y1 = Math.max(y0, Math.ceil((clip.y + clip.h - offY) * dpr));
          gl.scissor(x0, bufH - y1, x1 - x0, y1 - y0);
        } else {
          gl.disable(gl.SCISSOR_TEST);
        }
        lastClip = clip;
      }
      const r = item.spring.current;
      const v = item.spring.velocity;
      const sh = item.inHandoff ? null : item.shadow;
      const rawEff = item.spring.effect;
      const eff = rawEff === undefined ? 1 : (rawEff < 0 ? 0 : rawEff > 1 ? 1 : rawEff);
      // Track fade (opacity in flight) times the settle dissolve
      const rawOp = item.fade === undefined ? item.handoffOpacity : (item.handoffOpacity ?? 1) * item.fade.value;
      const opacity = rawOp === undefined ? 1 : (rawOp < 0 ? 0 : rawOp > 1 ? 1 : rawOp);
      const rawMix = item.spring.mix.value;
      const mixVal = rawMix < 0 ? 0 : rawMix > 1 ? 1 : rawMix;
      // Neighboring cards often share the same computed shadow.
      const shadow = sh && sh.a > 0.001 ? sh : NO_SHADOW;

      // A run of one preset pair keeps its program: no lookup, and a resting
      // card between two flying ones costs no switch. A preserved card is one
      // analytical frame, then its nested drawables. Any other draw that
      // needs nothing but its snapshot takes the plain program.
      const vertex = goo ? "none" : item.vertexEffect;
      const fragment = item.fragmentEffect;
      let prog = lastProg;
      if (fragment === "preserve") {
        prog = pipeline.getInternal(item.params?.[7] > 0 ? "preserveFrame" : "preserveChild");
        pairVertex = null;
      } else if (vertex !== pairVertex || fragment !== pairFragment) {
        if (shadow === NO_SHADOW && mixVal >= 0.995 &&
            pipeline.drawsPlain(item.vertexEffect, fragment, eff, motionBlur)) {
          prog = pipeline.getInternal("plain");
          pairVertex = null;
        } else {
          prog = pipeline.getProgram(vertex, fragment);
          pairVertex = vertex;
          pairFragment = fragment;
        }
      }
      const loc = prog.loc;
      const st = prog.state;

      if (prog !== lastProg) {
        gl.useProgram(prog.program);
        lastProg = prog;
        if (st.resW !== resW || st.resH !== resH) {
          gl.uniform2f(loc.uResolution, resW, resH);
          st.resW = resW;
          st.resH = resH;
        }
        if (st.time !== nowSec) {
          gl.uniform1f(loc.uTime, nowSec);
          st.time = nowSec;
        }
        if (st.blur !== motionBlur) {
          gl.uniform1f(loc.uMotionBlur, motionBlur);
          st.blur = motionBlur;
        }
      }

      // Flat snapshots and settled tracks only need two triangles.
      const useQuad = item.vertexEffect === "none" || goo || eff === 0;
      const vao = useQuad ? this.quadVao : this.vao;
      if (vao !== lastVao) {
        gl.bindVertexArray(vao);
        lastVao = vao;
      }

      // Skip binding uTexFrom when mixVal >= 0.995 unless a fragment preset samples tFrom directly
      if (loc.uTexFrom !== null &&
          (mixVal < 0.995 || item.fragmentEffect === "dissolve" || item.fragmentEffect === "refraction")) {
        const fromSlot = item.texEntry.texFrom;
        const texFrom = fromSlot && fromSlot.w > 1 ? fromSlot.texture : item.texEntry.texTo.texture;
        if (texFrom !== lastTex0) {
          if (activeUnit !== 0) {
            gl.activeTexture(gl.TEXTURE0);
            activeUnit = 0;
          }
          gl.bindTexture(gl.TEXTURE_2D, texFrom);
          lastTex0 = texFrom;
        }
      }

      const texTo = item.texEntry.texTo.texture;
      if (loc.uTexTo !== null && texTo !== lastTex1) {
        if (activeUnit !== 1) {
          gl.activeTexture(gl.TEXTURE1);
          activeUnit = 1;
        }
        gl.bindTexture(gl.TEXTURE_2D, texTo);
        lastTex1 = texTo;
      }

      // Snap near-resting rects to exact physical pixel grid so gl.LINEAR samples texel centers cleanly
      let rx = r.x - offX;
      let ry = r.y - offY;
      let rw = r.w;
      let rh = r.h;
      if (item.inHandoff || (eff < 0.04 && Math.abs(v.vx) < 15 && Math.abs(v.vy) < 15)) {
        rx = Math.round(rx * dpr) / dpr;
        ry = Math.round(ry * dpr) / dpr;
        rw = Math.round(rw * dpr) / dpr;
        rh = Math.round(rh * dpr) / dpr;
      }

      if (goo && gooDistance !== null) {
        this.pipeline.goo.add(rx, ry, rw, rh, r.radius, texTo, eff * (item.gooDistance ?? gooDistance), clip, offX, offY);
      }
      gl.uniform4f(loc.uRect, rx, ry, rw, rh);
      // Effects run in the box's own frame, before the vertex shader turns it
      const turn = r.angle || 0;
      const cos = turn ? Math.cos(turn * TURN_RAD) : 1;
      const sin = turn ? Math.sin(turn * TURN_RAD) : 0;
      const vx = turn ? v.vx * cos + v.vy * sin : v.vx;
      const vy = turn ? v.vy * cos - v.vx * sin : v.vy;
      if (loc.uVel !== null && (st.vx !== vx || st.vy !== vy)) {
        gl.uniform2f(loc.uVel, vx, vy);
        st.vx = vx;
        st.vy = vy;
      }
      if (st.mix !== mixVal) {
        gl.uniform1f(loc.uMix, mixVal);
        st.mix = mixVal;
      }
      if (st.radius !== r.radius) {
        gl.uniform1f(loc.uRadius, r.radius);
        st.radius = r.radius;
      }
      if (loc.uCorners !== null) {
        const k = r.corners;
        const c0 = k ? k[0] : r.radius, c1 = k ? k[1] : r.radius, c2 = k ? k[2] : r.radius, c3 = k ? k[3] : r.radius;
        if (st.c0 !== c0 || st.c1 !== c1 || st.c2 !== c2 || st.c3 !== c3) {
          gl.uniform4f(loc.uCorners, c0, c1, c2, c3);
          st.c0 = c0; st.c1 = c1; st.c2 = c2; st.c3 = c3;
        }
      }
      if (loc.uTurn !== null && st.turn !== turn) {
        gl.uniform2f(loc.uTurn, cos - 1, sin);
        st.turn = turn;
      }
      // Optional per-item custom shader params (vec4 uParams[2]); unused by built-in presets
      if (loc.uParams !== null) gl.uniform4fv(loc.uParams, item.params || ZERO_PARAMS);
      if (st.effect !== eff) {
        gl.uniform1f(loc.uEffect, eff);
        st.effect = eff;
      }
      if (st.opacity !== opacity) {
        gl.uniform1f(loc.uOpacity, opacity);
        st.opacity = opacity;
      }

      const prev = st.shadow;
      if (prev !== shadow) {
        if (!prev || prev.pad !== shadow.pad) gl.uniform1f(loc.uShadowPad, shadow.pad);
        if (!prev || prev.ox !== shadow.ox || prev.oy !== shadow.oy ||
            prev.blur !== shadow.blur || prev.spread !== shadow.spread) {
          gl.uniform4f(loc.uShadowGeom, shadow.ox, shadow.oy, shadow.blur, shadow.spread);
        }
        if (!prev || prev.r !== shadow.r || prev.g !== shadow.g || prev.b !== shadow.b || prev.a !== shadow.a) {
          gl.uniform4f(loc.uShadowColor, shadow.r, shadow.g, shadow.b, shadow.a);
        }
        st.shadow = shadow;
      }

      gl.drawElements(gl.TRIANGLES, useQuad ? this.quadIndexCount : this.indexCount, gl.UNSIGNED_SHORT, 0);
      draws++;
      // Hit box follows the pixel-snapped quad actually drawn (viewport coordinates)
      if (item.promotion) item.promotion.syncGeometry();
      else if (item.parked && this.parking) this._syncHit(item, rx, ry, rw, rh);
    }
    if (lastClip) gl.disable(gl.SCISSOR_TEST);
    if (this.pipeline.goo.count) draws += this.pipeline.goo.draw(resW, resH);
    if (this.pipeline.goo.glassCount) draws += this.pipeline.goo.drawGlass(resW, resH, nowSec);
    return draws;
  }

  // Hit testing for a parked element follows its drawn quad (the shader wobble
  // is cosmetic): maps its border box, as parked, to the canvas's CSS pixels.
  // canvasTransform is in CSS px, not grid px (WICG Examples/webGL.html);
  // scaling it by the grid/CSS ratio (devicePixelRatio) put the hit box DPR
  // times too far out on any DPR != 1 screen, so clicks missed the element.
  // Called in z order, so the topmost drawn element also hit tests on top.
  /** Hit-test geometry for a parked item that is not drawn this frame. */
  syncGeometry(item) {
    if (item.parked && this.parking) {
      const r = item.spring.current;
      this._syncHit(item, r.x - this._cssRect.left, r.y - this._cssRect.top, r.w, r.h);
    }
  }

  // Every updateElementGeometry() call re-runs Chrome's PrePaint + Layerize,
  // and following the drawn quad exactly meant one on every flight frame.
  // Nobody aims at a moving card, so the hit box only has to be exact at rest:
  // - faster than HIT_FAST: it sits at the spring target (where the element is
  //   landing, and where its placeholder holds the layout). The target only
  //   moves on retarget, so the dedupe skips all but the first call.
  // - slower (the spring tail, slow drags, hover wobble): it trails the drawn
  //   quad by up to HIT_TRAIL px, a call every few frames instead of each one.
  // - at rest (every spring under 1px/s; settled ones snap to 0): back to
  //   HIT_SLACK, so it always ends glued to where the element settles.
  _syncHit(item, x, y, w, h) {
    const s = item.spring;
    const slack = hitSlack(s);
    let angle = s.angle ? s.angle.value : 0;
    if (!slack) {
      angle = s.angle ? s.angle.target : 0;
      x = s.x.target + s.magX.target - this._cssRect.left;
      y = s.y.target + s.magY.target - this._cssRect.top;
      w = s.w.target;
      h = s.h.target;
    }
    const c = item.clipRect;
    if (c) {
      // Pixels its scroll container cuts off must not catch clicks either: fit
      // the box to the visible part, or move it away when there is none
      const cx = c.x - this._cssRect.left;
      const cy = c.y - this._cssRect.top;
      const b = angle ? boundsOf({ x, y, w, h, angle }) : null;
      const inside = b && b.x >= cx && b.y >= cy && b.x + b.w <= cx + c.w && b.y + b.h <= cy + c.h;
      if (!inside) {
        // A cut tilted box is no longer a box: use the visible part of its bounds
        if (b) {
          ({ x, y, w, h } = b);
          angle = 0;
        }
        const x1 = Math.min(x + w, cx + c.w);
        const y1 = Math.min(y + h, cy + c.h);
        x = Math.max(x, cx);
        y = Math.max(y, cy);
        if (x1 > x && y1 > y) {
          w = x1 - x;
          h = y1 - y;
        } else {
          x = y = HIT_AWAY;
          w = h = 1;
        }
      }
    }
    this._syncGeometryXYWH(item.el, x, y, w, h, slack || HIT_TRAIL, angle);
  }

  _syncGeometryXYWH(el, x, y, w, h, slack = HIT_SLACK, angle = 0) {
    const rec = this.parking.records.get(el);
    const size = rec?.size;
    if (!size) return;
    // Any updateElementGeometry() call dirties the canvas's paint properties,
    // so Chrome re-runs PrePaint + Layerize for that frame (~0.2-0.35ms of
    // main thread, whatever the call count). Skip it while the drawn quad is
    // within `slack` of the box last handed over: resting tracks redrawn every
    // frame, held wobble effects and the spring tail. The hit box then trails
    // the drawn quad by at most `slack` px (HIT_SLACK at rest). The last box
    // lives on the park record, so every new park syncs on its first draw.
    const last = rec.hit;
    if (last && Math.abs(x - last.x) <= slack && Math.abs(y - last.y) <= slack &&
        Math.abs(w - last.w) <= slack && Math.abs(h - last.h) <= slack &&
        Math.abs(angle - last.angle) <= slack * 0.5) return;
    const m = setRotatedMatrix(_hitMatrix || new DOMMatrix(), x, y, w, h, size.w, size.h, angle);
    try {
      this.canvas.updateElementGeometry(el, { canvasTransform: m });
      if (last) { last.x = x; last.y = y; last.w = w; last.h = h; last.angle = angle; }
      else rec.hit = { x, y, w, h, angle };
    } catch { /* element left the canvas this frame */ }
  }

  dispose() {
    window.removeEventListener("resize", this._onResize);
    if (window.visualViewport) {
      window.visualViewport.removeEventListener("resize", this._onResize);
      window.visualViewport.removeEventListener("scroll", this._onResize);
    }
    this.canvas.removeEventListener("webglcontextlost", this._onContextLost);
    this.canvas.removeEventListener("webglcontextrestored", this._onContextRestored);
    if (this.parking) this.parking.dispose();
    if (this.pipeline) this.pipeline.dispose();
    if (this.pool) this.pool.dispose();
    this.canvas.remove();
    if (_singleton === this) _singleton = null;
  }
}
