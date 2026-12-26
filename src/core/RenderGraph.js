/**
 * MiniPipeline.js
 * Lightweight WebGL2 texture-node render graph inspired by arthurcloche/mini-gl.
 *
 * Key differences tuned for GlFlip:
 * - Zero-FBO bypass when the SceneNode is wired straight to output (no wasted blit)
 * - Final ShaderNode renders straight to the default framebuffer (saves 1 FBO pass)
 * - Lazy RGBA8 / half-res FBO allocation with exact VRAM accounting
 * - <#category.name> chunk injection (miniChunks pattern)
 */

export const CHUNK_LIB = {
  noise: {
    hash: `
      float hash(vec2 p) {
        return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
      }`,
    noise: `
      float noise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        return mix(
          mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x),
          mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x),
          f.y
        );
      }`,
    fbm: `
      float fbm(vec2 p) {
        return noise(p) * 0.65 + noise(p * 2.15) * 0.35;
      }`,
  },
  blur: {
    gauss5: `
      vec4 blur5(sampler2D tex, vec2 uv, vec2 stepPx) {
        vec4 c = texture(tex, uv) * 0.227027;
        c += texture(tex, clamp(uv + stepPx * 1.384615, 0.0, 1.0)) * 0.316216;
        c += texture(tex, clamp(uv - stepPx * 1.384615, 0.0, 1.0)) * 0.316216;
        c += texture(tex, clamp(uv + stepPx * 3.230769, 0.0, 1.0)) * 0.070270;
        c += texture(tex, clamp(uv - stepPx * 3.230769, 0.0, 1.0)) * 0.070270;
        return c;
      }`,
  },
};

export function resolveChunks(source, lib = CHUNK_LIB) {
  if (!source.includes("<#")) return source;
  const injected = new Set();
  const resolveTag = (cat, name) => {
    const key = `${cat}.${name}`;
    if (injected.has(key)) return "";
    injected.add(key);
    const code = lib[cat]?.[name];
    if (!code) throw new Error(`Unknown GLSL chunk: <#${key}>`);
    return code;
  };
  return source.replace(/<#(\w+)\.(\w+)>/g, (_, cat, name) => resolveTag(cat, name));
}

const FULLSCREEN_VS = `#version 300 es
  out vec2 vUv;
  void main() {
    float x = float((gl_VertexID & 1) << 2) - 1.0;
    float y = float((gl_VertexID & 2) << 1) - 1.0;
    vUv = vec2(x, y) * 0.5 + 0.5;
    gl_Position = vec4(x, y, 0.0, 1.0);
  }
`;

function compileProgram(gl, vsSrc, fsSrc) {
  const vs = gl.createShader(gl.VERTEX_SHADER);
  gl.shaderSource(vs, vsSrc);
  gl.compileShader(vs);
  if (!gl.getShaderParameter(vs, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(vs);
    gl.deleteShader(vs);
    throw new Error(`MiniPipeline VS error:\n${log}`);
  }
  const fs = gl.createShader(gl.FRAGMENT_SHADER);
  gl.shaderSource(fs, resolveChunks(fsSrc));
  gl.compileShader(fs);
  if (!gl.getShaderParameter(fs, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(fs);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    throw new Error(`MiniPipeline FS error:\n${log}`);
  }
  const prog = gl.createProgram();
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(prog);
    gl.deleteProgram(prog);
    throw new Error(`MiniPipeline link error:\n${log}`);
  }
  return prog;
}

/** A fullscreen program that reads uSrc from unit 0 and uPrev, if it has one, from unit 1. */
function linkSamplers(gl, fsSrc) {
  const program = compileProgram(gl, FULLSCREEN_VS, fsSrc);
  gl.useProgram(program);
  gl.uniform1i(gl.getUniformLocation(program, "uSrc"), 0);
  gl.uniform1i(gl.getUniformLocation(program, "uPrev"), 1);
  return program;
}

function createTarget(gl, width, height) {
  const texture = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);

  const fbo = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.bindTexture(gl.TEXTURE_2D, null);
  return { texture, fbo, width, height, bytes: width * height * 4 };
}

function disposeTarget(gl, target) {
  if (!target) return;
  gl.deleteFramebuffer(target.fbo);
  gl.deleteTexture(target.texture);
}

// A render target left bound to a texture unit is a trap: the next frame draws
// into it while some sampler of the scene's program still points at that unit,
// WebGL calls it a feedback loop, and every such draw is dropped.
function releaseUnits(gl, count) {
  for (let unit = 0; unit < count; unit++) {
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, null);
  }
}

