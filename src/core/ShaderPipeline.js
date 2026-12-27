/**
 * ShaderPipeline.js
 * Composable GLSL ES 3.00 shader builder & program cache.
 * - Analytical SDF rounded-rect / GlinUI squircle masking (eliminates border-radius scrims)
 * - Premultiplied alpha output for fringe-free anti-aliased edges
 * - Adjustable uMotionBlur (9-tap directional velocity blur)
 * - GlinUI-inspired Liquid Glass optical refraction & top edge highlight
 * - KHR_parallel_shader_compile + idle pre-warming
 */

import { Goo, gooSources } from "./Goo.js";

// The rounded-box mask takes one CSS-pixel radius. Resolve percentages
// against the shorter side so 50% circles stay round at any size.
export function radiusPx(value, w, h) {
  const n = parseFloat(value) || 0;
  return value.endsWith("%") ? n * Math.min(w, h) / 100 : n;
}

// Per-corner radii [tl, tr, br, bl] in CSS px, or null when all four corners
// match (the single uRadius path covers those). Radii that overlap along an edge
// shrink together, as CSS does it: 30 10 10 30 on a 40px tall box is 20 6.7 6.7 20.
export function cornerRadii(cs, w, h) {
  const tl = cs.borderTopLeftRadius, tr = cs.borderTopRightRadius;
  const br = cs.borderBottomRightRadius, bl = cs.borderBottomLeftRadius;
  if (tl === tr && tl === br && tl === bl) return null;
  const r = [tl, tr, br, bl].map((v) => radiusPx(v, w, h));
  const f = Math.min(1, w / (r[0] + r[1]), w / (r[3] + r[2]), h / (r[0] + r[3]), h / (r[1] + r[2]));
  const cap = Math.min(w, h) * 0.5; // the mask rounds within one quadrant
  return r.map((v) => Math.min(v * f, cap));
}

const flat = `
  vec3 applyVertexEffect(vec2 aPos, vec2 local, vec2 size, vec2 vel, float mixVal, float time, float effect, out vec3 normal) {
    normal = vec3(0.0, 0.0, 1.0);
    return vec3(local, 0.0);
  }
`;

