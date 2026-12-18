/**
 * SlugRenderer.js
 * Pure WebGL2 (GLSL ES 3.00) implementation of Eric Lengyel's Slug font
 * rendering algorithm, with analytical SDF card shells in the same draw.
 *
 * Credit: Slug algorithm reference shaders Copyright 2017 Eric Lengyel
 * (MIT / Apache-2.0, patent dedicated to the public domain).
 * https://github.com/EricLengyel/Slug
 */

const TEX_WIDTH = 4096;
const LOG_TEX_WIDTH = 12;
const BAND_EPS = 1 / 1024;
// One band per curve keeps each band's list short, which is what a pixel
// pays for. Past 32 the lists stop shrinking. Measurements: docs/pipeline-lab.md.
const MAX_BANDS = 32;
// Glyph table: three texels per glyph, 64 glyphs per row
const GLYPH_COLS = 64;
// Card table: four texels per card, 256 cards per row
const CARD_COLS = 256;
const SHELL = 0xffffffff;
const INSTANCE_BYTES = 24;

const VS = `#version 300 es
  precision highp float;
  precision highp int;

  // One instance per glyph or card shell, in paint order. Static until text changes.
  layout(location = 0) in vec3 iPos;  // card-local x, baseline y, font size
  layout(location = 1) in uvec3 iRef; // glyph index or SHELL, RGBA8 colour, card index

  uniform vec2 uCssResolution;
  uniform vec2 uPixelResolution;
  uniform sampler2D uCards;  // per card: (x, y, scaleX, scaleY) (w, h, radius, opacity) (fill) (stroke rgb, width)
  uniform sampler2D uGlyphs; // per glyph: (em box) (band scale, offset) (band data x, y, max band x, y)

  out vec2 vCoord;       // glyph: em space. shell: px from the card's centre
  out vec4 vColor;
  flat out vec4 vParams; // glyph: band scale and offset. shell: half size, radius, stroke width
  flat out vec4 vStroke; // shell: stroke rgb, card opacity
  flat out ivec4 vGlyph; // glyph: band data x, y, max band x, y. shell: -1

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
    int card = int(iRef.z);
    ivec2 at = ivec2((card & ${CARD_COLS - 1}) * 4, card / ${CARD_COLS});
    vec4 place = texelFetch(uCards, at, 0);
    vec4 box = texelFetch(uCards, at + ivec2(1, 0), 0);
    vec2 corner = vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1));
    vec4 m0 = vec4(2.0 / uCssResolution.x, 0.0, 0.0, -1.0);
    vec4 m1 = vec4(0.0, -2.0 / uCssResolution.y, 0.0, 1.0);

    if (iRef.x == ${SHELL}u) {
      vec4 stroke = texelFetch(uCards, at + ivec2(3, 0), 0);
      vec2 px = place.xy + corner * box.xy;
      vCoord = (corner - 0.5) * box.xy;
      vColor = texelFetch(uCards, at + ivec2(2, 0), 0);
      vParams = vec4(box.xy * 0.5, box.z, stroke.w);
      vStroke = vec4(stroke.rgb, box.w);
      vGlyph = ivec4(-1);
      gl_Position = vec4(px.x * m0.x + m0.w, px.y * m1.y + m1.w, 0.0, 1.0);
      return;
    }

    vStroke = vec4(0.0);
    if (iPos.z <= 0.0) {
      // An unused slot kept in reserve for longer text
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      vCoord = vec2(0.0);
      vColor = vec4(0.0);
      vParams = vec4(0.0);
      vGlyph = ivec4(0);
      return;
    }

    int glyph = int(iRef.x);
    ivec2 gt = ivec2((glyph & ${GLYPH_COLS - 1}) * 3, glyph / ${GLYPH_COLS});
    vec4 box2 = texelFetch(uGlyphs, gt, 0);
    vec2 size = iPos.z * place.zw;
    vec2 pen = place.xy + iPos.xy * place.zw;

    // corner.y = 0 is the top, which is yMax in TrueType's y-up em space
    vec2 em = vec2(mix(box2.x, box2.z, corner.x), mix(box2.w, box2.y, corner.y));
    vec2 posXY = vec2(pen.x + em.x * size.x, pen.y - em.y * size.y);
    vec4 jac = vec4(1.0 / max(size.x, 1e-4), 0.0, 0.0, -1.0 / max(size.y, 1e-4));

    vec2 p;
    vCoord = slugDilate(vec4(posXY, corner * 2.0 - 1.0), em, jac, m0, m1, vec4(0.0, 0.0, 0.0, 1.0), uPixelResolution, p);
    gl_Position = vec4(p.x * m0.x + m0.w, p.y * m1.y + m1.w, 0.0, 1.0);

    vParams = texelFetch(uGlyphs, gt + ivec2(1, 0), 0);
    vGlyph = ivec4(texelFetch(uGlyphs, gt + ivec2(2, 0), 0));
    uint c = iRef.y;
    vColor = vec4(float(c & 0xFFu), float((c >> 8u) & 0xFFu), float((c >> 16u) & 0xFFu), float(c >> 24u)) / 255.0;
    vColor.a *= box.w;
  }
`;