export class GraphNode {
  constructor(graph, { name = "Node", scale = 1 } = {}) {
    this.graph = graph;
    this.gl = graph.gl;
    this.name = name;
    this.scale = scale; // e.g. 0.5 for half-res bloom blur passes
    this.inputs = new Map();
    // Borrowed from the graph's pool for as long as a later node reads it
    this.target = null;
  }

  connect(inputName, sourceNode) {
    const src = sourceNode instanceof MiniNode ? sourceNode.outputNode : sourceNode;
    this.inputs.set(inputName, src);
    this.graph._dirty = true;
    return this;
  }

  _dims() {
    const w = Math.max(1, Math.round(this.graph.width * this.scale));
    const h = Math.max(1, Math.round(this.graph.height * this.scale));
    return [w, h];
  }

  /** Binds where this node draws: the canvas, or a target from the pool. */
  _bind(toScreen) {
    const gl = this.gl;
    if (toScreen) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, this.graph.width, this.graph.height);
      return [this.graph.width, this.graph.height];
    }
    const [w, h] = this._dims();
    this.target = this.graph._acquire(w, h);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.target.fbo);
    gl.viewport(0, 0, w, h);
    return [w, h];
  }

  /** This node's pixels. Only valid inside render(), until its last reader has run. */
  outputTexture() {
    return this.target?.texture ?? null;
  }

  release() {}

  dispose() {}
}

export class SceneNode extends GraphNode {
  constructor(graph, drawFn, opts = {}) {
    super(graph, { name: opts.name || "Scene", scale: 1 });
    this.drawFn = drawFn;
  }

  execute(time, toScreen) {
    this._bind(toScreen);
    this.drawFn(time);
    if (!toScreen) this.gl.bindFramebuffer(this.gl.FRAMEBUFFER, null);
  }
}

export class ShaderNode extends GraphNode {
  constructor(graph, fragSource, uniforms = {}, opts = {}) {
    super(graph, opts);
    this.program = compileProgram(this.gl, FULLSCREEN_VS, fragSource);
    this.uniforms = { ...uniforms };
    this._locs = new Map();
    this._uRes = this.gl.getUniformLocation(this.program, "uResolution");
    this._uPixel = this.gl.getUniformLocation(this.program, "uPixel");
    this._uTime = this.gl.getUniformLocation(this.program, "uTime");
  }

  setUniform(name, value) {
    this.uniforms[name] = value;
    return this;
  }

  _loc(name) {
    let l = this._locs.get(name);
    if (l === undefined) {
      l = this.gl.getUniformLocation(this.program, name);
      this._locs.set(name, l);
    }
    return l;
  }

  /** Returns how many texture units it bound. */
  _bindUniforms(w, h, time, extraTextures = null) {
    const gl = this.gl;
    if (this._uRes !== null) gl.uniform2f(this._uRes, w, h);
    if (this._uPixel !== null) gl.uniform2f(this._uPixel, 1 / w, 1 / h);
    if (this._uTime !== null) gl.uniform1f(this._uTime, time);

    let unit = 0;
    const bind = (name, tex) => {
      const loc = this._loc(name);
      if (loc === null || !tex) return;
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.uniform1i(loc, unit++);
    };
    for (const [name, src] of this.inputs) bind(name, src.outputTexture());
    if (extraTextures) for (const [name, tex] of extraTextures) bind(name, tex);

    for (const name in this.uniforms) {
      const loc = this._loc(name);
      if (loc === null) continue;
      const val = this.uniforms[name];
      if (typeof val === "number") gl.uniform1f(loc, val);
      else if (val.length === 2) gl.uniform2f(loc, val[0], val[1]);
      else if (val.length === 3) gl.uniform3f(loc, val[0], val[1], val[2]);
      else if (val.length === 4) gl.uniform4f(loc, val[0], val[1], val[2], val[3]);
    }
    return unit;
  }

