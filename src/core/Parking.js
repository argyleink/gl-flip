/**
 * Parking.js
 * On-demand HTML-in-Canvas for ordinary page elements.
 *
 * "Parking" an element moves it, as a `drawable` child, into the shared glass
 * layer canvas (made `content="drawable"` the first time anything parks), leaving
 * an invisible placeholder in its slot so the page around it does not reflow.
 * While parked, the browser records a paint snapshot of the live element and the
 * glass layer copies it to a texture with `texElementSubImage2D()` inside the
 * canvas `paint` event; `updateElementGeometry()` keeps hit testing where the
 * element is drawn. "Homing" moves it back into its slot.
 *
 * Moves use `Element.moveBefore()` (state-preserving: focus, caret, selection,
 * running CSS animations, media and iframes survive), falling back to
 * insertBefore + focus/selection restore where moveBefore refuses.
 *
 * Nothing here is eager: the canvas becomes drawable on first park, placeholders
 * are created per element on first park and reused, the fidelity check runs once
 * per element (and again only when its class list changed).
 *
 * https://github.com/WICG/html-in-canvas
 */

import { supportsHtmlInCanvas } from "./DrawableSurface.js";
import { netMatrix, TurnedFrame, turnedSize, unrotatedBox } from "./Rotation.js";

export { supportsHtmlInCanvas };

// Inherited properties copied onto the parked root so it renders as it did in
// its slot even though its new ancestor is the canvas (which inherits from body).
const INHERITED = [
  "color", "font-family", "font-size", "font-style", "font-weight", "font-stretch",
  "font-variant", "font-feature-settings", "font-variation-settings", "line-height",
  "letter-spacing", "word-spacing", "text-align", "text-indent", "text-transform",
  "text-rendering", "white-space", "direction", "writing-mode", "tab-size",
  "hyphens", "overflow-wrap", "word-break", "cursor", "list-style-type",
  "-webkit-font-smoothing",
];

// Compared before and after the move to decide whether the parked copy still
// looks like the original (descendant/ancestor selectors, custom properties
// set on ancestors and container queries can all change it).
const FINGERPRINT = [
  "display", "color", "background-color", "background-image", "font-size",
  "font-weight", "font-family", "line-height", "letter-spacing", "padding-top",
  "padding-left", "border-top-width", "border-top-color", "border-left-width",
  "opacity", "text-transform", "gap", "flex-direction", "grid-template-columns",
];
const FINGERPRINT_MAX_NODES = 24;

// getComputedStyle resolves a unitless line-height to px. Pinning that px on a
// parked root would hand children with their own font-size the root's line
// height instead of their own ratio (a fingerprint reject, then a raster), and
// a ratio and a length that resolve alike would look equal to body's.
export function inheritedValue(el, cs, prop) {
  if (prop === "line-height") {
    try {
      const v = el.computedStyleMap?.().get(prop);
      if (v && v.unit === "number") return String(v.value);
    } catch { /* no Typed OM */ }
  }
  return cs.getPropertyValue(prop);
}

// Distinct classNames remembered per element (oldest dropped first)
const VERDICTS_PER_EL = 8;
// Subpixel slack for the fingerprint compare. The canvas parks an element at a
// different fractional offset than its slot, so LayoutUnit snapping can hand
// the leftover 1/64px to a different grid track (80.2083px -> 80.1979px) or
// nudge a child box across a rounding edge. Those aren't style changes; a
// real one (another selector matching) moves things by whole pixels or more.
// Only layout-resolved values get the slack (child boxes, resolved grid
// tracks); declared lengths like font-size or padding still compare exactly.
const FINGERPRINT_PX_SLACK = 0.5;
const FINGERPRINT_LAYOUT_RESOLVED = new Set(["grid-template-columns"]);
const PX_TOKEN = /^-?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?px$/i;

function sameFingerprintValue(a, b) {
  if (a === b) return true;
  if (typeof a === "number" && typeof b === "number") return Math.abs(a - b) <= FINGERPRINT_PX_SLACK;
  if (typeof a !== "string" || typeof b !== "string") return false;
  const ta = a.split(" ");
  const tb = b.split(" ");
  if (ta.length !== tb.length) return false;
  for (let i = 0; i < ta.length; i++) {
    const x = ta[i];
    const y = tb[i];
    if (x === y) continue;
    if (!PX_TOKEN.test(x) || !PX_TOKEN.test(y)) return false;
    if (Math.abs(parseFloat(x) - parseFloat(y)) > FINGERPRINT_PX_SLACK) return false;
  }
  return true;
}

