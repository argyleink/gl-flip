/**
 * SlugSurface.js
 * Resolution-independent WebGL2 card and text surface driven by GlFlip springs.
 *
 * Works in every WebGL2 browser (Chrome, Safari, Firefox) with zero HTML-in-Canvas
 * flags and zero per-card DOM textures. All cards share one 64 KB+ Slug font atlas
 * and draw in 2 instanced WebGL2 calls per frame (1 SDF shells + 1 Slug glyphs).
 */

import { SpringRect, PHYSICS_PRESETS } from "./Physics.js";
import { SlugCardRenderer, packRGBA8, parseColor } from "./SlugRenderer.js";

function toPackedColor(input) {
  const c = parseColor(input, [0.067, 0.067, 0.067, 1]);
  return packRGBA8(c[0], c[1], c[2], c[3]);
}

function blendStrokeOverFill(fill, stroke) {
  const a = stroke[3] ?? 1;
  return [
    fill[0] * (1 - a) + stroke[0] * a,
    fill[1] * (1 - a) + stroke[1] * a,
    fill[2] * (1 - a) + stroke[2] * a,
  ];
}

function insideRoundedRect(px, py, r) {
  if (px < r.x || px > r.x + r.w || py < r.y || py > r.y + r.h) return false;
  const rad = Math.min(r.radius || 0, r.w * 0.5, r.h * 0.5);
  if (rad <= 0) return true;
  const cx = r.x + r.w * 0.5;
  const cy = r.y + r.h * 0.5;
  const qx = Math.abs(px - cx) - (r.w * 0.5 - rad);
  const qy = Math.abs(py - cy) - (r.h * 0.5 - rad);
  if (qx <= 0 || qy <= 0) return true;
  return qx * qx + qy * qy <= rad * rad;
}

export class SlugSurface {
  /**
   * @param {HTMLElement} stage container element for the WebGL2 canvas
   * @param {ReturnType<import("./TtfParser.js").parseTtf>} font parsed TTF font
   * @param {object} [opts]
   */
  constructor(stage, font, {
    physics = "fluid",
    opticalWeight = 0,
    prepackAscii = true,
  } = {}) {
    this.stage = stage;
    this.font = font;
    this.opticalWeight = opticalWeight;
    this.prepackAscii = prepackAscii;
    this.physics = PHYSICS_PRESETS[physics] || physics;

    this.cards = [];
    this._cardSet = new Set();
    this._needsGlyphRebuild = true;
    this._orderDirty = false;
    this._lost = false;
    this._raf = 0;
    this._last = performance.now();
    this.stats = { frames: 0, draws: 0, patches: 0, rebuilds: 0 };

    this._mql = matchMedia("(prefers-reduced-motion: reduce)");
    this._reducedOverride = false;
    this.reducedMotion = this._mql.matches;
    this._onMql = (e) => this._setReduced(e.matches || this._reducedOverride);
    this._mql.addEventListener("change", this._onMql);

    const canvas = document.createElement("canvas");
    canvas.className = "gl-slug-canvas";
    Object.assign(canvas.style, {
      position: "absolute",
      inset: "0",
      width: "100%",
      height: "100%",
      pointerEvents: "none",
    });
    this.canvas = canvas;
    this.gl = canvas.getContext("webgl2", {
      alpha: true,
      premultipliedAlpha: true,
      antialias: false,
      powerPreference: "high-performance",
    });
    this.isWebGL2 = Boolean(this.gl);
    stage.prepend(canvas);

    if (this.isWebGL2) {
      this._initGl();
      this._onLost = (e) => { e.preventDefault(); this._lost = true; };
      this._onRestored = () => {
        this._lost = false;
        this._initGl();
        this._needsGlyphRebuild = true;
        this._resize();
        this._wake();
      };
      canvas.addEventListener("webglcontextlost", this._onLost);
      canvas.addEventListener("webglcontextrestored", this._onRestored);
    }

    this._ro = new ResizeObserver(() => this._resize());
    this._ro.observe(stage);
    this._watchDpr();
    this._resize();
  }

  _initGl() {
    this.renderer = new SlugCardRenderer(this.gl, this.font, {
      opticalWeight: this.opticalWeight,
    });
    if (this.prepackAscii) this.renderer.atlas.prepackAscii();
  }

  get size() {
    return { w: this.stage.clientWidth, h: this.stage.clientHeight };
  }

  get resting() {
    for (let i = 0; i < this.cards.length; i++) {
      if (!this.cards[i].spring.isResting()) return false;
    }
    return true;
  }

  get vramBytes() {
    return this.renderer ? this.renderer.activeVramBytes : 0;
  }

