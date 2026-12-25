/**
 * TexturePool.js
 * High-performance LRU VRAM texture cache with:
 * - Persistent scratch <canvas> & reusable copy FBO
 * - Premultiplied alpha uploads + full-bleed background (analytical SDF handles border-radius in GLSL)
 * - Exact DOM Range text-node measurement so typography matches live DOM on settle
 * - Never loses inner elements when root is hidden via opacity: 0
 */

import { cornerRadii } from "./ShaderPipeline.js";
import { TurnedFrame, unrotatedBox } from "./Rotation.js";

const FO_HTML_PROPS = [
  "display", "position", "top", "right", "bottom", "left",
  "width", "height", "min-width", "min-height", "max-width", "max-height",
  "margin-top", "margin-right", "margin-bottom", "margin-left",
  "padding-top", "padding-right", "padding-bottom", "padding-left",
  "overflow", "overflow-x", "overflow-y",
  "flex-direction", "flex-wrap", "justify-content", "justify-items", "justify-self", "align-items", "align-content", "align-self",
  "flex-grow", "flex-shrink", "flex-basis", "row-gap", "column-gap",
  "grid-template-columns", "grid-template-rows", "grid-auto-rows", "grid-auto-columns", "grid-auto-flow",
  "grid-column-start", "grid-column-end", "grid-row-start", "grid-row-end", "order", "z-index",
  "background-color", "background-image", "background-position", "background-size", "background-repeat",
  "color", "opacity", "visibility",
  "border-top-width", "border-top-style", "border-top-color",
  "border-right-width", "border-right-style", "border-right-color",
  "border-bottom-width", "border-bottom-style", "border-bottom-color",
  "border-left-width", "border-left-style", "border-left-color",
  "border-top-left-radius", "border-top-right-radius", "border-bottom-right-radius", "border-bottom-left-radius",
  "box-shadow", "transform", "rotate", "scale", "translate", "filter", "clip-path",
  "font-family", "font-size", "font-weight", "font-style", "font-variant", "font-variant-numeric",
  "line-height", "letter-spacing", "word-spacing",
  "text-align", "text-transform", "text-decoration-line", "text-overflow", "text-shadow",
  "white-space", "overflow-wrap", "word-break", "vertical-align", "list-style-type",
  "-webkit-font-smoothing", "font-optical-sizing",
];

// Leaf HTML elements with no child nodes skip text/font/flex-container/grid-container properties
const FO_LEAF_PROPS = [
  "display", "position", "top", "right", "bottom", "left",
  "width", "height", "min-width", "min-height", "max-width", "max-height",
  "margin-top", "margin-right", "margin-bottom", "margin-left",
  "padding-top", "padding-right", "padding-bottom", "padding-left",
  "align-self", "justify-self", "flex-grow", "flex-shrink", "flex-basis",
  "grid-column-start", "grid-column-end", "grid-row-start", "grid-row-end", "order", "z-index",
  "background-color", "background-image", "background-position", "background-size", "background-repeat",
  "opacity", "visibility",
  "border-top-width", "border-top-style", "border-top-color",
  "border-right-width", "border-right-style", "border-right-color",
  "border-bottom-width", "border-bottom-style", "border-bottom-color",
  "border-left-width", "border-left-style", "border-left-color",
  "border-top-left-radius", "border-top-right-radius", "border-bottom-right-radius", "border-bottom-left-radius",
  "box-shadow", "transform", "rotate", "scale", "translate", "filter", "clip-path",
];

// Outer <svg> participates in CSS box/flex/grid layout; inner SVG shapes only need paint/transform
const FO_SVG_ROOT_PROPS = [
  "display", "position", "top", "right", "bottom", "left",
  "width", "height", "min-width", "min-height", "max-width", "max-height",
  "margin-top", "margin-right", "margin-bottom", "margin-left",
  "align-self", "justify-self", "flex-grow", "flex-shrink", "flex-basis",
  "grid-column-start", "grid-column-end", "grid-row-start", "grid-row-end", "order",
  "opacity", "visibility", "color", "overflow",
  "transform", "rotate", "scale", "translate", "filter",
  "fill", "stroke", "stroke-width", "stroke-linecap", "stroke-linejoin",
];

const FO_SVG_PROPS = [
  "display", "width", "height", "opacity", "visibility", "color",
  "transform", "fill", "stroke", "stroke-width", "stroke-linecap", "stroke-linejoin",
];

// Per-property non-inherited initial values inside <foreignObject> (where the
// injected `*{box-sizing:border-box;margin:0;padding:0}` reset applies).
// Skipping per property instead of via a global value set prevents stripping
// non-initial values that happen to be initial elsewhere (e.g. `align-items:
// baseline|start`, `top: 0px`, `min-width: 0px`, `overflow: auto`, `fill: none`).
const FO_DEFAULTS = {
  position: "static",
  top: "auto", right: "auto", bottom: "auto", left: "auto",
  width: "auto", height: "auto",
  "min-width": "auto", "min-height": "auto",
  "max-width": "none", "max-height": "none",
  "margin-top": "0px", "margin-right": "0px", "margin-bottom": "0px", "margin-left": "0px",
  "padding-top": "0px", "padding-right": "0px", "padding-bottom": "0px", "padding-left": "0px",
  overflow: "visible", "overflow-x": "visible", "overflow-y": "visible",
  "flex-direction": "row", "flex-wrap": "nowrap",
  "justify-content": "normal", "justify-items": "normal", "justify-self": "auto",
  "align-items": "normal", "align-content": "normal", "align-self": "auto",
  "flex-grow": "0", "flex-shrink": "1", "flex-basis": "auto",
  "row-gap": "normal", "column-gap": "normal",
  "grid-template-columns": "none", "grid-template-rows": "none",
  "grid-auto-rows": "auto", "grid-auto-columns": "auto", "grid-auto-flow": "row",
  "grid-column-start": "auto", "grid-column-end": "auto",
  "grid-row-start": "auto", "grid-row-end": "auto",
  order: "0", "z-index": "auto",
  "background-color": "rgba(0, 0, 0, 0)",
  "background-image": "none",
  "background-position": "0% 0%",
  "background-size": "auto",
  "background-repeat": "repeat",
  opacity: "1",
  "border-top-width": "0px", "border-right-width": "0px", "border-bottom-width": "0px", "border-left-width": "0px",
  "border-top-style": "none", "border-right-style": "none", "border-bottom-style": "none", "border-left-style": "none",
  "border-top-left-radius": "0px", "border-top-right-radius": "0px",
  "border-bottom-right-radius": "0px", "border-bottom-left-radius": "0px",
  "box-shadow": "none",
  "text-overflow": "clip",
  "text-decoration-line": "none",
  "vertical-align": "baseline",
  transform: "none", rotate: "none", scale: "none", translate: "none",
  filter: "none", "clip-path": "none",
};

