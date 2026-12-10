/**
 * DrawableSurface.js
 * Live, still-interactive HTML drawn through the GlFlip shader stack.
 *
 * Tier 1 (WICG HTML-in-Canvas, Chrome behind --enable-features=CanvasDrawElement):
 *   the items are moved into a <canvas content="drawable"> as `drawable` children,
 *   their paint snapshots are copied to a texture with gl.texElementSubImage2D()
 *   inside the canvas `paint` event, warped by the same vertex/fragment presets
 *   the glass layer uses, and updateElementGeometry() keeps hit testing glued to
 *   where the element is drawn. The elements stay real DOM: value, caret,
 *   selection and focus are never copied, so nothing can get out of sync.
 *
 * Fallback (no HTML-in-Canvas, no WebGL2): the items stay in the stage and the same
 *   springs drive a CSS transform. Still the real element, just without the shader.
 *
 * https://github.com/WICG/html-in-canvas
 */

import { ShaderPipeline } from "./ShaderPipeline.js";
import { SpringRect, PHYSICS_PRESETS } from "./Physics.js";

export function supportsHtmlInCanvas() {
  const C = globalThis.HTMLCanvasElement?.prototype;
  const G = globalThis.WebGL2RenderingContext?.prototype;
  return Boolean(
    C && G &&
    "content" in C &&
    "requestPaint" in C &&
    "updateElementGeometry" in C &&
    "getElementImageDefaultSize" in C &&
    "texElementSubImage2D" in G
  );
}

const SEGMENTS = 32;

export class DrawableSurface {
  /**
   * @param {HTMLElement} stage positioned container; its element children become items
   * @param {object} opts
   */
  constructor(stage, {
    vertexEffect = "jelly",
    fragmentEffect = "none",
    physics = "bouncy",
    motionBlur = 0.35,
    forceFallback = false,
  } = {}) {
    this.stage = stage;
    this.vertexEffect = vertexEffect;
    this.fragmentEffect = fragmentEffect;
    this.motionBlur = motionBlur;
    this.physics = PHYSICS_PRESETS[physics] || physics;
    this.items = new Map();
    this.stats = { paints: 0, uploads: 0, draws: 0 };

    this._mql = matchMedia("(prefers-reduced-motion: reduce)");
    this._reducedOverride = false;
    this.reducedMotion = this._mql.matches;
    this._onMql = (e) => this._setReduced(e.matches || this._reducedOverride);
    this._mql.addEventListener("change", this._onMql);

    this.mode = !forceFallback && supportsHtmlInCanvas() ? this._initCanvas() : "css";
    stage.dataset.surfaceMode = this.mode;

    for (const el of [...stage.children]) {
      if (el !== this.canvas) this.add(el);
    }

    this._last = performance.now();
    this._raf = 0;
    this._ro = new ResizeObserver(() => this._resize());
    this._ro.observe(stage);
    this._watchDpr();
    this._resize();
  }

  _initCanvas() {
    const canvas = document.createElement("canvas");
    canvas.setAttribute("content", "drawable");
    canvas.className = "gl-surface-canvas";
    const gl = canvas.getContext("webgl2", { alpha: true, premultipliedAlpha: true, antialias: true });
    if (!gl) return "css";
    this.canvas = canvas;
    this.gl = gl;
    this.stage.prepend(canvas);
    this._initGl();
    canvas.addEventListener("paint", () => this._paint());
    canvas.addEventListener("webglcontextlost", (e) => { e.preventDefault(); this._lost = true; });
    canvas.addEventListener("webglcontextrestored", () => {
      this._lost = false;
      this._initGl();
      for (const item of this.items.values()) item.tex = this._createTexture();
      this.canvas.requestPaint();
    });
    return "html-in-canvas";
  }