// Atomic inline boxes: an empty inline-block slot does not share their baseline
const INLINE_BOX = /^inline-(block|flex|grid)$/;
const LAYOUT_SKIP_VALS = new Set(["", "0px", "auto", "none", "normal", "baseline", "0"]);

const UNCLONABLE = /^(video|audio|iframe|canvas|object|embed|frame|frameset|portal|dialog)$/;
const UNCLONABLE_SEL = "video, audio, iframe, canvas, object, embed, frame, dialog";
function hasCustomElement(el) {
  if (el.localName.includes("-")) return true;
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_ELEMENT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) if (n.localName.includes("-")) return true;
  return false;
}

const TRANSFORM_COPY = ["transform", "transform-origin", "translate", "rotate", "scale"];

const LAYOUT_COPY = [
  "margin-top", "margin-right", "margin-bottom", "margin-left",
  "grid-row-start", "grid-row-end", "grid-column-start", "grid-column-end",
  "order", "align-self", "justify-self", "float", "clear", "vertical-align",
];

export class Parking {
  /**
   * @param {HTMLCanvasElement} canvas the glass layer canvas
   * @param {{ onLost?: (el: Element) => void }} hooks
   */
  constructor(canvas, { onLost } = {}) {
    this.canvas = canvas;
    this.onLost = onLost || null;
    this._slotOwner = new WeakMap(); // placeholder -> parked element
    this.records = new Map(); // parked el -> record
    this._placeholders = new WeakMap(); // el -> reusable placeholder element
    // el -> Map(className -> { ok, reason }). One verdict per look, so an element
    // that alternates looks (shelf plate / chip / row) is fingerprinted once per
    // look, not on every park
    this._verdicts = new WeakMap();
    this.stats = {
      parks: 0, homes: 0, rejects: 0, lost: 0, ghosts: 0,
      parkMs: 0, homeMs: 0, checks: 0, checkMs: 0,
      lastReject: "",
    };
    this._enabled = false;
  }

  _enable() {
    if (this._enabled) return;
    this._enabled = true;
    this.canvas.setAttribute("content", "drawable");
    // An author removing or re-homing a parked element must not leave our
    // placeholder and inline overrides behind.
    this._mo = new MutationObserver((records) => {
      for (const r of records) {
        for (const node of r.removedNodes) {
          const rec = this.records.get(node);
          if (rec && node.parentNode !== this.canvas) this._forget(node, rec, true);
        }
      }
    });
    this._mo.observe(this.canvas, { childList: true });
  }

  get count() {
    return this.records.size;
  }

  isParked(el) {
    return this.records.has(el);
  }

  /**
   * The parked element a placeholder stands in for, else the node itself. A
   * list built from DOM children mid-flight (button.firstChild, li.children)
   * picks up the slot; parking that would pull the slot into the canvas and
   * send the real element "home" into the canvas, where nothing draws it.
   */
  owner(node) {
    const el = node && this._slotOwner.get(node);
    return el && this.records.has(el) ? el : node;
  }