export const VERTEX_PRESETS = {
  none: flat,
  goo: flat, // The join is drawn between pairs, not by deforming either snapshot.
  jelly: `
    vec3 applyVertexEffect(vec2 aPos, vec2 local, vec2 size, vec2 vel, float mixVal, float time, float effect, out vec3 normal) {
      float bendY = sin(aPos.y * 3.14159265);
      float bendX = sin(aPos.x * 3.14159265);
      vec2 offset = -vel * 0.042 * vec2(bendY, bendX) * effect;
      float z = (bendX * bendY) * min(length(vel) * 0.028, 48.0) * effect;
      normal = normalize(vec3((aPos.x - 0.5) * 0.3 * effect, (aPos.y - 0.5) * 0.3 * effect, 1.0));
      return vec3(local + offset, z);
    }
  `,
  cloth: `
    vec3 applyVertexEffect(vec2 aPos, vec2 local, vec2 size, vec2 vel, float mixVal, float time, float effect, out vec3 normal) {
      float speed = length(vel);
      float rotY = clamp(vel.x * 0.00042, -0.52, 0.52) * effect;
      float rotX = clamp(-vel.y * 0.00042, -0.52, 0.52) * effect;
      float billow = sin(aPos.x * 3.14159265) * sin(aPos.y * 3.14159265);
      float flutter = sin(aPos.x * 10.0 + time * 8.0) * min(speed * 0.007, 10.0);
      float z = (billow * min(speed * 0.06, 110.0) + flutter) * effect;

      float cy = cos(rotY), sy = sin(rotY);
      float cx = cos(rotX), sx = sin(rotX);
      vec3 p = vec3(local.x, local.y, z);
      p = vec3(p.x * cy + p.z * sy, p.y, -p.x * sy + p.z * cy);
      p = vec3(p.x, p.y * cx - p.z * sx, p.y * sx + p.z * cx);
      normal = normalize(vec3(-sy + (aPos.x - 0.5) * 0.4 * effect, sx + (aPos.y - 0.5) * 0.4 * effect, 1.0));
      return p;
    }
  `,
  perspective3d: `
    vec3 applyVertexEffect(vec2 aPos, vec2 local, vec2 size, vec2 vel, float mixVal, float time, float effect, out vec3 normal) {
      float arc = sin(clamp(mixVal, 0.0, 1.0) * 3.14159265) * effect;
      float rotX = -0.35 * arc + clamp(-vel.y * 0.00035, -0.4, 0.4) * effect;
      float rotY = clamp(vel.x * 0.00045, -0.45, 0.45) * effect;
      float cy = cos(rotY), sy = sin(rotY);
      float cx = cos(rotX), sx = sin(rotX);
      vec3 p = vec3(local.x, local.y, arc * 85.0);
      p = vec3(p.x * cy + p.z * sy, p.y, -p.x * sy + p.z * cy);
      p = vec3(p.x, p.y * cx - p.z * sx, p.y * sx + p.z * cx);
      normal = normalize(vec3(-sy, sx, 1.0));
      return p;
    }
  `,
  pageCurl: `
    vec3 applyVertexEffect(vec2 aPos, vec2 local, vec2 size, vec2 vel, float mixVal, float time, float effect, out vec3 normal) {
      float arc = sin(clamp(mixVal, 0.0, 1.0) * 3.14159265) * effect;
      float angle = aPos.x * 3.14159265 * 0.85 * arc;
      float radius = size.x * 0.35 + 1.0;
      vec3 p = vec3(local.x, local.y, 0.0);
      p.z += sin(angle) * radius * arc;
      p.x -= (1.0 - cos(angle)) * radius * 0.45 * arc;
      p.y += sin(aPos.x * 3.14159265) * 18.0 * arc;
      normal = normalize(vec3(-sin(angle), 0.15 * arc, cos(angle)));
      return p;
    }
  `,
  shatter: `
    vec3 applyVertexEffect(vec2 aPos, vec2 local, vec2 size, vec2 vel, float mixVal, float time, float effect, out vec3 normal) {
      float arc = sin(clamp(mixVal, 0.0, 1.0) * 3.14159265) * effect;
      vec2 cell = floor(aPos * 8.0);
      float rnd = fract(sin(dot(cell, vec2(127.1, 311.7))) * 43758.5453);
      float rnd2 = fract(sin(dot(cell, vec2(269.5, 183.3))) * 43758.5453);
      vec2 burst = (vec2(rnd, rnd2) - 0.5) * 150.0 * arc;
      float z = (rnd - 0.3) * 170.0 * arc;
      normal = normalize(vec3((rnd - 0.5) * arc, (rnd2 - 0.5) * arc, 1.0));
      return vec3(local + burst, z);
    }
  `,
  rubberBand: `
    vec3 applyVertexEffect(vec2 aPos, vec2 local, vec2 size, vec2 vel, float mixVal, float time, float effect, out vec3 normal) {
      float sx = 1.0 + (clamp(abs(vel.x) * 0.00035, 0.0, 0.45) - clamp(abs(vel.y) * 0.00018, 0.0, 0.25)) * effect;
      float sy = 1.0 + (clamp(abs(vel.y) * 0.00035, 0.0, 0.45) - clamp(abs(vel.x) * 0.00018, 0.0, 0.25)) * effect;
      normal = vec3(0.0, 0.0, 1.0);
      return vec3(local.x * sx, local.y * sy, 0.0);
    }
  `,
};

