/**
 * SlugRenderer.js
 * Pure WebGL2 (GLSL ES 3.00) implementation of Eric Lengyel's Slug font
 * rendering algorithm + instanced analytical SDF card shells.
 *
 * Credit: Slug algorithm reference shaders Copyright 2017 Eric Lengyel
 * (MIT / Apache-2.0, patent dedicated to the public domain).
 * https://github.com/EricLengyel/Slug
 */

const TEX_WIDTH = 4096;
const LOG_TEX_WIDTH = 12;
const BAND_EPS = 1 / 1024;

const SLUG_VS = `#version 300 es
  precision highp float;
  precision highp int;

  // Per-instance attributes (divisor = 1, 64 bytes per glyph, static while text is unchanged)
  layout(location = 0) in vec4 iLocalPosSize; // cardLocalX, cardLocalY, fontSize, 0
  layout(location = 1) in vec4 iEmBox;        // xMin, yMin, xMax, yMax (em-space)
  layout(location = 2) in vec4 iBand;         // bandScaleX, bandScaleY, bandOffsetX, bandOffsetY
  layout(location = 3) in uvec4 iMeta;        // glyphLocPacked, bandMaxPacked, colorRGBA8, cardIndex

  uniform vec2 uCssResolution;
  uniform vec2 uPixelResolution;
  uniform sampler2D uCardXformTex; // 1-row RGBA32F: (cardX, cardY, scaleX, scaleY)

  out vec2 vTexcoord;
  out vec4 vColor;
  flat out vec4 vBanding;
  flat out ivec4 vGlyph;

  vec2 slugDilate(vec4 pos, vec2 tex, vec4 jac, vec4 m0, vec4 m1, vec4 m3, vec2 dim, out vec2 vpos) {
    vec2 n = normalize(pos.zw);
    float s = dot(m3.xy, pos.xy) + m3.w;
    float t = dot(m3.xy, n);

    float u = (s * dot(m0.xy, n) - t * (dot(m0.xy, pos.xy) + m0.w)) * dim.x;
    float v = (s * dot(m1.xy, n) - t * (dot(m1.xy, pos.xy) + m1.w)) * dim.y;

    float s2 = s * s;
    float st = s * t;
    float uv = u * u + v * v;
    vec2 d = pos.zw * (s2 * (st + sqrt(uv)) / max(uv - st * st, 1e-12));

    vpos = pos.xy + d;
    return vec2(tex.x + dot(d, jac.xy), tex.y + dot(d, jac.zw));
  }

  void main() {
    if (iLocalPosSize.z <= 0.0) {
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      vTexcoord = vec2(0.0);
      vColor = vec4(0.0);
      vBanding = vec4(0.0);
      vGlyph = ivec4(0);
      return;
    }
    vec4 card = texelFetch(uCardXformTex, ivec2(int(iMeta.w), 0), 0);
    float sx = card.z;
    float sy = card.w;
    float penX = card.x + iLocalPosSize.x * sx;
    float baseY = card.y + iLocalPosSize.y * sy;
    float sizeX = iLocalPosSize.z * sx;
    float sizeY = iLocalPosSize.z * sy;

    vec2 corner = vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1));
    vec2 em = vec2(mix(iEmBox.x, iEmBox.z, corner.x), mix(iEmBox.w, iEmBox.y, corner.y));
    vec2 posXY = vec2(penX + em.x * sizeX, baseY - em.y * sizeY);
    vec2 normal = corner * 2.0 - 1.0;
    vec4 jac = vec4(1.0 / max(sizeX, 1e-4), 0.0, 0.0, -1.0 / max(sizeY, 1e-4));

    vec4 m0 = vec4(2.0 / uCssResolution.x, 0.0, 0.0, -1.0);
    vec4 m1 = vec4(0.0, -2.0 / uCssResolution.y, 0.0, 1.0);
    vec4 m3 = vec4(0.0, 0.0, 0.0, 1.0);

    vec2 p;
    vTexcoord = slugDilate(vec4(posXY, normal), em, jac, m0, m1, m3, uPixelResolution, p);
    gl_Position = vec4(
      p.x * m0.x + m0.w,
      p.y * m1.y + m1.w,
      0.0,
      1.0
    );

    vBanding = iBand;
    vGlyph = ivec4(
      int(iMeta.x & 0xFFFFu),
      int(iMeta.x >> 16u),
      int(iMeta.y & 0xFFFFu),
      int(iMeta.y >> 16u)
    );
    uint c = iMeta.z;
    vColor = vec4(
      float(c & 0xFFu),
      float((c >> 8u) & 0xFFu),
      float((c >> 16u) & 0xFFu),
      float((c >> 24u) & 0xFFu)
    ) / 255.0;
  }
`;

