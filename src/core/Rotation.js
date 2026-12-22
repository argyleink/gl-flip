/**
 * Rotation.js
 * Rotation-aware boxes. getBoundingClientRect() returns the axis-aligned
 * bounds of a rotated element, which is wider and taller than the element and
 * has no angle. Drawing a capture into those bounds squashes it into the wrong
 * shape, then the DOM snaps back to the real tilt when the flight lands.
 */

const RAD = Math.PI / 180;
const UNIT = { deg: 1, rad: 1 / RAD, turn: 360, grad: 0.9 };

/** 2D part [a, b, c, d] of a computed `rotate` ("12deg", "z 12deg", "0 1 0 0.2turn"), or null. */
function rotatePart(value) {
  const m = value && /(-?[\d.]+(?:e[-+]?\d+)?)(deg|rad|turn|grad)\s*$/.exec(value);
  if (!m) return null;
  const rad = parseFloat(m[1]) * UNIT[m[2]] * RAD;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const head = value.slice(0, m.index).trim();
  let axis = [0, 0, 1];
  if (head === "x") axis = [1, 0, 0];
  else if (head === "y") axis = [0, 1, 0];
  else if (head && head !== "z") axis = head.split(/\s+/).map(Number);
  const len = Math.hypot(...axis) || 1;
  const [x, y, z] = axis.map((n) => n / len);
  return [cos + x * x * (1 - cos), x * y * (1 - cos) + z * sin, x * y * (1 - cos) - z * sin, cos + y * y * (1 - cos)];
}

/** 2D part of a computed `scale` ("1.2", "-1 1"), or null. */
function scalePart(value) {
  if (!value || value === "none") return null;
  const n = value.split(/\s+/).map(parseFloat);
  return [n[0], 0, 0, n[1] ?? n[0]];
}

/** 2D part of a computed `transform` (matrix() or matrix3d()), or null. */
function transformPart(value) {
  if (!value || value === "none") return null;
  const n = value.slice(value.indexOf("(") + 1, -1).split(",").map(parseFloat);
  return n.length === 16 ? [n[0], n[1], n[4], n[5]] : n.slice(0, 4);
}

const multiply = (p, q) => [
  p[0] * q[0] + p[2] * q[1], p[1] * q[0] + p[3] * q[1],
  p[0] * q[2] + p[2] * q[3], p[1] * q[2] + p[3] * q[3],
];

/**
 * The transforms on `el` and every ancestor as one 2D linear matrix
 * [a, b, c, d]. Multiplied rather than summed as angles: a mirrored ancestor
 * reverses the turns below it, and scales can differ per axis.
 */
export function netMatrix(el) {
  let net = [1, 0, 0, 1];
  for (let cur = el; cur && cur !== document.documentElement; ) {
    const cs = getComputedStyle(cur);
    // CSS applies rotate, then scale, then transform
    for (const part of [transformPart(cs.transform), scalePart(cs.scale), rotatePart(cs.rotate)]) {
      if (part) net = multiply(part, net);
    }
    cur = cur.parentElement || cur.parentNode?.host || null;
  }
  return net;
}

/**
 * { angle, sx, sy } of a 2D linear matrix, angle in (-180, 180]. Null when it
 * is not a turn plus scale (sheared, or edge-on in 3D). A quad can't be drawn
 * mirrored, so a mirrored box takes whichever upright reading turns it less.
 */
export function turnOf([a, b, c, d]) {
  const sx = Math.hypot(a, b);
  const sy = Math.hypot(c, d);
  if (sx < 1e-3 || sy < 1e-3 || Math.abs(a * c + b * d) > 0.1 * sx * sy) return null;
  let angle = Math.atan2(b, a) / RAD;
  if (a * d - b * c < 0) {
    const other = Math.atan2(-c, d) / RAD;
    if (Math.abs(other) < Math.abs(angle)) angle = other;
  }
  return { angle: angle <= -180 ? 180 : angle, sx, sy };
}

/** The angle equal to `deg` (mod 360) that is the shortest turn from `from`. */
export function nearestTurn(deg, from) {
  const d = deg - from;
  return d > 180 || d < -180 ? deg - 360 * Math.round(d / 360) : deg;
}

/** Bounds of a w x h box turned `angle` degrees. */
export function turnedSize(w, h, angle) {
  const c = Math.abs(Math.cos(angle * RAD));
  const s = Math.abs(Math.sin(angle * RAD));
  return { w: w * c + h * s, h: w * s + h * c };
}

/** Axis-aligned bounds of a { x, y, w, h, angle } box; the box itself when it isn't turned. */
export function boundsOf(box) {
  if (!box.angle) return box;
  const b = turnedSize(box.w, box.h, box.angle);
  return { x: box.x + (box.w - b.w) * 0.5, y: box.y + (box.h - b.h) * 0.5, w: b.w, h: b.h };
}

