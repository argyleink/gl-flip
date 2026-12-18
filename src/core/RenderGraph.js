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

function resizeTarget(gl, target, width, height) {
  if (target.width === width && target.height === height) return;
  gl.bindTexture(gl.TEXTURE_2D, target.texture);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
  gl.bindTexture(gl.TEXTURE_2D, null);
  target.width = width;
  target.height = height;
  target.bytes = width * height * 4;
}

function disposeTarget(gl, target) {
  if (!target) return;
  gl.deleteFramebuffer(target.fbo);
  gl.deleteTexture(target.texture);
}

export class GraphNode {
  constructor(graph, { name = "Node", scale = 1 } = {}) {
    this.graph = graph;
    this.gl = graph.gl;
    this.name = name;
    this.scale = scale; // e.g. 0.5 for half-res bloom blur passes
    this.inputs = new Map();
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

  ensureTarget() {
    const [w, h] = this._dims();
    if (!this.target) this.target = createTarget(this.gl, w, h);
    else resizeTarget(this.gl, this.target, w, h);
    return this.target;
  }

  outputTexture() {
    return this.target?.texture ?? null;
  }

  vramBytes() {
    return this.target?.bytes ?? 0;
  }

  dispose() {
    disposeTarget(this.gl, this.target);
    this.target = null;
  }
}

export class SceneNode extends GraphNode {
  constructor(graph, drawFn, opts = {}) {
    super(graph, { name: opts.name || "Scene", scale: 1 });
    this.drawFn = drawFn;
  }

  execute(time, toScreen) {
    const gl = this.gl;
    if (toScreen) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, this.graph.width, this.graph.height);
    } else {
      const t = this.ensureTarget();
      gl.bindFramebuffer(gl.FRAMEBUFFER, t.fbo);
      gl.viewport(0, 0, t.width, t.height);
    }
    this.drawFn(time);
    if (!toScreen) gl.bindFramebuffer(gl.FRAMEBUFFER, null);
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

  _bindUniforms(w, h, time, extraTextures = null) {
    const gl = this.gl;
    if (this._uRes !== null) gl.uniform2f(this._uRes, w, h);
    if (this._uPixel !== null) gl.uniform2f(this._uPixel, 1 / w, 1 / h);
    if (this._uTime !== null) gl.uniform1f(this._uTime, time);

    let unit = 0;
    for (const [name, src] of this.inputs) {
      const loc = this._loc(name);
      if (loc === null) continue;
      const tex = src.outputTexture();
      if (!tex) continue;
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.uniform1i(loc, unit);
      unit++;
    }
    if (extraTextures) {
      for (const [name, tex] of extraTextures) {
        const loc = this._loc(name);
        if (loc === null || !tex) continue;
        gl.activeTexture(gl.TEXTURE0 + unit);
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.uniform1i(loc, unit);
        unit++;
      }
    }
    for (const [name, val] of Object.entries(this.uniforms)) {
      const loc = this._loc(name);
      if (loc === null) continue;
      if (typeof val === "number") gl.uniform1f(loc, val);
      else if (Array.isArray(val)) {
        if (val.length === 2) gl.uniform2f(loc, val[0], val[1]);
        else if (val.length === 3) gl.uniform3f(loc, val[0], val[1], val[2]);
        else if (val.length === 4) gl.uniform4f(loc, val[0], val[1], val[2], val[3]);
      }
    }
  }

  execute(time, toScreen) {
    const gl = this.gl;
    let w, h;
    if (toScreen) {
      w = this.graph.width;
      h = this.graph.height;
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    } else {
      const t = this.ensureTarget();
      w = t.width;
      h = t.height;
      gl.bindFramebuffer(gl.FRAMEBUFFER, t.fbo);
    }
    gl.viewport(0, 0, w, h);
    gl.disable(gl.BLEND);
    gl.useProgram(this.program);
    gl.bindVertexArray(this.graph._emptyVao);
    this._bindUniforms(w, h, time);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    if (!toScreen) gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  dispose() {
    super.dispose();
    if (this.program) {
      this.gl.deleteProgram(this.program);
      this.program = null;
    }
  }
}

export class FeedbackNode extends ShaderNode {
  constructor(graph, fragSource, uniforms = {}, opts = {}) {
    super(graph, fragSource, uniforms, { name: opts.name || "Feedback", ...opts });
    this.targetB = null;
    this._idx = 0;
    this._cleared = false;
  }

  ensureTargets() {
    const [w, h] = this._dims();
    const resized =
      !this.target || this.target.width !== w || this.target.height !== h;
    this.ensureTarget();
    if (!this.targetB) this.targetB = createTarget(this.gl, w, h);
    else resizeTarget(this.gl, this.targetB, w, h);
    if (resized || !this._cleared) {
      const gl = this.gl;
      gl.clearColor(0, 0, 0, 0);
      for (const t of [this.target, this.targetB]) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, t.fbo);
        gl.clear(gl.COLOR_BUFFER_BIT);
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      this._cleared = true;
    }
  }