const SLUG_FS = `#version 300 es
  precision highp float;
  precision highp int;
  precision highp usampler2D;

  uniform sampler2D uCurveTex;
  uniform usampler2D uBandTex;
  uniform float uOpticalWeight;

  in vec2 vTexcoord;
  in vec4 vColor;
  flat in vec4 vBanding;
  flat in ivec4 vGlyph;

  out vec4 fragColor;

  uint calcRootCode(float y1, float y2, float y3) {
    uint i1 = floatBitsToUint(y1) >> 31u;
    uint i2 = floatBitsToUint(y2) >> 30u;
    uint i3 = floatBitsToUint(y3) >> 29u;
    uint shift = (i2 & 2u) | (i1 & ~2u);
    shift = (i3 & 4u) | (shift & ~4u);
    return (0x2E74u >> shift) & 0x0101u;
  }

  vec2 solveHorizPoly(vec4 p12, vec2 p3) {
    vec2 a = p12.xy - p12.zw * 2.0 + p3;
    vec2 b = p12.xy - p12.zw;
    float ra = 1.0 / a.y;
    float rb = 0.5 / b.y;
    float d = sqrt(max(b.y * b.y - a.y * p12.y, 0.0));
    float t1 = (b.y - d) * ra;
    float t2 = (b.y + d) * ra;
    if (abs(a.y) < 1.0 / 65536.0) t1 = t2 = p12.y * rb;
    return vec2((a.x * t1 - b.x * 2.0) * t1 + p12.x, (a.x * t2 - b.x * 2.0) * t2 + p12.x);
  }

  vec2 solveVertPoly(vec4 p12, vec2 p3) {
    vec2 a = p12.xy - p12.zw * 2.0 + p3;
    vec2 b = p12.xy - p12.zw;
    float ra = 1.0 / a.x;
    float rb = 0.5 / b.x;
    float d = sqrt(max(b.x * b.x - a.x * p12.x, 0.0));
    float t1 = (b.x - d) * ra;
    float t2 = (b.x + d) * ra;
    if (abs(a.x) < 1.0 / 65536.0) t1 = t2 = p12.x * rb;
    return vec2((a.y * t1 - b.y * 2.0) * t1 + p12.y, (a.y * t2 - b.y * 2.0) * t2 + p12.y);
  }

  ivec2 calcBandLoc(ivec2 glyphLoc, uint offset) {
    ivec2 bandLoc = ivec2(glyphLoc.x + int(offset), glyphLoc.y);
    bandLoc.y += bandLoc.x >> ${LOG_TEX_WIDTH};
    bandLoc.x &= (1 << ${LOG_TEX_WIDTH}) - 1;
    return bandLoc;
  }

  float calcCoverage(float xcov, float ycov, float xwgt, float ywgt) {
    float coverage = max(
      abs(xcov * xwgt + ycov * ywgt) / max(xwgt + ywgt, 1.0 / 65536.0),
      min(abs(xcov), abs(ycov))
    );
    coverage = clamp(coverage, 0.0, 1.0);
    if (uOpticalWeight > 0.0) {
      coverage = mix(coverage, sqrt(coverage), uOpticalWeight);
    }
    return coverage;
  }

  float slugRender(vec2 renderCoord, vec4 bandTransform, ivec4 glyphData) {
    vec2 emsPerPixel = max(fwidth(renderCoord), vec2(1e-6));
    vec2 pixelsPerEm = 1.0 / emsPerPixel;

    ivec2 bandMax = ivec2(glyphData.z, glyphData.w & 0x00FF);
    ivec2 bandIndex = clamp(ivec2(renderCoord * bandTransform.xy + bandTransform.zw), ivec2(0), bandMax);
    ivec2 glyphLoc = glyphData.xy;

    float xcov = 0.0;
    float xwgt = 0.0;

    uvec2 hbandData = texelFetch(uBandTex, ivec2(glyphLoc.x + bandIndex.y, glyphLoc.y), 0).xy;
    ivec2 hbandLoc = calcBandLoc(glyphLoc, hbandData.y);

    for (int i = 0; i < int(hbandData.x); i++) {
      ivec2 curveLoc = ivec2(texelFetch(uBandTex, ivec2(hbandLoc.x + i, hbandLoc.y), 0).xy);
      vec4 p12 = texelFetch(uCurveTex, curveLoc, 0) - vec4(renderCoord, renderCoord);
      vec2 p3 = texelFetch(uCurveTex, ivec2(curveLoc.x + 1, curveLoc.y), 0).xy - renderCoord;
      if (max(max(p12.x, p12.z), p3.x) * pixelsPerEm.x < -0.5) break;
      uint code = calcRootCode(p12.y, p12.w, p3.y);
      if (code != 0u) {
        vec2 r = solveHorizPoly(p12, p3) * pixelsPerEm.x;
        if ((code & 1u) != 0u) {
          xcov += clamp(r.x + 0.5, 0.0, 1.0);
          xwgt = max(xwgt, clamp(1.0 - abs(r.x) * 2.0, 0.0, 1.0));
        }
        if (code > 1u) {
          xcov -= clamp(r.y + 0.5, 0.0, 1.0);
          xwgt = max(xwgt, clamp(1.0 - abs(r.y) * 2.0, 0.0, 1.0));
        }
      }
    }

    float ycov = 0.0;
    float ywgt = 0.0;

    uvec2 vbandData = texelFetch(uBandTex, ivec2(glyphLoc.x + bandMax.y + 1 + bandIndex.x, glyphLoc.y), 0).xy;
    ivec2 vbandLoc = calcBandLoc(glyphLoc, vbandData.y);

    for (int i = 0; i < int(vbandData.x); i++) {
      ivec2 curveLoc = ivec2(texelFetch(uBandTex, ivec2(vbandLoc.x + i, vbandLoc.y), 0).xy);
      vec4 p12 = texelFetch(uCurveTex, curveLoc, 0) - vec4(renderCoord, renderCoord);
      vec2 p3 = texelFetch(uCurveTex, ivec2(curveLoc.x + 1, curveLoc.y), 0).xy - renderCoord;
      if (max(max(p12.y, p12.w), p3.y) * pixelsPerEm.y < -0.5) break;
      uint code = calcRootCode(p12.x, p12.z, p3.x);
      if (code != 0u) {
        vec2 r = solveVertPoly(p12, p3) * pixelsPerEm.y;
        if ((code & 1u) != 0u) {
          ycov -= clamp(r.x + 0.5, 0.0, 1.0);
          ywgt = max(ywgt, clamp(1.0 - abs(r.x) * 2.0, 0.0, 1.0));
        }
        if (code > 1u) {
          ycov += clamp(r.y + 0.5, 0.0, 1.0);
          ywgt = max(ywgt, clamp(1.0 - abs(r.y) * 2.0, 0.0, 1.0));
        }
      }
    }

    return calcCoverage(xcov, ycov, xwgt, ywgt);
  }

  void main() {
    float coverage = slugRender(vTexcoord, vBanding, vGlyph);
    float a = vColor.a * coverage;
    if (a <= 0.001) discard;
    fragColor = vec4(vColor.rgb * a, a);
  }
`;