/** Border-box layout size: offsetWidth/Height, unrounded where the used size says so. */
function layoutSize(el) {
  const cs = getComputedStyle(el);
  let w = parseFloat(cs.width);
  let h = parseFloat(cs.height);
  if (cs.boxSizing !== "border-box") {
    w += parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight) + parseFloat(cs.borderLeftWidth) + parseFloat(cs.borderRightWidth);
    h += parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom) + parseFloat(cs.borderTopWidth) + parseFloat(cs.borderBottomWidth);
  }
  const ow = el.offsetWidth ?? w;
  const oh = el.offsetHeight ?? h;
  return { w: Math.abs(w - ow) <= 1 ? w : ow, h: Math.abs(h - oh) <= 1 ? h : oh };
}

/**
 * Viewport box of `el` as an unrotated rect plus the angle it is drawn at:
 * { x, y, w, h, angle } where x/y/w/h is the box before rotating it about its
 * centre. Costs nothing extra unless the bounds disagree with the layout size
 * (rotation or scale somewhere up the tree); only then are styles read.
 * Pass `turned` when the element is known to be mid-turn: a square at 90
 * degrees and anything at 180 have the bounds of an unturned box.
 */
export function unrotatedBox(el, r = el.getBoundingClientRect(), turned = false) {
  const box = { x: r.left, y: r.top, w: r.width, h: r.height, angle: 0 };
  const ow = el.offsetWidth;
  const oh = el.offsetHeight;
  if (!ow || !oh || (!turned && Math.abs(ow - r.width) < 0.5 && Math.abs(oh - r.height) < 0.5)) return box;
  const net = netMatrix(el);
  const turn = turnOf(net);
  if (!turn || Math.abs(turn.angle) < 0.05) return box;
  const size = layoutSize(el);
  // What the matrix leaves out (CSS zoom, perspective) scales both sides
  const k = r.width / (size.w * Math.abs(net[0]) + size.h * Math.abs(net[2])) || 1;
  box.w = size.w * turn.sx * k;
  box.h = size.h * turn.sy * k;
  box.x = r.left + (r.width - box.w) * 0.5;
  box.y = r.top + (r.height - box.h) * 0.5;
  box.angle = turn.angle;
  return box;
}

/**
 * Reads viewport bounds inside a turned box in that box's own upright frame,
 * relative to its top left. `bounds` is the root's bounding rect, `box` its
 * unrotatedBox().
 */
export class TurnedFrame {
  constructor(bounds, box) {
    this.box = box;
    this.cos = Math.cos(box.angle * RAD);
    this.sin = Math.sin(box.angle * RAD);
    this.midX = bounds.left + bounds.width * 0.5;
    this.midY = bounds.top + bounds.height * 0.5;
  }

  around(r, width, height) {
    const dx = r.left + r.width * 0.5 - this.midX;
    const dy = r.top + r.height * 0.5 - this.midY;
    return {
      left: dx * this.cos + dy * this.sin + (this.box.w - width) * 0.5,
      top: -dx * this.sin + dy * this.cos + (this.box.h - height) * 0.5,
      width,
      height,
    };
  }

  /** Bounds of a descendant in the frame, or null where they can't be recovered (SVG shapes, wrapped inlines). */
  element(node, r = node.getBoundingClientRect()) {
    if (node.ownerSVGElement || node.getClientRects().length !== 1) return null;
    const size = layoutSize(node);
    const net = netMatrix(node);
    const turn = turnOf(net);
    if (!size.w || !size.h || !turn) return null;
    const k = r.width / (size.w * Math.abs(net[0]) + size.h * Math.abs(net[2])) || 1;
    const b = turnedSize(size.w * turn.sx * k, size.h * turn.sy * k, turn.angle - this.box.angle);
    return this.around(r, b.w, b.h);
  }

  /** Bounds of one line of text whose upright height is known. */
  line(r, height) {
    const c = Math.abs(this.cos);
    const s = Math.abs(this.sin);
    const width = c > s ? (r.width - height * s) / c : (r.height - height * c) / s;
    return this.around(r, width, height);
  }
}

/** Hit/placement matrix: scale a size.w x size.h box to w x h at x,y, turned `angle` deg about its centre. */
export function setRotatedMatrix(m, x, y, w, h, sw, sh, angle) {
  const sx = w / Math.max(1, sw);
  const sy = h / Math.max(1, sh);
  if (!angle) {
    m.a = sx; m.b = 0; m.c = 0; m.d = sy; m.e = x; m.f = y;
    return m;
  }
  const cos = Math.cos(angle * RAD);
  const sin = Math.sin(angle * RAD);
  const cx = x + w * 0.5;
  const cy = y + h * 0.5;
  m.a = cos * sx; m.b = sin * sx;
  m.c = -sin * sy; m.d = cos * sy;
  // translate(cx, cy) rotate(angle) translate(-w/2, -h/2)
  m.e = cx - cos * w * 0.5 + sin * h * 0.5;
  m.f = cy - sin * w * 0.5 - cos * h * 0.5;
  return m;
}