export const FRAGMENT_PRESETS = {
  none: `
    vec4 applyFragmentEffect(sampler2D tFrom, sampler2D tTo, vec2 uv, vec3 normal, vec2 vel, float mixVal, float time, float sdf, float effect) {
      return sampleBase(tFrom, tTo, uv, vel, mixVal);
    }
  `,
  liquidGlass: `
    // Inspired by glincker/glinui: optical squircle edge refraction + top glass rim highlight
    vec4 applyFragmentEffect(sampler2D tFrom, sampler2D tTo, vec2 uv, vec3 normal, vec2 vel, float mixVal, float time, float sdf, float effect) {
      float edgeBand = smoothstep(-18.0, 0.0, sdf);
      vec2 refractDir = normalize(uv - 0.5 + 0.0001);
      vec2 refractUv = clamp(uv - refractDir * edgeBand * 0.018 * effect, 0.0, 1.0);
      vec4 base = sampleBase(tFrom, tTo, refractUv, vel, mixVal);

      // Top refraction highlight (--glass-refraction-top) smoothly decays with effect -> 0 at rest
      float topHighlight = smoothstep(0.25, 0.0, uv.y) * smoothstep(-3.5, 0.0, sdf);
      vec3 lightDir = normalize(vec3(0.4 + sin(time * 0.7) * 0.2, -0.5, 1.2));
      float spec = pow(max(dot(normalize(normal), lightDir), 0.0), 20.0);
      float speedBoost = clamp(length(vel) * 0.00055, 0.0, 0.7);
      vec3 sheen = vec3(1.0) * (topHighlight * 0.28 + spec * (0.1 + speedBoost * 0.35)) * effect;
      return vec4(base.rgb + sheen * base.a, base.a);
    }
  `,
  glassSheen: `
    vec4 applyFragmentEffect(sampler2D tFrom, sampler2D tTo, vec2 uv, vec3 normal, vec2 vel, float mixVal, float time, float sdf, float effect) {
      vec4 base = sampleBase(tFrom, tTo, uv, vel, mixVal);
      vec3 lightDir = normalize(vec3(0.45 + sin(time * 0.8) * 0.25, -0.5, 1.2));
      float spec = pow(max(dot(normalize(normal), lightDir), 0.0), 22.0);
      float speedBoost = clamp(length(vel) * 0.0006, 0.0, 0.8);
      return vec4(base.rgb + vec3(1.0) * spec * (0.12 + speedBoost * 0.32) * effect * base.a, base.a);
    }
  `,
  dissolve: `
    vec4 applyFragmentEffect(sampler2D tFrom, sampler2D tTo, vec2 uv, vec3 normal, vec2 vel, float mixVal, float time, float sdf, float effect) {
      vec4 cFrom = sampleTex(tFrom, uv, vel);
      vec4 cTo   = sampleTex(tTo,   uv, vel);
      float n = fbm(uv * 7.0 + time * 0.5);
      float edge = mixVal * 1.3 - 0.15;
      float mask = smoothstep(edge - 0.08, edge + 0.08, n);
      vec4 base = mix(cTo, cFrom, mask);
      float glowBand = smoothstep(0.11, 0.0, abs(n - edge)) * sin(clamp(mixVal, 0.0, 1.0) * 3.14159265) * effect;
      vec3 energy = mix(vec3(0.08, 0.08, 0.10), vec3(0.35, 0.55, 0.95), uv.x);
      return vec4(mix(base.rgb, energy * base.a, glowBand * 0.85), base.a);
    }
  `,
  glitch: `
    vec4 applyFragmentEffect(sampler2D tFrom, sampler2D tTo, vec2 uv, vec3 normal, vec2 vel, float mixVal, float time, float sdf, float effect) {
      float arc = (sin(clamp(mixVal, 0.0, 1.0) * 3.14159265) + clamp(length(vel) * 0.00035, 0.0, 0.55)) * effect;
      float slice = floor(uv.y * 24.0);
      float jitter = (hash(vec2(slice, floor(time * 24.0))) - 0.5) * 0.075 * arc;
      vec2 gUv = vec2(clamp(uv.x + jitter, 0.0, 1.0), uv.y);
      return sampleBase(tFrom, tTo, gUv, vel, mixVal);
    }
  `,
  refraction: `
    vec4 applyFragmentEffect(sampler2D tFrom, sampler2D tTo, vec2 uv, vec3 normal, vec2 vel, float mixVal, float time, float sdf, float effect) {
      float arc = (sin(clamp(mixVal, 0.0, 1.0) * 3.14159265) + clamp(length(vel) * 0.0003, 0.0, 0.45)) * effect;
      vec2 nrm = vec2(
        sin(uv.y * 14.0 + time * 4.0) * 0.02 * arc,
        cos(uv.x * 12.0 - time * 3.5) * 0.02 * arc
      );
      vec4 cFrom = sampleTex(tFrom, clamp(uv + nrm, 0.0, 1.0), vel);
      vec4 cTo   = sampleTex(tTo,   clamp(uv - nrm, 0.0, 1.0), vel);
      vec4 col = mix(cFrom, cTo, smoothstep(0.0, 1.0, mixVal));
      float rim = pow(1.0 - abs(dot(normalize(normal), vec3(0.0, 0.0, 1.0))), 2.0) * effect;
      return vec4(col.rgb + vec3(0.85, 0.92, 1.0) * rim * 0.32 * col.a, col.a);
    }
  `,
  holo: `
    vec4 applyFragmentEffect(sampler2D tFrom, sampler2D tTo, vec2 uv, vec3 normal, vec2 vel, float mixVal, float time, float sdf, float effect) {
      vec4 base = sampleBase(tFrom, tTo, uv, vel, mixVal);
      vec3 lightDir = normalize(vec3(sin(time * 1.4), cos(time * 1.1), 1.2));
      float spec = pow(max(dot(normalize(normal), lightDir), 0.0), 14.0);
      float speedBoost = clamp(length(vel) * 0.0006, 0.0, 0.9);
      vec3 rainbow = 0.5 + 0.5 * cos(6.2831 * (uv.x + uv.y + time * 0.25 + vec3(0.0, 0.33, 0.67)));
      return vec4(base.rgb + rainbow * spec * (0.16 + speedBoost * 0.45) * effect * base.a, base.a);
    }
  `,
  ripple: `
    vec4 applyFragmentEffect(sampler2D tFrom, sampler2D tTo, vec2 uv, vec3 normal, vec2 vel, float mixVal, float time, float sdf, float effect) {
      float arc = sin(clamp(mixVal, 0.0, 1.0) * 3.14159265) * effect;
      vec2 centered = uv - 0.5;
      float dist = length(centered);
      float wave = sin(dist * 26.0 - mixVal * 11.0) * 0.024 * arc;
      vec2 rUv = clamp(uv + normalize(centered + 0.0001) * wave, 0.0, 1.0);
      vec4 col = sampleBase(tFrom, tTo, rUv, vel, mixVal);
      float ring = smoothstep(0.07, 0.0, abs(dist - mixVal * 0.85)) * arc;
      return vec4(col.rgb + vec3(0.95, 0.98, 1.0) * ring * 0.35 * col.a, col.a);
    }
  `,
};