// Instanced analytical SDF rounded-rect card shells (fill + border in 1 draw call)
const CARD_VS = `#version 300 es
  precision highp float;
  layout(location = 0) in vec4 iRect;   // x, y, w, h (CSS px)
  layout(location = 1) in vec4 iFill;   // r, g, b, a
  layout(location = 2) in vec4 iStroke; // r, g, b, borderWidthPx
  layout(location = 3) in vec4 iMeta;   // radiusPx, opacity, 0, 0

  uniform vec2 uResolution;

  out vec2 vUv;
  flat out vec2 vSize;
  flat out vec4 vFill;
  flat out vec4 vStroke;
  flat out vec2 vMeta;

  void main() {
    vec2 corner = vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1));
    vUv = corner;
    vSize = iRect.zw;
    vFill = iFill;
    vStroke = iStroke;
    vMeta = iMeta.xy;
    vec2 px = iRect.xy + corner * iRect.zw;
    vec2 clip = (px / uResolution) * 2.0 - 1.0;
    gl_Position = vec4(clip.x, -clip.y, 0.0, 1.0);
  }
`;

const CARD_FS = `#version 300 es
  precision highp float;
  in vec2 vUv;
  flat in vec2 vSize;
  flat in vec4 vFill;
  flat in vec4 vStroke;
  flat in vec2 vMeta;
  out vec4 fragColor;

  void main() {
    vec2 halfSize = vSize * 0.5;
    vec2 p = (vUv - 0.5) * vSize;
    float r = min(vMeta.x, min(halfSize.x, halfSize.y));
    vec2 q = abs(p) - halfSize + vec2(r);
    float sdf = min(max(q.x, q.y), 0.0) + length(max(q, 0.0)) - r;
    float aa = max(fwidth(sdf) * 0.65, 0.25);
    float mask = 1.0 - smoothstep(-aa, aa, sdf);
    if (mask <= 0.001) discard;
    float bw = vStroke.w;
    float edge = bw <= 0.0 ? 0.0 : smoothstep(-aa, aa, sdf + bw);
    vec3 rgb = mix(vFill.rgb, vStroke.rgb, edge);
    float a = vFill.a * mask * vMeta.y;
    fragColor = vec4(rgb * a, a);
  }
`;

