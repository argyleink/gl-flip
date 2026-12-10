/**
 * GlassLayer.js
 * Strict Singleton fixed full-screen WebGL2 overlay.
 * Guarantees 1 shared drawing space across the entire page.
 */

import { ShaderPipeline } from "./ShaderPipeline.js";
import { TexturePool } from "./TexturePool.js";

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
    Object.assign(this.canvas.style, {
      position: "fixed",
      inset: "0",
      width: "100vw",
      height: "100vh",
      pointerEvents: "none",
      zIndex: "900",
    });
    document.body.appendChild(this.canvas);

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

    this.resize();
    this._onResize = () => this.resize();
    window.addEventListener("resize", this._onResize, { passive: true });

    this.pipeline.prewarm([
      ["cloth", "liquidGlass"],
      ["cloth", "glassSheen"],
      ["cloth", "dissolve"],
      ["cloth", "refraction"],
      ["cloth", "holo"],
      ["jelly", "none"],
      ["perspective3d", "liquidGlass"],
      ["pageCurl", "liquidGlass"],
      ["rubberBand", "none"],
    ]);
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

  resize() {
    if (!this.isWebGL2) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.canvas.width = Math.round(window.innerWidth * dpr);
    this.canvas.height = Math.round(window.innerHeight * dpr);
    this.gl.viewport(0, 0, this.canvas.width, this.canvas.height);
  }

  clear() {
    if (!this.isWebGL2) return;
    const gl = this.gl;
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
  }

  renderItems(items, nowSec, motionBlur = 0.6) {
    if (!this.isWebGL2 || this.contextLost) return 0;
    const gl = this.gl;
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    if (items.length === 0) return 0;

    // Premultiplied alpha blend mode
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.bindVertexArray(this.vao);

    items.sort((a, b) => a.zIndex - b.zIndex);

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

      gl.uniform2f(prog.loc.uResolution, window.innerWidth, window.innerHeight);
      gl.uniform4f(prog.loc.uRect, r.x, r.y, r.w, r.h);
      gl.uniform2f(prog.loc.uVel, v.vx, v.vy);
      gl.uniform1f(prog.loc.uMix, Math.max(0, Math.min(1, item.spring.mix.value)));
      gl.uniform1f(prog.loc.uTime, nowSec);
      gl.uniform1f(prog.loc.uRadius, r.radius);
      gl.uniform1f(prog.loc.uMotionBlur, motionBlur);
      // Optional per-item custom shader params (vec4 uParams[2]); unused by built-in presets
      if (prog.loc.uParams) gl.uniform4fv(prog.loc.uParams, item.params || ZERO_PARAMS);

      gl.drawElements(gl.TRIANGLES, this.indexCount, gl.UNSIGNED_SHORT, 0);
      draws++;
    }
    return draws;
  }

  dispose() {
    window.removeEventListener("resize", this._onResize);
    this.canvas.removeEventListener("webglcontextlost", this._onContextLost);
    this.canvas.removeEventListener("webglcontextrestored", this._onContextRestored);
    if (this.pipeline) this.pipeline.dispose();
    if (this.pool) this.pool.dispose();
    this.canvas.remove();
    if (_singleton === this) _singleton = null;
  }
}