  /** Cheap pre-check, before any measuring: can this element be parked at all? */
  /**
   * A parked element has no paint snapshot until the browser's next rendering
   * update, so the frame it moves in cannot be drawn by the glass layer. A ghost
   * covers exactly that one frame: an inert, id-less clone in the element's own
   * parent (same inherited styles and ancestor selectors), fixed at `rect` and
   * scaled from its laid-out size the way the first GL frame would draw it.
   * Returns false for subtrees a clone would disturb (media, frames, canvases,
   * custom elements, plugins); the caller rasterizes those once instead.
   */
  ghost(el, rect) {
    const rec = this.records.get(el);
    if (!rec || !rec.ph.parentNode) return false;
    if (UNCLONABLE.test(el.localName) || el.querySelector(UNCLONABLE_SEL) || hasCustomElement(el)) return false;
    const g = el.cloneNode(true);
    for (const n of [g, ...g.querySelectorAll("[id],[name],[autofocus]")]) {
      n.removeAttribute("id");
      n.removeAttribute("name");
      n.removeAttribute("autofocus");
    }
    g.removeAttribute("drawable");
    if (rec.style === null) g.removeAttribute("style");
    else g.setAttribute("style", rec.style);
    g.setAttribute("aria-hidden", "true");
    g.inert = true;
    const s = g.style;
    const { w, h } = rec.size;
    s.setProperty("position", "fixed", "important");
    s.setProperty("right", "auto", "important");
    s.setProperty("bottom", "auto", "important");
    s.setProperty("margin", "0", "important");
    s.setProperty("box-sizing", "border-box", "important");
    s.setProperty("width", `${w}px`, "important");
    s.setProperty("height", `${h}px`, "important");
    s.setProperty("max-width", "none", "important");
    s.setProperty("max-height", "none", "important");
    s.setProperty("transform-origin", "0 0", "important");
    const rad = (rect.angle || 0) * Math.PI / 180;
    const sx = rect.w / w;
    const sy = rect.h / h;
    // [a, b, c, d]: how the first GL frame draws the box, in viewport space
    const draw = [Math.cos(rad) * sx, Math.sin(rad) * sx, -Math.sin(rad) * sy, Math.cos(rad) * sy];
    // Turns and scales about its top left: put that where the box's corner lands
    rec.ghostLeft = rect.x + (rect.w - draw[0] * w - draw[2] * h) * 0.5;
    rec.ghostTop = rect.y + (rect.h - draw[1] * w - draw[3] * h) * 0.5;
    s.setProperty("left", `${rec.ghostLeft}px`, "important");
    s.setProperty("top", `${rec.ghostTop}px`, "important");
    s.setProperty("transform", `matrix(${draw.join()}, 0, 0)`, "important");
    s.setProperty("translate", "none", "important");
    s.setProperty("rotate", "none", "important");
    s.setProperty("scale", "none", "important");
    s.setProperty("transition", "none", "important");
    s.setProperty("pointer-events", "none", "important");
    rec.ph.parentNode.appendChild(g);
    rec.ghost = g;
    rec.ghostRect = rect;
    rec.ghostDraw = draw;
    this.stats.ghosts++;
    return true;
  }

  /** Corrects ghosts drawn through a transformed ancestor (one read). */
  alignGhosts() {
    const fixes = [];
    for (const rec of this.records.values()) {
      if (!rec.ghost || rec.ghostAligned) continue;
      rec.ghostAligned = true;
      const r = rec.ghost.getBoundingClientRect();
      const { ghostRect: want, ghostDraw: d } = rec;
      const bounds = turnedSize(want.w, want.h, want.angle || 0);
      const dx = want.x + want.w * 0.5 - r.left - r.width * 0.5;
      const dy = want.y + want.h * 0.5 - r.top - r.height * 0.5;
      if (Math.abs(dx) <= 0.5 && Math.abs(dy) <= 0.5 &&
          Math.abs(r.width - bounds.w) <= 0.5 && Math.abs(r.height - bounds.h) <= 0.5) continue;
      const p = netMatrix(rec.ghost.parentElement);
      const det = p[0] * p[3] - p[1] * p[2];
      if (Math.abs(det) < 1e-6) continue;
      // Ancestors apply `p` to the ghost: hand it p⁻¹ of what it should show
      const inv = (x, y) => [(p[3] * x - p[2] * y) / det, (p[0] * y - p[1] * x) / det];
      // Top left to centre is p * m as drawn now, m once corrected
      const mx = (d[0] * rec.size.w + d[2] * rec.size.h) * 0.5;
      const my = (d[1] * rec.size.w + d[3] * rec.size.h) * 0.5;
      const [ox, oy] = inv(
        dx + p[0] * mx + p[2] * my - mx,
        dy + p[1] * mx + p[3] * my - my
      );
      fixes.push([rec, ox, oy, [...inv(d[0], d[1]), ...inv(d[2], d[3])]]);
    }
    for (const [rec, ox, oy, m] of fixes) {
      const s = rec.ghost.style;
      s.setProperty("left", `${rec.ghostLeft + ox}px`, "important");
      s.setProperty("top", `${rec.ghostTop + oy}px`, "important");
      s.setProperty("transform", `matrix(${m.join()}, 0, 0)`, "important");
    }
  }

  hasGhost(el) {
    return Boolean(this.records.get(el)?.ghost);
  }

  dropGhost(el) {
    const rec = this.records.get(el);
    if (!rec?.ghost) return;
    rec.ghost.remove();
    rec.ghost = null;
  }