function compile(gl, vsSrc, fsSrc) {
  const vs = gl.createShader(gl.VERTEX_SHADER);
  gl.shaderSource(vs, vsSrc);
  gl.compileShader(vs);
  if (!gl.getShaderParameter(vs, gl.COMPILE_STATUS)) throw new Error("Slug VS: " + gl.getShaderInfoLog(vs));
  const fs = gl.createShader(gl.FRAGMENT_SHADER);
  gl.shaderSource(fs, fsSrc);
  gl.compileShader(fs);
  if (!gl.getShaderParameter(fs, gl.COMPILE_STATUS)) throw new Error("Slug FS: " + gl.getShaderInfoLog(fs));
  const p = gl.createProgram();
  gl.attachShader(p, vs);
  gl.attachShader(p, fs);
  gl.linkProgram(p);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error("Slug link: " + gl.getProgramInfoLog(p));
  return p;
}

export function packRGBA8(r, g, b, a = 1) {
  return (
    (Math.round(Math.max(0, Math.min(1, r)) * 255)) |
    (Math.round(Math.max(0, Math.min(1, g)) * 255) << 8) |
    (Math.round(Math.max(0, Math.min(1, b)) * 255) << 16) |
    (Math.round(Math.max(0, Math.min(1, a)) * 255) << 24)
  ) >>> 0;
}

/** Parses #hex, rgb(), rgba(), or [r,g,b,a] (0..1) into normalized [r,g,b,a]. */
export function parseColor(input, fallback = [0, 0, 0, 1]) {
  if (!input) return fallback;
  if (Array.isArray(input)) {
    return [input[0] ?? 0, input[1] ?? 0, input[2] ?? 0, input[3] ?? 1];
  }
  const s = String(input).trim();
  if (s === "transparent") return [0, 0, 0, 0];
  if (s[0] === "#") {
    const h = s.slice(1);
    if (h.length === 3 || h.length === 4) {
      const r = parseInt(h[0] + h[0], 16) / 255;
      const g = parseInt(h[1] + h[1], 16) / 255;
      const b = parseInt(h[2] + h[2], 16) / 255;
      const a = h.length === 4 ? parseInt(h[3] + h[3], 16) / 255 : 1;
      return [r, g, b, a];
    }
    if (h.length === 6 || h.length === 8) {
      const r = parseInt(h.slice(0, 2), 16) / 255;
      const g = parseInt(h.slice(2, 4), 16) / 255;
      const b = parseInt(h.slice(4, 6), 16) / 255;
      const a = h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1;
      return [r, g, b, a];
    }
  }
  const m = s.match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/i);
  if (m) {
    return [
      Number(m[1]) / 255,
      Number(m[2]) / 255,
      Number(m[3]) / 255,
      m[4] !== undefined ? Number(m[4]) : 1,
    ];
  }
  return fallback;
}

/**
 * Packs parsed TTF glyphs into Slug's two GPU textures:
 * - curveTex (RGBA16F): quadratic Bezier control points with shared contour endpoints
 * - bandTex  (RG16UI):  horizontal & vertical band headers + descending-sorted curve coords
 */
export class SlugFontAtlas {
  constructor(gl, font) {
    this.gl = gl;
    this.font = font;
    this.glyphs = new Map();

    this._curveX = 0;
    this._curveY = 0;
    this._curveRows = 1;
    this._curveData = new Float32Array(TEX_WIDTH * 4);

    this._bandX = 0;
    this._bandY = 0;
    this._bandRows = 1;
    this._bandData = new Uint16Array(TEX_WIDTH * 2);

    this.curveTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.curveTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    this.bandTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.bandTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    this._dirty = true;
    this.stats = { packedGlyphs: 0, totalCurves: 0, curveTexels: 0, bandTexels: 0 };
  }

  _ensureCurveRows(rows) {
    if (rows <= this._curveRows) return;
    const next = new Float32Array(rows * TEX_WIDTH * 4);
    next.set(this._curveData);
    this._curveData = next;
    this._curveRows = rows;
  }

  _ensureBandRows(rows) {
    if (rows <= this._bandRows) return;
    const next = new Uint16Array(rows * TEX_WIDTH * 2);
    next.set(this._bandData);
    this._bandData = next;
    this._bandRows = rows;
  }

  _allocBandRun(len) {
    if (this._bandX + len > TEX_WIDTH) {
      this._bandX = 0;
      this._bandY++;
      this._ensureBandRows(this._bandY + 1);
    }
    const x = this._bandX;
    const y = this._bandY;
    this._bandX += len;
    this.stats.bandTexels += len;
    return [x, y];
  }