const sdRoundedBox = `
      // Exact analytical rounded-box SDF in CSS pixels (zero border-radius scrims)
      float sdRoundedBox(vec2 p, vec2 b, float r) {
        vec2 q = abs(p) - b + vec2(r);
        return min(max(q.x, q.y), 0.0) + length(max(q, 0.0)) - r;
      }
      // rc = tl, tr, br, bl; each pixel takes the corner of its own quadrant
      float cornerAt(vec2 p, vec4 rc) {
        return p.x < 0.0 ? (p.y < 0.0 ? rc.x : rc.w) : (p.y < 0.0 ? rc.y : rc.z);
      }
`;

const cardMask = `
        vec2 halfSize = uRect.zw * 0.5;
        vec2 localPx = (vUv - 0.5) * uRect.zw;
        vec4 rc = min(uCorners, vec4(min(halfSize.x, halfSize.y)));
        float sdf = sdRoundedBox(localPx, halfSize, cornerAt(localPx, rc));

        // Crisp physical-pixel anti-aliased analytical corner mask
        float aa = max(fwidth(sdf) * 0.65, 0.25);
        float mask = 1.0 - smoothstep(-aa, aa, sdf);
`;

const dropShadow = `
        vec4 shadowCol = vec4(0.0);
        if (uShadowColor.a > 0.001 && mask < 0.999) {
          vec2 shadowHalf = max(vec2(0.0), halfSize + vec2(uShadowGeom.w));
          // The offset shadow has its own quadrants, not the card's
          float shadowR = max(0.0, cornerAt(localPx - uShadowGeom.xy, rc) + uShadowGeom.w);
          float shadowSdf = sdRoundedBox(localPx - uShadowGeom.xy, shadowHalf, shadowR);
          float blur = max(0.5, uShadowGeom.z);
          float sigma = max(0.5, blur * 0.5);
          float z = clamp(shadowSdf / sigma, -8.0, 8.0);
          float cdf = 1.0 / (1.0 + exp(1.702 * z));
          float edgeFade = 1.0 - smoothstep(blur * 1.15, blur * 1.55, shadowSdf);
          float sa = uShadowColor.a * cdf * edgeFade * (1.0 - mask);
          shadowCol = vec4(uShadowColor.rgb * sa, sa);
        }
`;

// The glass layer's own programs, not public presets. A preset program
// declares every uniform, and the driver keeps each one a snippet is handed,
// used or not. These declare only what they read, so the layer sets less per
// draw. Measurements: docs/pipeline-lab.md.
const flatVertex = (pad) => `#version 300 es
      in vec2 aPos;
      uniform vec2 uResolution;
      uniform vec4 uRect;
      uniform vec2 uTurn;
      ${pad ? "uniform float uShadowPad;" : ""}
      out vec2 vUv;
      void main() {
        vec2 local = (aPos - 0.5) * (uRect.zw${pad ? " + vec2(uShadowPad * 2.0)" : ""});
        vUv = local / max(uRect.zw, vec2(1.0)) + 0.5;
        // uTurn = (cos - 1, sin) of the box's CSS rotation (clockwise, y down),
        // so the unset default (0, 0) is no rotation
        float tc = uTurn.x + 1.0;
        local = vec2(local.x * tc - local.y * uTurn.y, local.x * uTurn.y + local.y * tc);
        vec2 clip = (uRect.xy + uRect.zw * 0.5 + local) / uResolution * 2.0 - 1.0;
        gl_Position = vec4(clip.x, -clip.y, 0.0, 1.0);
      }
`;