  canTry(el) {
    if (!el || !el.isConnected || el === this.canvas || el.contains(this.canvas)) return false;
    if (el.closest("canvas")) return false; // already inside some canvas
    const v = this._verdict(el);
    return !v || v.ok;
  }

  _verdict(el) {
    return this._verdicts.get(el)?.get(el.className);
  }

  /**
   * `perLook` verdicts (a fingerprint compare) belong to the className and are
   * kept alongside the element's other looks. A context reject (display, slot
   * layout) is about where the element is now, so it replaces them all and is
   * retried on the next className change, as before.
   */
  _setVerdict(el, ok, reason, perLook = true) {
    let m = this._verdicts.get(el);
    if (!m || !perLook) this._verdicts.set(el, (m = new Map()));
    else {
      for (const [k, v] of m) if (v.context) m.delete(k);
      if (m.size >= VERDICTS_PER_EL && !m.has(el.className)) m.delete(m.keys().next().value);
    }
    m.set(el.className, { ok, reason, context: !perLook });
  }

  /**
   * Parks elements in one batch (reads, then writes, then one verifying read).
   * @param {Element[]} els elements whose final layout has already happened
   * @returns {Set<Element>} the elements that were NOT parked (rejected)
   */
  parkMany(els) {
    const t0 = performance.now();
    this._enable();
    const rejected = new Set();
    const jobs = [];

    // 1. Reads (layout is already clean: the caller just measured)
    // Cache body's inherited styles once per batch so we only copy properties that actually differ
    const bodyCs = getComputedStyle(document.body);
    const bodyInherited = INHERITED.map((p) => inheritedValue(document.body, bodyCs, p));
    // Read now, while layout is clean: re-parked elements get pinned to their slot below
    const canvasBox = els.length ? this.canvas.getBoundingClientRect() : null;

    for (const el of els) {
      if (this.records.has(el)) continue;
      if (!this.canTry(el)) { rejected.add(el); continue; }
      const cs = getComputedStyle(el);
      const display = cs.display;
      if (display === "none" || display === "contents" || display.startsWith("table")) {
        this._reject(el, `display:${display}`);
        rejected.add(el);
        continue;
      }
      const verify = !this._verdict(el);
      const box = el.getBoundingClientRect();
      const position = cs.position;
      const outOfFlow = position === "absolute" || position === "fixed";
      const inherited = [];
      for (let i = 0; i < INHERITED.length; i++) {
        const p = INHERITED[i];
        const val = inheritedValue(el, cs, p);
        if (val && val !== bodyInherited[i]) inherited.push([p, val]);
      }
      const layout = outOfFlow ? null : [];
      if (layout) {
        for (let i = 0; i < LAYOUT_COPY.length; i++) {
          const p = LAYOUT_COPY[i];
          const val = cs.getPropertyValue(p);
          if (val && !LAYOUT_SKIP_VALS.has(val)) layout.push([p, val]);
        }
      }
      jobs.push({
        el,
        display,
        size: this._borderBoxSize(el, cs),
        rect: box,
        position,
        outOfFlow,
        transformed: cs.transform !== "none" || cs.translate !== "none" || cs.scale !== "none" || cs.rotate !== "none"
          ? TRANSFORM_COPY.map((p) => [p, cs.getPropertyValue(p)]) : null,
        pointerEvents: cs.pointerEvents,
        inherited,
        layout,
        before: verify ? this._fingerprint(el) : null,
        // An inline-level box on the baseline sits by its content's baseline,
        // but an empty slot's baseline is its bottom edge, so the slot would
        // shift the line (and be rejected). Measured below, then the slot is
        // lowered by the box's depth under the baseline. Not for sticky (its
        // current offset is unknown) or vertical text (the line runs down).
        descent: !outOfFlow && position !== "sticky" && INLINE_BOX.test(display) &&
          cs.verticalAlign === "baseline" && cs.writingMode === "horizontal-tb" ? 0 : null,
        marginBottom: parseFloat(cs.marginBottom) || 0,
        // The rect includes a relative offset, the line does not
        offsetTop: position === "relative" ? parseFloat(cs.top) || 0 : 0,
      });
    }

    // 1b. Baselines, only if an inline box needs one: a 0x0 inline-block
    //     probe sits with its bottom edge on the line's baseline (one layout).
    //     It goes after the box: before one that starts a line, it would stay
    //     at the end of the previous line.
    const inline = jobs.filter((j) => j.descent !== null && !j.transformed);
    if (inline.length) {
      const probes = inline.map((j) => {
        const probe = document.createElement("glflip-slot");
        // `all` keeps author rules like `.row > *` from sizing or moving it
        probe.style.cssText = "all:initial!important;display:inline-block!important;" +
          "width:0!important;height:0!important";
        j.el.after(probe);
        return probe;
      });
      for (let i = 0; i < inline.length; i++) {
        const j = inline[i];
        // Rects are in viewport px, the slot's styles in local px (scaled ancestors)
        const scale = j.rect.height / j.size.h || 1;
        j.descent = (j.rect.bottom - probes[i].getBoundingClientRect().top) / scale + j.marginBottom - j.offsetTop;
      }
      for (const probe of probes) probe.remove();
    }

    // 2. Writes
    for (const job of jobs) this._move(job);
    // A re-parked element would otherwise hit test at the transform it had
    // when it was last parked (home() does not clear it, see there). Pin it
    // to its slot until the glass layer draws it (~0.015ms per element).
    if (canvasBox) {
      for (const job of jobs) {
        const m = new DOMMatrix([1, 0, 0, 1, job.rect.left - canvasBox.left, job.rect.top - canvasBox.top]);
        try { this.canvas.updateElementGeometry(job.el, { canvasTransform: m }); } catch { /* not drawable yet */ }
      }
    }

    // 3. One verifying read: did the slot keep its layout, and does the parked
    //    copy still compute the same styles?
    const tc = performance.now();
    let checked = 0;
    for (const job of jobs) {
      const rec = this.records.get(job.el);
      if (!rec) continue;
      let reason = "";
      let perLook = false;
      if (!job.outOfFlow && !job.transformed) {
        const p = rec.ph.getBoundingClientRect();
        if (Math.abs(p.left - job.rect.left) > 0.5 || Math.abs(p.top - job.rect.top) > 0.5 ||
            Math.abs(p.width - job.rect.width) > 0.5 || Math.abs(p.height - job.rect.height) > 0.5) {
          reason = "placeholder changed the slot layout";
        }
      }
      if (!reason && job.before) {
        checked++;
        reason = this._diff(job.before, this._fingerprint(job.el));
        perLook = true;
        this._setVerdict(job.el, !reason, reason);
      }
      if (reason) {
        this.home(job.el);
        this._reject(job.el, reason, perLook);
        rejected.add(job.el);
      }
    }
    if (checked) {
      this.stats.checks += checked;
      this.stats.checkMs += performance.now() - tc;
    }
    this.stats.parkMs += performance.now() - t0;
    return rejected;
  }