  ensureGlyph(gid) {
    let meta = this.glyphs.get(gid);
    if (meta !== undefined) return meta;

    const g = this.font.getGlyph(gid);
    if (!g || g.empty) {
      meta = { empty: true };
      this.glyphs.set(gid, meta);
      return meta;
    }

    const packedCurves = [];
    for (const contour of g.contours) {
      const texelsNeeded = contour.length + 1;
      if (this._curveX + texelsNeeded > TEX_WIDTH) {
        this._curveX = 0;
        this._curveY++;
        this._ensureCurveRows(this._curveY + 1);
      }
      const rowOff = this._curveY * TEX_WIDTH;
      for (let i = 0; i < contour.length; i++) {
        const q = contour[i];
        const cx = this._curveX;
        const cy = this._curveY;
        const idx = (rowOff + cx) * 4;
        this._curveData[idx] = q.p1x;
        this._curveData[idx + 1] = q.p1y;
        this._curveData[idx + 2] = q.p2x;
        this._curveData[idx + 3] = q.p2y;
        packedCurves.push({
          cx, cy,
          minX: Math.min(q.p1x, q.p2x, q.p3x),
          maxX: Math.max(q.p1x, q.p2x, q.p3x),
          minY: Math.min(q.p1y, q.p2y, q.p3y),
          maxY: Math.max(q.p1y, q.p2y, q.p3y),
          isHoriz: q.p1y === q.p2y && q.p2y === q.p3y,
          isVert: q.p1x === q.p2x && q.p2x === q.p3x,
        });
        this._curveX++;
      }
      const last = contour[contour.length - 1];
      const idx = (rowOff + this._curveX) * 4;
      this._curveData[idx] = last.p3x;
      this._curveData[idx + 1] = last.p3y;
      this._curveData[idx + 2] = 0;
      this._curveData[idx + 3] = 0;
      this._curveX++;
      this.stats.curveTexels += texelsNeeded;
    }

    const nCurves = packedCurves.length;
    const bandCount = Math.max(1, Math.min(16, Math.ceil(Math.sqrt(nCurves))));
    const numH = bandCount;
    const numV = bandCount;
    const spanX = Math.max(g.xMax - g.xMin, 1e-5);
    const spanY = Math.max(g.yMax - g.yMin, 1e-5);
    const bandScaleX = numV / spanX;
    const bandScaleY = numH / spanY;
    const bandOffsetX = -g.xMin * bandScaleX;
    const bandOffsetY = -g.yMin * bandScaleY;

    const hBands = Array.from({ length: numH }, () => []);
    const vBands = Array.from({ length: numV }, () => []);

    for (const c of packedCurves) {
      if (!c.isHoriz) {
        const b0 = Math.max(0, Math.min(numH - 1, Math.floor((c.minY - BAND_EPS - g.yMin) * bandScaleY)));
        const b1 = Math.max(0, Math.min(numH - 1, Math.floor((c.maxY + BAND_EPS - g.yMin) * bandScaleY)));
        for (let b = b0; b <= b1; b++) hBands[b].push(c);
      }
      if (!c.isVert) {
        const b0 = Math.max(0, Math.min(numV - 1, Math.floor((c.minX - BAND_EPS - g.xMin) * bandScaleX)));
        const b1 = Math.max(0, Math.min(numV - 1, Math.floor((c.maxX + BAND_EPS - g.xMin) * bandScaleX)));
        for (let b = b0; b <= b1; b++) vBands[b].push(c);
      }
    }
    for (const list of hBands) list.sort((a, b) => b.maxX - a.maxX);
    for (const list of vBands) list.sort((a, b) => b.maxY - a.maxY);

    const [gx, gy] = this._allocBandRun(numH + numV);
    const baseLinear = gy * TEX_WIDTH + gx;

    for (let b = 0; b < numH; b++) {
      const list = hBands[b];
      let offset = 0;
      if (list.length) {
        const [lx, ly] = this._allocBandRun(list.length);
        offset = ly * TEX_WIDTH + lx - baseLinear;
        for (let i = 0; i < list.length; i++) {
          const p = (ly * TEX_WIDTH + lx + i) * 2;
          this._bandData[p] = list[i].cx;
          this._bandData[p + 1] = list[i].cy;
        }
      }
      const hp = (gy * TEX_WIDTH + gx + b) * 2;
      this._bandData[hp] = list.length;
      this._bandData[hp + 1] = offset;
    }

    for (let b = 0; b < numV; b++) {
      const list = vBands[b];
      let offset = 0;
      if (list.length) {
        const [lx, ly] = this._allocBandRun(list.length);
        offset = ly * TEX_WIDTH + lx - baseLinear;
        for (let i = 0; i < list.length; i++) {
          const p = (ly * TEX_WIDTH + lx + i) * 2;
          this._bandData[p] = list[i].cx;
          this._bandData[p + 1] = list[i].cy;
        }
      }
      const vp = (gy * TEX_WIDTH + gx + numH + b) * 2;
      this._bandData[vp] = list.length;
      this._bandData[vp + 1] = offset;
    }

    meta = {
      empty: false,
      xMin: g.xMin,
      yMin: g.yMin,
      xMax: g.xMax,
      yMax: g.yMax,
      bandScaleX,
      bandScaleY,
      bandOffsetX,
      bandOffsetY,
      glyphLocPacked: ((gy << 16) | gx) >>> 0,
      bandMaxPacked: (((numH - 1) << 16) | (numV - 1)) >>> 0,
    };
    this.glyphs.set(gid, meta);
    this.stats.packedGlyphs++;
    this.stats.totalCurves += nCurves;
    this._dirty = true;
    return meta;
  }