const material = (uniforms, body) => `#version 300 es
      precision highp float;
      in vec2 vUv;
      uniform vec4 uRect;
      uniform vec4 uCorners;
      uniform float uOpacity;
      ${uniforms}
      out vec4 fragColor;
      ${sdRoundedBox}
      void main() {
        ${cardMask}
        ${body}
        if (outCol.a <= 0.001) discard;
        fragColor = outCol;
      }
`;

const INTERNAL = {
  // One snapshot under the rounded mask: what any stock preset draws at
  // effect 0 with no shadow and no crossfade.
  plain: {
    vsSource: flatVertex(false),
    fsSource: material("uniform sampler2D uTexTo;", `
        vec4 outCol = texture(uTexTo, vUv) * mask * uOpacity;`),
  },
  // A preserved resize. The root's snapshot would already contain rounded
  // corners, so its solid frame comes from the live SDF and samples nothing.
  preserveFrame: {
    vsSource: flatVertex(true),
    fsSource: material("uniform vec4 uParams[2];\n      uniform vec4 uShadowGeom;\n      uniform vec4 uShadowColor;", `
        float edge = uParams[0].w <= 0.0 ? 0.0 : smoothstep(-aa, aa, sdf + uParams[0].w);
        vec4 cardCol = vec4(mix(uParams[0].rgb, uParams[1].rgb, edge), 1.0) * mask;
        ${dropShadow}
        vec4 outCol = (cardCol + shadowCol) * uOpacity;`),
  },
  // Each nested drawable, clipped against the frame's padding edge.
  preserveChild: {
    vsSource: flatVertex(false),
    fsSource: material("uniform sampler2D uTexTo;\n      uniform vec4 uParams[2];", `
        // Clamped as the preset path clamps it: fwidth() at the quad's own
        // edge reads a neighbour outside it, where vUv runs past 0..1
        vec2 uv = clamp(vUv, 0.0, 1.0);
        float clip = 1.0;
        if (uParams[0].z > 0.0) {
          vec2 clipHalf = uParams[0].zw * 0.5;
          float d = sdRoundedBox(uv * uRect.zw - uParams[0].xy - clipHalf, clipHalf, uParams[1].x);
          float edge = max(fwidth(d) * 0.65, 0.25);
          clip = 1.0 - smoothstep(-edge, edge, d);
        }
        if (uParams[1].y > 0.0) {
          vec2 texel = 0.5 / vec2(textureSize(uTexTo, 0));
          uv = clamp(uv * uParams[1].yz, texel, uParams[1].yz - texel);
        }
        vec4 outCol = texture(uTexTo, uv) * clip * mask * uOpacity;`),
  },
};

// Stock presets scale every displacement, highlight and blur tap by `effect`.
// A preset added or replaced by the page promises nothing of the kind.
const stockVertex = { ...VERTEX_PRESETS };
const stockFragment = { ...FRAGMENT_PRESETS };

export class ShaderPipeline {
  constructor(gl, { singleTexture = false } = {}) {
    this.gl = gl;
    this.singleTexture = singleTexture;
    this.goo = new Goo(this);
    this.cache = new Map();
    this.parallelExt = gl.getExtension("KHR_parallel_shader_compile");
    // Stands in for programs that still compile. Only started here: asking for
    // its link status now would block the page until the driver is done.
    this._fallbackEntry = this._startAsyncCompile("none", "none");
    this._disposed = false;
  }