  _initGl() {
    const gl = this.gl;
    this.pipeline = new ShaderPipeline(gl);
    const verts = [];
    const idx = [];
    for (let y = 0; y <= SEGMENTS; y++) for (let x = 0; x <= SEGMENTS; x++) verts.push(x / SEGMENTS, y / SEGMENTS);
    for (let y = 0; y < SEGMENTS; y++) {
      for (let x = 0; x < SEGMENTS; x++) {
        const i = y * (SEGMENTS + 1) + x;
        idx.push(i, i + 1, i + SEGMENTS + 1, i + 1, i + SEGMENTS + 2, i + SEGMENTS + 1);
      }
    }
    this.indexCount = idx.length;
    this.vao = gl.createVertexArray();
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(verts), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(idx), gl.STATIC_DRAW);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
  }

  _createTexture() {
    const gl = this.gl;
    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    return { texture, w: 0, h: 0 };
  }

  /** Registers an element as an item. Called for every initial stage child. */
  add(el) {
    if (this.items.has(el)) return this.items.get(el);
    el.classList.add("gl-surface-item");
    if (this.mode === "html-in-canvas") {
      // Moved once, before anyone could have focused or typed into it.
      el.setAttribute("drawable", "");
      this.canvas.append(el);
    }
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    const radius = parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0;
    const item = {
      el,
      spring: new SpringRect({ x: 0, y: 0, w, h, radius }, this.physics),
      scale: 1,
      tex: this.mode === "html-in-canvas" ? this._createTexture() : null,
    };
    this.items.set(el, item);
    return item;
  }

  /** Size of the stage in CSS px. */
  get size() {
    return { w: this.stage.clientWidth, h: this.stage.clientHeight };
  }

  /**
   * Springs an item to a new top-left position (stage CSS px) and scale.
   * Safe to call mid-flight: the spring keeps its velocity (interruptible).
   */
  moveTo(el, { x, y, scale = 1 }, { vx = 0, vy = 0 } = {}) {
    const item = this.items.get(el);
    if (!item) return;
    item.scale = scale;
    const rect = { x, y, w: el.offsetWidth * scale, h: el.offsetHeight * scale };
    if (this.reducedMotion) {
      for (const k of ["x", "y", "w", "h"]) item.spring[k].snap(rect[k]);
    } else {
      item.spring.retarget(rect, vx, vy);
    }
    this._wake();
  }

  /** Adds velocity without moving the rest position (a nudge, e.g. per keystroke). */
  kick(el, vx, vy) {
    const item = this.items.get(el);
    if (!item || this.reducedMotion) return;
    item.spring.x.velocity += vx;
    item.spring.y.velocity += vy;
    this._wake();
  }

  /** Current drawn rect (stage CSS px). */
  rectOf(el) {
    const s = this.items.get(el)?.spring;
    return s ? { x: s.x.value, y: s.y.value, w: s.w.value, h: s.h.value } : null;
  }

  setEffects({ vertexEffect, fragmentEffect } = {}) {
    if (vertexEffect) this.vertexEffect = vertexEffect;
    if (fragmentEffect) this.fragmentEffect = fragmentEffect;
    this._wake();
  }

  setPhysics(preset) {
    this.physics = PHYSICS_PRESETS[preset] || preset;
    for (const item of this.items.values()) item.spring.setConfig(this.physics);
  }

  setReducedMotionOverride(on) {
    this._reducedOverride = on;
    this._setReduced(this._mql.matches || on);
  }

  _setReduced(on) {
    this.reducedMotion = on;
    if (on) {
      // Land any flight in progress right away instead of finishing it
      for (const { spring: s } of this.items.values()) {
        for (const k of ["x", "y", "w", "h"]) s[k].snap(s[k].target);
      }
    }
    this._wake();
  }

  get resting() {
    for (const item of this.items.values()) if (!item.spring.isResting()) return false;
    return true;
  }

  _resize() {
    if (this.mode === "html-in-canvas") {
      const dpr = Math.min(devicePixelRatio || 1, 2);
      const { w, h } = this.size;
      this.canvas.width = Math.max(1, Math.round(w * dpr));
      this.canvas.height = Math.max(1, Math.round(h * dpr));
      this._dpr = dpr;
    }
    // Item sizes can change with the stage (responsive widths).
    for (const item of this.items.values()) {
      const s = item.spring;
      const w = item.el.offsetWidth * item.scale;
      const h = item.el.offsetHeight * item.scale;
      s.w.snap(w);
      s.h.snap(h);
    }
    this._wake();
  }

  // Moving to a screen with another devicePixelRatio doesn't resize the stage
  _watchDpr() {
    const mq = matchMedia(`(resolution: ${devicePixelRatio || 1}dppx)`);
    this._dprMq = mq;
    mq.addEventListener("change", () => { this._resize(); this._watchDpr(); }, { once: true });
  }

  _wake() {
    if (this.mode === "html-in-canvas") {
      this.canvas.requestPaint();
    } else if (!this._raf) {
      this._last = performance.now();
      this._raf = requestAnimationFrame((t) => this._tickCss(t));
    }
  }

  _step(now) {
    const dt = Math.min(0.034, Math.max(0, (now - this._last) / 1000));
    this._last = now;
    for (const item of this.items.values()) item.spring.step(dt);
  }

  _tickCss(now) {
    this._raf = 0;
    this._step(now);
    for (const { el, spring: s } of this.items.values()) {
      const sx = s.w.value / Math.max(1, el.offsetWidth);
      const sy = s.h.value / Math.max(1, el.offsetHeight);
      el.style.transform = `translate(${s.x.value}px, ${s.y.value}px) scale(${sx}, ${sy})`;
    }
    if (!this.resting) this._wake();
  }

  /** Canvas `paint` event: fires when an item's snapshot changes (typing, caret blink) or after requestPaint(). */
  _paint() {
    if (this._lost) return;
    this._step(performance.now());
    const gl = this.gl;
    const { w: cssW, h: cssH } = this.size;
    this.stats.paints++;

    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.bindVertexArray(this.vao);

    const vFx = this.reducedMotion ? "none" : this.vertexEffect;
    const prog = this.pipeline.getProgram(vFx, this.fragmentEffect);
    // getProgram hands back a ready fallback while the real one compiles in parallel
    const wanted = this.pipeline.cache.get(`${vFx}::${this.fragmentEffect}`);
    const t = performance.now() / 1000;

    for (const item of this.items.values()) {
      const { el, spring: s, tex } = item;
      // Snapshot -> texture. Re-uploaded every paint: it is a GPU copy, and the
      // paint event only fires when something changed or we asked for a frame.
      let size;
      try {
        size = this.canvas.getElementImageDefaultSize(el);
      } catch {
        continue; // no snapshot recorded yet; the first paint event will bring one
      }
      const tw = Math.max(1, Math.ceil(size.width));
      const th = Math.max(1, Math.ceil(size.height));
      gl.bindTexture(gl.TEXTURE_2D, tex.texture);
      if (tex.w !== tw || tex.h !== th) {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, tw, th, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
        tex.w = tw;
        tex.h = th;
      }
      try {
        gl.texElementSubImage2D(gl.TEXTURE_2D, 0, 0, 0, el, { width: tw, height: th });
        this.stats.uploads++;
      } catch {
        continue;
      }

      gl.useProgram(prog.program);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, tex.texture);
      gl.uniform1i(prog.loc.uTexFrom, 0);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, tex.texture);
      gl.uniform1i(prog.loc.uTexTo, 1);
      gl.uniform2f(prog.loc.uResolution, cssW, cssH);
      gl.uniform4f(prog.loc.uRect, s.x.value, s.y.value, s.w.value, s.h.value);
      gl.uniform2f(prog.loc.uVel, this.reducedMotion ? 0 : s.x.velocity, this.reducedMotion ? 0 : s.y.velocity);
      gl.uniform1f(prog.loc.uMix, 1);
      gl.uniform1f(prog.loc.uTime, t);
      gl.uniform1f(prog.loc.uRadius, s.radius.value);
      gl.uniform1f(prog.loc.uMotionBlur, this.reducedMotion ? 0 : this.motionBlur);
      // Live surfaces keep their effect fully on (velocity drives it), fully opaque, no shadow pass
      gl.uniform1f(prog.loc.uEffect, 1);
      gl.uniform1f(prog.loc.uOpacity, 1);
      gl.uniform1f(prog.loc.uShadowPad, 0);
      gl.uniform4f(prog.loc.uShadowGeom, 0, 0, 0, 0);
      gl.uniform4f(prog.loc.uShadowColor, 0, 0, 0, 0);
      gl.drawElements(gl.TRIANGLES, this.indexCount, gl.UNSIGNED_SHORT, 0);
      this.stats.draws++;

      // Hit testing follows the drawn quad (the shader's wobble is cosmetic).
      // canvasTransform maps the element's border box into the canvas's CSS
      // pixels, not its grid pixels (WICG Examples/webGL.html): scaling it by
      // devicePixelRatio put the hit box DPR times too far out and too large on
      // any DPR != 1 screen, so clicks fell through to the canvas.
      this.canvas.updateElementGeometry(el, { canvasTransform: this._elementTransform(item) });
    }

    if (!this.resting || (wanted && !wanted.ready)) this.canvas.requestPaint();
  }

  /** Element border box -> drawn rect, in the stage's (= canvas's) CSS px. */
  _elementTransform({ el, spring: s }) {
    return new DOMMatrix()
      .translateSelf(s.x.value, s.y.value)
      .scaleSelf(s.w.value / Math.max(1, el.offsetWidth), s.h.value / Math.max(1, el.offsetHeight));
  }

  dispose() {
    cancelAnimationFrame(this._raf);
    this._ro.disconnect();
    this._mql.removeEventListener("change", this._onMql);
    for (const item of this.items.values()) {
      item.el.classList.remove("gl-surface-item");
      item.el.removeAttribute("drawable");
      item.el.style.transform = "";
      if (this.canvas) this.stage.append(item.el);
      if (this.canvas) this.canvas.clearElementGeometry?.(item.el);
      if (item.tex) this.gl.deleteTexture(item.tex.texture);
    }
    if (this.pipeline) this.pipeline.dispose();
    this.canvas?.remove();
    this.items.clear();
  }
}