  /** One fullscreen triangle into whatever is bound, replacing every pixel. */
  _fill(w, h, time, extraTextures) {
    const gl = this.gl;
    gl.disable(gl.BLEND);
    gl.useProgram(this.program);
    gl.bindVertexArray(this.graph._emptyVao);
    const units = this._bindUniforms(w, h, time, extraTextures);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    releaseUnits(gl, units);
    // The premultiplied blend the glass layer and the Slug renderer draw with
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  }

  execute(time, toScreen) {
    const [w, h] = this._bind(toScreen);
    this._fill(w, h, time, null);
    if (!toScreen) this.gl.bindFramebuffer(this.gl.FRAMEBUFFER, null);
  }

  dispose() {
    if (this.program) this.gl.deleteProgram(this.program);
    this.program = null;
  }
}

/** Reads its own previous frame as `uPrev`. Keeps two targets of its own, outside the pool. */
export class FeedbackNode extends ShaderNode {
  constructor(graph, fragSource, uniforms = {}, opts = {}) {
    super(graph, fragSource, uniforms, { name: opts.name || "Feedback", ...opts });
    this.persistent = true;
    this._pair = [null, null];
    this._idx = 0;
  }

  _ensurePair() {
    const gl = this.gl;
    const [w, h] = this._dims();
    if (this._pair[0]?.width === w && this._pair[0].height === h) return;
    gl.clearColor(0, 0, 0, 0);
    for (let i = 0; i < 2; i++) {
      disposeTarget(gl, this._pair[i]);
      this._pair[i] = createTarget(gl, w, h);
      gl.bindFramebuffer(gl.FRAMEBUFFER, this._pair[i].fbo);
      gl.clear(gl.COLOR_BUFFER_BIT);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  outputTexture() {
    return this._pair[this._idx]?.texture ?? null;
  }

  get bytes() {
    return (this._pair[0]?.bytes ?? 0) * 2;
  }

  execute(time, toScreen) {
    const gl = this.gl;
    this._ensurePair();
    const prev = this._pair[this._idx];
    this._idx = 1 - this._idx;
    const dst = this._pair[this._idx];
    gl.bindFramebuffer(gl.FRAMEBUFFER, dst.fbo);
    gl.viewport(0, 0, dst.width, dst.height);
    this._fill(dst.width, dst.height, time, [["uPrev", prev.texture]]);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    // Drawn, not blitted: blitFramebuffer() into an antialiased canvas is INVALID_OPERATION
    if (toScreen) this.graph._present(dst.texture);
  }

  release() {
    for (let i = 0; i < 2; i++) {
      disposeTarget(this.gl, this._pair[i]);
      this._pair[i] = null;
    }
  }

  dispose() {
    this.release();
    super.dispose();
  }
}

export class MiniNode {
  constructor(graph, outputNode, internalNodes = [], name = "MiniNode") {
    this.graph = graph;
    this.outputNode = outputNode;
    this.internalNodes = internalNodes;
    this.name = name;
    this._inputRoutes = new Map();
    this._uniformRoutes = new Map();
  }

  input(externalName, internalNode, internalInput) {
    this._inputRoutes.set(externalName, [internalNode, internalInput]);
    return this;
  }

  uniform(externalName, internalNode, internalUniform) {
    this._uniformRoutes.set(externalName, [internalNode, internalUniform]);
    return this;
  }

  connect(externalName, sourceNode) {
    const route = this._inputRoutes.get(externalName);
    if (!route) throw new Error(`MiniNode ${this.name} has no input "${externalName}"`);
    route[0].connect(route[1], sourceNode);
    return this;
  }

  setUniform(externalName, value) {
    const route = this._uniformRoutes.get(externalName);
    if (!route) throw new Error(`MiniNode ${this.name} has no uniform "${externalName}"`);
    route[0].setUniform(route[1], value);
    return this;
  }

  dispose() {
    for (const n of this.internalNodes) n.dispose();
  }
}

const COPY_FS = `#version 300 es
  precision highp float;
  in vec2 vUv;
  uniform sampler2D uSrc;
  out vec4 fragColor;
  void main() { fragColor = texture(uSrc, vUv); }
`;

// Draws a pixel only where two pictures differ
const DIFF_FS = `#version 300 es
  precision highp float;
  in vec2 vUv;
  uniform sampler2D uSrc;
  uniform sampler2D uPrev;
  out vec4 fragColor;
  void main() {
    if (texture(uSrc, vUv) == texture(uPrev, vUv)) discard;
    fragColor = vec4(1.0);
  }
`;

export class RenderGraph {
  constructor(gl) {
    this.gl = gl;
    this.width = gl.canvas.width;
    this.height = gl.canvas.height;
    this.nodes = [];
    this._output = null;
    this._order = [];
    // Per node in _order: the inputs nobody reads after it
    this._done = [];
    this._dirty = true;
    this._emptyVao = gl.createVertexArray();
    // Every target ever made, and the ones free to hand out, by size
    this._targets = [];
    this._free = new Map();
    this._copy = null;
    // settled(): its program, its query, and whether an answer is on its way
    this._diff = null;
    this._query = null;
    this._asked = false;
    this._stale = false;
  }

  scene(drawFn, opts) {
    const n = new SceneNode(this, drawFn, opts);
    this.nodes.push(n);
    return n;
  }

  shader(fragSource, uniforms, opts) {
    const n = new ShaderNode(this, fragSource, uniforms, opts);
    this.nodes.push(n);
    return n;
  }

  feedback(fragSource, uniforms, opts) {
    const n = new FeedbackNode(this, fragSource, uniforms, opts);
    this.nodes.push(n);
    return n;
  }

  output(node) {
    this._output = node instanceof MiniNode ? node.outputNode : node;
    this._dirty = true;
    return this;
  }

  _compileOrder() {
    if (!this._dirty) return;
    this._dirty = false;
    this._order = [];
    if (!this._output) return;
    const visited = new Set();
    const visit = (node) => {
      if (visited.has(node)) return;
      visited.add(node);
      for (const src of node.inputs.values()) visit(src);
      this._order.push(node);
    };
    visit(this._output);
    // A target is free again once its last reader has drawn, so a chain of
    // any length needs two of them and not one per node.
    const last = new Map();
    this._order.forEach((node, i) => { for (const src of node.inputs.values()) last.set(src, i); });
    this._done = this._order.map(() => []);
    for (const [src, i] of last) if (!src.persistent) this._done[i].push(src);
  }

  _acquire(w, h) {
    const free = this._free.get(w * 65536 + h);
    if (free?.length) return free.pop();
    const target = createTarget(this.gl, w, h);
    this._targets.push(target);
    return target;
  }

  _release(node) {
    const target = node.target;
    if (!target) return;
    node.target = null;
    const key = target.width * 65536 + target.height;
    const free = this._free.get(key);
    if (free) free.push(target);
    else this._free.set(key, [target]);
  }

  _dropTargets() {
    for (const target of this._targets) disposeTarget(this.gl, target);
    this._targets.length = 0;
    this._free.clear();
    for (const node of this.nodes) node.target = null;
  }

  _present(texture) {
    const gl = this.gl;
    this._copy ??= linkSamplers(gl, COPY_FS);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.width, this.height);
    gl.disable(gl.BLEND);
    gl.useProgram(this._copy);
    gl.bindVertexArray(this._emptyVao);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    releaseUnits(gl, 1);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  }

  render(time = 0) {
    const { width, height } = this.gl.canvas;
    // Pooled targets are sized from the canvas
    if (width !== this.width || height !== this.height) this._dropTargets();
    this.width = width;
    this.height = height;
    this._compileOrder();
    const last = this._order.length - 1;
    for (let i = 0; i <= last; i++) {
      this._order[i].execute(time, i === last);
      for (const src of this._done[i]) this._release(src);
    }
    this.gl.bindVertexArray(null);
    return this._order.length;
  }

  /**
   * Whether rendering the same scene again would draw the same picture, so a
   * loop can stop. Always true without feedback nodes. With them the GPU counts
   * the pixels that differ between their last two frames. That needs no
   * readback, but the answer comes a frame or more later: false until then.
   * `sceneChanged`: since the last call, so an answer on its way is out of date.
   */
  settled(sceneChanged = false) {
    const held = this._order.filter((node) => node.persistent);
    if (!held.length) return true;
    const gl = this.gl;
    this._stale ||= sceneChanged;
    if (this._asked) {
      if (!gl.getQueryParameter(this._query, gl.QUERY_RESULT_AVAILABLE)) return false;
      this._asked = false;
      if (!this._stale && !gl.getQueryParameter(this._query, gl.QUERY_RESULT)) return true;
    }
    this._diff ??= linkSamplers(gl, DIFF_FS);
    this._query ??= gl.createQuery();
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.width, this.height);
    gl.disable(gl.BLEND);
    gl.colorMask(false, false, false, false);
    gl.useProgram(this._diff);
    gl.bindVertexArray(this._emptyVao);
    gl.beginQuery(gl.ANY_SAMPLES_PASSED, this._query);
    for (const node of held) {
      node._pair.forEach((target, unit) => {
        gl.activeTexture(gl.TEXTURE0 + unit);
        gl.bindTexture(gl.TEXTURE_2D, target?.texture ?? null);
      });
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    gl.endQuery(gl.ANY_SAMPLES_PASSED);
    releaseUnits(gl, 2);
    gl.bindVertexArray(null);
    gl.colorMask(true, true, true, true);
    gl.enable(gl.BLEND);
    this._asked = true;
    this._stale = false;
    return false;
  }

  /** Frees every target, and with them what feedback nodes remember. The next render() starts over. */
  release() {
    this._dropTargets();
    for (const node of this.nodes) node.release();
    this._stale = true;
  }

  /** Bytes held in render targets: the pool, plus each feedback node's own pair. */
  get vramBytes() {
    let sum = 0;
    for (const target of this._targets) sum += target.bytes;
    for (const node of this.nodes) sum += node.bytes ?? 0;
    return sum;
  }

  dispose() {
    this._dropTargets();
    for (const n of this.nodes) n.dispose();
    this.nodes.length = 0;
    this._order.length = 0;
    this._output = null;
    if (this._copy) this.gl.deleteProgram(this._copy);
    if (this._diff) this.gl.deleteProgram(this._diff);
    if (this._query) this.gl.deleteQuery(this._query);
    this._copy = this._diff = this._query = null;
    this._asked = false;
    if (this._emptyVao) this.gl.deleteVertexArray(this._emptyVao);
  }
}

// ── Reusable effect presets built as composable MiniNodes ──────────────────

/** Ping-pong motion trail layer (impossible in GlFlip's single-pass per-card shader). */
export function createTrailEffect(graph, { decay = 0.84 } = {}) {
  const fb = graph.feedback(`#version 300 es
    precision highp float;
    in vec2 vUv;
    uniform sampler2D uScene;
    uniform sampler2D uPrev;
    uniform float uDecay;
    out vec4 fragColor;
    void main() {
      vec4 cur = texture(uScene, vUv);
      // Rounded down to what the target can store: rounded to nearest, the last
      // few levels decay to themselves and the trail never goes away
      vec4 trail = floor(texture(uPrev, vUv) * 255.0 * uDecay) / 255.0;
      // Premultiplied source-over: live cards sit crisp on top of decaying ghost trail
      fragColor = cur + trail * (1.0 - cur.a);
    }
  `, { uDecay: decay }, { name: "TrailFeedback" });

  return new MiniNode(graph, fb, [fb], "TrailEffect")
    .input("scene", fb, "uScene")
    .uniform("decay", fb, "uDecay");
}

/** Separable 4-pass bloom MiniNode (threshold -> H-blur -> V-blur -> composite). */
export function createBloomEffect(graph, { threshold = 0.65, intensity = 0.45, scale = 0.5 } = {}) {
  const bright = graph.shader(`#version 300 es
    precision highp float;
    in vec2 vUv;
    uniform sampler2D uScene;
    uniform float uThreshold;
    out vec4 fragColor;
    void main() {
      vec4 c = texture(uScene, vUv);
      float lum = dot(c.rgb, vec3(0.2126, 0.7152, 0.0722));
      float k = smoothstep(uThreshold, uThreshold + 0.25, lum);
      fragColor = c * k;
    }
  `, { uThreshold: threshold }, { name: "BloomBright", scale });

  const blurH = graph.shader(`#version 300 es
    precision highp float;
    in vec2 vUv;
    uniform sampler2D uSrc;
    uniform vec2 uPixel;
    out vec4 fragColor;
    <#blur.gauss5>
    void main() {
      fragColor = blur5(uSrc, vUv, vec2(uPixel.x, 0.0));
    }
  `, {}, { name: "BloomBlurH", scale });

  const blurV = graph.shader(`#version 300 es
    precision highp float;
    in vec2 vUv;
    uniform sampler2D uSrc;
    uniform vec2 uPixel;
    out vec4 fragColor;
    <#blur.gauss5>
    void main() {
      fragColor = blur5(uSrc, vUv, vec2(0.0, uPixel.y));
    }
  `, {}, { name: "BloomBlurV", scale });

  const comp = graph.shader(`#version 300 es
    precision highp float;
    in vec2 vUv;
    uniform sampler2D uScene;
    uniform sampler2D uGlow;
    uniform float uIntensity;
    out vec4 fragColor;
    void main() {
      vec4 base = texture(uScene, vUv);
      vec4 glow = texture(uGlow, vUv) * uIntensity;
      fragColor = vec4(base.rgb + glow.rgb, clamp(base.a + glow.a, 0.0, 1.0));
    }
  `, { uIntensity: intensity }, { name: "BloomComposite", scale: 1 });

  blurH.connect("uSrc", bright);
  blurV.connect("uSrc", blurH);
  comp.connect("uGlow", blurV);

  const mini = new MiniNode(graph, comp, [bright, blurH, blurV, comp], "BloomEffect")
    .uniform("threshold", bright, "uThreshold")
    .uniform("intensity", comp, "uIntensity");
  mini.connectScene = (sceneNode) => {
    bright.connect("uScene", sceneNode);
    comp.connect("uScene", sceneNode);
    return mini;
  };
  return mini;
}

/**
 * Global O(N) 3-pass metaball goo (separable alpha blur + threshold).
 * Handles arbitrary N-way junctions in constant pass count vs Goo.js's O(N^2) pairs.
 */
export function createGlobalGooEffect(graph, { spread = 2.0, cutoff = 0.45 } = {}) {
  const blurH = graph.shader(`#version 300 es
    precision highp float;
    in vec2 vUv;
    uniform sampler2D uScene;
    uniform vec2 uPixel;
    uniform float uSpread;
    out vec4 fragColor;
    <#blur.gauss5>
    void main() {
      fragColor = blur5(uScene, vUv, vec2(uPixel.x * uSpread, 0.0));
    }
  `, { uSpread: spread }, { name: "GooBlurH", scale: 0.5 });

  const blurV = graph.shader(`#version 300 es
    precision highp float;
    in vec2 vUv;
    uniform sampler2D uSrc;
    uniform vec2 uPixel;
    uniform float uSpread;
    out vec4 fragColor;
    <#blur.gauss5>
    void main() {
      fragColor = blur5(uSrc, vUv, vec2(0.0, uPixel.y * uSpread));
    }
  `, { uSpread: spread }, { name: "GooBlurV", scale: 0.5 });

  const thresh = graph.shader(`#version 300 es
    precision highp float;
    in vec2 vUv;
    uniform sampler2D uScene;
    uniform sampler2D uField;
    uniform float uCutoff;
    out vec4 fragColor;
    void main() {
      vec4 crisp = texture(uScene, vUv);
      vec4 field = texture(uField, vUv);
      float aa = max(fwidth(field.a) * 0.75, 0.02);
      float mask = smoothstep(uCutoff - aa, uCutoff + aa, field.a);
      vec3 bridgeRgb = field.a > 0.001 ? field.rgb / field.a : vec3(0.0);
      vec4 bridge = vec4(bridgeRgb * mask, mask);
      // Keep original crisp cards on top, draw metaball bridge strictly behind them
      fragColor = crisp + bridge * (1.0 - crisp.a);
    }
  `, { uCutoff: cutoff }, { name: "GooThreshold", scale: 1 });

  blurV.connect("uSrc", blurH);
  thresh.connect("uField", blurV);

  const mini = new MiniNode(graph, thresh, [blurH, blurV, thresh], "GlobalGooEffect")
    .uniform("cutoff", thresh, "uCutoff");
  mini.connectScene = (sceneNode) => {
    blurH.connect("uScene", sceneNode);
    thresh.connect("uScene", sceneNode);
    return mini;
  };
  return mini;
}