  prepackAscii() {
    for (let cp = 32; cp <= 126; cp++) {
      this.ensureGlyph(this.font.glyphIdForCodePoint(cp));
    }
    this.upload();
  }

  upload() {
    if (!this._dirty) return;
    const gl = this.gl;
    const prevPremul = gl.getParameter(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL);
    if (prevPremul) gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.curveTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, TEX_WIDTH, this._curveRows, 0, gl.RGBA, gl.FLOAT, this._curveData);

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.bandTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG16UI, TEX_WIDTH, this._bandRows, 0, gl.RG_INTEGER, gl.UNSIGNED_SHORT, this._bandData);

    if (prevPremul) gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    this._dirty = false;
  }

  get vramBytes() {
    return this._curveRows * TEX_WIDTH * 8 + this._bandRows * TEX_WIDTH * 4;
  }

  dispose() {
    this.gl.deleteTexture(this.curveTex);
    this.gl.deleteTexture(this.bandTex);
  }
}

/**
 * Pure-WebGL2 vector card + Slug text batch renderer:
 * 1 instanced draw for all SDF card shells + 1 instanced draw for all Slug glyphs.
 */
export class SlugCardRenderer {
  constructor(gl, font, { maxCards = 256, maxGlyphs = 4096, opticalWeight = 0 } = {}) {
    this.gl = gl;
    this.font = font;
    this.opticalWeight = opticalWeight;
    this.atlas = new SlugFontAtlas(gl, font);

    this.slugProg = compile(gl, SLUG_VS, SLUG_FS);
    this.uCssRes = gl.getUniformLocation(this.slugProg, "uCssResolution");
    this.uPxRes = gl.getUniformLocation(this.slugProg, "uPixelResolution");
    this.uOpticalWeight = gl.getUniformLocation(this.slugProg, "uOpticalWeight");
    gl.useProgram(this.slugProg);
    gl.uniform1i(gl.getUniformLocation(this.slugProg, "uCurveTex"), 0);
    gl.uniform1i(gl.getUniformLocation(this.slugProg, "uBandTex"), 1);
    gl.uniform1i(gl.getUniformLocation(this.slugProg, "uCardXformTex"), 2);

    this.cardProg = compile(gl, CARD_VS, CARD_FS);
    this.uCardRes = gl.getUniformLocation(this.cardProg, "uResolution");

    this._maxCards = Math.max(16, maxCards);
    this._xformData = new Float32Array(this._maxCards * 4);
    this.xformTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.xformTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this._allocXformTex();
    this.xformCount = 0;

    this._maxGlyphs = Math.max(64, maxGlyphs);
    this._glyphBuf = new ArrayBuffer(this._maxGlyphs * 64);
    this._glyphF32 = new Float32Array(this._glyphBuf);
    this._glyphU32 = new Uint32Array(this._glyphBuf);
    this.glyphCount = 0;
    this._glyphsDirty = true;

    this.slugVao = gl.createVertexArray();
    this.slugVbo = gl.createBuffer();
    gl.bindVertexArray(this.slugVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.slugVbo);
    gl.bufferData(gl.ARRAY_BUFFER, this._glyphBuf.byteLength, gl.DYNAMIC_DRAW);
    for (let i = 0; i < 3; i++) {
      gl.enableVertexAttribArray(i);
      gl.vertexAttribPointer(i, 4, gl.FLOAT, false, 64, i * 16);
      gl.vertexAttribDivisor(i, 1);
    }
    gl.enableVertexAttribArray(3);
    gl.vertexAttribIPointer(3, 4, gl.UNSIGNED_INT, 64, 48);
    gl.vertexAttribDivisor(3, 1);

    this._cardF32 = new Float32Array(this._maxCards * 16);
    this.cardCount = 0;

    this.cardVao = gl.createVertexArray();
    this.cardVbo = gl.createBuffer();
    gl.bindVertexArray(this.cardVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.cardVbo);
    gl.bufferData(gl.ARRAY_BUFFER, this._cardF32.byteLength, gl.STREAM_DRAW);
    for (let i = 0; i < 4; i++) {
      gl.enableVertexAttribArray(i);
      gl.vertexAttribPointer(i, 4, gl.FLOAT, false, 64, i * 16);
      gl.vertexAttribDivisor(i, 1);
    }
    gl.bindVertexArray(null);
  }

  _allocXformTex() {
    const gl = this.gl;
    const prevPremul = gl.getParameter(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL);
    if (prevPremul) gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.bindTexture(gl.TEXTURE_2D, this.xformTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, this._maxCards, 1, 0, gl.RGBA, gl.FLOAT, this._xformData);
    if (prevPremul) gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
  }