  _reject(el, reason, perLook = false) {
    this.stats.rejects++;
    this.stats.lastReject = reason;
    this._setVerdict(el, false, reason, perLook);
  }

  _borderBoxSize(el, cs) {
    let w = parseFloat(cs.width) || 0;
    let h = parseFloat(cs.height) || 0;
    if (cs.boxSizing !== "border-box") {
      w += (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0) +
        (parseFloat(cs.borderLeftWidth) || 0) + (parseFloat(cs.borderRightWidth) || 0);
      h += (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0) +
        (parseFloat(cs.borderTopWidth) || 0) + (parseFloat(cs.borderBottomWidth) || 0);
    }
    // `width: auto` on inline-level boxes reads back as "auto"
    if (!w || !h) {
      w = w || el.offsetWidth;
      h = h || el.offsetHeight;
    }
    return { w, h };
  }

  _placeholderFor(job) {
    let ph = this._placeholders.get(job.el);
    if (!ph) {
      ph = document.createElement("glflip-slot");
      ph.setAttribute("aria-hidden", "true");
      ph.inert = true;
      this._placeholders.set(job.el, ph);
      this._slotOwner.set(ph, job.el);
    }
    const s = ph.style;
    s.cssText = "";
    const outOfFlow = job.position === "absolute" || job.position === "fixed";
    job.outOfFlow = outOfFlow;
    if (outOfFlow) {
      // Out-of-flow boxes do not shape their siblings; the slot only keeps DOM order.
      s.setProperty("display", "none", "important");
      return ph;
    }
    s.setProperty("display", job.display.startsWith("inline") ? "inline-block" : "block", "important");
    s.setProperty("visibility", "hidden", "important");
    s.setProperty("box-sizing", "border-box", "important");
    s.setProperty("width", `${job.size.w}px`, "important");
    s.setProperty("height", `${job.size.h}px`, "important");
    s.setProperty("flex", "0 0 auto", "important");
    s.setProperty("padding", "0", "important");
    s.setProperty("border", "0", "important");
    s.setProperty("pointer-events", "none", "important");
    if (job.layout) for (const [p, v] of job.layout) s.setProperty(p, v, "important");
    if (job.descent) s.setProperty("vertical-align", `${-job.descent}px`, "important");
    if (job.position === "relative" || job.position === "sticky") {
      s.setProperty("position", "relative", "important");
    }
    // Transforms never move siblings, but they do move the slot's box: keep
    // the element's own tilt/scale so slotRect() reports where it really sits
    if (job.transformed) {
      for (const [p, v] of job.transformed) s.setProperty(p, v, "important");
    }
    return ph;
  }

