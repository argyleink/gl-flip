/**
 * GlassLayer.js
 * Strict Singleton fixed full-screen WebGL2 overlay.
 * Guarantees 1 shared drawing space across the entire page.
 */

import { ShaderPipeline } from "./ShaderPipeline.js";
import { TexturePool } from "./TexturePool.js";
import { Parking, supportsHtmlInCanvas } from "./Parking.js";

let _singleton = null;
const ZERO_PARAMS = new Float32Array(8);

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
    this._dpr = Math.min(window.devicePixelRatio || 1, 3);

    // Premultiplied alpha = true eliminates dark/gray scrims around rounded borders
    this.gl = this.canvas.getContext("webgl2", {
      alpha: true,
      premultipliedAlpha: true,
      antialias: true,
      powerPreference: "high-performance",
    });

    this.isWebGL2 = Boolean(this.gl);
    if (!this.isWebGL2) return;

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
      if (this.onContextLostCallback) this.onContextLostCallback();
    };
    this._onContextRestored = () => {
      this.contextLost = false;
      this.pipeline = new ShaderPipeline(this.gl);
      this.pool = new TexturePool(this.gl, this.canvas, {
        maxBytes: this._maxVramMB * 1024 * 1024,
      });
      this._initMesh(this._segments);
      this.resize();
    };
    this.canvas.addEventListener("webglcontextlost", this._onContextLost);
    this.canvas.addEventListener("webglcontextrestored", this._onContextRestored);

    this.syncViewport();
    this._onResize = () => this.syncViewport();
    window.addEventListener("resize", this._onResize, { passive: true });
    if (window.visualViewport) {
      window.visualViewport.addEventListener("resize", this._onResize, { passive: true });
      window.visualViewport.addEventListener("scroll", this._onResize, { passive: true });
    }

    // Compile the common pairs when the page is idle, not during startup
    const prewarm = () => this.pipeline?.prewarm([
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
  }

  syncViewport() {
    if (!this.isWebGL2) return false;
    const rect = this.canvas.getBoundingClientRect();
    const cssW = Math.max(1, rect.width || window.innerWidth || 1);
    const cssH = Math.max(1, rect.height || window.innerHeight || 1);
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    const pxW = Math.max(1, Math.round(cssW * dpr));
    const pxH = Math.max(1, Math.round(cssH * dpr));

    this._cssRect.left = rect.left;
    this._cssRect.top = rect.top;
    this._cssRect.width = cssW;
    this._cssRect.height = cssH;
    this._dpr = dpr;

    if (this.canvas.width !== pxW || this.canvas.height !== pxH) {
      this.canvas.width = pxW;
      this.canvas.height = pxH;
      this.gl.viewport(0, 0, pxW, pxH);
      return true;
    }
    return false;
  }

  resize() {
    this.syncViewport();
  }

  clear() {
    if (!this.isWebGL2) return;
    const gl = this.gl;
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
  }

  renderItems(items, nowSec, motionBlur = 0.6) {
    if (!this.isWebGL2 || this.contextLost) return 0;
    this.syncViewport();
    const gl = this.gl;
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    if (items.length === 0) return 0;

    // Premultiplied alpha blend mode
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.bindVertexArray(this.vao);

    items.sort((a, b) => a.zIndex - b.zIndex);

    const resW = this._cssRect.width;
    const resH = this._cssRect.height;
    const offX = this._cssRect.left;
    const offY = this._cssRect.top;

    let draws = 0;
    for (const item of items) {
      const prog = this.pipeline.getProgram(item.vertexEffect, item.fragmentEffect);
      gl.useProgram(prog.program);

      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, item.texEntry.texFrom.texture);
      gl.uniform1i(prog.loc.uTexFrom, 0);

      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, item.texEntry.texTo.texture);
      gl.uniform1i(prog.loc.uTexTo, 1);

      const r = item.spring.current;
      const v = item.spring.velocity;
      const sh = item.inHandoff ? null : item.shadow;
      const eff = Math.max(0, Math.min(1, item.spring.effect ?? 1));
      const opacity = item.handoffOpacity !== undefined ? item.handoffOpacity : 1;

      // Snap near-resting rects to exact physical pixel grid so gl.LINEAR samples texel centers cleanly
      let rx = r.x - offX;
      let ry = r.y - offY;
      let rw = r.w;
      let rh = r.h;
      if (item.inHandoff || (eff < 0.04 && Math.abs(v.vx) < 15 && Math.abs(v.vy) < 15)) {
        const dpr = this._dpr;
        rx = Math.round(rx * dpr) / dpr;
        ry = Math.round(ry * dpr) / dpr;
        rw = Math.round(rw * dpr) / dpr;
        rh = Math.round(rh * dpr) / dpr;
      }

      gl.uniform2f(prog.loc.uResolution, resW, resH);
      gl.uniform4f(prog.loc.uRect, rx, ry, rw, rh);
      gl.uniform2f(prog.loc.uVel, v.vx, v.vy);
      gl.uniform1f(prog.loc.uMix, Math.max(0, Math.min(1, item.spring.mix.value)));
      gl.uniform1f(prog.loc.uTime, nowSec);
      gl.uniform1f(prog.loc.uRadius, r.radius);
      gl.uniform1f(prog.loc.uMotionBlur, motionBlur);
      // Optional per-item custom shader params (vec4 uParams[2]); unused by built-in presets
      if (prog.loc.uParams) gl.uniform4fv(prog.loc.uParams, item.params || ZERO_PARAMS);
      gl.uniform1f(prog.loc.uEffect, eff);
      gl.uniform1f(prog.loc.uOpacity, Math.max(0, Math.min(1, opacity)));

      if (sh && sh.a > 0.001) {
        gl.uniform1f(prog.loc.uShadowPad, sh.pad);
        gl.uniform4f(prog.loc.uShadowGeom, sh.ox, sh.oy, sh.blur, sh.spread);
        gl.uniform4f(prog.loc.uShadowColor, sh.r, sh.g, sh.b, sh.a);
      } else {
        gl.uniform1f(prog.loc.uShadowPad, 0);
        gl.uniform4f(prog.loc.uShadowGeom, 0, 0, 0, 0);
        gl.uniform4f(prog.loc.uShadowColor, 0, 0, 0, 0);
      }

      gl.drawElements(gl.TRIANGLES, this.indexCount, gl.UNSIGNED_SHORT, 0);
      draws++;
      // Hit box follows the pixel-snapped quad actually drawn (viewport coordinates)
      if (item.parked && this.parking) this._syncGeometry(item, { x: rx + offX, y: ry + offY, w: rw, h: rh });
    }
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
    if (item.parked && this.parking) this._syncGeometry(item, item.spring.current);
  }

  _syncGeometry(item, r) {
    const size = this.parking.parkedSize(item.el);
    if (!size) return;
    // r is in viewport px; the canvas may be offset from the viewport origin
    // (synced to its bounding rect, see syncViewport)
    const m = new DOMMatrix()
      .translateSelf(r.x - this._cssRect.left, r.y - this._cssRect.top)
      .scaleSelf(r.w / Math.max(1, size.w), r.h / Math.max(1, size.h));
    try {
      this.canvas.updateElementGeometry(item.el, { canvasTransform: m });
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