  _growCards(needed) {
    if (needed <= this._maxCards) return;
    const nextCap = Math.max(needed, this._maxCards * 2);
    const nextXform = new Float32Array(nextCap * 4);
    nextXform.set(this._xformData);
    this._xformData = nextXform;

    const nextCard = new Float32Array(nextCap * 16);
    nextCard.set(this._cardF32);
    this._cardF32 = nextCard;
    this._maxCards = nextCap;

    this._allocXformTex();
    this.gl.bindBuffer(this.gl.ARRAY_BUFFER, this.cardVbo);
    this.gl.bufferData(this.gl.ARRAY_BUFFER, this._cardF32.byteLength, this.gl.STREAM_DRAW);
  }

  _growGlyphs(needed) {
    if (needed <= this._maxGlyphs) return;
    const nextCap = Math.max(needed, this._maxGlyphs * 2);
    const nextBuf = new ArrayBuffer(nextCap * 64);
    new Uint8Array(nextBuf).set(new Uint8Array(this._glyphBuf));
    this._glyphBuf = nextBuf;
    this._glyphF32 = new Float32Array(nextBuf);
    this._glyphU32 = new Uint32Array(nextBuf);
    this._maxGlyphs = nextCap;

    this.gl.bindBuffer(this.gl.ARRAY_BUFFER, this.slugVbo);
    this.gl.bufferData(this.gl.ARRAY_BUFFER, this._glyphBuf.byteLength, this.gl.DYNAMIC_DRAW);
    this._glyphsDirty = true;
  }

  beginCards() {
    this.cardCount = 0;
    this.xformCount = 0;
  }

  beginGlyphs() {
    this.glyphCount = 0;
    this._glyphsDirty = true;
  }

  begin() {
    this.beginCards();
    this.beginGlyphs();
  }

  setCardTransform(cardIndex, x, y, scaleX = 1, scaleY = 1) {
    this._growCards(cardIndex + 1);
    const o = cardIndex * 4;
    this._xformData[o] = x;
    this._xformData[o + 1] = y;
    this._xformData[o + 2] = scaleX;
    this._xformData[o + 3] = scaleY;
    if (cardIndex + 1 > this.xformCount) this.xformCount = cardIndex + 1;
  }

  addCard(x, y, w, h, radius, fill, stroke = [0, 0, 0, 0], opacity = 1, scaleX = 1, scaleY = 1) {
    const idx = this.cardCount;
    this._growCards(idx + 1);
    const o = idx * 16;
    const f = this._cardF32;
    f[o] = x; f[o + 1] = y; f[o + 2] = w; f[o + 3] = h;
    f[o + 4] = fill[0]; f[o + 5] = fill[1]; f[o + 6] = fill[2]; f[o + 7] = fill[3] ?? 1;
    f[o + 8] = stroke[0]; f[o + 9] = stroke[1]; f[o + 10] = stroke[2]; f[o + 11] = stroke[3] ?? 0;
    f[o + 12] = radius; f[o + 13] = opacity; f[o + 14] = 0; f[o + 15] = 0;
    this.cardCount++;
    this.setCardTransform(idx, x, y, scaleX, scaleY);
    return idx;
  }

  /**
   * Appends pre-laid-out glyphs in card-local coordinates bound to `cardIndex`.
   * Pass `reserve` to allocate extra slack for in-place `patchLaidText()` edits.
   */
  addLaidText(laid, localX, localY, packedColor, cardIndex = 0, reserve = 0) {
    const list = laid.glyphs;
    const start = this.glyphCount;
    let nonEmpty = 0;
    for (let i = 0; i < list.length; i++) {
      if (!this.atlas.ensureGlyph(list[i].gid).empty) nonEmpty++;
    }
    const slots = Math.max(nonEmpty, reserve);
    this._growGlyphs(start + slots);

    const f32 = this._glyphF32;
    const u32 = this._glyphU32;
    let written = 0;
    for (let i = 0; i < list.length; i++) {
      const g = list[i];
      const meta = this.atlas.ensureGlyph(g.gid);
      if (meta.empty) continue;
      const o = (start + written) * 16;
      f32[o] = localX + g.x;
      f32[o + 1] = localY + g.y;
      f32[o + 2] = g.size;
      f32[o + 3] = 0;
      f32[o + 4] = meta.xMin;
      f32[o + 5] = meta.yMin;
      f32[o + 6] = meta.xMax;
      f32[o + 7] = meta.yMax;
      f32[o + 8] = meta.bandScaleX;
      f32[o + 9] = meta.bandScaleY;
      f32[o + 10] = meta.bandOffsetX;
      f32[o + 11] = meta.bandOffsetY;
      u32[o + 12] = meta.glyphLocPacked;
      u32[o + 13] = meta.bandMaxPacked;
      u32[o + 14] = packedColor;
      u32[o + 15] = cardIndex >>> 0;
      written++;
    }
    for (; written < slots; written++) {
      f32[(start + written) * 16 + 2] = 0;
    }
    this.glyphCount = start + slots;
    this._glyphsDirty = true;
    return { start, count: slots };
  }