  outputTexture() {
    const cur = this._idx === 0 ? this.target : this.targetB;
    return cur?.texture ?? null;
  }

  vramBytes() {
    return (this.target?.bytes ?? 0) + (this.targetB?.bytes ?? 0);
  }

  execute(time, toScreen) {
    const gl = this.gl;
    this.ensureTargets();
    const prev = this._idx === 0 ? this.target : this.targetB;
    this._idx = 1 - this._idx;
    const dst = this._idx === 0 ? this.target : this.targetB;

    gl.bindFramebuffer(gl.FRAMEBUFFER, dst.fbo);
    gl.viewport(0, 0, dst.width, dst.height);
    gl.disable(gl.BLEND);
    gl.useProgram(this.program);
    gl.bindVertexArray(this.graph._emptyVao);
    this._bindUniforms(dst.width, dst.height, time, [["uPrev", prev.texture]]);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    if (toScreen) {
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, dst.fbo);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
      gl.blitFramebuffer(0, 0, dst.width, dst.height, 0, 0, this.graph.width, this.graph.height, gl.COLOR_BUFFER_BIT, gl.LINEAR);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    } else {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  }

  dispose() {
    disposeTarget(this.gl, this.targetB);
    this.targetB = null;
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

export class RenderGraph {
  constructor(gl) {
    this.gl = gl;
    this.width = gl.canvas.width;
    this.height = gl.canvas.height;
    this.nodes = [];
    this._output = null;
    this._order = [];
    this._dirty = true;
    this._emptyVao = gl.createVertexArray();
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
  }

  render(time = 0) {
    this.width = this.gl.canvas.width;
    this.height = this.gl.canvas.height;
    this._compileOrder();
    const last = this._order.length - 1;
    for (let i = 0; i <= last; i++) {
      this._order[i].execute(time, i === last);
    }
    return this._order.length;
  }

  get vramBytes() {
    let sum = 0;
    for (const n of this.nodes) sum += n.vramBytes();
    return sum;
  }

  dispose() {
    for (const n of this.nodes) n.dispose();
    this.nodes.length = 0;
    this._order.length = 0;
    this._output = null;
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
      vec4 trail = texture(uPrev, vUv) * uDecay;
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

/**
 * Sequential chain of K tiny fullscreen shader passes (1, 2, 3, or 4)
 * for direct before/after measurement of multi-pass FBO cost ("many little shaders in sequence").
 */
export function buildSequentialChain(graph, sceneNode, extraPasses) {
  if (extraPasses <= 0) {
    graph.output(sceneNode);
    return { passes: 1 };
  }
  const shaders = [
    // Pass 1: subtle optical refraction / chromatic edge shift
    `#version 300 es
      precision highp float;
      in vec2 vUv;
      uniform sampler2D uSrc;
      uniform vec2 uPixel;
      out vec4 fragColor;
      void main() {
        vec4 c = texture(uSrc, vUv);
        float r = texture(uSrc, clamp(vUv + vec2(uPixel.x * 0.75, 0.0), 0.0, 1.0)).r;
        float b = texture(uSrc, clamp(vUv - vec2(uPixel.x * 0.75, 0.0), 0.0, 1.0)).b;
        fragColor = vec4(mix(c.rgb, vec3(r, c.g, b), 0.25), c.a);
      }`,
    // Pass 2: specular sheen sweep
    `#version 300 es
      precision highp float;
      in vec2 vUv;
      uniform sampler2D uSrc;
      uniform float uTime;
      out vec4 fragColor;
      void main() {
        vec4 c = texture(uSrc, vUv);
        float band = smoothstep(0.18, 0.0, abs(vUv.x + vUv.y * 0.4 - fract(uTime * 0.15) * 1.4));
        fragColor = vec4(c.rgb + vec3(0.08 * band) * c.a, c.a);
      }`,
    // Pass 3: subtle 5-tap horizontal soften
    `#version 300 es
      precision highp float;
      in vec2 vUv;
      uniform sampler2D uSrc;
      uniform vec2 uPixel;
      out vec4 fragColor;
      <#blur.gauss5>
      void main() {
        vec4 orig = texture(uSrc, vUv);
        vec4 soft = blur5(uSrc, vUv, vec2(uPixel.x * 0.6, 0.0));
        fragColor = mix(orig, soft, 0.2);
      }`,
    // Pass 4: subtle vignette / final grade
    `#version 300 es
      precision highp float;
      in vec2 vUv;
      uniform sampler2D uSrc;
      out vec4 fragColor;
      void main() {
        vec4 c = texture(uSrc, vUv);
        float d = length(vUv - 0.5);
        float v = 1.0 - smoothstep(0.45, 0.95, d) * 0.08;
        fragColor = vec4(c.rgb * v, c.a);
      }`,
  ];
  let prev = sceneNode;
  for (let i = 0; i < extraPasses; i++) {
    const node = graph.shader(shaders[i % shaders.length], {}, { name: `SeqPass${i + 1}` });
    node.connect("uSrc", prev);
    prev = node;
  }
  graph.output(prev);
  return { passes: extraPasses + 1 };
}