  add({
    x = 0,
    y = 0,
    w = 160,
    h = 64,
    radius = 12,
    fill = "#ffffff",
    stroke = "transparent",
    strokeWidth = 0,
    opacity = 1,
    zIndex = 0,
    lines = [],
  } = {}) {
    const fillRgba = parseColor(fill, [1, 1, 1, 1]);
    const strokeRgba = parseColor(stroke, [0, 0, 0, 0]);
    const preparedLines = lines.map((ln) => {
      const size = ln.size ?? 14;
      const opts = {
        maxWidth: ln.maxWidth ?? Infinity,
        lineHeight: ln.lineHeight ?? size * 1.28,
        align: ln.align ?? "left",
      };
      return {
        text: String(ln.text ?? ""),
        size,
        color: toPackedColor(ln.color ?? "#111111"),
        x: ln.x ?? 12,
        y: ln.y ?? 10,
        opts,
        reserve: ln.reserve ?? 0,
        laid: this.font.layoutText(ln.text ?? "", size, opts),
        range: null,
      };
    });

    const card = {
      baseW: w,
      baseH: h,
      scale: 1,
      zIndex,
      opacity,
      fill: fillRgba,
      strokeRgba,
      stroke: [...blendStrokeOverFill(fillRgba, strokeRgba), strokeWidth],
      spring: new SpringRect({ x, y, w, h, radius }, this.physics),
      lines: preparedLines,
      _slot: this.cards.length,
    };

    this.cards.push(card);
    this._cardSet.add(card);
    this._orderDirty = true;
    this._needsGlyphRebuild = true;
    this._wake();
    return card;
  }

  remove(card) {
    if (!this._cardSet.has(card)) return false;
    this._cardSet.delete(card);
    const idx = this.cards.indexOf(card);
    if (idx !== -1) this.cards.splice(idx, 1);
    this._needsGlyphRebuild = true;
    this._wake();
    return true;
  }

  moveTo(card, { x, y, w, h, scale } = {}, { vx = 0, vy = 0 } = {}) {
    if (!this._cardSet.has(card)) return;
    if (scale !== undefined) card.scale = scale;
    const s = card.spring;
    const nextW = w !== undefined ? w : card.baseW * card.scale;
    const nextH = h !== undefined ? h : card.baseH * card.scale;
    const rect = {
      x: x !== undefined ? x : s.x.target,
      y: y !== undefined ? y : s.y.target,
      w: nextW,
      h: nextH,
    };
    if (this.reducedMotion) {
      s.x.snap(rect.x);
      s.y.snap(rect.y);
      s.w.snap(rect.w);
      s.h.snap(rect.h);
    } else {
      s.retarget(rect, vx, vy);
    }
    this._wake();
  }

  kick(card, vx, vy) {
    if (!this._cardSet.has(card) || this.reducedMotion) return;
    card.spring.x.velocity += vx;
    card.spring.y.velocity += vy;
    this._wake();
  }

  /**
   * Updates one text line on `card`. Patches only that glyph slice in VRAM
   * when it fits the allocated slot (avoiding a full VBO rebuild).
   */
  setText(card, lineIndex, text) {
    if (!this._cardSet.has(card)) return;
    const line = card.lines[lineIndex];
    if (!line) return;
    const next = String(text ?? "");
    if (next === line.text) return;
    line.text = next;
    line.laid = this.font.layoutText(next, line.size, line.opts);

    if (this.renderer && !this._needsGlyphRebuild && line.range) {
      const ok = this.renderer.patchLaidText(
        line.range,
        line.laid,
        line.x,
        line.y,
        line.color,
        card._slot
      );
      if (ok) {
        this.stats.patches++;
        this._wake();
        return;
      }
    }
    this._needsGlyphRebuild = true;
    this._wake();
  }

  setStyle(card, { fill, stroke, strokeWidth, radius, opacity, zIndex } = {}) {
    if (!this._cardSet.has(card)) return;
    let reblend = false;
    if (fill !== undefined) {
      card.fill = parseColor(fill, card.fill);
      reblend = true;
    }
    if (stroke !== undefined) {
      card.strokeRgba = parseColor(stroke, card.strokeRgba);
      reblend = true;
    }
    if (reblend) {
      const rgb = blendStrokeOverFill(card.fill, card.strokeRgba);
      card.stroke[0] = rgb[0];
      card.stroke[1] = rgb[1];
      card.stroke[2] = rgb[2];
    }
    if (strokeWidth !== undefined) card.stroke[3] = strokeWidth;
    if (radius !== undefined) {
      if (this.reducedMotion) card.spring.radius.snap(radius);
      else card.spring.radius.retarget(radius);
    }
    if (opacity !== undefined) card.opacity = opacity;
    if (zIndex !== undefined && zIndex !== card.zIndex) {
      card.zIndex = zIndex;
      this._orderDirty = true;
      this._needsGlyphRebuild = true;
    }
    this._wake();
  }

  rectOf(card) {
    if (!this._cardSet.has(card)) return null;
    const c = card.spring.current;
    return { x: c.x, y: c.y, w: c.w, h: c.h };
  }

  /** Topmost card at stage-local CSS coordinates (x, y), or null. */
  hitTest(stageX, stageY) {
    this._ensureOrder();
    for (let i = this.cards.length - 1; i >= 0; i--) {
      const card = this.cards[i];
      if (card.opacity <= 0.001) continue;
      if (insideRoundedRect(stageX, stageY, card.spring.current)) return card;
    }
    return null;
  }