  prewarm(pairs) {
    const queue = [...pairs];
    const schedule = (fn) => {
      if ("requestIdleCallback" in window) {
        requestIdleCallback(fn, { timeout: 500 });
      } else {
        setTimeout(() => fn(null), 16);
      }
    };

    const finalizePending = (deadline) => {
      if (this._disposed) return;
      let stillPending = false;
      let finalizedThisSlice = 0;
      for (const entry of this.cache.values()) {
        if (entry.ready) continue;
        if (
          !this.parallelExt ||
          this.gl.getProgramParameter(entry.program, this.parallelExt.COMPLETION_STATUS_KHR)
        ) {
          this._finalizeEntry(entry);
          finalizedThisSlice++;
          // Without requestIdleCallback (Safari), finalize at most 2 per timer slice to avoid frame spikes
          if (!deadline && finalizedThisSlice >= 2) {
            stillPending = true;
            break;
          }
        } else {
          stillPending = true;
        }
        if (deadline && deadline.timeRemaining() <= 2) {
          stillPending = true;
          break;
        }
      }
      if (stillPending) schedule(finalizePending);
    };

    const step = (deadline) => {
      if (this._disposed) return;
      let startedThisSlice = 0;
      while (queue.length > 0 && (deadline ? deadline.timeRemaining() > 4 : startedThisSlice < 1)) {
        const next = queue.shift();
        const key = typeof next === "string" ? next : `${next[0]}::${next[1]}`;
        if (!this.cache.has(key)) {
          if (next === key) this._link(key, INTERNAL[key]);
          else this._startAsyncCompile(next[0], next[1]);
          startedThisSlice++;
        }
      }
      if (queue.length > 0) {
        schedule(step);
      } else {
        schedule(finalizePending);
      }
    };
    schedule(step);
  }

  getProgram(vertexPreset = "cloth", fragmentPreset = "liquidGlass") {
    const key = `${vertexPreset}::${fragmentPreset}`;
    let entry = this.cache.get(key);

    if (!entry) {
      entry = this.parallelExt
        ? this._startAsyncCompile(vertexPreset, fragmentPreset)
        : this._createProgramSync(vertexPreset, fragmentPreset);
    }

    if (entry.ready) return entry;

    if (this.parallelExt && this.gl.getProgramParameter(entry.program, this.parallelExt.COMPLETION_STATUS_KHR)) {
      this._finalizeEntry(entry);
      return entry;
    }

    return this._getFallback();
  }

  /** The flat program, waiting for it to link if a draw comes before that. */
  _getFallback() {
    if (!this._fallbackEntry.ready) this._finalizeEntry(this._fallbackEntry);
    return this._fallbackEntry;
  }

  /**
   * The glass layer's own programs: "plain", "preserveFrame", "preserveChild".
   * While "plain" links, the ordinary flat program stands in and draws the
   * same pixels. The preserve pair has no stand-in (the fallback samples a
   * texture and the analytical frame has none), so it links on first use.
   */
  getInternal(name) {
    let entry = this.cache.get(name);
    if (!entry) entry = this._link(name, INTERNAL[name]);
    if (entry.ready) return entry;

    if (name !== "plain" || !this.parallelExt ||
        this.gl.getProgramParameter(entry.program, this.parallelExt.COMPLETION_STATUS_KHR)) {
      this._finalizeEntry(entry);
      return entry;
    }

    return this._getFallback();
  }

  /**
   * True when a draw with no shadow and no crossfade comes out the same on
   * the "plain" program: any stock pair at effect 0, or the flat pair while
   * motion blur is below the shader's own cutoff.
   */
  drawsPlain(vertexPreset, fragmentPreset, effect, motionBlur) {
    const vertex = VERTEX_PRESETS[vertexPreset];
    const fragment = FRAGMENT_PRESETS[fragmentPreset];
    if (!vertex || !fragment || vertex !== stockVertex[vertexPreset] || fragment !== stockFragment[fragmentPreset]) return false;
    return effect === 0 || (vertex === flat && fragment === stockFragment.none && motionBlur * effect <= 0.01);
  }

