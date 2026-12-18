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

export const SHADER_FLAGS = {
  NONE: 0,
  BLUR: 1,
  CROSSFADE: 2,
  SHADOW: 4,
  ALL: 7,
};

export const BUILTIN_VERTICES = new Set(Object.keys(VERTEX_PRESETS));
export const BUILTIN_FRAGMENTS = new Set([
  ...Object.keys(FRAGMENT_PRESETS),
  "preserve",
  "preserveFrame",
  "preserveChild",
]);

// Declarative GLSL chunks injected only into shader variants that reference them
// (borrows the chunk-injection pattern from mini-gl's miniChunks).
const CHUNKS = {
  hash: `
      float hash(vec2 p) {
        return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
      }`,
  fbm: `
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
      }`,
  sdRoundedBox: `
      // Exact analytical rounded-box SDF in CSS pixels (zero border-radius scrims)
      float sdRoundedBox(vec2 p, vec2 b, float r) {
        vec2 q = abs(p) - b + vec2(r);
        return min(max(q.x, q.y), 0.0) + length(max(q, 0.0)) - r;
      }`,
  sampleBlur: `
      // 5-tap directional velocity motion blur controlled by uMotionBlur slider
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
      }`,
  sampleSimple: `
      vec4 sampleTex(sampler2D tex, vec2 uv, vec2 vel) {
        return texture(tex, clamp(uv, 0.0, 1.0));
      }`,
  sampleBaseCrossfade: `
      vec4 sampleBase(sampler2D tFrom, sampler2D tTo, vec2 uv, vec2 vel, float mixVal) {
        if (mixVal >= 0.995) return sampleTex(tTo, uv, vel);
        if (mixVal <= 0.005) return sampleTex(tFrom, uv, vel);
        return mix(sampleTex(tFrom, uv, vel), sampleTex(tTo, uv, vel), smoothstep(0.0, 1.0, mixVal));
      }`,
  sampleBaseSingle: `
      vec4 sampleBase(sampler2D tTo, vec2 uv, vec2 vel) {
        return sampleTex(tTo, uv, vel);
      }`,
};

const FRAG_META = {
  none: { needsNormal: false, needsHash: false, needsFbm: false, needsDualTex: false },
  liquidGlass: { needsNormal: true, needsHash: false, needsFbm: false, needsDualTex: false },
  glassSheen: { needsNormal: true, needsHash: false, needsFbm: false, needsDualTex: false },
  dissolve: { needsNormal: false, needsHash: true, needsFbm: true, needsDualTex: true },
  glitch: { needsNormal: false, needsHash: true, needsFbm: false, needsDualTex: false },
  refraction: { needsNormal: true, needsHash: false, needsFbm: false, needsDualTex: true },
  holo: { needsNormal: true, needsHash: false, needsFbm: false, needsDualTex: false },
  ripple: { needsNormal: false, needsHash: false, needsFbm: false, needsDualTex: false },
  preserve: { needsNormal: false, needsHash: false, needsFbm: false, needsDualTex: false },
  preserveFrame: { needsNormal: false, needsHash: false, needsFbm: false, needsDualTex: false },
  preserveChild: { needsNormal: false, needsHash: false, needsFbm: false, needsDualTex: false },
};

// Internal material, not a public fragment preset. The root's snapshot would
// already contain rounded corners. Draw its solid frame from the live SDF and
// sample each nested drawable separately, clipping against the padding edge.
const preserve = `
  vec4 applyFragmentEffect(sampler2D a, sampler2D b, vec2 uv, vec3 n, vec2 v, float t, float time, float sdf, float fx) {
    if (uParams[1].w > 0.) {
      float width = uParams[0].w;
      float aa = max(fwidth(sdf) * .65, .25);
      float edge = width <= 0. ? 0. : smoothstep(-aa, aa, sdf + width);
      return vec4(mix(uParams[0].rgb, uParams[1].rgb, edge), 1.);
    }
    float mask = 1.;
    if (uParams[0].z > 0.) {
      vec2 halfSize = uParams[0].zw * .5;
      vec2 local = uv * uRect.zw - uParams[0].xy - halfSize;
      float clip = sdRoundedBox(local, halfSize, uParams[1].x);
      float aa = max(fwidth(clip) * .65, .25);
      mask = 1. - smoothstep(-aa, aa, clip);
    }
    if (uParams[1].y > 0.) {
      vec2 texel = .5 / vec2(textureSize(b, 0));
      uv = clamp(uv * uParams[1].yz, texel, uParams[1].yz - texel);
    }
    return texture(b, uv) * mask;
  }
`;

