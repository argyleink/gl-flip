import { layoutContent } from "./ContentFit.js";
import { HIT_TRAIL, hitSlack } from "./GlassLayer.js";

// The shader treats the frame and its children as a single group of plain
// quads. The frame draws first and needs no snapshot of the decorated root.
function quad(track, entry, rect) {
  return {
    zIndex: track.zIndex,
    vertexEffect: "none",
    fragmentEffect: "preserve",
    texEntry: entry,
    params: new Float32Array(8),
    spring: { current: rect, velocity: { vx: 0, vy: 0 }, mix: { value: 1 }, effect: 1 },
  };
}

function override(part, key, value) {
  const { style } = part.el;
  if (!part.saved.has(key)) part.saved.set(key, [style.getPropertyValue(key), style.getPropertyPriority(key)]);
  style.setProperty(key, value, "important");
}

function restore(part, key) {
  const saved = part.saved.get(key);
  if (!saved) return;
  part.el.style.setProperty(key, ...saved);
  part.saved.delete(key);
}

// A native field needs real layout for caret movement and scrolling. Only this
// layer repaints. Reserve its largest texture once and sample the populated UVs.
function sizeControl(part, dpr) {
  part.maxW = Math.ceil(Math.max(part.from.w, part.to.w) * dpr);
  part.maxH = Math.ceil(Math.max(part.from.h, part.to.h) * dpr);
  const w = Math.round(part.rect.w * dpr) / dpr;
  const h = Math.round(part.rect.h * dpr) / dpr;
  if (w !== part.width || h !== part.height) {
    for (const prefix of ["", "min-", "max-"]) {
      override(part, prefix + "width", w + "px");
      override(part, prefix + "height", h + "px");
    }
    part.width = w;
    part.height = h;
  }
}

// The shader clips paint in CSS pixels. canvasClip clips hits in drawable-local
// coordinates. It only accepts rectangles, so round the CSS clip where a
// control crosses a curved edge. Avoid any style writes for ordinary motion.
function clipChild(part, box, border, x, y, sx, sy) {
  const w = box.w - 2 * border, h = box.h - 2 * border;
  const radius = Math.max(0, Math.min(box.radius - border, w / 2, h / 2));
  const u = part.item.params;
  u[0] = border - x;
  u[1] = border - y;
  u[2] = w;
  u[3] = h;
  u[4] = radius;
  const clip = part.hit.canvasClip;
  clip.x = u[0] / sx;
  clip.y = u[1] / sy;
  clip.width = w / sx;
  clip.height = h / sy;
  const r = part.item.spring.current;
  const dx = Math.max(0, radius - Math.max(0, Math.min(x - border, box.w - border - x - r.w)));
  const dy = Math.max(0, radius - Math.max(0, Math.min(y - border, box.h - border - y - r.h)));
  if (part.interactive && dx * dx + dy * dy > radius * radius) {
    const right = r.w / sx - clip.x - clip.width;
    const bottom = r.h / sy - clip.y - clip.height;
    override(part, "clip-path", `inset(${clip.y}px ${right}px ${bottom}px ${clip.x}px round ${radius / sx}px / ${radius / sy}px)`);
  } else {
    restore(part, "clip-path");
  }
}

const near = (a, b, slack) => Math.abs(a.x - b.x) <= slack && Math.abs(a.y - b.y) <= slack &&
  Math.abs(a.w - b.w) <= slack && Math.abs(a.h - b.h) <= slack;

export class Promotion {
  constructor(track, plan, glass) {
    this.track = track;
    this.root = track.el;
    this.plan = plan;
    this.glass = glass;
    this.frame = quad(track, track.texEntry, track.spring.current);
    this.frame.shadow = track.shadow;
    this.frame.promotion = this;
    this.frame.params[7] = 1;
    this.items = [this.frame];
    this.matrix = new DOMMatrix();
    this.pending = plan.layers.length > 0;
    this.liveLayout = false;
    for (const p of plan.layers) {
      p.saved = new Map();
      p.hadStyle = p.el.hasAttribute("style");
      p.interactive = p.el.matches("input,button,a,select,textarea,[tabindex]") ||
        !!p.el.querySelector("input,button,a,select,textarea,[tabindex]");
      if (p.resize || (plan.last.clip && p.interactive)) this.liveLayout = true;
      p.hit = { canvasTransform: new DOMMatrix() };
      p.synced = null; // the box last handed to updateElementGeometry()
      if (plan.last.clip) p.hit.canvasClip = {};
      else if (p.text) {
        // Empty space in the text layer must not intercept clicks.
        const { to, surface } = p;
        p.hit.canvasClip = { x: to.x - surface.x, y: to.y - surface.y, width: to.w, height: to.h };
      }
      p.el.setAttribute("drawable", "");
      const entry = glass.pool.register(p.el, { upgrade: false });
      entry.hic = true;
      p.item = quad(track, entry, { radius: 0 });
      this.items.push(p.item);
    }
    // A parked root still clips native hits to its scaled destination radius.
    // The controls already clip to the live curve. Avoid intersecting both
    // masks on reversal. Parking restores the original inline style at home.
    if (plan.last.clip && this.liveLayout) this.root.style.setProperty("overflow", "visible", "important");
  }

  // An interruption starts from the visible layers, not their parked layout.
  snapshot(box) {
    const { last, layers } = this.plan;
    const parts = new Map(last.parts);
    for (const p of layers) {
      const key = p.text ? "text" : "rect";
      parts.set(p.el, { ...parts.get(p.el), [key]: { ...p.rect } });
    }
    const u = this.frame.params;
    return { ...last, w: box.w, h: box.h, parts, fill: u.slice(0, 3), stroke: u.slice(4, 7), border: u[3] };
  }