  _move(job) {
    const { el } = job;
    const ph = this._placeholderFor(job);
    el.parentNode.insertBefore(ph, el);
    const rec = { ph, style: el.getAttribute("style"), size: job.size };
    this.records.set(el, rec);

    const s = el.style;
    for (const [p, v] of job.inherited) if (v) s.setProperty(p, v, "important");
    s.setProperty("position", "absolute", "important");
    s.setProperty("left", "0", "important");
    s.setProperty("top", "0", "important");
    s.setProperty("right", "auto", "important");
    s.setProperty("bottom", "auto", "important");
    s.setProperty("margin", "0", "important");
    s.setProperty("box-sizing", "border-box", "important");
    s.setProperty("width", `${job.size.w}px`, "important");
    s.setProperty("height", `${job.size.h}px`, "important");
    s.setProperty("max-width", "none", "important");
    s.setProperty("max-height", "none", "important");
    s.setProperty("min-width", "0", "important");
    s.setProperty("min-height", "0", "important");
    // The snapshot is pre-transform and hit testing follows our canvas transform
    s.setProperty("transform", "none", "important");
    s.setProperty("translate", "none", "important");
    s.setProperty("rotate", "none", "important");
    s.setProperty("scale", "none", "important");
    // The canvas is pointer-events:none; hit testing needs the element to opt back in
    s.setProperty("pointer-events", job.pointerEvents === "none" ? "none" : "auto", "important");
    el.setAttribute("drawable", "");
    this._relocate(el, this.canvas, null);
    this.stats.parks++;
  }

  /** Moves an element back into its slot. Returns false if it was not parked. */
  home(el) {
    const rec = this.records.get(el);
    if (!rec) return false;
    const t0 = performance.now();
    this.records.delete(el);
    rec.ghost?.remove();
    // No clearElementGeometry() here: it costs ~0.2ms per element in Chrome
    // (most of a home), and geometry only applies while the element is a
    // canvas child. Out of the canvas it hit tests from its slot; the next
    // park overwrites the stale transform before it can catch a pointer
    // (parkMany() pins it to the slot, then the glass layer's next draw).
    if (rec.ph.isConnected) {
      this._relocate(el, rec.ph.parentNode, rec.ph);
      rec.ph.remove();
      this._restoreStyle(el, rec);
    } else {
      // The slot's container was removed by the author: the element goes with it.
      this._restoreStyle(el, rec);
      el.remove();
      this.stats.lost++;
      this.onLost?.(el);
    }
    this.stats.homes++;
    this.stats.homeMs += performance.now() - t0;
    return true;
  }

  homeAll() {
    for (const el of [...this.records.keys()]) this.home(el);
  }

  /** Any parked element whose slot has been removed from the document. */
  sweepOrphans() {
    for (const [el, rec] of [...this.records]) {
      if (!rec.ph.isConnected) this.home(el);
    }
  }

  _forget(el, rec, notify) {
    this.records.delete(el);
    try { this.canvas.clearElementGeometry(el); } catch { /* ignore */ }
    // A one-frame ghost still covering the slot would otherwise stay in the
    // author's DOM for good: an inert duplicate of the element.
    rec.ghost?.remove();
    rec.ph.remove();
    this._restoreStyle(el, rec);
    this.stats.lost++;
    if (notify) this.onLost?.(el);
  }

  _restoreStyle(el, rec) {
    el.removeAttribute("drawable");
    if (rec.style === null) el.removeAttribute("style");
    else el.setAttribute("style", rec.style);
  }