  _buildSources(vertexPreset, fragmentPreset) {
    const vSnippet = VERTEX_PRESETS[vertexPreset] || VERTEX_PRESETS.none;
    const fSnippet = FRAGMENT_PRESETS[fragmentPreset] || FRAGMENT_PRESETS.none;

    const vsSource = `#version 300 es
      in vec2 aPos;
      uniform vec2 uResolution;
      uniform vec4 uRect;
      uniform vec2 uVel;
      uniform float uMix;
      uniform float uTime;
      uniform vec4 uParams[2];
      uniform float uEffect;
      uniform float uShadowPad;
      uniform vec2 uTurn;
      out vec2 vUv;
      out vec3 vNormal;

      ${vSnippet}

      void main() {
        vec2 center = uRect.xy + uRect.zw * 0.5;
        vec2 safeSize = max(uRect.zw, vec2(1.0));
        vec2 paddedSize = uRect.zw + vec2(uShadowPad * 2.0);
        vec2 local = (aPos - 0.5) * paddedSize;
        vUv = (local / safeSize) + 0.5;
        vec2 effectPos = clamp(vUv, 0.0, 1.0);

        vec3 n = vec3(0.0, 0.0, 1.0);
        vec3 p = applyVertexEffect(effectPos, local, uRect.zw, uVel, uMix, uTime, uEffect, n);
        vNormal = n;

        float fov = 950.0;
        float perspective = fov / max(100.0, fov - p.z);
        vec2 q = p.xy * perspective;
        float tc = uTurn.x + 1.0; // (cos - 1, sin): unset (0, 0) is no rotation
        vec2 screenPx = center + vec2(q.x * tc - q.y * uTurn.y, q.x * uTurn.y + q.y * tc);
        vec2 clip = (screenPx / uResolution) * 2.0 - 1.0;
        gl_Position = vec4(clip.x, -clip.y, 0.0, 1.0);
      }
    `;

    const fsSource = `#version 300 es
      precision highp float;
      in vec2 vUv;
      in vec3 vNormal;
      uniform sampler2D uTexFrom;
      uniform sampler2D uTexTo;
      uniform vec4 uRect;
      uniform vec2 uVel;
      uniform float uMix;
      uniform float uTime;
      uniform float uRadius;
      uniform vec4 uCorners;
      uniform float uMotionBlur;
      uniform vec4 uParams[2];
      uniform float uEffect;
      uniform float uOpacity;
      uniform vec4 uShadowGeom;
      uniform vec4 uShadowColor;
      out vec4 fragColor;

      float hash(vec2 p) {
        return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
      }
      float noise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        return mix(
          mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x),
          mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x),
          f.y
        );
      }
      float fbm(vec2 p) {
        return noise(p) * 0.65 + noise(p * 2.15) * 0.35;
      }

      ${sdRoundedBox}

      // 9-tap directional velocity motion blur controlled by uMotionBlur slider
      vec4 sampleTex(sampler2D tex, vec2 uv, vec2 vel) {
        float blurScale = uMotionBlur * uEffect;
        if (blurScale <= 0.01) {
          return texture(tex, clamp(uv, 0.0, 1.0));
        }
        vec2 dir = clamp((vel / max(uRect.zw, vec2(1.0))) * 0.045 * blurScale, -0.14, 0.14);
        if (length(dir * uRect.zw) < 0.75) {
          return texture(tex, clamp(uv, 0.0, 1.0));
        }
        vec4 acc = vec4(0.0);
        for (int i = -2; i <= 2; i++) {
          vec2 o = dir * (float(i) / 2.0);
          acc += texture(tex, clamp(uv + o, 0.0, 1.0));
        }
        return acc / 5.0;
      }

      vec4 sampleBase(sampler2D tFrom, sampler2D tTo, vec2 uv, vec2 vel, float mixVal) {
        // One call per texture: the compiler inlines every call, blur taps and all,
        // so a return for each end of the mix made programs slower to compile. The
        // one kept is for a landed mix, which must not pay for the other texture.
        vec4 cTo = sampleTex(tTo, uv, vel);
        if (mixVal >= 0.995) return cTo;
        return mix(sampleTex(tFrom, uv, vel), cTo, mixVal <= 0.005 ? 0.0 : smoothstep(0.0, 1.0, mixVal));
      }

      ${fSnippet}

      void main() {
        ${cardMask}

        vec4 cardCol = vec4(0.0);
        if (mask > 0.001) {
          vec4 col = applyFragmentEffect(uTexFrom, uTexTo, clamp(vUv, 0.0, 1.0), vNormal, uVel, uMix, uTime, sdf, uEffect);
          cardCol = col * mask;
        }

        ${dropShadow}
        vec4 outCol = (cardCol + shadowCol) * uOpacity;
        if (outCol.a <= 0.001) discard;
        fragColor = outCol;
      }
    `;

    return { vsSource, fsSource };
  }

  getGooProgram() {
    let entry = this.cache.get("goo");
    if (!entry) {
      entry = this._link("goo", gooSources);
      // Goo always joins two different snapshots, even on a live surface.
      this._finalizeEntry(entry, false);
      for (const name of ["uBoxA", "uBoxB", "uRadii", "uDistance"]) {
        entry.loc[name] = this.gl.getUniformLocation(entry.program, name);
      }
    }
    return entry;
  }