  setPhysics(preset) {
    this.physics = PHYSICS_PRESETS[preset] || preset;
    for (let i = 0; i < this.cards.length; i++) {
      this.cards[i].spring.setConfig(this.physics);
    }
  }

  setOpticalWeight(weight) {
    this.opticalWeight = Math.max(0, Math.min(1, Number(weight) || 0));
    if (this.renderer) this.renderer.opticalWeight = this.opticalWeight;
    this._wake();
  }

  setReducedMotionOverride(on) {
    this._reducedOverride = Boolean(on);
    this._setReduced(this._mql.matches || this._reducedOverride);
  }

  _setReduced(on) {
    this.reducedMotion = on;
    if (on) {
      for (const c of this.cards) {
        const s = c.spring;
        s.x.snap(s.x.target);
        s.y.snap(s.y.target);
        s.w.snap(s.w.target);
        s.h.snap(s.h.target);
        s.radius.snap(s.radius.target);
      }
    }
    this._wake();
  }

  _ensureOrder() {
    if (!this._orderDirty) return;
    this._orderDirty = false;
    this.cards.sort((a, b) => a.zIndex - b.zIndex);
    for (let i = 0; i < this.cards.length; i++) this.cards[i]._slot = i;
  }

  _rebuildGlyphs() {
    this._ensureOrder();
    this.renderer.beginGlyphs();
    for (let i = 0; i < this.cards.length; i++) {
      const card = this.cards[i];
      card._slot = i;
      for (let li = 0; li < card.lines.length; li++) {
        const ln = card.lines[li];
        ln.range = this.renderer.addLaidText(ln.laid, ln.x, ln.y, ln.color, i, ln.reserve);
      }
    }
    this._needsGlyphRebuild = false;
    this.stats.rebuilds++;
  }

  _resize() {
    if (!this.isWebGL2) return;
    const dpr = Math.min(devicePixelRatio || 1, 2);
    const { w, h } = this.size;
    const cssW = Math.max(1, w);
    const cssH = Math.max(1, h);
    const pw = Math.max(1, Math.round(cssW * dpr));
    const ph = Math.max(1, Math.round(cssH * dpr));
    this._cssW = cssW;
    this._cssH = cssH;
    this._dpr = dpr;
    if (this.canvas.width !== pw || this.canvas.height !== ph) {
      this.canvas.width = pw;
      this.canvas.height = ph;
      this.gl.viewport(0, 0, pw, ph);
    }
    this._wake();
  }

  _watchDpr() {
    const mq = matchMedia(`(resolution: ${devicePixelRatio || 1}dppx)`);
    this._dprMq = mq;
    this._onDpr = () => { this._resize(); this._watchDpr(); };
    mq.addEventListener("change", this._onDpr, { once: true });
  }

  _wake() {
    if (!this.isWebGL2 || this._lost || this._raf) return;
    this._last = performance.now();
    this._raf = requestAnimationFrame((t) => this._tick(t));
  }

  _tick(now) {
    this._raf = 0;
    if (this._lost || !this.renderer) return;
    const dt = Math.min(0.034, Math.max(0, (now - this._last) / 1000));
    this._last = now;

    for (let i = 0; i < this.cards.length; i++) this.cards[i].spring.step(dt);
    this.renderNow();

    if (!this.resting) this._wake();
  }

  /** Draws one frame immediately (useful for synchronous resize or deterministic tests). */
  renderNow() {
    if (!this.isWebGL2 || this._lost || !this.renderer) return 0;
    if (this._needsGlyphRebuild) this._rebuildGlyphs();
    else this._ensureOrder();

    this.renderer.beginCards();
    for (let i = 0; i < this.cards.length; i++) {
      const card = this.cards[i];
      const r = card.spring.current;
      const sx = r.w / Math.max(1, card.baseW);
      const sy = r.h / Math.max(1, card.baseH);
      const stroke = card.stroke[3] > 0
        ? [card.stroke[0], card.stroke[1], card.stroke[2], card.stroke[3] * Math.min(sx, sy)]
        : card.stroke;
      this.renderer.addCard(r.x, r.y, r.w, r.h, r.radius, card.fill, stroke, card.opacity, sx, sy);
    }

    const draws = this.renderer.draw(
      this._cssW || this.stage.clientWidth,
      this._cssH || this.stage.clientHeight,
      this.canvas.width,
      this.canvas.height,
      { clear: true }
    );
    this.stats.frames++;
    this.stats.draws += draws;
    return draws;
  }

  dispose() {
    cancelAnimationFrame(this._raf);
    this._raf = 0;
    this._ro.disconnect();
    this._mql.removeEventListener("change", this._onMql);
    if (this._dprMq && this._onDpr) this._dprMq.removeEventListener("change", this._onDpr);
    if (this._onLost) this.canvas.removeEventListener("webglcontextlost", this._onLost);
    if (this._onRestored) this.canvas.removeEventListener("webglcontextrestored", this._onRestored);
    this.renderer?.dispose();
    this.canvas.remove();
    this.cards.length = 0;
    this._cardSet.clear();
  }
}