// Inherited CSS properties: skipped on plain descendants when equal to parent's
// computed value, and skipped on plain roots only when equal to their initial value.
const FO_INHERITED = {
  color: "",
  visibility: "visible",
  "font-family": "",
  "font-size": "",
  "font-weight": "",
  "font-style": "normal",
  "font-variant": "normal",
  "font-variant-numeric": "normal",
  "line-height": "normal",
  "letter-spacing": "normal",
  "word-spacing": "0px",
  "text-align": "start",
  "text-transform": "none",
  "text-shadow": "none",
  "white-space": "normal",
  "overflow-wrap": "normal",
  "word-break": "normal",
  "list-style-type": "disc",
  "-webkit-font-smoothing": "",
  "font-optical-sizing": "auto",
};

const FO_BORDER_COLOR_STYLE = {
  "border-top-color": "border-top-style",
  "border-right-color": "border-right-style",
  "border-bottom-color": "border-bottom-style",
  "border-left-color": "border-left-style",
};

const FO_BG_EXTRA = new Set(["background-position", "background-size", "background-repeat"]);
const FO_SVG_STROKE_EXTRA = new Set(["stroke-width", "stroke-linecap", "stroke-linejoin"]);

// Form controls & fieldsets get UA borders, backgrounds and padding back inside
// the foreignObject unless the author's reset (border: 0, transparent, padding: 0)
// is written out too, so these are kept even when they hold a default value.
const FO_CONTROL_TAGS = new Set(["BUTTON", "INPUT", "SELECT", "TEXTAREA", "FIELDSET"]);
const FO_CONTROL_KEEP = new Set([
  "background-color",
  "border-top-width", "border-top-style", "border-right-width", "border-right-style",
  "border-bottom-width", "border-bottom-style", "border-left-width", "border-left-style",
  "padding-top", "padding-right", "padding-bottom", "padding-left",
]);
// Tags with UA typography, color, alignment, or list-style rules: always emit
// inherited properties instead of relying on inheritance from parent.
const FO_UA_TAGS = new Set([
  "A", "B", "STRONG", "I", "EM", "CITE", "DFN", "VAR", "ADDRESS",
  "SMALL", "BIG", "SUB", "SUP", "CODE", "KBD", "PRE", "SAMP", "TT",
  "H1", "H2", "H3", "H4", "H5", "H6", "TH", "UL", "OL", "LI",
  "BUTTON", "INPUT", "SELECT", "TEXTAREA", "FIELDSET", "LEGEND", "OPTION",
]);

function insetBoxShadow(str) {
  if (!str || str === "none" || !/\binset\b/i.test(str)) return "none";
  const kept = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i <= str.length; i++) {
    const ch = str[i];
    if (ch === "(") depth++;
    else if (ch === ")") depth--;
    else if ((ch === "," && depth === 0) || i === str.length) {
      const part = str.slice(start, i).trim();
      if (part && /\binset\b/i.test(part)) kept.push(part);
      start = i + 1;
    }
  }
  return kept.length ? kept.join(", ") : "none";
}

function applyTextTransform(str, transform) {
  if (!transform || transform === "none") return str;
  if (transform === "uppercase") return str.toUpperCase();
  if (transform === "lowercase") return str.toLowerCase();
  if (transform === "capitalize") return str.replace(/(^|[\s\u00A0])(\S)/g, (m, sep, ch) => sep + ch.toUpperCase());
  return str;
}

const IS_WEBKIT = typeof navigator !== "undefined" && navigator.vendor === "Apple Computer, Inc.";

/** Captured, with play() still to come: texTo has to stay what capture() saw, to fade from. */
export const isHeld = ({ hold }) => Boolean(hold) && performance.now() < hold.until;

export class TexturePool {
  constructor(gl, canvas, { maxBytes = 128 * 1024 * 1024 } = {}) {
    this.gl = gl;
    this.canvas = canvas;
    this.maxBytes = maxBytes;
    this.totalBytes = 0;

    this._scratchCanvas = document.createElement("canvas");
    // WebKit (Safari/iOS) uploads CPU-backed 2D canvases to WebGL ~4x faster (avoids Metal
    // IOSurface sync stall); Blink (Chrome) uploads GPU-backed 2D canvases via zero-copy (~0.01ms).
    this._scratchCtx = this._scratchCanvas.getContext("2d", IS_WEBKIT ? { willReadFrequently: true } : undefined);
    this._copyFbo = gl.createFramebuffer();
    this._textRange = document.createRange();
    this._fontMetricsCache = new Map();
    this._foreignObjectSupported = typeof XMLSerializer !== "undefined";
    // Largest foreignObject upload already checked with gl.getError()
    this._foVerifiedW = 0;
    this._foVerifiedH = 0;
    // Pending deferred getError check: a fence after the newest upload, polled until the
    // GPU has drained it so the check itself no longer waits on the raster + upload
    this._foSync = null;
    this._foSyncTimer = 0;
    this._foQueue = [];
    this._foTimer = 0;
    this._disposed = false;

    // Ensure premultiplied alpha uploads match premultiplied WebGL blending
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);

    this.entries = new Map();
    this.stats = { hicUploads: 0, rasterUploads: 0, rasterMs: 0 };
    // Called when an element's subtree/class changes (GlFlip homes parked elements on it)
    this.onMutate = null;
    this.supportsHtmlInCanvas =
      Boolean(gl && canvas && "texElementSubImage2D" in gl && "requestPaint" in canvas);

    this._resizeObserver = new ResizeObserver((items) => {
      for (const { target } of items) {
        if (this.entries.has(target)) this._resized(target, unrotatedBox(target));
      }
    });

// Per-element MutationObserver created in register() so unregister() leaks zero DOM refs