  update(box) {
    const { plan, frame, glass } = this;
    layoutContent(plan, box, frame.params);
    for (const p of plan.layers) {
      if (p.resize) sizeControl(p, glass._dpr);
      const { rect, to, surface } = p;
      const sx = p.resize ? 1 : rect.w / to.w;
      const sy = p.resize ? 1 : rect.h / to.h;
      const x = rect.x - (to.x - surface.x) * sx;
      const y = rect.y - (to.y - surface.y) * sy;
      const r = p.item.spring.current;
      r.x = box.x + x;
      r.y = box.y + y;
      r.w = p.resize ? p.width : surface.w * sx;
      r.h = p.resize ? p.height : surface.h * sy;
      const m = p.hit.canvasTransform;
      m.a = sx;
      m.d = sy;
      m.e = r.x - glass._cssRect.left;
      m.f = r.y - glass._cssRect.top;
      if (plan.last.clip) clipChild(p, box, frame.params[3], x, y, sx, sy);
    }
    if (this.liveLayout) this.pending = true;
  }

  needsPaint(changed) {
    return this.pending || !changed || (changed.length && this.plan.layers.some((p) => changed.includes(p.el)));
  }

  upload(changed) {
    if (this.failed) return false;
    const { pool } = this.glass;
    for (const p of this.plan.layers) {
      if (!this.root.contains(p.el) || p.el.parentElement !== this.plan.last.parts.get(p.el).parent) return false;
      const entry = p.item.texEntry;
      if (entry.texTo.w > 1 && !entry.dirty && changed && !changed.includes(p.el)) continue;
      if (!pool.uploadParked(p.el, p.resize ? p : null)) return false;
      if (p.resize) {
        p.item.params[5] = p.usedW / entry.texTo.w;
        p.item.params[6] = p.usedH / entry.texTo.h;
      }
    }
    this.pending = false;
    return true;
  }

  hasTextures() {
    return this.plan.layers.every((p) => p.item.texEntry.texTo.w > 1);
  }

  /** Gives a layer the hit shape it has in the final layout, and returns its box there. */
  _land({ surface, hit }, box) {
    const { last } = this.plan;
    hit.canvasTransform.a = hit.canvasTransform.d = 1;
    if (last.clip) {
      const clip = hit.canvasClip;
      clip.x = last.border - surface.x;
      clip.y = last.border - surface.y;
      clip.width = last.w - 2 * last.border;
      clip.height = last.h - 2 * last.border;
    }
    return { x: box.x + surface.x, y: box.y + surface.y, w: surface.w, h: surface.h };
  }

  syncGeometry() {
    // A decoration-only shell keeps the glass layer's usual hit-test budget.
    if (!this.plan.layers.length) return this.glass.syncGeometry(this.track);
    const { canvas, parking, _cssRect: offset } = this.glass;
    const rec = parking.records.get(this.root);
    // So does a card with layers: on its landing spot while it moves fast, then
    // trailing the drawn boxes by a few px (GlassLayer._syncHit says why). All
    // or none, because every call also raises its target in hit order. Fields
    // that resize and curved clips repaint each frame anyway and stay exact.
    // A card retargeted to another size has no measured landing layout.
    const { track: { spring: s }, plan: { last } } = this;
    const slack = hitSlack(s);
    const landing = !slack && !this.liveLayout &&
      Math.abs(s.w.target - last.w) < 1 && Math.abs(s.h.target - last.h) < 1;
    const r = landing
      ? { x: s.x.target + s.magX.target, y: s.y.target + s.magY.target, w: s.w.target, h: s.h.target }
      : this.frame.spring.current;
    const boxes = this.plan.layers.map((p) => (landing ? this._land(p, r) : p.item.spring.current));
    if (!this.liveLayout && rec?.hit && near(r, rec.hit, slack || HIT_TRAIL) &&
        this.plan.layers.every((p, i) => p.synced && near(boxes[i], p.synced, slack || HIT_TRAIL))) return;
    const m = this.matrix;
    m.a = r.w / last.w;
    m.d = r.h / last.h;
    m.e = r.x - offset.left;
    m.f = r.y - offset.top;
    try {
      canvas.updateElementGeometry(this.root, { canvasTransform: m });
      if (rec) rec.hit = { x: r.x, y: r.y, w: r.w, h: r.h, angle: 0 };
      this.plan.layers.forEach((p, i) => {
        const { x, y, w, h } = boxes[i];
        // The canvas may have moved since update()
        p.hit.canvasTransform.e = x - offset.left;
        p.hit.canvasTransform.f = y - offset.top;
        canvas.updateElementGeometry(p.el, p.hit);
        p.synced = { x, y, w, h };
      });
    } catch {
      // A removed child or a browser that only supports direct drawables.
      this.invalidate();
    }
  }

  invalidate() {
    this.failed = true;
    this.pending = true;
  }

  dispose() {
    for (const p of this.plan.layers) {
      p.el.removeAttribute("drawable");
      for (const key of p.saved.keys()) restore(p, key);
      if (!p.hadStyle && !p.el.style.length && p.el.hasAttribute("style")) p.el.removeAttribute("style");
      this.glass.pool.unregister(p.el);
    }
    this.glass.pool.markDirty(this.root);
  }
}