export class ShaderPipeline {
  constructor(gl, { singleTexture = false, specialize = true } = {}) {
    this.gl = gl;
    this.singleTexture = singleTexture;
    this.specialize = specialize;
    this.goo = new Goo(this);
    this.cache = new Map();
    // Nested lookup table (vertex -> fragment -> flags -> entry) for zero-allocation hot-path lookups
    this._fastCache = new Map();
    this.parallelExt = gl.getExtension("KHR_parallel_shader_compile");
    this._fallbackEntry = this._createProgramSync("none", "none", SHADER_FLAGS.NONE);
    this._disposed = false;
  }

  _cacheKey(vertexPreset, fragmentPreset, flags) {
    return this.specialize
      ? `${vertexPreset}::${fragmentPreset}::${flags}`
      : `${vertexPreset}::${fragmentPreset}`;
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
        const [v, f, fl = SHADER_FLAGS.NONE] = queue.shift();
        const key = this._cacheKey(v, f, fl);
        if (!this.cache.has(key)) {
          this._startAsyncCompile(v, f, fl);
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

  getProgram(vertexPreset = "cloth", fragmentPreset = "liquidGlass", flags = SHADER_FLAGS.ALL) {
    const isCustom = !BUILTIN_VERTICES.has(vertexPreset) || !BUILTIN_FRAGMENTS.has(fragmentPreset);
    const effFlags = this.specialize && !isCustom ? flags : SHADER_FLAGS.ALL;
    let fMap = this._fastCache.get(vertexPreset);
    let arr = fMap?.get(fragmentPreset);
    let entry = arr?.[effFlags];

    if (!entry) {
      const key = this._cacheKey(vertexPreset, fragmentPreset, effFlags);
      entry = this.cache.get(key);
      if (!entry) {
        entry = this.parallelExt
          ? this._startAsyncCompile(vertexPreset, fragmentPreset, effFlags)
          : this._createProgramSync(vertexPreset, fragmentPreset, effFlags);
      }
      if (!fMap) { fMap = new Map(); this._fastCache.set(vertexPreset, fMap); }
      if (!arr) { arr = new Array(8); fMap.set(fragmentPreset, arr); }
      arr[effFlags] = entry;
    }

    if (entry.ready) return entry;

    // The ordinary fallback samples a texture. The analytical frame has none.
    if (fragmentPreset === "preserve" || fragmentPreset === "preserveFrame" || fragmentPreset === "preserveChild" ||
        (this.parallelExt && this.gl.getProgramParameter(entry.program, this.parallelExt.COMPLETION_STATUS_KHR))) {
      this._finalizeEntry(entry);
      return entry;
    }

    return this._fallbackEntry;
  }

  _buildSources(vertexPreset, fragmentPreset, flags = SHADER_FLAGS.ALL) {
    if (!this.specialize) return this._buildMonolithicSources(vertexPreset, fragmentPreset);

    const vSnippetRaw = VERTEX_PRESETS[vertexPreset];
    const fSnippetRaw = fragmentPreset === "preserve"
      ? preserve
      : FRAGMENT_PRESETS[fragmentPreset];
    const isCustomV = !BUILTIN_VERTICES.has(vertexPreset) && Boolean(vSnippetRaw);
    const isCustomF = !BUILTIN_FRAGMENTS.has(fragmentPreset) && Boolean(fSnippetRaw);

    const meta = FRAG_META[fragmentPreset] || {
      needsNormal: true,
      needsHash: /\b(hash|noise|fbm)\s*\(/.test(fSnippetRaw || ""),
      needsFbm: /\b(noise|fbm)\s*\(/.test(fSnippetRaw || ""),
      needsDualTex: /\bsampleTex\s*\(\s*tFrom\b/.test(fSnippetRaw || ""),
    };
    const vNeedsParams = isCustomV && /\buParams\b/.test(vSnippetRaw);
    const fNeedsParams = fragmentPreset === "preserve" || (isCustomF && /\buParams\b/.test(fSnippetRaw));

    const isFlatV = vertexPreset === "none" || vertexPreset === "goo" || !vSnippetRaw;
    const hasBlur = Boolean(flags & SHADER_FLAGS.BLUR) && fragmentPreset !== "preserveFrame" && fragmentPreset !== "preserveChild";
    const hasShadow = Boolean(flags & SHADER_FLAGS.SHADOW) && fragmentPreset !== "preserveChild";
    const hasCrossfade = !this.singleTexture && (Boolean(flags & SHADER_FLAGS.CROSSFADE) || meta.needsDualTex) &&
      fragmentPreset !== "preserveFrame" && fragmentPreset !== "preserveChild";
    const needsDualArg = hasCrossfade || (this.singleTexture && meta.needsDualTex);
    const passNormal = meta.needsNormal && !isFlatV;

    // ── Vertex shader: minimal flat path vs deformed preset path ──
    let vsSource;
    if (isFlatV) {
      vsSource = `#version 300 es
      in vec2 aPos;
      uniform vec2 uResolution;
      uniform vec4 uRect;
      ${hasShadow ? "uniform float uShadowPad;" : ""}
      out vec2 vUv;
      void main() {
        ${hasShadow ? `
        vec2 center = uRect.xy + uRect.zw * 0.5;
        vec2 safeSize = max(uRect.zw, vec2(1.0));
        vec2 local = (aPos - 0.5) * (uRect.zw + vec2(uShadowPad * 2.0));
        vUv = (local / safeSize) + 0.5;
        vec2 screenPx = center + local;
        ` : `
        vUv = aPos;
        vec2 screenPx = uRect.xy + aPos * uRect.zw;
        `}
        vec2 clip = (screenPx / uResolution) * 2.0 - 1.0;
        gl_Position = vec4(clip.x, -clip.y, 0.0, 1.0);
      }
      `;
    } else {
      const vSnippet = vSnippetRaw;
      vsSource = `#version 300 es
      in vec2 aPos;
      uniform vec2 uResolution;
      uniform vec4 uRect;
      uniform vec2 uVel;
      uniform float uMix;
      uniform float uTime;
      ${vNeedsParams ? "uniform vec4 uParams[2];" : ""}
      uniform float uEffect;
      ${hasShadow ? "uniform float uShadowPad;" : ""}
      out vec2 vUv;
      ${passNormal ? "out vec3 vNormal;" : ""}
      ${vSnippet}
      void main() {
        vec2 center = uRect.xy + uRect.zw * 0.5;
        ${hasShadow ? `
        vec2 safeSize = max(uRect.zw, vec2(1.0));
        vec2 local = (aPos - 0.5) * (uRect.zw + vec2(uShadowPad * 2.0));
        vUv = (local / safeSize) + 0.5;
        vec2 effectPos = clamp(vUv, 0.0, 1.0);
        ` : `
        vec2 local = (aPos - 0.5) * uRect.zw;
        vUv = aPos;
        vec2 effectPos = aPos;
        `}
        vec3 n = vec3(0.0, 0.0, 1.0);
        vec3 p = applyVertexEffect(effectPos, local, uRect.zw, uVel, uMix, uTime, uEffect, n);
        ${passNormal ? "vNormal = n;" : ""}
        float fov = 950.0;
        float perspective = fov / max(100.0, fov - p.z);
        vec2 screenPx = center + p.xy * perspective;
        vec2 clip = (screenPx / uResolution) * 2.0 - 1.0;
        gl_Position = vec4(clip.x, -clip.y, 0.0, 1.0);
      }
      `;
    }

    // ── Dedicated minimal preserve shaders (no branchy uber-material) ──
    if (fragmentPreset === "preserveFrame") {
      const fsSource = `#version 300 es
      precision highp float;
      in vec2 vUv;
      uniform vec4 uRect;
      uniform float uRadius;
      uniform vec4 uParams[2];
      uniform float uOpacity;
      ${hasShadow ? "uniform vec4 uShadowGeom;\nuniform vec4 uShadowColor;" : ""}
      out vec4 fragColor;
      ${CHUNKS.sdRoundedBox}
      void main() {
        vec2 halfSize = uRect.zw * 0.5;
        vec2 localPx = (vUv - 0.5) * uRect.zw;
        float r = min(uRadius, min(halfSize.x, halfSize.y));
        float sdf = sdRoundedBox(localPx, halfSize, r);
        float aa = max(fwidth(sdf) * 0.65, 0.25);
        float mask = 1.0 - smoothstep(-aa, aa, sdf);
        ${hasShadow ? "" : "if (mask <= 0.001) discard;"}
        float width = uParams[0].w;
        float edge = width <= 0.0 ? 0.0 : smoothstep(-aa, aa, sdf + width);
        vec4 cardCol = vec4(mix(uParams[0].rgb, uParams[1].rgb, edge), 1.0) * mask;
        ${hasShadow ? `
        vec4 shadowCol = vec4(0.0);
        if (uShadowColor.a > 0.001 && mask < 0.999) {
          vec2 shadowHalf = max(vec2(0.0), halfSize + vec2(uShadowGeom.w));
          float shadowR = max(0.0, r + uShadowGeom.w);
          float shadowSdf = sdRoundedBox(localPx - uShadowGeom.xy, shadowHalf, shadowR);
          float blur = max(0.5, uShadowGeom.z);
          float sigma = max(0.5, blur * 0.5);
          float z = clamp(shadowSdf / sigma, -8.0, 8.0);
          float cdf = 1.0 / (1.0 + exp(1.702 * z));
          float edgeFade = 1.0 - smoothstep(blur * 1.15, blur * 1.55, shadowSdf);
          float sa = uShadowColor.a * cdf * edgeFade * (1.0 - mask);
          shadowCol = vec4(uShadowColor.rgb * sa, sa);
        }
        vec4 outCol = (cardCol + shadowCol) * uOpacity;
        ` : "vec4 outCol = cardCol * uOpacity;"}
        if (outCol.a <= 0.001) discard;
        fragColor = outCol;
      }
      `;
      return { vsSource, fsSource };
    }

    if (fragmentPreset === "preserveChild") {
      const fsSource = `#version 300 es
      precision highp float;
      in vec2 vUv;
      uniform sampler2D uTexTo;
      uniform vec4 uRect;
      uniform float uRadius;
      uniform vec4 uParams[2];
      uniform float uOpacity;
      out vec4 fragColor;
      ${CHUNKS.sdRoundedBox}
      void main() {
        vec2 halfSize = uRect.zw * 0.5;
        vec2 localPx = (vUv - 0.5) * uRect.zw;
        float r = min(uRadius, min(halfSize.x, halfSize.y));
        float sdf = sdRoundedBox(localPx, halfSize, r);
        float outerAa = max(fwidth(sdf) * 0.65, 0.25);
        float outerMask = 1.0 - smoothstep(-outerAa, outerAa, sdf);
        vec2 uv = clamp(vUv, 0.0, 1.0);
        float mask = 1.0;
        if (uParams[0].z > 0.0) {
          vec2 clipHalf = uParams[0].zw * 0.5;
          vec2 local = uv * uRect.zw - uParams[0].xy - clipHalf;
          float clip = sdRoundedBox(local, clipHalf, uParams[1].x);
          float aa = max(fwidth(clip) * 0.65, 0.25);
          mask = 1.0 - smoothstep(-aa, aa, clip);
        }
        if (uParams[1].y > 0.0) {
          vec2 texel = 0.5 / vec2(textureSize(uTexTo, 0));
          uv = clamp(uv * uParams[1].yz, texel, uParams[1].yz - texel);
        }
        vec4 outCol = texture(uTexTo, uv) * (mask * outerMask * uOpacity);
        if (outCol.a <= 0.001) discard;
        fragColor = outCol;
      }
      `;
      return { vsSource, fsSource };
    }

    // ── Ultra-lean fast path: flat none::none without blur, crossfade, or shadow ──
    if (fragmentPreset === "none" && !hasBlur && !hasCrossfade && !hasShadow) {
      const fsSource = `#version 300 es
      precision highp float;
      in vec2 vUv;
      uniform sampler2D uTexTo;
      uniform vec4 uRect;
      uniform float uRadius;
      uniform float uOpacity;
      out vec4 fragColor;
      ${CHUNKS.sdRoundedBox}
      void main() {
        vec2 halfSize = uRect.zw * 0.5;
        vec2 localPx = (vUv - 0.5) * uRect.zw;
        float r = min(uRadius, min(halfSize.x, halfSize.y));
        float sdf = sdRoundedBox(localPx, halfSize, r);
        float aa = max(fwidth(sdf) * 0.65, 0.25);
        float mask = 1.0 - smoothstep(-aa, aa, sdf);
        if (mask <= 0.001) discard;
        vec4 outCol = texture(uTexTo, vUv) * (mask * uOpacity);
        if (outCol.a <= 0.001) discard;
        fragColor = outCol;
      }
      `;
      return { vsSource, fsSource };
    }

    // ── Composed specialized fragment shader (inject only required chunks) ──
    const fSnippet = fragmentPreset === "preserve"
      ? preserve
      : (FRAGMENT_PRESETS[fragmentPreset] || FRAGMENT_PRESETS.none);
    const chunks = [CHUNKS.sdRoundedBox];
    if (meta.needsHash || meta.needsFbm) chunks.push(CHUNKS.hash);
    if (meta.needsFbm) chunks.push(CHUNKS.fbm);
    chunks.push(hasBlur ? CHUNKS.sampleBlur : CHUNKS.sampleSimple);
    chunks.push(
      hasCrossfade
        ? CHUNKS.sampleBaseCrossfade
        : `vec4 sampleBase(sampler2D tFrom, sampler2D tTo, vec2 uv, vec2 vel, float mixVal) { return sampleTex(tTo, uv, vel); }`
    );

    const normalExpr = passNormal ? "vNormal" : "vec3(0.0, 0.0, 1.0)";
    const fromArg = needsDualArg ? "uTexFrom" : "uTexTo";
    const uvArg = hasShadow ? "clamp(vUv, 0.0, 1.0)" : "vUv";

    const fsSource = `#version 300 es
      precision highp float;
      in vec2 vUv;
      ${passNormal ? "in vec3 vNormal;" : ""}
      ${needsDualArg ? "uniform sampler2D uTexFrom;" : ""}
      uniform sampler2D uTexTo;
      uniform vec4 uRect;
      uniform vec2 uVel;
      uniform float uMix;
      uniform float uTime;
      uniform float uRadius;
      ${hasBlur ? "uniform float uMotionBlur;" : ""}
      ${fNeedsParams ? "uniform vec4 uParams[2];" : ""}
      uniform float uEffect;
      uniform float uOpacity;
      ${hasShadow ? "uniform vec4 uShadowGeom;\nuniform vec4 uShadowColor;" : ""}
      out vec4 fragColor;
      ${chunks.join("\n")}
      ${fSnippet}
      void main() {
        vec2 halfSize = uRect.zw * 0.5;
        vec2 localPx = (vUv - 0.5) * uRect.zw;
        float r = min(uRadius, min(halfSize.x, halfSize.y));
        float sdf = sdRoundedBox(localPx, halfSize, r);
        float aa = max(fwidth(sdf) * 0.65, 0.25);
        float mask = 1.0 - smoothstep(-aa, aa, sdf);
        ${hasShadow ? `
        vec4 cardCol = vec4(0.0);
        if (mask > 0.001) {
          vec4 col = applyFragmentEffect(${fromArg}, uTexTo, ${uvArg}, ${normalExpr}, uVel, uMix, uTime, sdf, uEffect);
          cardCol = col * mask;
        }
        vec4 shadowCol = vec4(0.0);
        if (uShadowColor.a > 0.001 && mask < 0.999) {
          vec2 shadowHalf = max(vec2(0.0), halfSize + vec2(uShadowGeom.w));
          float shadowR = max(0.0, r + uShadowGeom.w);
          float shadowSdf = sdRoundedBox(localPx - uShadowGeom.xy, shadowHalf, shadowR);
          float blur = max(0.5, uShadowGeom.z);
          float sigma = max(0.5, blur * 0.5);
          float z = clamp(shadowSdf / sigma, -8.0, 8.0);
          float cdf = 1.0 / (1.0 + exp(1.702 * z));
          float edgeFade = 1.0 - smoothstep(blur * 1.15, blur * 1.55, shadowSdf);
          float sa = uShadowColor.a * cdf * edgeFade * (1.0 - mask);
          shadowCol = vec4(uShadowColor.rgb * sa, sa);
        }
        vec4 outCol = (cardCol + shadowCol) * uOpacity;
        ` : `
        ${fragmentPreset === "preserve" ? "" : "if (mask <= 0.001) discard;"}
        vec4 outCol = applyFragmentEffect(${fromArg}, uTexTo, ${uvArg}, ${normalExpr}, uVel, uMix, uTime, sdf, uEffect) * (mask * uOpacity);
        `}
        if (outCol.a <= 0.001) discard;
        fragColor = outCol;
      }
    `;
    return { vsSource, fsSource };
  }

  _buildMonolithicSources(vertexPreset, fragmentPreset) {
    const vSnippet = VERTEX_PRESETS[vertexPreset] || VERTEX_PRESETS.none;
    const fSnippet = fragmentPreset === "preserve" ? preserve : FRAGMENT_PRESETS[fragmentPreset] || FRAGMENT_PRESETS.none;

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
        vec2 screenPx = center + p.xy * perspective;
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

      // Exact analytical rounded-box SDF in CSS pixels (zero border-radius scrims)
      float sdRoundedBox(vec2 p, vec2 b, float r) {
        vec2 q = abs(p) - b + vec2(r);
        return min(max(q.x, q.y), 0.0) + length(max(q, 0.0)) - r;
      }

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
        if (mixVal >= 0.995) return sampleTex(tTo, uv, vel);
        if (mixVal <= 0.005) return sampleTex(tFrom, uv, vel);
        return mix(sampleTex(tFrom, uv, vel), sampleTex(tTo, uv, vel), smoothstep(0.0, 1.0, mixVal));
      }

      ${fSnippet}

      void main() {
        vec2 halfSize = uRect.zw * 0.5;
        vec2 localPx = (vUv - 0.5) * uRect.zw;
        float r = min(uRadius, min(halfSize.x, halfSize.y));
        float sdf = sdRoundedBox(localPx, halfSize, r);

        // Crisp physical-pixel anti-aliased analytical corner mask
        float aa = max(fwidth(sdf) * 0.65, 0.25);
        float mask = 1.0 - smoothstep(-aa, aa, sdf);

        vec4 cardCol = vec4(0.0);
        if (mask > 0.001) {
          vec4 col = applyFragmentEffect(uTexFrom, uTexTo, clamp(vUv, 0.0, 1.0), vNormal, uVel, uMix, uTime, sdf, uEffect);
          cardCol = col * mask;
        }

        vec4 shadowCol = vec4(0.0);
        if (uShadowColor.a > 0.001 && mask < 0.999) {
          vec2 shadowHalf = max(vec2(0.0), halfSize + vec2(uShadowGeom.w));
          float shadowR = max(0.0, r + uShadowGeom.w);
          float shadowSdf = sdRoundedBox(localPx - uShadowGeom.xy, shadowHalf, shadowR);
          float blur = max(0.5, uShadowGeom.z);
          float sigma = max(0.5, blur * 0.5);
          float z = clamp(shadowSdf / sigma, -8.0, 8.0);
          float cdf = 1.0 / (1.0 + exp(1.702 * z));
          float edgeFade = 1.0 - smoothstep(blur * 1.15, blur * 1.55, shadowSdf);
          float sa = uShadowColor.a * cdf * edgeFade * (1.0 - mask);
          shadowCol = vec4(uShadowColor.rgb * sa, sa);
        }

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

  _startAsyncCompile(vertexPreset, fragmentPreset, flags = SHADER_FLAGS.NONE) {
    return this._link(
      this._cacheKey(vertexPreset, fragmentPreset, flags),
      this._buildSources(vertexPreset, fragmentPreset, flags)
    );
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
    if (!gl.getProgramParameter(entry.program, gl.LINK_STATUS)) {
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
      effect: NaN,
      opacity: NaN,
      shadow: null,
    };
    entry.ready = true;
  }

  _createProgramSync(vertexPreset, fragmentPreset, flags = SHADER_FLAGS.NONE) {
    const entry = this._startAsyncCompile(vertexPreset, fragmentPreset, flags);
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
    this._fastCache.clear();
  }
}