  /**
   * Patches a glyph range in place and uploads only that sub-buffer slice.
   * Returns false if the new text needs more slots than `range.count`.
   */
  patchLaidText(range, laid, localX, localY, packedColor, cardIndex = 0) {
    const list = laid.glyphs;
    let needed = 0;
    for (let i = 0; i < list.length; i++) {
      if (!this.atlas.ensureGlyph(list[i].gid).empty) needed++;
    }
    if (needed > range.count) return false;

    const f32 = this._glyphF32;
    const u32 = this._glyphU32;
    let written = 0;
    for (let i = 0; i < list.length; i++) {
      const g = list[i];
      const meta = this.atlas.ensureGlyph(g.gid);
      if (meta.empty) continue;
      const o = (range.start + written) * 16;
      f32[o] = localX + g.x;
      f32[o + 1] = localY + g.y;
      f32[o + 2] = g.size;
      f32[o + 3] = 0;
      f32[o + 4] = meta.xMin;
      f32[o + 5] = meta.yMin;
      f32[o + 6] = meta.xMax;
      f32[o + 7] = meta.yMax;
      f32[o + 8] = meta.bandScaleX;
      f32[o + 9] = meta.bandScaleY;
      f32[o + 10] = meta.bandOffsetX;
      f32[o + 11] = meta.bandOffsetY;
      u32[o + 12] = meta.glyphLocPacked;
      u32[o + 13] = meta.bandMaxPacked;
      u32[o + 14] = packedColor;
      u32[o + 15] = cardIndex >>> 0;
      written++;
    }
    for (; written < range.count; written++) {
      f32[(range.start + written) * 16 + 2] = 0;
    }
    if (!this._glyphsDirty) {
      const gl = this.gl;
      gl.bindBuffer(gl.ARRAY_BUFFER, this.slugVbo);
      gl.bufferSubData(
        gl.ARRAY_BUFFER,
        range.start * 64,
        this._glyphF32.subarray(range.start * 16, (range.start + range.count) * 16)
      );
    }
    return true;
  }

  draw(cssW, cssH, pxW, pxH, { clear = true } = {}) {
    const gl = this.gl;
    this.atlas.upload();
    if (clear) {
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
    }
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

    let draws = 0;
    if (this.cardCount > 0) {
      gl.useProgram(this.cardProg);
      gl.uniform2f(this.uCardRes, cssW, cssH);
      gl.bindVertexArray(this.cardVao);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.cardVbo);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, this._cardF32.subarray(0, this.cardCount * 16));
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.cardCount);
      draws++;
    }

    if (this.glyphCount > 0) {
      if (this.xformCount > 0) {
        const prevPremul = gl.getParameter(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL);
        if (prevPremul) gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
        gl.activeTexture(gl.TEXTURE2);
        gl.bindTexture(gl.TEXTURE_2D, this.xformTex);
        gl.texSubImage2D(
          gl.TEXTURE_2D, 0, 0, 0, this.xformCount, 1, gl.RGBA, gl.FLOAT,
          this._xformData.subarray(0, this.xformCount * 4)
        );
        if (prevPremul) gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
      }

      gl.useProgram(this.slugProg);
      gl.uniform2f(this.uCssRes, cssW, cssH);
      gl.uniform2f(this.uPxRes, pxW, pxH);
      gl.uniform1f(this.uOpticalWeight, this.opticalWeight);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.atlas.curveTex);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, this.atlas.bandTex);
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, this.xformTex);
      gl.bindVertexArray(this.slugVao);
      if (this._glyphsDirty) {
        gl.bindBuffer(gl.ARRAY_BUFFER, this.slugVbo);
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, this._glyphF32.subarray(0, this.glyphCount * 16));
        this._glyphsDirty = false;
      }
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.glyphCount);
      draws++;
    }

    gl.bindVertexArray(null);
    return draws;
  }

  get activeVramBytes() {
    return this.atlas.vramBytes + this.glyphCount * 64 + this.cardCount * 80;
  }

  get vramBytes() {
    return this.atlas.vramBytes + this._glyphBuf.byteLength + this._cardF32.byteLength + this._xformData.byteLength;
  }

  dispose() {
    const gl = this.gl;
    this.atlas.dispose();
    gl.deleteTexture(this.xformTex);
    gl.deleteProgram(this.slugProg);
    gl.deleteProgram(this.cardProg);
    gl.deleteVertexArray(this.slugVao);
    gl.deleteBuffer(this.slugVbo);
    gl.deleteVertexArray(this.cardVao);
    gl.deleteBuffer(this.cardVbo);
  }
}