  /** Where the element sits in its slot right now (CSS px, viewport). */
  slotRect(el, turned = false) {
    const rec = this.records.get(el);
    if (!rec || rec.ph.style.display === "none") return null;
    // Rotation-aware: the slot wears the element's own transform (see _placeholderFor)
    return unrotatedBox(rec.ph, undefined, turned);
  }

  /** Border-box size the element was parked at (the snapshot's CSS size). */
  parkedSize(el) {
    return this.records.get(el)?.size || null;
  }

  _relocate(el, parent, before) {
    if (typeof parent.moveBefore === "function") {
      try {
        parent.moveBefore(el, before);
        return;
      } catch {
        // e.g. HierarchyRequestError across documents: fall through
      }
    }
    // insertBefore blurs focused descendants and drops selection; put them back.
    const active = document.activeElement;
    const hadFocus = active && el.contains(active) ? active : null;
    let sel = null;
    if (hadFocus && "selectionStart" in hadFocus) {
      try { sel = [hadFocus.selectionStart, hadFocus.selectionEnd, hadFocus.selectionDirection]; } catch { /* not text */ }
    }
    parent.insertBefore(el, before);
    if (hadFocus) {
      hadFocus.focus({ preventScroll: true });
      if (sel) try { hadFocus.setSelectionRange(...sel); } catch { /* ignore */ }
    }
  }

  _fingerprint(root) {
    const out = [];
    const rootBox = root.getBoundingClientRect();
    // A turned slot (its own rotate or a rotated ancestor) skews every child's
    // bounding box; the parked copy is drawn unturned. Compare child boxes in
    // the root's own unrotated frame so tilted cards can still park.
    const turn = unrotatedBox(root, rootBox);
    const frame = turn.angle ? new TurnedFrame(rootBox, turn) : null;
    const size = frame && this._borderBoxSize(root, getComputedStyle(root));
    const scaleX = frame ? turn.w / size.w : 1;
    const scaleY = frame ? turn.h / size.h : 1;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
    let node = root;
    let n = 0;
    const fLen = FINGERPRINT.length;
    while (node && n < FINGERPRINT_MAX_NODES) {
      const cs = getComputedStyle(node);
      const vals = new Array(node === root ? fLen : fLen + 4);
      for (let i = 0; i < fLen; i++) {
        const p = FINGERPRINT[i];
        const v = cs.getPropertyValue(p);
        // The canvas blockifies its children: inline-flex parks as flex, etc.
        vals[i] = node === root && p === "display" ? v.replace(/^inline-/, "") : v;
      }
      if (node !== root) {
        const b = node.getBoundingClientRect();
        if (frame) {
          // Null where the upright box can't be recovered: _diff() skips it
          const u = frame.element(node, b);
          vals[fLen] = u && u.left / scaleX;
          vals[fLen + 1] = u && u.top / scaleY;
          vals[fLen + 2] = u && u.width / scaleX;
          vals[fLen + 3] = u && u.height / scaleY;
        } else {
          // Unrounded: rounding first turns a 0.02px shift at x.5 into a 1px diff
          vals[fLen] = b.left - rootBox.left;
          vals[fLen + 1] = b.top - rootBox.top;
          vals[fLen + 2] = b.width;
          vals[fLen + 3] = b.height;
        }
      }
      out.push(vals);
      node = walker.nextNode();
      n++;
    }
    return out;
  }

  _diff(a, b) {
    if (a.length !== b.length) return "subtree changed";
    for (let i = 0; i < a.length; i++) {
      const pa = a[i];
      const pb = b[i];
      for (let k = 0; k < pa.length; k++) {
        if (pa[k] === pb[k] || pa[k] === null) continue;
        const prop = FINGERPRINT[k] || ["left", "top", "width", "height"][k - FINGERPRINT.length];
        const slack = !FINGERPRINT[k] || FINGERPRINT_LAYOUT_RESOLVED.has(prop);
        if (slack && sameFingerprintValue(pa[k], pb[k])) continue;
        return `node ${i} ${prop}: ${pa[k]} -> ${pb[k]}`;
      }
    }
    return "";
  }

  dispose() {
    this.homeAll();
    this._mo?.disconnect();
    if (this._enabled) this.canvas.removeAttribute("content");
    this._enabled = false;
  }
}
