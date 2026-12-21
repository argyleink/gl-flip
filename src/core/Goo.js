// A smooth union of two flat rounded boxes. Draw only the join, behind the
// original snapshots, so text stays sharp and hit testing doesn't change.
import { GlassGooRenderer } from "./GlassGoo.js";

export const gooSources = {
  vsSource: `#version 300 es
    uniform vec2 uResolution;
    uniform vec4 uRect;
    out vec2 vPoint;
    void main() {
      vec2 corner = vec2(gl_VertexID & 1, gl_VertexID >> 1);
      vPoint = uRect.xy + corner * uRect.zw;
      vec2 clip = vPoint / uResolution * 2.0 - 1.0;
      gl_Position = vec4(clip.x, -clip.y, 0.0, 1.0);
    }
  `,
  fsSource: `#version 300 es
    precision highp float;
    in vec2 vPoint;
    uniform sampler2D uTexFrom;
    uniform sampler2D uTexTo;
    uniform vec4 uBoxA, uBoxB; // center and half size
    uniform vec2 uRadii;
    uniform float uDistance;
    out vec4 fragColor;

    float edge(vec4 box, float r) {
      vec2 q = abs(vPoint - box.xy) - box.zw + r;
      return min(max(q.x, q.y), 0.0) + length(max(q, 0.0)) - r;
    }

    // Sample inside the antialiased curved edge. A rectangular UV clamp
    // alone samples transparent corners on live HTML.
    vec2 edgeUv(vec4 box, float r, float d) {
      vec2 p = vPoint - box.xy;
      vec2 inner = box.zw - r;
      vec2 delta = p - clamp(p, -inner, inner);
      return 0.5 + (p - delta * (d + 2.0) / max(d + r, 0.001)) / (2.0 * box.zw);
    }

    void main() {
      float a = edge(uBoxA, uRadii.x);
      float b = edge(uBoxB, uRadii.y);
      // Polynomial smooth minimum. At the midpoint of a gap g this is
      // g/2 - k/4, so k = 2 * distance puts the join at exactly that gap.
      float k = 2.0 * uDistance;
      float h = max(k - abs(a - b), 0.0);
      float d = min(a, b) - h * h / (4.0 * k);
      float aa = max(fwidth(d) * 0.65, 0.01);
      if (d >= aa || h <= 0.0 || min(a, b) < -1.0) discard;
      // Match each snapshot at its edge, even when the gap is tiny.
      float t = smoothstep(0.0, max(a + b, 0.001), a);
      vec4 color = mix(textureLod(uTexFrom, edgeUv(uBoxA, uRadii.x, a), 0.0),
                       textureLod(uTexTo, edgeUv(uBoxB, uRadii.y, b), 0.0), t);
      fragColor = color * (1.0 - smoothstep(-aa, aa, d));
    }
  `,
};

// Reuse the bounds, but never keep a released item's texture alive.
export class Goo {
  boxes = [];
  count = 0;

  constructor(pipeline) {
    this.pipeline = pipeline;
    this.glass = new GlassGooRenderer(pipeline);
  }

  get glassCount() {
    return this.glass.count;
  }

  addGlass(x, y, w, h, radius, texture, distance, opts) {
    this.glass.add(x, y, w, h, radius, texture, distance, opts);
  }

  drawGlass(width, height, timeSec) {
    return this.glass.draw(width, height, timeSec);
  }

  /** `clip` (optional) is the item's scroll container box, offset from the canvas by offX/offY. */
  add(x, y, w, h, radius, texture, distance, clip = null, offX = 0, offY = 0) {
    if (!(distance > 0) || !Number.isFinite(distance)) return;
    const box = this.boxes[this.count] ??= {};
    this.count++;
    box.x = x + w / 2;
    box.y = y + h / 2;
    box.w = w / 2;
    box.h = h / 2;
    box.r = Math.max(0, Math.min(radius, box.w, box.h));
    box.texture = texture;
    box.distance = distance;
    box.x0 = clip ? clip.x - offX : -Infinity;
    box.y0 = clip ? clip.y - offY : -Infinity;
    box.x1 = clip ? clip.x - offX + clip.w : Infinity;
    box.y1 = clip ? clip.y - offY + clip.h : Infinity;
  }

  draw(width, height) {
    const draws = this.count > 1 ? drawPairs(this.pipeline, this.boxes, this.count, width, height) : 0;
    while (this.count) this.boxes[--this.count].texture = null;
    return draws;
  }
}

function lowerBound(a, b, k) {
  return Math.max(Math.max(a, b) - k, Math.min(a, b) - k / 4 - 1);
}

function drawPairs(pipeline, boxes, count, width, height) {
  const gl = pipeline.gl;
  let loc;
  let draws = 0;
  for (let i = 0; i < count - 1; i++) {
    const a = boxes[i];
    let bound = false;
    for (let j = i + 1; j < count; j++) {
      const b = boxes[j];
      const reach = Math.min(a.distance, b.distance);
      const pad = 2 * reach;
      // Beyond k even the nearest edges are outside the smoothing band.
      // Test the inner rectangles plus their corner radii, including diagonals.
      const radii = a.r + b.r;
      const dx = Math.max(0, Math.abs(a.x - b.x) - a.w - b.w + radii);
      const dy = Math.max(0, Math.abs(a.y - b.y) - a.h - b.h + radii);
      if (dx * dx + dy * dy >= (radii + pad) ** 2) continue;
      // The surface extends at most k/4 beyond the nearer edge. Clip the
      // padded intersection to that envelope, to the viewport and to any
      // scroll container the pair flies in.
      const x = Math.max(0, a.x0, b.x0, lowerBound(a.x - a.w, b.x - b.w, pad));
      const y = Math.max(0, a.y0, b.y0, lowerBound(a.y - a.h, b.y - b.h, pad));
      const w = Math.min(width, a.x1, b.x1, -lowerBound(-a.x - a.w, -b.x - b.w, pad)) - x;
      const h = Math.min(height, a.y1, b.y1, -lowerBound(-a.y - a.h, -b.y - b.h, pad)) - y;
      if (w <= 0 || h <= 0) continue;
      if (!loc) {
        const prog = pipeline.getGooProgram();
        loc = prog.loc;
        gl.useProgram(prog.program);
        gl.bindVertexArray(null);
        gl.blendFunc(gl.ONE_MINUS_DST_ALPHA, gl.ONE);
        gl.uniform2f(loc.uResolution, width, height);
      }
      gl.uniform4f(loc.uRect, x, y, w, h);
      if (!bound) {
        gl.uniform4f(loc.uBoxA, a.x, a.y, a.w, a.h);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, a.texture);
        gl.activeTexture(gl.TEXTURE1);
        bound = true;
      }
      gl.uniform4f(loc.uBoxB, b.x, b.y, b.w, b.h);
      gl.uniform2f(loc.uRadii, a.r, b.r);
      gl.uniform1f(loc.uDistance, reach);
      gl.bindTexture(gl.TEXTURE_2D, b.texture);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      draws++;
    }
  }
  if (draws) gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  return draws;
}