    this._intersectionObserver = new IntersectionObserver(
      (items) => {
        for (const item of items) {
          if (item.isIntersecting) this._schedulePrewarm(item.target);
        }
      },
      { rootMargin: "200px" }
    );
  }

  _createSlot() {
    const gl = this.gl;
    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texImage2D(
      gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE,
      new Uint8Array([0, 0, 0, 0])
    );
    return { texture, w: 1, h: 1, bytes: 4 };
  }

  register(el, { upgrade = true } = {}) {
    const existing = this.entries.get(el);
    if (existing) {
      if (!upgrade) existing.noUpgrade = true;
      return existing;
    }
    const mo = new MutationObserver((records) => {
      this.markDirty(el);
      this.onMutate?.(el, records);
    });
    mo.observe(el, {
      attributes: true,
      attributeFilter: ["class", "data-gl-grad", "data-state"],
      childList: true,
      subtree: true,
      characterData: true,
    });
    const entry = {
      // Lazily allocate texFrom only when a crossfade snapshot is actually needed
      texFrom: null,
      texTo: this._createSlot(),
      dirty: true,
      // { w, h, look } of the parked snapshot in texTo, until the element changes
      cover: null,
      version: 0,
      lastCssW: 0,
      lastCssH: 0,
      noUpgrade: !upgrade,
      // { until }, shared by all that was captured together: see isHeld()
      hold: null,
      lastUsed: performance.now(),
      mo,
    };
    this.entries.set(el, entry);
    this.totalBytes += 4;
    this._resizeObserver.observe(el);
    this._intersectionObserver.observe(el);
    return entry;
  }

  unregister(el) {
    const entry = this.entries.get(el);
    if (!entry) return;
    this._resizeObserver.unobserve(el);
    this._intersectionObserver.unobserve(el);
    if (entry.mo) entry.mo.disconnect();
    if (entry.texFrom) {
      this.gl.deleteTexture(entry.texFrom.texture);
      this.totalBytes -= entry.texFrom.bytes;
    }
    this.gl.deleteTexture(entry.texTo.texture);
    this.totalBytes -= entry.texTo.bytes;
    this.entries.delete(el);
  }

  markDirty(el) {
    const entry = this.entries.get(el);
    if (entry) {
      entry.dirty = true;
      entry.cover = null;
      entry.version++;
    }
  }

  _resized(el, box) {
    const entry = this.entries.get(el);
    const near = (w, h) => Math.abs(box.w - w) <= 0.5 && Math.abs(box.h - h) <= 0.5;
    if (near(entry.lastCssW, entry.lastCssH)) return;
    // A parked box and its slot can differ by 1/64px, so a fluid card reports
    // a resize on every landing. Its snapshot can still cover the next one.
    const { cover } = entry;
    this.markDirty(el);
    if (cover && near(cover.w, cover.h)) entry.cover = cover;
  }

  hasTexture(el) {
    const entry = this.entries.get(el);
    return Boolean(entry && entry.texTo.w > 1);
  }

  /**
   * Copies current `texTo` into `texFrom` cleanly using the persistent GPU FBO
   * so `texFrom` ALWAYS holds a valid snapshot and never swaps in a stale/empty slot.
   */
  snapshotToFrom(el) {
    const entry = this.register(el);
    if (entry.texTo.w > 1) {
      if (!entry.texFrom) {
        entry.texFrom = this._createSlot();
        this.totalBytes += 4;
      }
      this._copySlot(entry.texTo, entry.texFrom);
    }
    entry.lastUsed = performance.now();
  }

  _schedulePrewarm(el) {
    const run = () => {
      const entry = this.entries.get(el);
      // Parked (HTML-in-Canvas) entries never need the rasterizer
      if (entry && entry.dirty && !entry.hic && !isHeld(entry)) this.upload(el, { upgrade: !entry.noUpgrade });
    };
    if ("requestIdleCallback" in window) {
      requestIdleCallback(run, { timeout: 400 });
    } else {
      setTimeout(run, 16);
    }
  }

  /**
   * Tier 1: copies a parked element's latest paint snapshot into `texTo`.
   * Only valid once the browser recorded one (the first canvas `paint` event
   * after the element was parked). Returns false if there is no snapshot yet.
   * `cover` ({ w, h, look }) is what hasCover() compares on the next flight.
   */
  uploadParked(el, capacity = null, cover = null) {
    const entry = this.register(el);
    entry.hic = true;
    entry.lastUsed = performance.now();
    const gl = this.gl;
    const slot = entry.texTo;
    let size;
    try {
      size = this.canvas.getElementImageDefaultSize(el);
    } catch {
      return false;
    }
    const w = Math.max(1, Math.ceil(size.width));
    const h = Math.max(1, Math.ceil(size.height));
    // A resize uploads into a fresh texture and swaps only on success, so a
    // failed upload (no snapshot recorded yet) never blanks the cached one.
    const allocW = capacity ? Math.max(w, capacity.maxW) : w;
    const allocH = capacity ? Math.max(h, capacity.maxH) : h;
    const resize = slot.w !== allocW || slot.h !== allocH;
    const target = resize ? this._createSlot().texture : slot.texture;
    gl.bindTexture(gl.TEXTURE_2D, target);
    if (resize) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, allocW, allocH, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    try {
      gl.texElementSubImage2D(gl.TEXTURE_2D, 0, 0, 0, el, { width: w, height: h });
    } catch {
      if (resize) gl.deleteTexture(target);
      return false;
    }
    if (resize) {
      gl.deleteTexture(slot.texture);
      slot.texture = target;
      this._updateSlotBytes(slot, allocW, allocH);
    }
    if (capacity) {
      capacity.usedW = w;
      capacity.usedH = h;
    }
    this.stats.hicUploads++;
    // A live paint snapshot supersedes any pending foreignObject upgrade of an older raster
    entry.version++;
    this._tier1Uploads = (this._tier1Uploads || 0) + 1;
    entry.dirty = false;
    entry.cover = cover;
    entry.snapshotValid = true;
    this._enforceBudget(el);
    return true;
  }

  /** True when texTo still shows what the element looks like now (no mutation since). */
  hasValidTexture(el) {
    const entry = this.entries.get(el);
    return Boolean(entry && !entry.dirty && entry.texTo.w > 1);
  }

  /**
   * True when texTo can stand in for the element on the one frame before its
   * new snapshot exists: it is valid, or only a subpixel resize report made it
   * dirty and the element still has the `look` it was uploaded with.
   */
  hasCover(el, look) {
    if (this.hasValidTexture(el)) return true;
    const entry = this.entries.get(el);
    return Boolean(entry?.cover && entry.texTo.w > 1 && entry.cover.look === look);
  }

  upload(el, { force = false, raster = false, upgrade = true } = {}) {
    const entry = this.register(el, { upgrade });
    entry.lastUsed = performance.now();
    if (!entry.dirty && !force && entry.texTo.w > 1) return entry;

    const slot = entry.texTo;
    const gl = this.gl;

    // HTML-in-Canvas can only snapshot `drawable` descendants of this canvas
    // (WICG explainer: it throws for anything else). Parked elements are; GlFlip
    // uploads them from the canvas `paint` event via uploadParked().
    if (!raster && this.supportsHtmlInCanvas && el.hasAttribute("drawable") && el.parentElement === this.canvas &&
        this.uploadParked(el)) {
      return entry;
    } else if (
      el instanceof HTMLImageElement ||
      el instanceof HTMLVideoElement ||
      el instanceof HTMLCanvasElement
    ) {
      const w = el.naturalWidth || el.videoWidth || el.width || 1;
      const h = el.naturalHeight || el.videoHeight || el.height || 1;
      this._updateSlotBytes(slot, w, h);
      gl.bindTexture(gl.TEXTURE_2D, slot.texture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, el);
    } else {
      const t0 = performance.now();
      entry.version++;
      const version = entry.version;
      const willUpgrade =
        upgrade &&
        !entry.noUpgrade &&
        this._foreignObjectSupported &&
        !el.querySelector("img, video, canvas, iframe, object, embed");
      // When an async native-DPR foreignObject upgrade will replace this frame-0 snapshot in ~16ms,
      // cap the synchronous frame-0 raster at 1.5x DPR to slash initial click blocking latency.
      const rasterDpr = willUpgrade
        ? Math.min(window.devicePixelRatio || 1, 1.5)
        : Math.min(window.devicePixelRatio || 1, 2);
      const { canvas: bitmap, width, height, cssW, cssH } = this._rasterizeDomCard(el, rasterDpr);
      entry.lastCssW = cssW;
      entry.lastCssH = cssH;
      this.stats.rasterUploads++;
      gl.bindTexture(gl.TEXTURE_2D, slot.texture);
      if (slot.w === width && slot.h === height) {
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, bitmap);
      } else {
        this._updateSlotBytes(slot, width, height);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, bitmap);
      }
      // Drain mutation records already reflected in this upload so MO doesn't re-dirty or cancel FO upgrade
      if (entry.mo) entry.mo.takeRecords();
      if (willUpgrade) {
        this._scheduleForeignObjectUpgrade(el, entry, version);
      }
      this.stats.rasterMs += performance.now() - t0;
    }

    entry.dirty = false;
    entry.cover = null;
    this._enforceBudget(el);
    return entry;
  }

  _updateSlotBytes(slot, w, h) {
    const newBytes = w * h * 4;
    this.totalBytes += newBytes - slot.bytes;
    slot.w = w;
    slot.h = h;
    slot.bytes = newBytes;
  }

  _copySlot(src, dst) {
    const gl = this.gl;
    this._updateSlotBytes(dst, src.w, src.h);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this._copyFbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, src.texture, 0);
    gl.bindTexture(gl.TEXTURE_2D, dst.texture);
    gl.copyTexImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 0, 0, src.w, src.h, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  _enforceBudget(protectedEl) {
    if (this.totalBytes <= this.maxBytes) return;
    const sorted = [...this.entries.entries()]
      .filter(([el]) => el !== protectedEl)
      .sort((a, b) => a[1].lastUsed - b[1].lastUsed);

    for (const [el, entry] of sorted) {
      if (this.totalBytes <= this.maxBytes * 0.8) break;
      if (entry.texFrom) {
        this.gl.deleteTexture(entry.texFrom.texture);
        this.totalBytes -= entry.texFrom.bytes;
        entry.texFrom = null;
      }
      this.gl.deleteTexture(entry.texTo.texture);
      this.totalBytes -= entry.texTo.bytes;
      entry.texTo = this._createSlot();
      entry.dirty = true;
      this.totalBytes += 4;
    }
  }

  /**
   * Paced async native-DOM SVG <foreignObject> texture upgrade:
   * - Serializes at most 1 element per frame/idle slice so multi-card transitions never spike Frame 1
   * - Decodes SVG off-thread via img.decode() when supported before canvas/WebGL upload
   * - Preserves Safari/iOS CoreText -webkit-font-smoothing, optical sizing, kerning, and native DPR
   */
  _scheduleForeignObjectUpgrade(el, entry, version) {
    this._foQueue.push({ el, entry, version });
    if (!this._foTimer) this._pumpForeignObjectQueue();
  }

  _pumpForeignObjectQueue() {
    this._foTimer = setTimeout(() => {
      this._foTimer = 0;
      if (this._disposed || !this._foreignObjectSupported) {
        this._foQueue.length = 0;
        return;
      }
      // Pull next valid job (skipping stale/disconnected/parked entries in one pass)
      let job = null;
      const held = [];
      while (this._foQueue.length > 0) {
        const cand = this._foQueue.shift();
        if (isHeld(cand.entry)) {
          held.push(cand);
        } else if (
          this.entries.get(cand.el) === cand.entry &&
          cand.entry.version === cand.version &&
          cand.el.isConnected &&
          cand.el.parentElement !== this.canvas
        ) {
          job = cand;
          break;
        }
      }
      this._foQueue.unshift(...held);
      if (job) this._runForeignObjectUpgrade(job.el, job.entry, job.version);
      if (this._foQueue.length > 0) this._pumpForeignObjectQueue();
    }, 16);
  }

  _runForeignObjectUpgrade(el, entry, version) {
    if (this.gl.isContextLost()) return;
    const box = unrotatedBox(el);
    if (box.w < 1 || box.h < 1) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    const cssW = box.w;
    const cssH = box.h;
    const targetW = Math.max(1, Math.round(cssW * dpr));
    const targetH = Math.max(1, Math.round(cssH * dpr));

    const rootCs = getComputedStyle(el);
    const gradAttr = el.dataset.glGrad;
    // A transparent root is painted white (cards read as cards) unless it opts out
    // with data-gl-transparent, e.g. a glyph or label that sits on a patterned surface.
    const clear = "glTransparent" in el.dataset;
    const fullBleedBg = gradAttr
      ? `linear-gradient(135deg, ${gradAttr})`
      : (rootCs.backgroundColor && rootCs.backgroundColor !== "rgba(0, 0, 0, 0)"
          ? rootCs.backgroundColor
          : clear ? "transparent" : "#ffffff");

    const cloneNodeWithStyles = (orig, isRoot, inSvg, parentCs) => {
      if (orig.nodeType === Node.TEXT_NODE) return document.createTextNode(orig.textContent);
      if (orig.nodeType !== Node.ELEMENT_NODE) return null;

      const isSvgRoot = !inSvg && (orig.tagName === "svg" || orig.tagName === "SVG");
      const isSvgEl = inSvg || isSvgRoot;
      const clone = orig.cloneNode(false);
      const cs = isRoot ? rootCs : getComputedStyle(orig);
      if (cs.display === "none") return null;

      const isControl = !isSvgEl && FO_CONTROL_TAGS.has(orig.tagName);
      const isUaTag = !isSvgEl && FO_UA_TAGS.has(orig.tagName);
      const isLeaf = !isRoot && !isSvgEl && !isControl && orig.childNodes.length === 0;
      const props = isSvgRoot
        ? FO_SVG_ROOT_PROPS
        : (isSvgEl ? FO_SVG_PROPS : (isLeaf ? FO_LEAF_PROPS : FO_HTML_PROPS));
      const hasBgImg = !isSvgEl && cs.getPropertyValue("background-image") !== "none";
      const svgStroke = isSvgEl ? cs.getPropertyValue("stroke") : "";
      let hasTransform = false;
      let css = "";
      for (let i = 0; i < props.length; i++) {
        const p = props[i];
        if (!isSvgEl && FO_BG_EXTRA.has(p) && !hasBgImg) continue;
        if (isSvgEl && svgStroke === "none") {
          if (FO_SVG_STROKE_EXTRA.has(p)) continue;
          if (p === "stroke" && (isSvgRoot || !parentCs || parentCs.getPropertyValue("stroke") === "none")) continue;
        }
        const borderStyleProp = !isSvgEl ? FO_BORDER_COLOR_STYLE[p] : undefined;
        if (borderStyleProp && cs.getPropertyValue(borderStyleProp) === "none") continue;
        const v = cs.getPropertyValue(p);
        if (!v) continue;
        if (!isSvgEl && Object.prototype.hasOwnProperty.call(FO_INHERITED, p)) {
          if (!isUaTag) {
            if (isRoot) {
              if (FO_INHERITED[p] && v === FO_INHERITED[p]) continue;
            } else if (parentCs && v === parentCs.getPropertyValue(p)) {
              continue;
            }
          }
        } else if (
          Object.prototype.hasOwnProperty.call(FO_DEFAULTS, p) &&
          v === FO_DEFAULTS[p] &&
          !(isControl && FO_CONTROL_KEEP.has(p))
        ) {
          continue;
        }
        if (p === "transform" || p === "rotate" || p === "scale" || p === "translate") hasTransform = true;
        css += `${p}:${v};`;
      }
      if (hasTransform && !isRoot) {
        const origin = cs.getPropertyValue("transform-origin");
        if (origin) css += `transform-origin:${origin};`;
      }

      if (isRoot) {
        const rootPos = rootCs.position === "static" ? "static" : "relative";
        css +=
          `position:${rootPos};top:auto;right:auto;bottom:auto;left:auto;margin:0;` +
          `transform:none;translate:none;rotate:none;scale:none;` +
          `opacity:1;visibility:visible;box-shadow:${insetBoxShadow(rootCs.boxShadow)};` +
          `width:${cssW}px;height:${cssH}px;min-width:0;max-width:none;min-height:0;max-height:none;`;
        if (gradAttr) css += `background:${fullBleedBg};`;
      }
      if (css) clone.setAttribute("style", css);
      if (isSvgRoot) {
        clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
      }
      if (orig.tagName === "INPUT") {
        if (orig.type === "checkbox" || orig.type === "radio") {
          if (orig.checked) clone.setAttribute("checked", "");
          else clone.removeAttribute("checked");
        } else {
          clone.setAttribute("value", orig.value);
        }
      } else if (orig.tagName === "TEXTAREA") {
        clone.textContent = orig.value;
      }

      if (!isLeaf && orig.tagName !== "TEXTAREA") {
        for (const ch of orig.childNodes) {
          const c = cloneNodeWithStyles(ch, false, isSvgEl, cs);
          if (c) clone.appendChild(c);
        }
      }
      return clone;
    };

    let xhtml;
    try {
      const cloned = cloneNodeWithStyles(el, true, false, null);
      if (!cloned) return;
      cloned.setAttribute("xmlns", "http://www.w3.org/1999/xhtml");
      xhtml = new XMLSerializer().serializeToString(cloned);
    } catch (_) {
      return;
    }

    const svg =
      `<svg xmlns="http://www.w3.org/2000/svg" width="${targetW}" height="${targetH}" viewBox="0 0 ${cssW} ${cssH}">` +
      `<foreignObject x="0" y="0" width="${cssW}" height="${cssH}">` +
      `<div xmlns="http://www.w3.org/1999/xhtml" style="width:${cssW}px;height:${cssH}px;background:${fullBleedBg};">` +
      `<style>*{box-sizing:border-box;margin:0;padding:0;}</style>` +
      `${xhtml}` +
      `</div></foreignObject></svg>`;

    const img = new Image();
    img.decoding = "async";
    const commit = () => {
      if (this._disposed || !this._foreignObjectSupported) return;
      if (this.entries.get(el) !== entry || entry.version !== version) return;
      const gl = this.gl;
      if (gl.isContextLost()) return;

      try {
        const off = this._scratchCanvas;
        const ctx = this._scratchCtx;
        if (targetW > off.width || targetH > off.height) {
          off.width = Math.max(off.width, Math.ceil(targetW / 64) * 64);
          off.height = Math.max(off.height, Math.ceil(targetH / 64) * 64);
        }
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, targetW, targetH);
        ctx.drawImage(img, 0, 0, targetW, targetH);

        const slot = entry.texTo;
        gl.bindTexture(gl.TEXTURE_2D, slot.texture);
        if (slot.w === targetW && slot.h === targetH) {
          gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, targetW, targetH, gl.RGBA, gl.UNSIGNED_BYTE, off);
        } else {
          this._updateSlotBytes(slot, targetW, targetH);
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, targetW, targetH, 0, gl.RGBA, gl.UNSIGNED_BYTE, off);
        }
        // Check the upload only when it is bigger than any that already passed (the first
        // one answers whether this browser can upload a foreignObject raster at all; a
        // bigger one can still hit MAX_TEXTURE_SIZE or run out of memory). The raster path
        // never asks. The check runs later, off this task: see _verifyForeignObjectUpload.
        if (targetW > this._foVerifiedW || targetH > this._foVerifiedH) {
          this._foVerifiedW = Math.max(this._foVerifiedW, targetW);
          this._foVerifiedH = Math.max(this._foVerifiedH, targetH);
          this._verifyForeignObjectUpload();
        }
        this._enforceBudget(el);
      } catch (_) {
        this._foreignObjectSupported = false;
      }
    };
    img.onload = () => {
      if (typeof img.decode === "function") img.decode().then(commit, () => {});
      else commit();
    };
    img.onerror = () => {};
    img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
  }

  /**
   * gl.getError() is a synchronous round trip to the GPU process that waits for every
   * queued command, so asked right after a foreignObject upload it blocks on that card's
   * SVG raster + texture upload (~20ms on a page's first flight). GL error flags are
   * sticky until read, so the check stays correct when it runs later: fence the newest
   * upload and read getError once the GPU has signalled it (a cheap, already-drained ask).
   */
  _verifyForeignObjectUpload() {
    const gl = this.gl;
    if (this._foSync) gl.deleteSync(this._foSync);
    clearTimeout(this._foSyncTimer);
    this._foSync = typeof gl.fenceSync === "function" ? gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0) : null;
    gl.flush();
    const started = performance.now();
    const poll = () => {
      this._foSyncTimer = 0;
      // A lost context takes its sync objects with it: forget the fence, never delete it later
      if (this._disposed || gl.isContextLost()) { this._foSync = null; return; }
      const sync = this._foSync;
      // Not signalled yet: look again next frame (a stuck fence gives up after 1s and asks)
      if (sync && gl.getSyncParameter(sync, gl.SYNC_STATUS) !== gl.SIGNALED && performance.now() - started < 1000) {
        this._foSyncTimer = setTimeout(poll, 16);
        return;
      }
      if (sync) gl.deleteSync(sync);
      this._foSync = null;
      if (gl.getError() !== gl.NO_ERROR) this._foreignObjectSupported = false;
    };
    this._foSyncTimer = setTimeout(poll, this._foSync ? 16 : 100);
  }

  /**
   * High-precision DOM rasterizer:
   * - Grow-only scratch canvas avoids per-card backing-store reallocations on Safari/iOS
   * - Full-bleed background + inset root border (analytical SDF handles outer border-radius)
   * - Exact Range-trimmed text layout with alphabetic font metrics, text-transform, and
   *   Safari-safe letterSpacing ("0px" instead of "normal") so typography matches DOM at rest
   */
  _rasterizeDomCard(el, dpr = Math.min(window.devicePixelRatio || 1, 2)) {
    const rect = el.getBoundingClientRect();
    const box = unrotatedBox(el, rect);
    // Drawn upright (the layer turns the quad), so child bounds have to be too
    const frame = box.angle ? new TurnedFrame(rect, box) : null;
    const origin = frame ? { left: 0, top: 0 } : rect;
    const boundsOf = (node) => {
      const r = node.getBoundingClientRect();
      return (frame && r.width && r.height && frame.element(node, r)) || (frame ? frame.around(r, r.width, r.height) : r);
    };
    const cssW = Math.max(1, box.w);
    const cssH = Math.max(1, box.h);
    const targetW = Math.max(1, Math.round(cssW * dpr));
    const targetH = Math.max(1, Math.round(cssH * dpr));

    const off = this._scratchCanvas;
    const ctx = this._scratchCtx;
    if (targetW > off.width || targetH > off.height) {
      off.width = Math.max(off.width, Math.ceil(targetW / 64) * 64);
      off.height = Math.max(off.height, Math.ceil(targetH / 64) * 64);
    }

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, targetW, targetH);
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, targetW, targetH);
    ctx.clip();
    ctx.setTransform(targetW / cssW, 0, 0, targetH / cssH, 0, 0);
    if ("letterSpacing" in ctx) ctx.letterSpacing = "0px";

    const cs = getComputedStyle(el);
    // Four radii when the corners differ, so the border follows the mask
    const rootRadius = cornerRadii(cs, cssW, cssH) ??
      Math.min(parseFloat(cs.borderRadius) || 0, cssW * 0.5, cssH * 0.5);

    // Full-bleed background fill (analytical SDF in fragment shader handles exact border-radius)
    const gradAttr = el.dataset.glGrad;
    if (gradAttr) {
      const stops = gradAttr.split(",").map((s) => s.trim());
      const g = ctx.createLinearGradient(0, 0, cssW, cssH);
      stops.forEach((c, idx) => g.addColorStop(idx / Math.max(1, stops.length - 1), c));
      ctx.fillStyle = g;
    } else {
      ctx.fillStyle = cs.backgroundColor && cs.backgroundColor !== "rgba(0, 0, 0, 0)"
        ? cs.backgroundColor
        : "glTransparent" in el.dataset ? "transparent" : "#ffffff";
    }
    ctx.fillRect(0, 0, cssW, cssH);

    const roundRect = (x, y, rw, rh, r) => {
      const fit = (v) => Math.max(0, Math.min(v, rw / 2, rh / 2));
      const [tl, tr, br, bl] = Array.isArray(r) ? r.map(fit) : new Array(4).fill(fit(r));
      ctx.beginPath();
      ctx.moveTo(x + tl, y);
      ctx.arcTo(x + rw, y, x + rw, y + rh, tr);
      ctx.arcTo(x + rw, y + rh, x, y + rh, br);
      ctx.arcTo(x, y + rh, x, y, bl);
      ctx.arcTo(x, y, x + rw, y, tl);
      ctx.closePath();
    };

    const drawBorders = (style, x, y, rw, rh, radius) => {
      const bts = style.borderTopStyle;
      const brs = style.borderRightStyle;
      const bbs = style.borderBottomStyle;
      const bls = style.borderLeftStyle;
      if (bts === "none" && brs === "none" && bbs === "none" && bls === "none") return;
      const btw = bts !== "none" ? (parseFloat(style.borderTopWidth) || 0) : 0;
      const brw = brs !== "none" ? (parseFloat(style.borderRightWidth) || 0) : 0;
      const bbw = bbs !== "none" ? (parseFloat(style.borderBottomWidth) || 0) : 0;
      const blw = bls !== "none" ? (parseFloat(style.borderLeftWidth) || 0) : 0;
      if (btw === 0 && brw === 0 && bbw === 0 && blw === 0) return;

      const uniform =
        btw > 0 &&
        btw === brw &&
        btw === bbw &&
        btw === blw &&
        style.borderTopColor === style.borderRightColor &&
        style.borderTopColor === style.borderBottomColor &&
        style.borderTopColor === style.borderLeftColor;

      if (uniform) {
        const c = style.borderTopColor;
        if (!c || c === "rgba(0, 0, 0, 0)") return;
        const inset = (v) => Math.max(0, v - btw * 0.5);
        roundRect(x + btw * 0.5, y + btw * 0.5, rw - btw, rh - btw,
          Array.isArray(radius) ? radius.map(inset) : inset(radius));
        ctx.strokeStyle = c;
        ctx.lineWidth = btw;
        ctx.stroke();
        return;
      }

      if (btw > 0 && style.borderTopColor !== "rgba(0, 0, 0, 0)") {
        ctx.fillStyle = style.borderTopColor;
        ctx.fillRect(x, y, rw, btw);
      }
      if (bbw > 0 && style.borderBottomColor !== "rgba(0, 0, 0, 0)") {
        ctx.fillStyle = style.borderBottomColor;
        ctx.fillRect(x, y + rh - bbw, rw, bbw);
      }
      if (blw > 0 && style.borderLeftColor !== "rgba(0, 0, 0, 0)") {
        ctx.fillStyle = style.borderLeftColor;
        ctx.fillRect(x, y, blw, rh);
      }
      if (brw > 0 && style.borderRightColor !== "rgba(0, 0, 0, 0)") {
        ctx.fillStyle = style.borderRightColor;
        ctx.fillRect(x + rw - brw, y, brw, rh);
      }
    };

    const range = this._textRange;

    const fontMetricsCache = this._fontMetricsCache;
    const drawTextRun = (text, tr, pStyle, fontKey) => {
      const transformed = applyTextTransform(text, pStyle.textTransform);
      let fm = fontMetricsCache.get(fontKey);
      if (!fm) {
        const metrics = ctx.measureText("Mg");
        const ascent =
          metrics.fontBoundingBoxAscent !== undefined
            ? metrics.fontBoundingBoxAscent
            : metrics.actualBoundingBoxAscent || parseFloat(pStyle.fontSize) * 0.8;
        const descent =
          metrics.fontBoundingBoxDescent !== undefined
            ? metrics.fontBoundingBoxDescent
            : metrics.actualBoundingBoxDescent || parseFloat(pStyle.fontSize) * 0.2;
        fm = { ascent, lineBoxH: ascent + descent };
        fontMetricsCache.set(fontKey, fm);
      }
      if (frame) tr = frame.line(tr, fm.lineBoxH * box.w / Math.max(1, el.offsetWidth));
      const baselineY = tr.top - origin.top + (tr.height - fm.lineBoxH) * 0.5 + fm.ascent;
      ctx.fillText(transformed, tr.left - origin.left, baselineY);
    };

    const hasLetterSpacing = "letterSpacing" in ctx;
    let lastFontStr = "";
    let lastLetterSpacing = "0px";
    ctx.textBaseline = "alphabetic";
    ctx.textAlign = "left";

    // Pass parent's computed style down to eliminate duplicate getComputedStyle calls on Text nodes
    const walk = (node, parentStyle) => {
      for (const child of node.childNodes) {
        if (child.nodeType === Node.TEXT_NODE) {
          const raw = child.textContent;
          if (!raw) continue;
          const firstNonWs = raw.search(/\S/);
          if (firstNonWs === -1) continue;
          let lastNonWs = raw.length;
          while (lastNonWs > firstNonWs && /\s/.test(raw[lastNonWs - 1])) lastNonWs--;

          const pStyle = parentStyle || (child.parentElement ? getComputedStyle(child.parentElement) : null);
          if (!pStyle || pStyle.display === "none" || pStyle.visibility === "hidden") continue;

          ctx.fillStyle = pStyle.color || "#111111";
          const fontStr = `${pStyle.fontStyle} ${pStyle.fontWeight} ${pStyle.fontSize} ${pStyle.fontFamily}`;
          if (fontStr !== lastFontStr) {
            ctx.font = fontStr;
            lastFontStr = fontStr;
          }
          if (hasLetterSpacing) {
            const ls = pStyle.letterSpacing;
            const normLs = !ls || ls === "normal" ? "0px" : ls;
            if (normLs !== lastLetterSpacing) {
              ctx.letterSpacing = normLs;
              lastLetterSpacing = normLs;
            }
          }

          // Slice Range strictly to visible non-whitespace bounds so HTML indentation never shifts X
          range.setStart(child, firstNonWs);
          range.setEnd(child, lastNonWs);
          const rects = range.getClientRects();
          const preserveWs =
            pStyle.whiteSpace === "pre" ||
            pStyle.whiteSpace === "pre-wrap" ||
            pStyle.whiteSpace === "break-spaces";

          if (rects.length === 1) {
            const slice = raw.slice(firstNonWs, lastNonWs);
            const runText = preserveWs ? slice : slice.replace(/\s+/g, " ");
            drawTextRun(runText, rects[0], pStyle, fontStr);
          } else if (rects.length > 1) {
            // Multi-line text node: render word-by-word at exact Range positions
            const regex = /\S+/g;
            let m;
            while ((m = regex.exec(raw)) !== null) {
              range.setStart(child, m.index);
              range.setEnd(child, m.index + m[0].length);
              const wr = range.getBoundingClientRect();
              if (wr.width > 0 && wr.height > 0) {
                drawTextRun(m[0], wr, pStyle, fontStr);
              }
            }
          }
          continue;
        }

        if (child.nodeType !== Node.ELEMENT_NODE) continue;

        if (child.tagName === "SVG" || child.tagName === "svg") {
          const sStyle = getComputedStyle(child);
          if (sStyle.display === "none" || sStyle.visibility === "hidden") continue;
          const prevAlpha = ctx.globalAlpha;
          const sOp = parseFloat(sStyle.opacity);
          if (Number.isFinite(sOp) && sOp < 1) ctx.globalAlpha = prevAlpha * sOp;
          this._drawInlineSvgHint(ctx, child, boundsOf(child), origin);
          ctx.globalAlpha = prevAlpha;
          continue;
        }

        const cStyle = getComputedStyle(child);
        if (cStyle.display === "none") continue;
        const cRect = boundsOf(child);
        if (cRect.width === 0 || cRect.height === 0) continue;

        const cx = cRect.left - origin.left;
        const cy = cRect.top - origin.top;
        const rawCr = parseFloat(cStyle.borderRadius) || 0;
        const cr = rawCr > 0 ? Math.min(rawCr, cRect.width * 0.5, cRect.height * 0.5) : 0;
        const cOp = cStyle.opacity === "1" ? 1 : (parseFloat(cStyle.opacity) || 1);
        const clipped = cStyle.overflow === "hidden" || cStyle.overflow === "clip";
        const needsSave = clipped || cOp < 1;

        if (needsSave) {
          ctx.save();
          if (cOp < 1) ctx.globalAlpha *= cOp;
        }

        if (cStyle.visibility !== "hidden") {
          const bg = cStyle.backgroundColor;
          if (bg && bg !== "rgba(0, 0, 0, 0)") {
            ctx.fillStyle = bg;
            if (cr === 0) {
              ctx.fillRect(cx, cy, cRect.width, cRect.height);
            } else if (cr >= cRect.width * 0.49 && Math.abs(cRect.width - cRect.height) < 0.5) {
              ctx.beginPath();
              ctx.arc(cx + cRect.width * 0.5, cy + cRect.height * 0.5, cr, 0, Math.PI * 2);
              ctx.fill();
            } else {
              roundRect(cx, cy, cRect.width, cRect.height, cr);
              ctx.fill();
            }
          }
          drawBorders(cStyle, cx, cy, cRect.width, cRect.height, cr);
        }

        if (clipped) {
          roundRect(cx, cy, cRect.width, cRect.height, cr);
          ctx.clip();
        }

        if (child.childNodes.length > 0) walk(child, cStyle);

        if (needsSave) ctx.restore();
      }
    };

    walk(el, cs);
    // Draw root element border inset inside border-box so SDF edges match CSS 1:1 at rest
    drawBorders(cs, 0, 0, cssW, cssH, rootRadius);
    ctx.restore();
    return { canvas: off, width: targetW, height: targetH, cssW, cssH };
  }

  _drawInlineSvgHint(ctx, svgEl, r, rootRect) {
    if (r.width === 0 || r.height === 0) return;
    const ox = r.left - rootRect.left;
    const oy = r.top - rootRect.top;
    const vb = (svgEl.getAttribute("viewBox") || `0 0 ${r.width} ${r.height}`).split(/\s+/).map(Number);
    const sx = r.width / (vb[2] || r.width);
    const sy = r.height / (vb[3] || r.height);

    ctx.save();
    ctx.translate(ox, oy);
    ctx.scale(sx, sy);

    for (const shape of svgEl.querySelectorAll("path, circle, rect, line, ellipse")) {
      // Stroke attributes are often set once on the <svg> or a <g> and inherited:
      // fall back to the computed value so outline icons are not dropped
      let cs = null;
      const style = () => (cs ||= getComputedStyle(shape));
      const fill = shape.getAttribute("fill") || style().fill;
      const stroke = shape.getAttribute("stroke") || style().stroke;
      const sw = parseFloat(shape.getAttribute("stroke-width") || (stroke && stroke !== "none" ? style().strokeWidth : "") || "1");
      if (stroke && stroke !== "none") {
        ctx.lineCap = shape.getAttribute("stroke-linecap") || style().strokeLinecap || "butt";
        ctx.lineJoin = shape.getAttribute("stroke-linejoin") || style().strokeLinejoin || "miter";
      }
      ctx.beginPath();

      if (shape.tagName === "circle") {
        ctx.arc(+shape.getAttribute("cx"), +shape.getAttribute("cy"), +shape.getAttribute("r"), 0, Math.PI * 2);
      } else if (shape.tagName === "ellipse") {
        ctx.ellipse(+shape.getAttribute("cx"), +shape.getAttribute("cy"), +shape.getAttribute("rx"), +shape.getAttribute("ry"), 0, 0, Math.PI * 2);
      } else if (shape.tagName === "rect") {
        const x = +shape.getAttribute("x") || 0;
        const y = +shape.getAttribute("y") || 0;
        const rw = +shape.getAttribute("width") || 0;
        const rh = +shape.getAttribute("height") || 0;
        const rx = +shape.getAttribute("rx") || 0;
        if (rx > 0 && ctx.roundRect) ctx.roundRect(x, y, rw, rh, rx);
        else ctx.rect(x, y, rw, rh);
      } else if (shape.tagName === "line") {
        ctx.moveTo(+shape.getAttribute("x1"), +shape.getAttribute("y1"));
        ctx.lineTo(+shape.getAttribute("x2"), +shape.getAttribute("y2"));
      } else if (shape.tagName === "path") {
        const p = new Path2D(shape.getAttribute("d") || "");
        if (fill && fill !== "none") { ctx.fillStyle = fill; ctx.fill(p); }
        if (stroke && stroke !== "none") { ctx.strokeStyle = stroke; ctx.lineWidth = sw; ctx.stroke(p); }
        continue;
      }

      if (fill && fill !== "none") { ctx.fillStyle = fill; ctx.fill(); }
      if (stroke && stroke !== "none") { ctx.strokeStyle = stroke; ctx.lineWidth = sw; ctx.stroke(); }
    }
    ctx.restore();
  }

  getStats() {
    return {
      cachedElements: this.entries.size,
      vramMB: (this.totalBytes / (1024 * 1024)).toFixed(2),
      budgetMB: (this.maxBytes / (1024 * 1024)).toFixed(0),
      // Only claim Tier 1 once an element really went through it
      tier: this._tier1Uploads ? "Tier 1 (HTML-in-Canvas)" : "Tier 2 (WebGL2 Raster)",
    };
  }

  dispose() {
    this._disposed = true;
    clearTimeout(this._foTimer);
    clearTimeout(this._foSyncTimer);
    if (this._foSync && !this.gl.isContextLost()) this.gl.deleteSync(this._foSync);
    this._foSync = null;
    this._foQueue.length = 0;
    this._resizeObserver.disconnect();
    this._intersectionObserver.disconnect();
    for (const el of [...this.entries.keys()]) this.unregister(el);
    if (this._copyFbo) this.gl.deleteFramebuffer(this._copyFbo);
  }
}