const FS = `#version 300 es
  precision highp float;
  precision highp int;
  precision highp usampler2D;

  uniform sampler2D uCurveTex;
  uniform usampler2D uBandTex;
  uniform float uOpticalWeight;

  in vec2 vCoord;
  in vec4 vColor;
  flat in vec4 vParams;
  flat in vec4 vStroke;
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

  // A rounded rectangle with its border mixed in from the same distance field
  vec4 shell() {
    vec2 halfSize = vParams.xy;
    float r = min(vParams.z, min(halfSize.x, halfSize.y));
    vec2 q = abs(vCoord) - halfSize + vec2(r);
    float sdf = min(max(q.x, q.y), 0.0) + length(max(q, 0.0)) - r;
    float aa = max(fwidth(sdf) * 0.65, 0.25);
    float edge = vParams.w <= 0.0 ? 0.0 : smoothstep(-aa, aa, sdf + vParams.w);
    float a = vColor.a * (1.0 - smoothstep(-aa, aa, sdf)) * vStroke.a;
    return vec4(mix(vColor.rgb, vStroke.rgb, edge) * a, a);
  }

  void main() {
    vec4 color = vGlyph.x < 0 ? shell() : vec4(vColor.rgb, 1.0) * (vColor.a * slugRender(vCoord, vParams, vGlyph));
    if (color.a <= 0.001) discard;
    fragColor = color;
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
 * Rows of raw numbers the shaders read with texelFetch(). Grows by doubling
 * and uploads only the rows written since the last upload, so a new glyph
 * costs its own rows and not the whole table.
 */
class DataTexture {
  constructor(gl, width, channels, internalFormat, format, type, ArrayType) {
    this.gl = gl;
    this.width = width;
    this.stride = width * channels;
    this.internalFormat = internalFormat;
    this.format = format;
    this.type = type;
    this.data = new ArrayType(this.stride);
    this.bytesPerRow = width * channels * (internalFormat === gl.RGBA16F ? 2 : this.data.BYTES_PER_ELEMENT);
    this.rows = 1;
    this.allocated = 0;
    this.lo = 0;
    this.hi = 0;
    this.texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  }

  /** Makes rows [0, rows) writable and returns the array to write into. */
  reserve(rows) {
    if (rows > this.rows) {
      if (rows * this.stride > this.data.length) {
        const next = new this.data.constructor(Math.max(rows, this.rows * 2) * this.stride);
        next.set(this.data);
        this.data = next;
      }
      this.rows = rows;
    }
    return this.data;
  }

  touch(first, last = first) {
    if (first < this.lo) this.lo = first;
    if (last > this.hi) this.hi = last;
  }

  /** Call with the texture's unit active. */
  upload() {
    if (this.lo > this.hi) return;
    const gl = this.gl;
    // These are numbers, not colours. A layer sharing the context (the glass
    // layer does) may have premultiplied unpacking on, which would scale them.
    const premultiply = gl.getParameter(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL);
    if (premultiply) gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    if (this.rows > this.allocated) {
      // Exact the first time, then a quarter spare so growth is not a reallocation per row
      this.allocated = this.allocated ? this.rows + Math.ceil(this.rows / 4) : this.rows;
      gl.texImage2D(gl.TEXTURE_2D, 0, this.internalFormat, this.width, this.allocated, 0, this.format, this.type, null);
      this.lo = 0;
      this.hi = this.rows - 1;
    }
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, this.lo, this.width, this.hi - this.lo + 1, this.format, this.type,
      this.data, this.lo * this.stride);
    if (premultiply) gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    this.lo = Infinity;
    this.hi = -1;
  }

  get bytes() {
    return Math.max(this.allocated, 1) * this.bytesPerRow;
  }

  dispose() {
    this.gl.deleteTexture(this.texture);
  }
}

/**
 * Packs parsed TTF glyphs into three GPU tables:
 * - curves (RGBA16F): quadratic Bezier control points with shared contour endpoints
 * - bands  (RG16UI):  horizontal and vertical band headers, then each band's curves, sorted
 * - glyphs (RGBA32F): per glyph, its em box, band transform and where its bands start
 */
export class SlugFontAtlas {
  constructor(gl, font) {
    this.gl = gl;
    this.font = font;
    this.glyphs = new Map();
    this.curves = new DataTexture(gl, TEX_WIDTH, 4, gl.RGBA16F, gl.RGBA, gl.FLOAT, Float32Array);
    this.bands = new DataTexture(gl, TEX_WIDTH, 2, gl.RG16UI, gl.RG_INTEGER, gl.UNSIGNED_SHORT, Uint16Array);
    this.table = new DataTexture(gl, GLYPH_COLS * 3, 4, gl.RGBA32F, gl.RGBA, gl.FLOAT, Float32Array);
    this._curveX = 0;
    this._curveY = 0;
    this._bandX = 0;
    this._bandY = 0;
    this.stats = { packedGlyphs: 0, totalCurves: 0, curveTexels: 0, bandTexels: 0 };
  }

  _allocBandRun(len) {
    if (this._bandX + len > TEX_WIDTH) {
      this._bandX = 0;
      this._bandY++;
    }
    this.bands.reserve(this._bandY + 1);
    this.bands.touch(this._bandY);
    const x = this._bandX;
    this._bandX += len;
    this.stats.bandTexels += len;
    return [x, this._bandY];
  }

  ensureGlyph(gid) {
    let meta = this.glyphs.get(gid);
    if (meta !== undefined) return meta;

    const g = this.font.getGlyph(gid);
    if (!g || g.empty) {
      meta = { empty: true, index: 0 };
      this.glyphs.set(gid, meta);
      return meta;
    }

    const packedCurves = [];
    for (const contour of g.contours) {
      const texelsNeeded = contour.length + 1;
      if (this._curveX + texelsNeeded > TEX_WIDTH) {
        this._curveX = 0;
        this._curveY++;
      }
      const data = this.curves.reserve(this._curveY + 1);
      this.curves.touch(this._curveY);
      const rowOff = this._curveY * TEX_WIDTH;
      for (let i = 0; i < contour.length; i++) {
        const q = contour[i];
        const cx = this._curveX;
        const idx = (rowOff + cx) * 4;
        data[idx] = q.p1x;
        data[idx + 1] = q.p1y;
        data[idx + 2] = q.p2x;
        data[idx + 3] = q.p2y;
        packedCurves.push({
          cx, cy: this._curveY,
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
      data[idx] = last.p3x;
      data[idx + 1] = last.p3y;
      data[idx + 2] = 0;
      data[idx + 3] = 0;
      this._curveX++;
      this.stats.curveTexels += texelsNeeded;
    }

    const nCurves = packedCurves.length;
    const numH = Math.max(1, Math.min(MAX_BANDS, nCurves));
    const numV = numH;
    const spanX = Math.max(g.xMax - g.xMin, 1e-5);
    const spanY = Math.max(g.yMax - g.yMin, 1e-5);
    const bandScaleX = numV / spanX;
    const bandScaleY = numH / spanY;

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

    // Headers for every band on one row, then each band's curve list on one row
    const [gx, gy] = this._allocBandRun(numH + numV);
    const baseLinear = gy * TEX_WIDTH + gx;
    const writeBands = (lists, first) => {
      for (let b = 0; b < lists.length; b++) {
        const list = lists[b];
        let offset = 0;
        if (list.length) {
          const [lx, ly] = this._allocBandRun(list.length);
          offset = ly * TEX_WIDTH + lx - baseLinear;
          const data = this.bands.data;
          for (let i = 0; i < list.length; i++) {
            const p = (ly * TEX_WIDTH + lx + i) * 2;
            data[p] = list[i].cx;
            data[p + 1] = list[i].cy;
          }
        }
        const hp = (gy * TEX_WIDTH + gx + first + b) * 2;
        this.bands.data[hp] = list.length;
        this.bands.data[hp + 1] = offset;
      }
    };
    writeBands(hBands, 0);
    writeBands(vBands, numH);

    const index = this.stats.packedGlyphs++;
    const row = Math.floor(index / GLYPH_COLS);
    const table = this.table.reserve(row + 1);
    this.table.touch(row);
    table.set([
      g.xMin, g.yMin, g.xMax, g.yMax,
      bandScaleX, bandScaleY, -g.xMin * bandScaleX, -g.yMin * bandScaleY,
      gx, gy, numV - 1, numH - 1,
    ], (row * GLYPH_COLS + index % GLYPH_COLS) * 12);

    meta = { empty: false, index };
    this.glyphs.set(gid, meta);
    this.stats.totalCurves += nCurves;
    return meta;
  }

  prepackAscii() {
    for (let cp = 32; cp <= 126; cp++) this.ensureGlyph(this.font.glyphIdForCodePoint(cp));
  }

  /** Binds the three tables to units 0, 1 and 3, uploading whatever changed. */
  bind() {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.curves.texture);
    this.curves.upload();
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.bands.texture);
    this.bands.upload();
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, this.table.texture);
    this.table.upload();
  }

  get vramBytes() {
    return this.curves.bytes + this.bands.bytes + this.table.bytes;
  }

  dispose() {
    this.curves.dispose();
    this.bands.dispose();
    this.table.dispose();
  }
}

/**
 * Cards and their text in one instanced draw. The instances are a stream in
 * paint order (a shell, its glyphs, the next shell, ...), so a card covers
 * the text of every card under it. What moves per frame is one row of card
 * state, not the stream.
 */
export class SlugCardRenderer {
  constructor(gl, font, { opticalWeight = 0 } = {}) {
    this.gl = gl;
    this.font = font;
    this.opticalWeight = opticalWeight;
    this.atlas = new SlugFontAtlas(gl, font);
    this.cards = new DataTexture(gl, CARD_COLS * 4, 4, gl.RGBA32F, gl.RGBA, gl.FLOAT, Float32Array);
    this.cardCount = 0;

    this.program = compile(gl, VS, FS);
    this.uCssRes = gl.getUniformLocation(this.program, "uCssResolution");
    this.uPxRes = gl.getUniformLocation(this.program, "uPixelResolution");
    this.uOpticalWeight = gl.getUniformLocation(this.program, "uOpticalWeight");
    gl.useProgram(this.program);
    gl.uniform1i(gl.getUniformLocation(this.program, "uCurveTex"), 0);
    gl.uniform1i(gl.getUniformLocation(this.program, "uBandTex"), 1);
    gl.uniform1i(gl.getUniformLocation(this.program, "uCards"), 2);
    gl.uniform1i(gl.getUniformLocation(this.program, "uGlyphs"), 3);

    this._buf = new ArrayBuffer(256 * INSTANCE_BYTES);
    this._f32 = new Float32Array(this._buf);
    this._u32 = new Uint32Array(this._buf);
    this.count = 0;
    this.glyphCount = 0;
    // Bytes of the stream the GPU buffer does not have yet
    this._dirtyFrom = 0;
    this._allocated = 0;

    this.vao = gl.createVertexArray();
    this.vbo = gl.createBuffer();
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, INSTANCE_BYTES, 0);
    gl.vertexAttribDivisor(0, 1);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribIPointer(1, 3, gl.UNSIGNED_INT, INSTANCE_BYTES, 12);
    gl.vertexAttribDivisor(1, 1);
    gl.bindVertexArray(null);
  }

  /** Empties the stream. Card state set with setCard() is kept. */
  begin() {
    this.count = 0;
    this.glyphCount = 0;
    this._dirtyFrom = 0;
  }

  _slots(n) {
    const start = this.count;
    const need = (start + n) * INSTANCE_BYTES;
    if (need > this._buf.byteLength) {
      const next = new ArrayBuffer(Math.max(need, this._buf.byteLength * 2));
      new Uint8Array(next).set(new Uint8Array(this._buf));
      this._buf = next;
      this._f32 = new Float32Array(next);
      this._u32 = new Uint32Array(next);
    }
    this.count += n;
    if (start < this._dirtyFrom) this._dirtyFrom = start;
    return start;
  }

  /**
   * One card's state for this frame: where it is, how its text scales with
   * it, and what its shell looks like. Colours are [r, g, b, a] in 0..1.
   */
  setCard(index, x, y, w, h, radius, fill, stroke, strokeWidth = 0, opacity = 1, scaleX = 1, scaleY = 1) {
    const row = Math.floor(index / CARD_COLS);
    const d = this.cards.reserve(row + 1);
    this.cards.touch(row);
    const o = index * 16;
    d[o] = x; d[o + 1] = y; d[o + 2] = scaleX; d[o + 3] = scaleY;
    d[o + 4] = w; d[o + 5] = h; d[o + 6] = radius; d[o + 7] = opacity;
    d[o + 8] = fill[0]; d[o + 9] = fill[1]; d[o + 10] = fill[2]; d[o + 11] = fill[3] ?? 1;
    d[o + 12] = stroke[0]; d[o + 13] = stroke[1]; d[o + 14] = stroke[2]; d[o + 15] = strokeWidth;
    if (index >= this.cardCount) this.cardCount = index + 1;
  }

  /** Appends the card's rounded rectangle to the stream. */
  addShell(cardIndex) {
    const i = this._slots(1) * 6;
    this._u32[i + 3] = SHELL;
    this._u32[i + 5] = cardIndex;
  }

  _write(slot, laid, localX, localY, packedColor, cardIndex, limit) {
    const f32 = this._f32;
    const u32 = this._u32;
    let written = 0;
    for (const g of laid.glyphs) {
      const meta = this.atlas.ensureGlyph(g.gid);
      if (meta.empty) continue;
      if (written === limit) return -1;
      const i = (slot + written++) * 6;
      f32[i] = localX + g.x;
      f32[i + 1] = localY + g.y;
      f32[i + 2] = g.size;
      u32[i + 3] = meta.index;
      u32[i + 4] = packedColor;
      u32[i + 5] = cardIndex;
    }
    // Size 0 marks a slot held in reserve
    for (let k = written; k < limit; k++) {
      const i = (slot + k) * 6;
      f32[i + 2] = 0;
      u32[i + 3] = 0;
      u32[i + 5] = cardIndex;
    }
    return written;
  }

  /**
   * Appends laid-out glyphs in card-local coordinates. `reserve` keeps extra
   * slots so patchLaidText() can fit longer text later without a rebuild.
   */
  addLaidText(laid, localX, localY, packedColor, cardIndex = 0, reserve = 0) {
    let glyphs = 0;
    for (const g of laid.glyphs) if (!this.atlas.ensureGlyph(g.gid).empty) glyphs++;
    const count = Math.max(glyphs, reserve);
    const start = this._slots(count);
    this._write(start, laid, localX, localY, packedColor, cardIndex, count);
    this.glyphCount += count;
    return { start, count };
  }

  /** Rewrites a range in place. False when the text needs more slots than the range has. */
  patchLaidText(range, laid, localX, localY, packedColor, cardIndex = 0) {
    if (this._write(range.start, laid, localX, localY, packedColor, cardIndex, range.count) < 0) return false;
    const gl = this.gl;
    if (range.start >= this._dirtyFrom) return true;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
    gl.bufferSubData(gl.ARRAY_BUFFER, range.start * INSTANCE_BYTES, new Uint8Array(this._buf, range.start * INSTANCE_BYTES, range.count * INSTANCE_BYTES));
    return true;
  }

  draw(cssW, cssH, pxW, pxH, { clear = true } = {}) {
    const gl = this.gl;
    if (clear) {
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
    }
    if (!this.count) return 0;
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

    gl.bindVertexArray(this.vao);
    if (this._dirtyFrom < this.count) {
      gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
      if (this._buf.byteLength > this._allocated) {
        gl.bufferData(gl.ARRAY_BUFFER, this._buf.byteLength, gl.DYNAMIC_DRAW);
        this._allocated = this._buf.byteLength;
        this._dirtyFrom = 0;
      }
      const from = this._dirtyFrom * INSTANCE_BYTES;
      gl.bufferSubData(gl.ARRAY_BUFFER, from, new Uint8Array(this._buf, from, this.count * INSTANCE_BYTES - from));
    }
    this._dirtyFrom = Infinity;

    this.atlas.bind();
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.cards.texture);
    this.cards.upload();

    gl.useProgram(this.program);
    gl.uniform2f(this.uCssRes, cssW, cssH);
    gl.uniform2f(this.uPxRes, pxW, pxH);
    gl.uniform1f(this.uOpticalWeight, this.opticalWeight);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.count);
    gl.bindVertexArray(null);
    return 1;
  }

  /** Bytes in use: the atlas, the instance stream and the card rows. */
  get activeVramBytes() {
    return this.atlas.vramBytes + this.count * INSTANCE_BYTES + this.cardCount * 64;
  }

  /** Bytes allocated on the GPU. */
  get vramBytes() {
    return this.atlas.vramBytes + this._allocated + this.cards.bytes;
  }

  dispose() {
    const gl = this.gl;
    this.atlas.dispose();
    this.cards.dispose();
    gl.deleteProgram(this.program);
    gl.deleteVertexArray(this.vao);
    gl.deleteBuffer(this.vbo);
  }
}
