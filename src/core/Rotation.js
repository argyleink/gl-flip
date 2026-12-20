/**
 * Rotation.js
 * Rotation-aware boxes. getBoundingClientRect() returns the axis-aligned
 * bounds of a rotated element, which is wider and taller than the element and
 * has no angle. Drawing a capture into those bounds squashes it into the wrong
 * shape, then the DOM snaps back to the real tilt when the flight lands.
 */

const RAD = Math.PI / 180;
const UNIT = { deg: 1, rad: 1 / RAD, turn: 360, grad: 0.9 };

/** Degrees from a computed `rotate` value ("12deg", "z 12deg", "0 0 1 0.2turn"). */
function rotateDeg(value) {
  if (!value || value === "none") return 0;
  const m = /(-?[\d.]+(?:e-?\d+)?)(deg|rad|turn|grad)\s*$/.exec(value);
  if (!m) return 0;
  // Only a turn about z (the default axis, or an axis of 0 0 ±1) is a 2D tilt
  const head = value.slice(0, m.index).trim();
  let sign = 1;
  if (head && head !== "z") {
    const axis = head.split(/\s+/).map(Number);
    if (axis.length !== 3 || axis[0] !== 0 || axis[1] !== 0 || !axis[2]) return 0;
    sign = Math.sign(axis[2]);
  }
  return sign * parseFloat(m[1]) * UNIT[m[2]];
}

/** Degrees from a computed `transform` matrix() / matrix3d(). */
function matrixDeg(value) {
  if (!value || value === "none") return 0;
  const open = value.indexOf("(");
  const n = value.slice(open + 1, -1).split(",").map(parseFloat);
  // matrix(a, b, ...) and matrix3d(m11, m12, ...) both start with the x basis
  return Math.atan2(n[1], n[0]) / RAD;
}

/** Sum of the 2D rotations on `el` and every ancestor, in degrees. */
export function netRotation(el) {
  let deg = 0;
  for (let cur = el; cur && cur !== document.documentElement; ) {
    const cs = getComputedStyle(cur);
    deg += rotateDeg(cs.rotate) + matrixDeg(cs.transform);
    cur = cur.parentElement || cur.parentNode?.host || null;
  }
  // Wrap to (-180, 180] so springs take the short way round
  deg %= 360;
  if (deg > 180) deg -= 360;
  else if (deg <= -180) deg += 360;
  return deg;
}

/**
 * Viewport box of `el` as an unrotated rect plus the angle it is drawn at:
 * { x, y, w, h, angle } where x/y/w/h is the box before rotating it about its
 * centre. Costs nothing extra unless the bounds disagree with the layout size
 * (rotation or scale somewhere up the tree); only then are styles read.
 */
export function unrotatedBox(el, r = el.getBoundingClientRect()) {
  const box = { x: r.left, y: r.top, w: r.width, h: r.height, angle: 0 };
  const ow = el.offsetWidth;
  const oh = el.offsetHeight;
  if (!ow || !oh || (Math.abs(ow - r.width) < 0.5 && Math.abs(oh - r.height) < 0.5)) return box;
  const angle = netRotation(el);
  if (Math.abs(angle) < 0.05) return box;
  const c = Math.abs(Math.cos(angle * RAD));
  const s = Math.abs(Math.sin(angle * RAD));
  // Any scale up the tree applies to both sides; recover it from the bounds
  const k = r.width / (ow * c + oh * s) || 1;
  box.w = ow * k;
  box.h = oh * k;
  box.x = r.left + (r.width - box.w) * 0.5;
  box.y = r.top + (r.height - box.h) * 0.5;
  box.angle = angle;
  return box;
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