  _startAsyncCompile(vertexPreset, fragmentPreset) {
    return this._link(`${vertexPreset}::${fragmentPreset}`, this._buildSources(vertexPreset, fragmentPreset));
  }

  _link(key, { vsSource, fsSource }) {
    const gl = this.gl;

    const vs = gl.createShader(gl.VERTEX_SHADER);
    gl.shaderSource(vs, vsSource);
    gl.compileShader(vs);

    const fs = gl.createShader(gl.FRAGMENT_SHADER);
    gl.shaderSource(fs, fsSource);
    gl.compileShader(fs);

    const program = gl.createProgram();
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);

    const entry = { program, vs, fs, ready: false, loc: null };
    this.cache.set(key, entry);
    return entry;
  }

  _finalizeEntry(entry, singleTexture = this.singleTexture) {
    const gl = this.gl;
    // A lost context reports every program as unlinked: that is not a shader error
    if (!gl.getProgramParameter(entry.program, gl.LINK_STATUS) && !gl.isContextLost()) {
      throw new Error(`GlFlip Shader Link Error:\n${gl.getProgramInfoLog(entry.program)}`);
    }
    gl.deleteShader(entry.vs);
    gl.deleteShader(entry.fs);
    entry.vs = null;
    entry.fs = null;
    entry.loc = {
      aPos: gl.getAttribLocation(entry.program, "aPos"),
      uResolution: gl.getUniformLocation(entry.program, "uResolution"),
      uRect: gl.getUniformLocation(entry.program, "uRect"),
      uVel: gl.getUniformLocation(entry.program, "uVel"),
      uMix: gl.getUniformLocation(entry.program, "uMix"),
      uTime: gl.getUniformLocation(entry.program, "uTime"),
      uRadius: gl.getUniformLocation(entry.program, "uRadius"),
      uCorners: gl.getUniformLocation(entry.program, "uCorners"),
      uTurn: gl.getUniformLocation(entry.program, "uTurn"),
      uMotionBlur: gl.getUniformLocation(entry.program, "uMotionBlur"),
      uParams: gl.getUniformLocation(entry.program, "uParams"),
      uEffect: gl.getUniformLocation(entry.program, "uEffect"),
      uOpacity: gl.getUniformLocation(entry.program, "uOpacity"),
      uShadowPad: gl.getUniformLocation(entry.program, "uShadowPad"),
      uShadowGeom: gl.getUniformLocation(entry.program, "uShadowGeom"),
      uShadowColor: gl.getUniformLocation(entry.program, "uShadowColor"),
      uTexFrom: gl.getUniformLocation(entry.program, "uTexFrom"),
      uTexTo: gl.getUniformLocation(entry.program, "uTexTo"),
    };
    // Bind immutable sampler units once on program link (avoids 2 uniform1i calls per draw)
    gl.useProgram(entry.program);
    if (entry.loc.uTexFrom !== null) gl.uniform1i(entry.loc.uTexFrom, singleTexture ? 1 : 0);
    if (entry.loc.uTexTo !== null) gl.uniform1i(entry.loc.uTexTo, 1);
    // Per-program uniform shadow state for skipping redundant GL uniform writes
    entry.state = {
      resW: -1, resH: -1,
      time: NaN,
      blur: NaN,
      vx: NaN, vy: NaN,
      mix: NaN,
      radius: NaN,
      c0: NaN, c1: NaN, c2: NaN, c3: NaN,
      turn: NaN,
      effect: NaN,
      opacity: NaN,
      shadow: null,
    };
    entry.ready = true;
  }

  _createProgramSync(vertexPreset, fragmentPreset) {
    const entry = this._startAsyncCompile(vertexPreset, fragmentPreset);
    this._finalizeEntry(entry);
    return entry;
  }

  getStats() {
    let readyCount = 0;
    for (const e of this.cache.values()) if (e.ready) readyCount++;
    return {
      cachedPrograms: this.cache.size,
      readyPrograms: readyCount,
      parallelCompile: Boolean(this.parallelExt),
    };
  }

  dispose() {
    this._disposed = true;
    for (const entry of this.cache.values()) {
      if (entry.vs) this.gl.deleteShader(entry.vs);
      if (entry.fs) this.gl.deleteShader(entry.fs);
      this.gl.deleteProgram(entry.program);
    }
    this.cache.clear();
  }
}
