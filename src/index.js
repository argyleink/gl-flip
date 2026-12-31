/**
 * GlFlip v3 — High-Performance WebGL2 FLIP & Physics UI Library
 */

import { GlassLayer } from "./core/GlassLayer.js";
import { SpringRect, VelocityTracker, PHYSICS_PRESETS } from "./core/Physics.js";
import { VERTEX_PRESETS, FRAGMENT_PRESETS, radiusPx, cornerRadii } from "./core/ShaderPipeline.js";
import { Spring } from "./core/Physics.js";
import { clampShift } from "./core/Scroll.js";
import { planContent, readContent, reuseContent, uniformRadius } from "./core/ContentFit.js";
import { Promotion } from "./core/Promotion.js";
import { isHeld } from "./core/TexturePool.js";
import { BeforePaint } from "./core/BeforePaint.js";
import { LayerGraph } from "./core/LayerGraph.js";
import { boundsOf, nearestTurn, unrotatedBox } from "./core/Rotation.js";

export { PHYSICS_PRESETS, VERTEX_PRESETS, FRAGMENT_PRESETS, VelocityTracker };

// overflow values that make an element a scroll container
const SCROLLS = new Set(["auto", "scroll"]);

function parseBoxShadow(str) {
  if (!str || str === "none") return null;
  // Split top-level comma-separated shadows (ignoring commas inside rgb()/rgba())
  const shadows = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    if (ch === "(") depth++;
    else if (ch === ")") depth--;
    else if (ch === "," && depth === 0) {
      shadows.push(str.slice(start, i).trim());
      start = i + 1;
    }
  }
  shadows.push(str.slice(start).trim());

  for (const part of shadows) {
    if (!part || /\binset\b/i.test(part)) continue;
    const colorMatch = part.match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/i);
    if (!colorMatch) continue;
    const r = Number(colorMatch[1]) / 255;
    const g = Number(colorMatch[2]) / 255;
    const b = Number(colorMatch[3]) / 255;
    const a = colorMatch[4] !== undefined ? Number(colorMatch[4]) : 1;
    if (a <= 0.001) continue;

    const rest = part.replace(colorMatch[0], "").trim();
    const nums = rest.match(/-?[\d.]+px|\b0\b/g);
    if (!nums || nums.length < 2) continue;
    const ox = parseFloat(nums[0]) || 0;
    const oy = parseFloat(nums[1]) || 0;
    const blur = parseFloat(nums[2]) || 0;
    const spread = parseFloat(nums[3]) || 0;
    const pad = Math.min(64, Math.ceil(blur * 1.6 + Math.max(Math.abs(ox), Math.abs(oy)) + Math.max(0, spread)));
    return { r, g, b, a, ox, oy, blur, spread, pad };
  }
  return null;
}

function isOpaqueColor(str) {
  if (!str || str === "transparent") return false;
  const m = str.match(/rgba?\(\s*[\d.]+\s*,\s*[\d.]+\s*,\s*[\d.]+(?:\s*,\s*([\d.]+))?\s*\)/i);
  if (!m) return false;
  return m[1] === undefined || Number(m[1]) >= 0.99;
}

export class GlFlip {
  constructor(options = {}) {
    this.options = {
      vertexEffect: "cloth",
      fragmentEffect: "liquidGlass",
      physics: "fluid",
      motionBlur: 0.65,
      gooDistance: 24,
      segments: 28,
      maxVramMB: 128,
      // Tier 1: move elements into the glass canvas on demand and draw their live
      // paint snapshots (WICG HTML-in-Canvas). Ignored where unsupported.
      htmlInCanvas: true,
      // How long a settled element stays parked in the canvas before it goes home
      // (re-hover / re-grab within this window skips the move). See README.
      parkIdleMs: 600,
      contentFit: "preserve",
      radiusMode: "auto",
      ...options,
    };

    // Explicit effects operate on the whole snapshot. Implicit defaults
    // still apply to translations and compositions that cannot be split.
    this._vertexOverride = options.vertexEffect;
    this._fragmentOverride = options.fragmentEffect;

    // Strict 1 shared fixed glass layer across the entire page
    this.glass = GlassLayer.getInstance({
      segments: this.options.segments,
      maxVramMB: this.options.maxVramMB,
    });
    this.hud = null; // set by attachDebugHUD() from gl-flip/debug
    this._graph = null; // set by attachGraph()

    this._mql = window.matchMedia("(prefers-reduced-motion: reduce)");
    this.reducedMotion = this._mql.matches;
    this._onMqlChange = (e) => this.setReducedMotionOverride(e.matches);
    this._mql.addEventListener("change", this._onMqlChange);

    this.glass.onContextLostCallback = () => {
      for (const track of this.active.values()) this._releasePromotion(track);
      this.glass.parking?.homeAll();
      for (const track of this.active.values()) this._unhide(track);
      this.active.clear();
    };

    this.active = new Map();
    this._bound = new WeakSet(); // elements with magnetic/drag bindings
    this._idleTimer = 0;
    this.stats = { paints: 0, frames: 0 };
    this._rafId = null;
    this._lastTime = 0;
    this._sleeping = true;
    this._layoutDirty = false;
    this._hold = null; // of the captures since the last frame
    // Reusable per-frame scratch buffers to avoid GC churn inside _tick/_draw
    this._reachBox = { x: 0, y: 0, w: 0, h: 0 };
    this._toRender = [];
    this._toReveal = [];
    this._toFinish = [];
    this._toDelete = [];
    this._ready = [];
    this._drawnSet = new Set();
    this._ticking = false;
    this._again = false;
    this._disposed = false;
    // The one place that draws, but for cards whose controls lay out live: see _paint()
    this._beforePaint = new BeforePaint(() => this._renderNow());

    this._lastScrollX = window.scrollX;
    this._lastScrollY = window.scrollY;
    this._clipMemo = new Map();

    this._onScrollWake = (e) => {
      this._layoutDirty = true;
      // Only home idle parked elements on document scroll, not unrelated nested scrolls
      if (e.target === document || e.target === window) {
        // A parked element at rest would have to be redrawn on every scroll frame
        // (the glass layer is fixed); its slot scrolls natively for free. Measured
        // in the PR: go home.
        this._homeIdle(() => true);
      } else if (e.target instanceof Element) {
        // A nested scroller moved: idle parked elements inside it would stay
        // drawn where their slots were. Same as the document: go home. Asks the
        // slot, so hovered and dropped elements count too, not only flights.
        const records = this.glass.parking?.records;
        if (records) this._homeIdle((t) => e.target.contains(records.get(t.el)?.ph ?? null));
      }
      if (this._hasMoving()) this._wake();
    };
    // Capture phase also observes nested scroll containers without polling every frame
    window.addEventListener("scroll", this._onScrollWake, { passive: true, capture: true });
    // A resize clears the glass canvas: idle parked elements go home, and
    // resting keepAlive (driven) tracks must redraw. iOS Safari's dynamic
    // toolbar only reports through visualViewport.
    this._onResizeHome = () => {
      this._layoutDirty = true;
      this._homeIdle(() => true);
      this.wake();
    };
    window.addEventListener("resize", this._onResizeHome, { passive: true });
    if (window.visualViewport) {
      window.visualViewport.addEventListener("resize", this._onResizeHome, { passive: true });
    }
  }

  // ---------------------------------------------------------------------------
  // Tier 1 parking (HTML-in-Canvas, on demand)
  // ---------------------------------------------------------------------------

  /** The parking lot, created the first time something could use it. */
  _parking() {
    if (!this.options.htmlInCanvas || !this.glass.isWebGL2 || this.glass.contextLost) return null;
    if (this._parkingRef !== undefined) return this._parkingRef;
    const parking = this.glass.getParking({
      onLost: (el) => this._dropTrack(el),
    });
    this._parkingRef = parking;
    if (!parking) return null;

    this._onPaint = (e) => this._paint(e);
    this.glass.canvas.addEventListener("paint", this._onPaint);
    // A settled element the user reaches for goes home first, so its events
    // bubble through its real ancestors (delegated handlers) and Tab order holds.
    // Elements with our own magnetic/drag bindings stay: re-hover reuses them.
    this._onCanvasIntent = (e) => {
      const el = this._parkedTarget(e.target);
      if (!el || this._bound.has(el)) return;
      const track = this.active.get(el);
      if (track?.idle) this._homeIdle((t) => t === track);
    };
    this.glass.canvas.addEventListener("pointerover", this._onCanvasIntent);
    this.glass.canvas.addEventListener("focusin", this._onCanvasIntent);
    this.glass.pool.onMutate = (el, records) => {
      this._layoutDirty = true;
      // Author changed a settled element: its slot layout may be stale.
      const track = this.active.get(el);
      if (track?.preserve && records.some((r) => r.type === "childList" ||
          (r.type === "characterData" && r.target.parentNode === el))) {
        // A new subtree has no endpoint measurements. Don't keep drawing
        // stale layers or omit a newly inserted sibling.
        track.preserve.invalidate();
      }
      if (track?.idle && track.parked) this._homeIdle((t) => t === track);
    };
    return parking;
  }

  _parkedTarget(node) {
    const canvas = this.glass.canvas;
    let cur = node;
    while (cur && cur.parentElement !== canvas) cur = cur.parentElement;
    return cur && this.glass.parking?.isParked(cur) ? cur : null;
  }

  /** Parks tracks (batched). Rejected ones fall back to the rasterizer tier. */
  _parkTracks(tracks, plans) {
    const parking = this._parking();
    if (!parking || tracks.length === 0) {
      this._toRasterAll(tracks);
      return;
    }
    for (const t of tracks) this._unhide(t);
    const pool = this.glass.pool;
    const cached = new Set();
    for (const t of tracks) {
      t.look = this._look(t.el);
      // A fade that starts now shows the old picture, not the element as it is
      const { mix } = t.spring;
      const fading = mix.value === 0 && mix.target === 1 && t.texEntry.texFrom && pool.hasTexture(t.el);
      if (fading || pool.hasCover(t.el, t.look)) cached.add(t.el);
    }
    const rejected = parking.parkMany(tracks.map((t) => t.el));
    if (rejected.size) this._toRasterAll(tracks.filter((t) => rejected.has(t.el)));
    let ghosts = false;
    for (const t of tracks) {
      if (rejected.has(t.el)) continue;
      t.parked = true;
      t.texEntry.hic = true;
      t.needsUpload = true;
      t.parkedAt = this.stats.frames;
      const plan = plans?.get(t);
      if (plan) {
        t.preserve = new Promotion(t, plan, this.glass);
        t.needsUpload = false;
        continue;
      }
      // The move-in frame has no snapshot yet. Cover it with the cached
      // texture, else a one-frame ghost clone, else a one-off raster.
      if (cached.has(t.el)) continue;
      // The ghost is a fixed clone, which its scroll container cannot clip:
      // no cover for a frame its scroller hides anyway, a raster for one it cuts
      const clip = t.clipRect ? this._clipCover(t.spring.current, t.clipRect) : 1;
      if (clip === 0) continue;
      // Most cards of a long list fly in from off screen, where nobody can see a
      // cover. Wait for the snapshot as if there was one, without making it.
      if (!this._isOnScreen(t.spring.current)) {
        t.ghost = true;
        continue;
      }
      if (clip === 1 && parking.ghost(t.el, { ...t.spring.current })) {
        t.ghost = true;
        ghosts = true;
      } else {
        pool.upload(t.el, { force: true, raster: true });
      }
    }
    if (ghosts) parking.alignGhosts();
  }

  /**
   * Colors a theme or an ancestor's class can change without touching the
   * element. Null for form fields: typing changes their paint, not their DOM.
   */
  _look(el) {
    if (el.matches(FIELDS) || el.querySelector(FIELDS)) return null;
    const cs = getComputedStyle(el);
    return `${cs.color}|${cs.backgroundColor}|${cs.borderTopColor}|${cs.backgroundImage}`;
  }

  _dropGhost(track) {
    if (!track.ghost) return;
    track.ghost = false;
    this.glass.parking?.dropGhost(track.el);
  }

  /**
   * Uploads parked snapshots that changed. Runs in rAF: the browser records an
   * element's snapshot during the paint after it moved in, so frame N+1 can
   * upload what frame N recorded. Drawing here (not in the paint event) is what
   * keeps the glass layer in the same frame as the DOM.
   */
  _uploadParked(list) {
    const pool = this.glass.pool;
    const due = list.filter((t) => t.parked && !t.preserve && (t.needsUpload || t.texEntry.dirty));
    // Hovered, or a theme switched, since it parked: don't keep this snapshot
    // as a cover. Read for all first: dropping a ghost below dirties styles.
    for (const t of due) if (t.look && t.look !== this._look(t.el)) t.look = null;
    for (const track of due) {
      if (this.stats.frames === track.parkedAt) continue;
      const size = track.look ? this.glass.parking.parkedSize(track.el) : null;
      if (pool.uploadParked(track.el, null, size && { w: size.w, h: size.h, look: track.look })) {
        track.needsUpload = false;
        this._dropGhost(track);
      } else if (track.ghost && this.stats.frames - track.parkedAt > 4) {
        // Never recorded (e.g. zero-size or display:none content): stop ghosting
        pool.upload(track.el, { force: true, raster: true });
        this._dropGhost(track);
      }
    }
  }

  _toRaster(track) {
    track.parked = false;
    track.texEntry = this.glass.pool.upload(track.el, { force: true });
    this._hide(track);
  }

  /**
   * _toRaster() for a batch: every upload (each measures its element) before
   * any hide, so a hide's style write never forces the next upload's layout.
   */
  _toRasterAll(tracks) {
    let done = 0;
    try {
      for (const t of tracks) {
        t.parked = false;
        t.texEntry = this.glass.pool.upload(t.el, { force: true });
        done++;
      }
    } finally {
      // An upload that throws still leaves the ones before it hidden, like _toRaster()
      for (let i = 0; i < done; i++) this._hide(tracks[i]);
    }
  }

  _hide(track) {
    if (track.hidden) return;
    track.hidden = true;
    track.prevOpacity = track.el.style.opacity;
    // The priority marks this value as ours: an author write replaces it
    track.el.style.setProperty("opacity", "0", "important");
    this._drawSoon(); // from now on the glass has to show it
  }

  /** Keeps an inline opacity the author set while the element was hidden. */
  _adoptOpacity(track) {
    const { style } = track.el;
    if (!style.getPropertyPriority("opacity")) track.prevOpacity = style.opacity;
  }

  _unhide(track) {
    if (!track.hidden) return;
    track.hidden = false;
    this._adoptOpacity(track);
    track.el.style.opacity = track.prevOpacity || "";
  }

  /** Cancels a settle dissolve (the live DOM was already revealed under it). */
  _cancelHandoff(track) {
    if (!track.inHandoff) return;
    track.inHandoff = false;
    track.handoffOpacity = 1;
    this._hide(track);
  }

  _releasePromotion(track) {
    if (!track.preserve) return;
    track.preserve.dispose();
    track.preserve = null;
  }

  /**
   * Moves a parked element home (keeping its track and cached texture). While a
   * track is still flying it stays hidden in its slot so nothing doubles up.
   */
  _homeTrack(track, { keepFlying = false } = {}) {
    if (!track.parked) return;
    this._releasePromotion(track);
    track.parked = false;
    track.ghost = false;
    this.glass.parking?.home(track.el);
    if (keepFlying) this._hide(track);
  }

  /** Ends a track: element home and visible. */
  _finishTrack(track) {
    this._homeTrack(track);
    this._unhide(track);
    this.active.delete(track.el);
    this._drawSoon(); // without it
  }

  _dropTrack(el) {
    const track = this.active.get(el);
    if (!track) return;
    this._releasePromotion(track);
    track.parked = false;
    this._unhide(track);
    this.active.delete(el);
    this._drawSoon();
  }

  /** Homes settled (idle) parked tracks that match. Returns true if any moved. */
  _homeIdle(match) {
    let any = false;
    for (const track of [...this.active.values()]) {
      if (track.idle && match(track)) {
        this._finishTrack(track);
        any = true;
      }
    }
    return any;
  }

  _scheduleIdleHome() {
    clearTimeout(this._idleTimer);
    const ms = this.options.parkIdleMs;
    this._idleTimer = setTimeout(() => {
      const now = performance.now();
      this._homeIdle((t) => now - t.idleSince >= ms - 4);
      for (const t of this.active.values()) if (t.idle) { this._scheduleIdleHome(); break; }
    }, ms);
  }

  /** True while any element is mid layout transition or drag (a hover handoff is not). */
  _anyInFlight() {
    for (const t of this.active.values()) if (t.dragging || (t.inTransition && !t.inHandoff)) return true;
    return false;
  }

  _hasMoving() {
    for (const t of this.active.values()) if (!t.idle) return true;
    return false;
  }

  /** Has the next paint show how things are at the end of the frame before it. */
  _drawSoon() {
    if (this._graph) this._graph.fresh = true;
    if (this.glass.isWebGL2) this._beforePaint.request();
  }

  /** Draws every visible track. _drawSoon() is how to ask for it. */
  _renderNow(painted = false) {
    if (!this.glass.isWebGL2) return 0;
    const list = [];
    for (const t of this.active.values()) if (this._shouldRender(t)) list.push(t);
    return this._draw(list, document.timeline.currentTime ?? performance.now(), painted);
  }

  /** Visible tracks on screen; driven tracks can opt out of culling (`cull: false`). */
  _shouldRender(track) {
    if (track.visible === false) return false;
    if (track.cull === false) return true;
    const r = track.spring.current;
    const c = track.clipRect;
    // Fully outside its scroll container: nothing of it would survive the scissor
    // (a ghost-covered track still renders: its upload is what drops the ghost)
    if (c && !track.ghost && this._clipCover(r, c) === 0) return false;
    return this._isOnScreen(r);
  }

  _draw(list, now, painted = false) {
    // Live field sizes and curved clips change the current paint. Submit the
    // shared layer once, in paint, so their pixels and hit transforms agree.
    if (!painted) {
      let waitForPaint = false;
      for (const t of list) {
        if (!t.preserve) continue;
        t.preserve.update(t.spring.current);
        if (t.preserve.pending) waitForPaint = true;
      }
      if (waitForPaint) {
        this.glass.canvas.requestPaint();
        return 0;
      }
    }
    const blurAmt = this.reducedMotion ? 0 : this.options.motionBlur;
    // Never draw a parked element before its first snapshot exists
    const ready = this._ready;
    for (let i = 0; i < list.length; i++) {
      const t = list[i];
      if (t.preserve) {
        // A later upload in this same batch can evict an earlier layer.
        // Return the complete card to the DOM rather than draw a partial one.
        if (t.preserve.hasTextures()) {
          for (const it of t.preserve.items) it.clipRect = t.clipRect;
          ready.push(...t.preserve.items);
        }
        else this._finishTrack(t);
      } else if (!t.ghost && t.texEntry.texTo.w > 1) ready.push(t);
    }
    // Parked tracks not drawn this frame (culled offscreen, or covered by a
    // ghost) still hit test: keep their geometry where they are now, or a card
    // scrolled away mid-flight keeps catching clicks where it was last drawn.
    if (this.glass.parking?.count) {
      const drawn = this._drawnSet;
      for (let i = 0; i < ready.length; i++) drawn.add(ready[i]);
      for (const t of this.active.values()) {
        if (!t.parked || drawn.has(t.preserve?.frame ?? t)) continue;
        if (t.preserve) {
          t.preserve.update(t.spring.current);
          t.preserve.syncGeometry();
        } else this.glass.syncGeometry(t);
      }
      drawn.clear();
    }
    const distance = this.reducedMotion ? null : this.options.gooDistance;
    const graph = this._graph;
    let draws;
    if (graph) {
      if (painted) graph.fresh = true;
      draws = graph.draw(ready, now * 0.001, blurAmt, distance, { direct: this.reducedMotion, asleep: this._sleeping });
      // Not _drawSoon(): the cards did not change, only the graph needs this frame
      if (graph.fading) this._beforePaint.request();
    } else draws = this.glass.renderItems(ready, now * 0.001, blurAmt, distance);
    ready.length = 0;
    // A new canvas size blanks it, so not while a graph may still show a trail
    if (!this.active.size && (!graph || (this._sleeping && !graph.fading))) this.glass.fitViewport();
    this.hud?.report(this, draws);
    return draws;
  }

  /**
   * Canvas `paint` event: fires after the browser recorded new snapshots of
   * parked elements (only the changed ones are listed), or after requestPaint().
   * Textures are re-uploaded only for elements whose snapshot changed.
   */
  _paint(e) {
    this.stats.paints++;
    const parking = this.glass.parking;
    if (!parking || this.glass.contextLost) return;
    parking.sweepOrphans();
    const changed = e.changedElements || [];
    let any = false;
    let redraw = false;
    let live = false;
    for (const track of this.active.values()) {
      if (track.preserve) {
        live ||= track.preserve.liveLayout;
        if (!this._shouldRender(track)) continue;
        if (track.preserve.needsPaint(e.changedElements)) {
          if (!track.preserve.upload(e.changedElements)) {
            // Older implementations only record direct drawables. Revert the
            // whole group rather than presenting an incomplete card.
            this._homeTrack(track);
            this._toRaster(track);
          }
          redraw = true;
        }
      } else if (track.parked && changed.includes(track.el)) {
        track.needsUpload = true;
        any = true;
      }
    }
    // While animating, the next rAF uploads and draws. While asleep (idle
    // parked elements whose content changed, e.g. a caret blink or hover
    // state), wake for one frame instead of drawing here, which would land a
    // frame late.
    // What this draws shows in the next frame, where the next draw would replace
    // it. Only controls that lay out live have none: _draw() waits for this again.
    if (redraw) {
      if (live) this._renderNow(true);
      else any = true;
    }
    if (any && this._rafId === null) this._wake();
  }

  /**
   * Draws the whole glass layer through a render graph from gl-flip/graph, for
   * what a card's own shader cannot do: trails, bloom, goo across many cards.
   * `build(gl, cards)` returns the graph, with `graph.scene(cards)` as its
   * scene. It runs now, and again after a lost context. One graph at a time: a
   * second one replaces the first. Returns a function that detaches it.
   */
  attachGraph(build) {
    if (!this.glass.isWebGL2) return () => {};
    const graph = new LayerGraph(this.glass, build);
    if (this.active.size || this._graph) this._drawSoon();
    this._graph?.dispose();
    this._graph = graph;
    return () => {
      if (this._graph !== graph) return;
      graph.dispose();
      this._graph = null;
      this._drawSoon(); // what the graph left on the glass goes with it
    };
  }

  setEffects({ vertexEffect, fragmentEffect, gooDistance } = {}) {
    if (gooDistance !== undefined) {
      this.options.gooDistance = gooDistance;
      this.wake();
    }
    if (vertexEffect) {
      this._vertexOverride = vertexEffect;
      this.options.vertexEffect = vertexEffect;
    }
    if (fragmentEffect) {
      this._fragmentOverride = fragmentEffect;
      this.options.fragmentEffect = fragmentEffect;
    }
  }

  setMotionBlur(amount) {
    this.options.motionBlur = Math.max(0, Math.min(3, Number(amount) || 0));
  }

  setPhysics(presetOrConfig) {
    this.options.physics = presetOrConfig;
    const cfg = this._resolvePhysics(presetOrConfig);
    for (const track of this.active.values()) {
      track.spring.setConfig(cfg);
    }
  }

  setReducedMotionOverride(val) {
    this.reducedMotion = Boolean(val);
    if (this._graph) this._drawSoon(); // a trail may still be fading with no card left to wake for
    this.wake();
  }

  _resolvePhysics(p) {
    if (this.reducedMotion) return PHYSICS_PRESETS.reduced;
    if (typeof p === "string") return PHYSICS_PRESETS[p] || PHYSICS_PRESETS.fluid;
    return p || PHYSICS_PRESETS.fluid;
  }

  /** Viewport box before rotation, plus its angle (see core/Rotation.js). */
  _measureBox(el, turned = false) {
    return unrotatedBox(el, undefined, turned);
  }

  _measure(el, existingRect = null, cs = getComputedStyle(el)) {
    const r = existingRect || this._measureBox(el);
    const w = r.w;
    const h = r.h;
    const rawRadius = radiusPx(cs.borderTopLeftRadius, w, h);
    const z = parseInt(cs.zIndex, 10);
    return {
      x: r.x,
      y: r.y,
      w,
      h,
      angle: r.angle ?? 0,
      radius: Math.min(rawRadius, w * 0.5, h * 0.5),
      corners: cornerRadii(cs, w, h),
      shadow: parseBoxShadow(cs.boxShadow),
      opaqueBg: Boolean(el.dataset.glGrad) || isOpaqueColor(cs.backgroundColor),
      isFixed: cs.position === "fixed" || this._hasFixedAncestor(el),
      zIndex: Number.isFinite(z) ? z : 1,
    };
  }

  _hasFixedAncestor(el) {
    let cur = el.parentElement;
    while (cur && cur !== document.body) {
      if (getComputedStyle(cur).position === "fixed") return true;
      cur = cur.parentElement;
    }
    return false;
  }

  /** The next box out that can scroll or clip `el`: an absolute one skips to its containing block. */
  _clipParent(el, cs) {
    return cs.position === "absolute" ? el.offsetParent : el.parentElement;
  }

  /**
   * Nearest scroll container (overflow auto/scroll) that scrolls an element in
   * the DOM, or null. `memo` shares the walk between relatives in one call.
   */
  _scrollerOf(el, cs, memo) {
    if (cs.position === "fixed") return null;
    const parent = this._clipParent(el, cs);
    if (!parent || parent === this.glass.canvas) return null;
    let found = null;
    let cur = parent;
    const walked = [];
    while (cur && cur !== document.body && cur !== document.documentElement) {
      if (memo.has(cur)) { found = memo.get(cur); break; }
      walked.push(cur);
      const s = getComputedStyle(cur);
      if (SCROLLS.has(s.overflowY) || SCROLLS.has(s.overflowX)) { found = cur; break; }
      // A fixed box is not scrolled or clipped by the containers around it
      if (s.position === "fixed") break;
      cur = this._clipParent(cur, s);
    }
    // Keyed by where a walk enters: the container itself answers for its children
    for (const box of walked) memo.set(box, found);
    return found;
  }

  /** 0 when `box` (as turned) is fully outside clip box `c`, 1 when fully inside, else 0.5. */
  _clipCover(box, c) {
    const r = boundsOf(box);
    if (r.y + r.h <= c.y || r.y >= c.y + c.h || r.x + r.w <= c.x || r.x >= c.x + c.w) return 0;
    return r.x >= c.x && r.y >= c.y && r.x + r.w <= c.x + c.w && r.y + r.h <= c.y + c.h ? 1 : 0.5;
  }

  /**
   * A scroll container's padding box (what it clips to), in viewport px. sx/sy
   * are viewport px per layout px, not 1 under a scaled or zoomed ancestor.
   */
  _clipRectOf(sc) {
    const r = sc.getBoundingClientRect();
    // offsetWidth is rounded: under 1px apart is a fractional size, not a scale
    const sx = Math.abs(r.width - sc.offsetWidth) < 1 ? 1 : r.width / sc.offsetWidth;
    const sy = Math.abs(r.height - sc.offsetHeight) < 1 ? 1 : r.height / sc.offsetHeight;
    return {
      x: r.left + sc.clientLeft * sx, y: r.top + sc.clientTop * sy,
      w: sc.clientWidth * sx, h: sc.clientHeight * sy, sx, sy,
    };
  }

  /**
   * The scroll container an in-flight element can be clipped to if it is
   * retargeted now. One flying in from outside (or dropped by a drag) is not
   * inside it yet: clipping it would make it vanish mid-air.
   */
  _clippedIn(track, memo) {
    // Hover tracks never looked theirs up; they sit in their slot
    if (track.scroller === undefined) return this._scrollerOf(track.el, getComputedStyle(track.el), memo);
    if (!track.scroller || track.clipRect) return track.scroller;
    return this._clipCover(track.spring.current, this._clipRectOf(track.scroller)) === 1 ? track.scroller : null;
  }

  /**
   * A track whose element lives in a scroll container rides that container's
   * scroll (like a transform inside it would) and, when it started in the
   * same container, is clipped to it. Runs only when layout or scroll changed.
   * Returns true when the container scrolled.
   */
  _followScroller(track, clips) {
    if (track.dragging) {
      // A dragged element is held by the pointer, not by its old list
      track.scroller = null;
      track.clipRect = null;
      return false;
    }
    const sc = track.scroller;
    if (!sc.isConnected) {
      track.scroller = null;
      track.clipRect = null;
      return false;
    }
    let c = clips.get(sc);
    if (!c) clips.set(sc, (c = this._clipRectOf(sc)));
    if (track.clipRect) track.clipRect = c;
    const dl = sc.scrollLeft - track.scrollL;
    const dt = sc.scrollTop - track.scrollT;
    if (dl === 0 && dt === 0) return false;
    track.spring.shiftPosition(-dl * c.sx, -dt * c.sy);
    track.scrollL += dl;
    track.scrollT += dt;
    return true;
  }

  _isOnScreen(rect, margin = 48) {
    const vw = this.glass?._cssRect?.width || window.innerWidth;
    const vh = this.glass?._cssRect?.height || window.innerHeight;
    const { x, y, w, h } = boundsOf(rect);
    return !(y + h < -margin || y > vh + margin || x + w < -margin || x > vw + margin);
  }

  /**
   * True when a free flight is offscreen now and its springs' remaining energy
   * can never carry any part of its box back into view.
   */
  _outOfReach(track) {
    if (track.dragging || track.hovered || track.keepAlive || track.cull === false) return false;
    const s = track.spring;
    if (this._isOnScreen(s.current, 0)) return false;
    const w = s.w.target + s.w.reach();
    const h = s.h.target + s.h.reach();
    // Turned at any point of the flight: no corner gets past the half diagonal
    const turn = s.angle.value || s.angle.target ? (Math.hypot(w, h) - Math.min(w, h)) * 0.5 : 0;
    const rx = s.x.reach() + Math.abs(s.magX.target) + s.magX.reach() + turn;
    const ry = s.y.reach() + Math.abs(s.magY.target) + s.magY.reach() + turn;
    if (!Number.isFinite(rx + ry + w + h)) return false;
    const b = this._reachBox;
    b.x = s.x.target - rx;
    b.y = s.y.target - ry;
    b.w = w + 2 * rx;
    b.h = h + 2 * ry;
    return !this._isOnScreen(b, 0);
  }

  /**
   * Opacity is a flight property: from the snapshot (or the live fade of a track
   * being retargeted) to the element's own computed opacity after the mutation.
   * Returns null while both ends are fully opaque.
   */
  _readFade(el, first) {
    const track = this.active.get(el);
    // Untracked: the declaration capture() read is live, no new lookup
    const last = (first?.cs ?? getComputedStyle(el)).opacity;
    if (!track && first && last === first.opacity && last === "1") return null;
    const from = first ? parseFloat(first.opacity) : track?.fade ? track.fade.value : 1;
    const to = parseFloat(last);
    if (!Number.isFinite(to) || (!track?.fade && from >= 0.999 && to >= 0.999)) return null;
    return { from, to, changed: Math.abs(to - from) > 0.01 };
  }

  _cssFallbackFade(el, { from, to }) {
    this._cssFallbackRun(el, [{ opacity: from }, { opacity: to }], {
      duration: this.reducedMotion ? 120 : 420,
      easing: "cubic-bezier(0.22, 1, 0.36, 1)",
      composite: "replace",
    });
  }

  _cssFallbackRun(el, keyframes, timing) {
    const running = CSS_FLIGHTS.get(el) || [];
    running.push(el.animate(keyframes, timing));
    CSS_FLIGHTS.set(el, running);
  }

  /** Moves flying tracks along with a page that scrolled under them. */
  _carryScroll(dx, dy) {
    if (!dx && !dy) return;
    for (const t of this.active.values()) {
      if (!t.idle && !t.dragging && !t.isFixed) t.spring.shiftPosition(-dx, -dy);
    }
  }

  /** Window scroll lost to a page that got shorter, since `from`. */
  _scrollClamp(from) {
    const x = window.scrollX;
    const y = window.scrollY;
    // position: fixed on <body> is a scroll lock: the content stays where it was
    if ((x === from.x && y === from.y) || getComputedStyle(document.body).position === "fixed") return { dx: 0, dy: 0 };
    const page = document.scrollingElement || document.documentElement;
    return {
      dx: clampShift(from.x, x, page.scrollWidth - page.clientWidth),
      dy: clampShift(from.y, y, page.scrollHeight - page.clientHeight),
    };
  }

  _isFixed(el) {
    return getComputedStyle(el).position === "fixed" || this._hasFixedAncestor(el);
  }

  _getZIndex(el) {
    const z = parseInt(getComputedStyle(el).zIndex, 10);
    return Number.isFinite(z) ? z : 1;
  }

  _canPreserve(opts) {
    return this.glass.isWebGL2 && this.options.htmlInCanvas && this.glass.pool.supportsHtmlInCanvas &&
      (opts.contentFit ?? this.options.contentFit) === "preserve" && opts.children !== false &&
      !opts.contentChanged && !opts.forceUpload && !opts.keepAlive &&
      (opts.vertexEffect ?? this._vertexOverride ?? "none") === "none" &&
      (opts.fragmentEffect ?? this._fragmentOverride ?? "none") === "none";
  }

  /**
   * Records where elements are now. Parked elements are moved home first (same
   * task, no frame in between) so the mutation that follows runs against the
   * real DOM: appendChild, classList, querySelectorAll on the parent all see the
   * element in its slot.
   */
  capture(elements, opts = {}) {
    let list = (Array.isArray(elements) ? elements : [elements]).filter(Boolean);
    // Slots read back from the DOM mid-flight stand for their parked element
    const parking = this.glass.parking;
    if (parking?.count) list = [...new Set(list.map((el) => parking.owner(el)))];
    const snapshot = new Map();
    const pool = this.glass.isWebGL2 ? this.glass.pool : null;
    const wantPreSnapshot = Boolean(opts.contentChanged || opts.forceUpload);

    const preserve = this._canPreserve(opts);
    // Validate before mutateFn runs, while the DOM is still at the first layout.
    if (preserve && typeof opts.children === "string") document.documentElement.matches(opts.children);
    const interrupted = new Map();
    const scrollers = new Map();
    let homedIdle = false;
    for (const el of list) {
      const track = this.active.get(el);
      if (!track) continue;
      if (track.idle) {
        this._finishTrack(track);
        homedIdle = true;
      } else {
        if (preserve && track.preserve) interrupted.set(el, track.preserve.snapshot(track.spring.current));
        this._homeTrack(track, { keepFlying: true });
      }
    }
    if (homedIdle) this._drawSoon();
    // Scrolling since the last tick moved the page under the flying elements
    this._carryScroll(window.scrollX - this._lastScrollX, window.scrollY - this._lastScrollY);
    this._lastScrollX = window.scrollX;
    this._lastScrollY = window.scrollY;
    const opacities = new Map();

    for (const el of list) {
      const existing = this.active.get(el);
      if (existing) {
        // The flight goes on drawing its own texture, so copy it only for a
        // cross-fade. play() still can, if only it is told the content changed.
        const cached = Boolean(pool && !interrupted.has(el) && pool.hasTexture(el));
        if (cached && wantPreSnapshot) pool.snapshotToFrom(el);
        existing.texEntry.hold = this._hold ??= { until: performance.now() + HOLD_MS };
        snapshot.set(el, {
          rect: { ...existing.spring.current, corners: existing.spring.current.corners?.slice() ?? null },
          authoredRadius: existing.spring.radius?.value,
          content: interrupted.get(el) ?? (preserve && !existing.inTransition && !existing.driven
            ? readContent(el, this._measureBox(el), getComputedStyle(el)) : null),
          interrupted: true,
          fromReady: cached && wantPreSnapshot,
          hadValidCache: cached,
          scroller: this._clippedIn(existing, scrollers),
        });
      } else {
        // Light capture read: skip parseBoxShadow/isOpaqueColor/ancestor walk for unmoved siblings
        const box = this._measureBox(el);
        if (box.w === 0 || box.h === 0) continue;
        const cs = getComputedStyle(el);
        opacities.set(el, { cs, opacity: cs.opacity });
        const rawR = radiusPx(cs.borderTopLeftRadius, box.w, box.h);
        const rect = { x: box.x, y: box.y, w: box.w, h: box.h, angle: box.angle, radius: Math.min(rawR, box.w * 0.5, box.h * 0.5), corners: cornerRadii(cs, box.w, box.h) };
        // Cross-fade source: avoid copying texTo -> texFrom in capture() for ordinary
        // moves; texTo still holds the pre-mutation pixels until play() overwrites it.
        // Only snapshot here when contentChanged/forceUpload needs a pre-mutation capture.
        let fromReady = false;
        let hadValidCache = false;
        const visible = this._isOnScreen(rect);
        if (pool && visible) {
          if (wantPreSnapshot) {
            if (!pool.hasValidTexture(el)) pool.upload(el, { force: true, upgrade: false });
            pool.snapshotToFrom(el);
            fromReady = true;
          } else if (pool.hasValidTexture(el)) {
            hadValidCache = true;
          }
        }
        const authoredRadius = uniformRadius(cs) ? rawR : undefined;
        const content = preserve && cs.opacity === "1" ? (visible ? readContent : reuseContent)(el, box, cs) : null;
        const scroller = this._scrollerOf(el, cs, scrollers);
        snapshot.set(el, { rect, interrupted: false, fromReady, hadValidCache, authoredRadius, content, scroller });
      }
    }
    SNAP_META.set(snapshot, { x: window.scrollX, y: window.scrollY, opacities });
    return snapshot;
  }

  play(snapshot, opts = {}) {
    const physicsCfg = this._resolvePhysics(opts.physics || this.options.physics);
    const vFx = this.reducedMotion ? "none" : (opts.vertexEffect || this.options.vertexEffect);
    const fFx = this.reducedMotion ? "none" : (opts.fragmentEffect || this.options.fragmentEffect);
    const contentChanged = Boolean(opts.contentChanged || opts.forceUpload);
    const hic = this._parking();
    const preserve = hic && this._canPreserve(opts);
    const autoRadius = (opts.radiusMode ?? this.options.radiusMode) === "auto";
    const plans = new Map();

    // play() without capture(): make sure we measure slots, not the canvas
    for (const el of snapshot.keys()) {
      const t = this.active.get(el);
      if (t?.parked) this._homeTrack(t, { keepFlying: true });
    }
    // Flying elements are hidden with an inline opacity: 0. Show their own
    // opacity for the reads below (one style pass), hide them again after. A CSS
    // transition on opacity would hold those reads at 0, so it is off meanwhile.
    const fades = new Map();
    const reveal = [];
    for (const el of snapshot.keys()) {
      const t = this.active.get(el);
      if (t?.hidden) reveal.push({ el, t, eased: /[1-9]/.test(getComputedStyle(el).transitionDuration) });
    }
    for (const r of reveal) {
      const { style } = r.el;
      this._adoptOpacity(r.t);
      if (r.eased) {
        r.transition = [style.getPropertyValue("transition"), style.getPropertyPriority("transition")];
        style.setProperty("transition", "none", "important");
      }
      style.opacity = r.t.prevOpacity || "";
    }
    // Without WebGL the flight is an animation on the element itself: end the
    // last one, or its transform and opacity end up in the reads below
    if (!this.glass.isWebGL2) {
      for (const el of snapshot.keys()) {
        for (const a of CSS_FLIGHTS.get(el) || []) a.cancel();
        CSS_FLIGHTS.delete(el);
      }
    }
    // A mutation that shortens the page clamps its scroll between capture and
    // play: carry first positions along, or everything flies from the old offset
    const s0 = SNAP_META.get(snapshot);
    const lost = s0 ? this._scrollClamp(s0) : { dx: 0, dy: 0 };
    const lostLive = this._scrollClamp({ x: this._lastScrollX, y: this._lastScrollY });
    this._carryScroll(lostLive.dx, lostLive.dy);
    if (lost.dx || lost.dy || lostLive.dx || lostLive.dy) {
      for (const [el, info] of snapshot) {
        const t = this.active.get(el);
        const { dx, dy } = t ? lostLive : lost;
        if (t ? t.isFixed || t.dragging : this._isFixed(el)) continue;
        info.rect = { ...info.rect, x: info.rect.x - dx, y: info.rect.y - dy };
      }
    }

    // Sync viewport & scroll baseline AFTER DOM mutation so any scroll clamping
    // caused by layout changes never shifts freshly measured targets in _tick().
    if (this.glass.isWebGL2) this.glass.syncViewport();
    this._lastScrollX = window.scrollX;
    this._lastScrollY = window.scrollY;

    // Phase 1: DOM reads & texture uploads (no style writes, to avoid layout thrashing)
    const toCleanup = [];
    const cssFallbacks = [];
    const pending = [];
    const scrollers = new Map();
    const clips = new Map();

    for (const [el, info] of snapshot.entries()) {
      // Also for what was captured along with it and is not played
      const hold = this.glass.pool?.entries.get(el)?.hold;
      if (hold) hold.until = 0;
      const box = this._measureBox(el, Boolean(info.rect.angle));
      const hiddenOrOffscreen =
        box.w === 0 ||
        box.h === 0 ||
        (!this._isOnScreen(info.rect) && !this._isOnScreen(box));

      if (hiddenOrOffscreen) {
        // Restore the element cleanly if it was previously active in WebGL
        const t = this.active.get(el);
        if (t) toCleanup.push(t);
        continue;
      }

      const moved =
        Math.abs(box.x - info.rect.x) > 0.5 ||
        Math.abs(box.y - info.rect.y) > 0.5 ||
        Math.abs(nearestTurn(box.angle, info.rect.angle ?? 0) - (info.rect.angle ?? 0)) > 0.05;
      const resized =
        Math.abs(box.w - info.rect.w) > 0.5 ||
        Math.abs(box.h - info.rect.h) > 0.5;

      // Stationary culling: skip WebGL texture work for unmoved siblings whose opacity holds
      const fade = this._readFade(el, s0?.opacities.get(el));
      if (!moved && !resized && !contentChanged && !info.interrupted && !fade?.changed) {
        continue;
      }

      if (!this.glass.isWebGL2) {
        cssFallbacks.push({ el, from: info.rect, to: box, fade });
        continue;
      }

      // Single getComputedStyle pass for radius, boxShadow, opacity, fixed, and zIndex
      const cs = getComputedStyle(el);
      const targetRect = this._measure(el, box, cs);
      // A parked element draws with its own opacity: one fading out would draw nothing
      const useHic = Boolean(hic && hic.canTry(el)) && !(fade && fade.to < 0.999);
      if (fade) fades.set(el, fade);
      const keepRadius = resized && autoRadius && info.authoredRadius !== undefined && uniformRadius(cs);
      if (keepRadius) {
        targetRect.radius = parseFloat(cs.borderTopLeftRadius);
      }
      let plan = null;
      if (resized && useHic && preserve && info.content && (info.interrupted || cs.opacity === "1")) {
        const last = readContent(el, box, cs);
        if (last && !Array.from(last.parts.keys()).some((node) => snapshot.has(node))) {
          plan = planContent(el, info.content, last, opts, this.glass.pool);
        }
      }
      // Flights inside one scroll container stay inside it: clipped to its
      // padding box and carried by its scroll. Leaving or entering one flies free.
      const scroller = this._scrollerOf(el, cs, scrollers);
      let clipRect = null;
      if (scroller && info.scroller === scroller && opts.scrollClip !== false) {
        clipRect = clips.get(scroller);
        if (!clipRect) clips.set(scroller, (clipRect = this._clipRectOf(scroller)));
      }
      let texEntry;
      let fromReady = info.fromReady;
      // Copy the old pixels only for a flight that cross-fades from them. With
      // mix at 1 no preset shows texFrom, and a parked resize alone has no fade.
      const wantsFrom = useHic ? contentChanged && (resized || info.interrupted) : contentChanged || resized;
      if (wantsFrom && info.hadValidCache && !fromReady) {
        this.glass.pool.snapshotToFrom(el);
        fromReady = true;
      }
      if (useHic) {
        // No rasterizing: the live snapshot arrives with the next paint event
        texEntry = this.glass.pool.register(el);
      } else {
        texEntry = this.glass.pool.upload(el, { force: contentChanged || resized });
      }
      const crossFade = useHic
        ? contentChanged && fromReady
        : contentChanged || (resized && fromReady);

      pending.push({
        el,
        info,
        targetRect,
        keepRadius,
        plan,
        texEntry,
        useHic,
        crossFade,
        fixed: targetRect.isFixed,
        zIndex: opts.zIndex ?? targetRect.zIndex,
        scroller,
        clipRect,
      });
    }

    for (const { el } of reveal) el.style.setProperty("opacity", "0", "important");

    // Phase 2: style writes, batched
    for (const t of toCleanup) this._finishTrack(t);

    const toPark = [];
    for (const { el, info, targetRect, keepRadius, plan, texEntry, useHic, crossFade, fixed, zIndex, scroller, clipRect } of pending) {
      let track = this.active.get(el);
      if (track) {
        // Clear magnetic hover lock and any in-progress settle dissolve on retarget
        if (track.inHandoff) {
          track.inHandoff = false;
          track.handoffOpacity = 1;
        }
        track.hovered = false;
        track.inTransition = true;
        track.spring.magX.retarget(0);
        track.spring.magY.retarget(0);
        track.spring.setConfig(physicsCfg);
        track.spring.retarget(targetRect, opts.vx || 0, opts.vy || 0);
        track.idle = false;
        track.texEntry = texEntry;
        // Only cross-fade if content actually changed (prevents unwanted fade-out/in on retarget)
        if (crossFade) {
          track.spring.mix.value = 0;
          track.spring.mix.velocity = 0;
          track.spring.mix.target = 1;
        } else {
          track.spring.mix.snap(1);
        }
        track.vertexEffect = vFx;
        track.fragmentEffect = fFx;
        track.zIndex = zIndex;
        track.isFixed = fixed;
        track.shadow = targetRect.shadow;
        track.opaqueBg = targetRect.opaqueBg;
      } else {
        const spring = new SpringRect(info.rect, physicsCfg);
        if (keepRadius) spring.radius.snap(info.authoredRadius);
        if (crossFade) {
          spring.mix.value = 0;
          spring.mix.target = 1;
        } else {
          spring.mix.snap(1);
        }
        spring.retarget(targetRect, opts.vx || 0, opts.vy || 0);

        track = {
          el,
          spring,
          texEntry,
          vertexEffect: vFx,
          fragmentEffect: fFx,
          zIndex,
          isFixed: fixed,
          shadow: targetRect.shadow,
          opaqueBg: targetRect.opaqueBg,
          dragging: false,
          hovered: false,
          inTransition: true,
          inHandoff: false,
          handoffOpacity: 1,
          keepAlive: Boolean(opts.keepAlive),
        };
        this.active.set(el, track);
      }
      const fade = fades.get(el);
      if (fade) {
        if (!track.fade) track.fade = new Spring(fade.from, FADE);
        track.fade.target = fade.to;
      }
      track.gooDistance = opts.gooDistance;
      track.scroller = scroller;
      track.clipRect = clipRect;
      if (scroller) {
        track.scrollL = scroller.scrollLeft;
        track.scrollT = scroller.scrollTop;
      }
      if (useHic) {
        if (plan) plans.set(track, plan);
        toPark.push(track);
      } else {
        // Use opacity: 0 instead of visibility: hidden so pointer events & child styles stay intact
        this._hide(track);
      }
    }

    for (const fb of cssFallbacks) {
      this._cssFallbackFlip(fb.el, fb.from, fb.to);
      if (fb.fade?.changed) this._cssFallbackFade(fb.el, fb.fade);
    }

    const eased = reveal.filter((r) => r.eased);
    if (eased.length) {
      // Settle hidden (or shown, if about to park) before the transitions come
      // back, or they would run. Parking saves the style, so this goes first.
      for (const t of toPark) this._unhide(t);
      for (const { el } of eased) getComputedStyle(el).opacity;
      for (const { el, transition: [value, priority] } of eased) {
        if (value) el.style.setProperty("transition", value, priority);
        else el.style.removeProperty("transition");
      }
    }

    // Parked after every measurement is done, in one batch
    if (toPark.length) this._parkTracks(toPark, plans);
    if (this.active.size > 0) {
      // The glass covers newly hidden elements in the same paint
      this._sleeping = false;
      this._drawSoon();
      this._wake();
    } else if (toCleanup.length > 0) {
      this._drawSoon();
    }
  }

  transition(elements, mutateFn, opts = {}) {
    const snap = this.capture(elements, opts);
    mutateFn();
    this.play(snap, opts);
  }

  attachMagnetic(el, { strength = 12, vertexEffect = "cloth", fragmentEffect = "liquidGlass", gooDistance } = {}) {
    const onMove = (e) => {
      // Touch pointers do not have reliable hover/pointerleave semantics on iOS Safari
      if (e.pointerType === "touch" || this.reducedMotion || !this.glass.isWebGL2) return;
      // A held button means a text selection (or a drag) is in progress: the
      // element holds still so the text doesn't slide under the cursor.
      if (e.buttons !== 0) return;
      const existing = this.active.get(el);
      // Do not hijack an element while a layout transition or drag is in flight
      if (existing && (existing.dragging || (existing.inTransition && !existing.inHandoff))) return;
      // Nor start a new hover while other elements fly: it would park and raster a card
      // (and read layout for it) on every pointermove mid-flight. The next move after
      // the flight lands picks it up.
      if (!existing && this._anyInFlight()) return;
      // Parked elements are measured by where their slot is, not where they are drawn
      const r = existing ? this._targetRect(existing) : this._measure(el);
      if (!this._isOnScreen(r)) return;

      const dx = (e.clientX - (r.x + r.w / 2)) / Math.max(1, r.w / 2);
      const dy = (e.clientY - (r.y + r.h / 2)) / Math.max(1, r.h / 2);

      let track = existing;
      if (!track) {
        const spring = new SpringRect(r, this._resolvePhysics("snappy"));
        spring.mix.snap(1);
        track = {
          el, spring, texEntry: this.glass.pool.register(el),
          vertexEffect, fragmentEffect, gooDistance,
          zIndex: r.zIndex + 10,
          isFixed: r.isFixed,
          shadow: r.shadow,
          opaqueBg: r.opaqueBg,
          dragging: false,
          hovered: true,
          inTransition: false,
          inHandoff: false,
          handoffOpacity: 1,
          keepAlive: false,
        };
        this.active.set(el, track);
        this._parkOrRaster(track);
        this._lastScrollX = window.scrollX;
        this._lastScrollY = window.scrollY;
        this._sleeping = false;
        this._drawSoon();
      } else {
        this._cancelHandoff(track);
        track.inTransition = false;
        track.hovered = true;
        track.idle = false;
      }
      track.spring.magX.retarget(dx * strength);
      track.spring.magY.retarget(dy * strength);
      this._wake();
    };

    const releaseHover = () => {
      const track = this.active.get(el);
      if (track && track.hovered) {
        track.hovered = false;
        if (!track.dragging) {
          track.spring.magX.retarget(0);
          track.spring.magY.retarget(0);
          this._wake();
        }
      }
    };

    el.addEventListener("pointermove", onMove);
    el.addEventListener("pointerleave", releaseHover);
    el.addEventListener("pointercancel", releaseHover);
    el.addEventListener("pointerdown", releaseHover);
    this._bound.add(el);
    return () => {
      el.removeEventListener("pointermove", onMove);
      el.removeEventListener("pointerleave", releaseHover);
      el.removeEventListener("pointercancel", releaseHover);
      el.removeEventListener("pointerdown", releaseHover);
      this._bound.delete(el);
    };
  }

  /**
   * Drag & flick. `handle` (a selector matched inside `el`, or an element)
   * limits where a drag can start; the rest of `el` keeps normal text
   * selection, clicks and touch scrolling. Without it the whole element drags.
   */
  makeDraggable(el, { onDrop, handle = null, vertexEffect = "cloth", fragmentEffect = "liquidGlass", gooDistance } = {}) {
    const tracker = new VelocityTracker();
    let offsetX = 0, offsetY = 0;
    const onHandle = (target) => {
      if (!handle) return true;
      if (!(target instanceof Element)) return false;
      if (typeof handle === "string") {
        const hit = target.closest(handle);
        return Boolean(hit && el.contains(hit));
      }
      return handle.contains(target);
    };

    const onDown = (e) => {
      if (!this.glass.isWebGL2 || !onHandle(e.target)) return;
      if (e.pointerType === "mouse" && e.button !== 0) return;
      e.preventDefault();

      let track = this.active.get(el);
      // Parked elements are measured where they are drawn (spring), not in the canvas
      const measured = track ? null : this._measure(el);
      const rect = track ? { ...track.spring.current } : measured;

      if (!track) {
        const spring = new SpringRect(rect, this._resolvePhysics("whip"));
        spring.mix.snap(1);
        track = {
          el, spring, texEntry: this.glass.pool.register(el),
          vertexEffect, fragmentEffect, gooDistance,
          zIndex: 500,
          isFixed: measured.isFixed,
          shadow: measured.shadow,
          opaqueBg: measured.opaqueBg,
          dragging: true,
          hovered: false,
          inTransition: false,
          inHandoff: false,
          handoffOpacity: 1,
          keepAlive: false,
          scroller: null, // held by the pointer, not by its list
        };
        this.active.set(el, track);
        this._parkOrRaster(track);
      } else {
        this._cancelHandoff(track);
        track.dragging = true;
        // Held by the pointer now, not by the scroll container it flew in
        track.scroller = null;
        track.clipRect = null;
        track.idle = false;
        track.hovered = false;
        track.inTransition = false;
        track.zIndex = 500;
        track.vertexEffect = vertexEffect;
        track.fragmentEffect = fragmentEffect;
        track.gooDistance = gooDistance;
        // Mid-air re-grab: restore drag physics and drop any magnetic offset
        track.spring.setConfig(this._resolvePhysics("whip"));
        track.spring.magX.retarget(0);
        track.spring.magY.retarget(0);
      }

      // After parking: capture survives the move (moveBefore keeps it)
      try { el.setPointerCapture(e.pointerId); } catch (_) { /* pointer already gone */ }
      this._lastScrollX = window.scrollX;
      this._lastScrollY = window.scrollY;
      offsetX = e.clientX - rect.x;
      offsetY = e.clientY - rect.y;
      tracker.reset();
      tracker.add(e.clientX, e.clientY, e.timeStamp);
      this._sleeping = false;
      this._drawSoon();
      this._wake();
    };

    const onMove = (e) => {
      const track = this.active.get(el);
      if (!track || !track.dragging) return;
      tracker.add(e.clientX, e.clientY, e.timeStamp);
      track.spring.retarget({
        x: e.clientX - offsetX,
        y: e.clientY - offsetY,
        w: track.spring.w.target,
        h: track.spring.h.target,
      });
      this._wake();
    };

    const onUp = (e) => {
      const track = this.active.get(el);
      if (!track || !track.dragging) return;
      track.dragging = false;
      track.inTransition = true;
      track.zIndex = this._getZIndex(el);

      const prevW = track.spring.w.target;
      const prevH = track.spring.h.target;
      const { vx, vy } = tracker.getVelocity(e.timeStamp);
      // onDrop moves the element in the DOM: it has to be home for that
      const wasParked = track.parked;
      this._homeTrack(track, { keepFlying: true });
      if (onDrop) onDrop(el, { x: e.clientX, y: e.clientY, vx, vy });

      const dest = this._measure(el);
      const stillTracked = this.active.get(el) === track;
      if (stillTracked && (Math.abs(dest.w - prevW) > 0.5 || Math.abs(dest.h - prevH) > 0.5)) {
        // The drop resized it: cross-fade from the dragged look to the new one
        this.glass.pool.snapshotToFrom(el);
        if (!wasParked) track.texEntry = this.glass.pool.upload(el, { force: true });
        track.spring.mix.value = 0;
        track.spring.mix.velocity = 0;
        track.spring.mix.target = 1;
      }

      this._lastScrollX = window.scrollX;
      this._lastScrollY = window.scrollY;
      track.isFixed = dest.isFixed;
      track.shadow = dest.shadow;
      track.opaqueBg = dest.opaqueBg;
      if (wasParked && stillTracked) this._parkTracks([track]);
      track.spring.setConfig(this._resolvePhysics(this.options.physics));
      track.spring.retarget(dest, vx * 0.45, vy * 0.45);
      this._wake();
    };

    el.addEventListener("pointerdown", onDown);
    el.addEventListener("pointermove", onMove);
    el.addEventListener("pointerup", onUp);
    el.addEventListener("pointercancel", onUp);
    this._bound.add(el);

    return () => {
      this._bound.delete(el);
      el.removeEventListener("pointerdown", onDown);
      el.removeEventListener("pointermove", onMove);
      el.removeEventListener("pointerup", onUp);
      el.removeEventListener("pointercancel", onUp);
    };
  }

  /**
   * Hand an element to a custom-driven body instead of the built-in FLIP spring.
   * `body` must expose the SpringRect surface the render loop reads:
   * `step(dt)`, `isResting()`, `current` ({x,y,w,h,radius} in viewport px),
   * `velocity` ({vx,vy}), `mix` ({value}), plus no-op `shiftPosition()` / `setConfig()`.
   * Mutate the returned track's `params` (Float32Array(8) -> `uniform vec4 uParams[2]`),
   * `zIndex`, `visible` and `vertexEffect` / `fragmentEffect` freely between frames.
   * `cull: false` skips the flat on-screen test (for bodies whose shader moves them
   * outside their rect). Resting keepAlive tracks stay painted while the loop sleeps.
   */
  drive(el, body, {
    vertexEffect = "none",
    fragmentEffect = "none",
    gooDistance,
    zIndex = 1,
    params = null,
    cull = true,
    keepAlive = true,
    lazy = false,
    upgrade = false,
  } = {}) {
    if (!this.glass.isWebGL2 || !el || !body) return null;
    if (this.active.get(el)?.preserve) this.release(el);
    // Driven tracks never park: their bodies move every frame, so they keep the
    // rasterized texture (Tier 2) with the element hidden in place.
    const texEntry = lazy
      ? this.glass.pool.register(el, { upgrade })
      : this.glass.pool.upload(el, { force: false, upgrade });
    const track = {
      el,
      spring: body,
      texEntry,
      vertexEffect,
      fragmentEffect,
      gooDistance,
      zIndex,
      isFixed: this._isFixed(el),
      dragging: false,
      hovered: false,
      keepAlive,
      params,
      cull,
      visible: true,
      driven: true,
    };
    this._hide(track);
    this.active.set(el, track);
    this._wake();
    return track;
  }

  /** Return a driven (or any active) element to plain DOM rendering. */
  release(el) {
    el = this.glass.parking?.owner(el) ?? el; // a slot read back from the DOM
    const track = this.active.get(el);
    if (!track) return;
    this._finishTrack(track);
    if (this.active.size > 0) this._wake();
  }

  /** Release an element and drop its cached textures before permanent removal. */
  forget(el) {
    el = this.glass.parking?.owner(el) ?? el;
    this.release(el);
    this.glass.pool?.unregister(el);
  }

  /** Wake the render loop after mutating a driven body. */
  wake() {
    if (this.active.size > 0) this._wake();
  }

  /** New interaction track: park it (Tier 1) or rasterize it (Tier 2). */
  _parkOrRaster(track) {
    const parking = this._parking();
    if (parking && parking.canTry(track.el)) this._parkTracks([track]);
    else this._toRaster(track);
  }

  _targetRect(track) {
    const s = track.spring;
    return { x: s.x.target, y: s.y.target, w: s.w.target, h: s.h.target, radius: s.radius.value, angle: s.angle.target };
  }

  _cssFallbackFlip(el, from, to) {
    const dx = from.x - to.x;
    const dy = from.y - to.y;
    const sx = from.w / Math.max(1, to.w);
    const sy = from.h / Math.max(1, to.h);
    this._cssFallbackRun(
      el,
      [
        { transformOrigin: "top left", transform: `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})` },
        { transformOrigin: "top left", transform: "none" },
      ],
      { duration: this.reducedMotion ? 120 : 420, easing: "cubic-bezier(0.22, 1, 0.36, 1)" }
    );
  }

  _wake() {
    if (this._ticking) {
      // From a body's step(), say. The tick queues the next one when it ends:
      // queueing here too would start a second loop next to this one.
      this._again = true;
      return;
    }
    if (this._rafId !== null) return;
    this._lastTime = performance.now();
    this._lastScrollX = window.scrollX;
    this._lastScrollY = window.scrollY;
    this._queueTick();
  }

  _queueTick() {
    if (this._disposed) return;
    this._sleeping = false;
    this._rafId = requestAnimationFrame((now) => this._tick(now));
  }

  /** Where a track's element really sits now: its slot when parked, else its own box. */
  _liveRect(track) {
    const turned = Boolean(track.spring.angle.value || track.spring.angle.target);
    if (track.parked) return this.glass.parking?.slotRect(track.el, turned) || null;
    return this._measureBox(track.el, turned);
  }

  _tick(now) {
    this._rafId = null;
    this._ticking = true;
    this._again = false; // whether there is a next one
    try {
      this._step(now);
    } finally {
      this._ticking = false;
      // A sleeping loop may never get another frame to release these references,
      // and what a body that throws leaves behind is not for the next one
      for (const list of [this._toRender, this._toReveal, this._toFinish, this._toDelete]) list.length = 0;
      if (this._again) this._queueTick();
    }
  }

  _step(now) {
    // Guard against negative dt when Safari's rAF display timestamp precedes performance.now()
    const dt = Math.max(0, Math.min((now - this._lastTime) / 1000, 0.033));
    this._lastTime = now;
    this._hold = null;

    const scrollDx = window.scrollX - this._lastScrollX;
    const scrollDy = window.scrollY - this._lastScrollY;
    this._lastScrollX = window.scrollX;
    this._lastScrollY = window.scrollY;

    // Phase 1: Reconcile live target geometry only when scroll/resize/mutation
    // dirtied layout or on the settle frame (cuts per-frame getBoundingClientRect calls)
    const scrolled = scrollDx !== 0 || scrollDy !== 0;
    const needLiveCheck = scrolled || this._layoutDirty;
    this._layoutDirty = false;
    const toRender = this._toRender;
    const toReveal = this._toReveal;
    const toFinish = this._toFinish;
    const toDelete = this._toDelete;
    let newlyIdle = false;
    let moving = false;
    const clips = this._clipMemo;
    clips.clear();

    const reconcileLive = (track, el, live, rode = scrolled) => {
      const s = track.spring;
      const dx = live.x - s.x.target;
      const dy = live.y - s.y.target;
      const dw = live.w - s.w.target;
      const dh = live.h - s.h.target;
      // The tilt changed under the element (its own rotate, or an ancestor's)
      let turned = false;
      const angle = nearestTurn(live.angle, s.angle.target);
      if (Math.abs(angle - s.angle.target) > 0.05) {
        s.angle.target = angle;
        turned = true;
      }

      const resized = Math.abs(dw) > 0.5 || Math.abs(dh) > 0.5;
      // Captured, with play() still to come: a new size or picture shown now would
      // pop in ahead of the flight that brings it, and overwrite what it fades from
      const held = resized && isHeld(track.texEntry);
      if (held) this._layoutDirty = true; // look again next frame
      if (resized && !held) {
        if (track.parked) {
          // The snapshot follows the parked element; only the geometry moves
          s.x.target = live.x;
          s.y.target = live.y;
          s.w.target = live.w;
          s.h.target = live.h;
        } else {
          const measured = this._measure(el);
          s.x.target = measured.x;
          s.y.target = measured.y;
          s.w.target = measured.w;
          s.h.target = measured.h;
          s.setRadiusTarget(measured.radius, measured.corners);
          track.shadow = measured.shadow;
          track.opaqueBg = measured.opaqueBg;
          if (track.inHandoff) {
            track.inHandoff = false;
            track.handoffOpacity = 1;
            toReveal.push({ track, hide: true });
          }
          if (this.glass.isWebGL2) {
            this.glass.pool.snapshotToFrom(el);
            track.texEntry = this.glass.pool.upload(el, { force: true });
          }
        }
        return true;
      }
      if (Math.abs(dx) > 0.05 || Math.abs(dy) > 0.05) {
        if (rode) {
          // Keep locked to scrolling page (or list) even across subpixel/rubber-band rounding
          s.shiftPosition(dx, dy);
        } else {
          // Smoothly retarget to updated layout / iOS dynamic toolbar position
          s.x.target = live.x;
          s.y.target = live.y;
        }
        return turned || Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5;
      }
      return turned;
    };

    for (const track of this.active.values()) {
      const el = track.el;
      // Settled parked tracks are drawn as they are until they go home
      if (track.idle) {
        if (this._shouldRender(track)) toRender.push(track);
        continue;
      }

      if (scrolled && !track.dragging && !track.isFixed) {
        track.spring.shiftPosition(-scrollDx, -scrollDy);
      }
      const rode = (needLiveCheck && track.scroller && this._followScroller(track, clips)) || scrolled;

      // Custom-driven bodies (drive()) own their geometry: no live reconcile or handoff
      if (track.driven) {
        track.spring.step(dt);
        const resting = !track.dragging && !track.hovered && track.spring.isResting();
        if (resting && !track.keepAlive) {
          toFinish.push(track);
          continue;
        }
        if (!resting) moving = true;
        if (this._shouldRender(track)) toRender.push(track);
        continue;
      }

      let live = null;
      if (!track.dragging && needLiveCheck) {
        live = this._liveRect(track);
        if (live && (live.w === 0 || live.h === 0)) {
          toFinish.push(track);
          continue;
        }
        if (live) reconcileLive(track, el, live, rode);
      }

      // Settle dissolve: the live DOM is already visible underneath; fade the
      // overlay out across ~55ms so a texture/DOM difference never pops
      if (track.inHandoff) {
        if (live) {
          track.spring.x.snap(live.x);
          track.spring.y.snap(live.y);
          track.spring.w.snap(live.w);
          track.spring.h.snap(live.h);
          track.spring.angle.snap(track.spring.angle.target);
        }
        track.spring.effect = 0;
        moving = true;
        track.handoffOpacity -= dt / 0.055;
        if (track.handoffOpacity <= 0.01) {
          toDelete.push(track);
        } else if (this._shouldRender(track)) {
          toRender.push(track);
        }
        continue;
      }

      const keepEffect = track.dragging || track.hovered || track.keepAlive;
      track.spring.step(dt, { keepEffect });
      if (track.fade) track.fade.step(dt * track.spring.timeScale);

      // keepAlive tracks only sleep once their held effect has fully ramped in
      let resting =
        !track.dragging &&
        !track.hovered &&
        track.spring.isResting(keepEffect) &&
        (!track.fade || track.fade.isResting(0.004, 0.05)) &&
        (!keepEffect || track.spring.effect >= 1);

      // Final exact placement check before resting (catches unannounced layout shifts)
      if (resting && !track.keepAlive && !live) {
        live = this._liveRect(track);
        if (live && (live.w === 0 || live.h === 0)) {
          toFinish.push(track);
          continue;
        }
        if (live && reconcileLive(track, el, live)) {
          resting = false;
        }
      }

      // A flight that can no longer reach the viewport (a card thrown off the
      // edge) lands on its target now instead of springing out an invisible tail
      if (!resting && !scrolled && this._outOfReach(track)) {
        const s = track.spring;
        s.x.snap(s.x.target);
        s.y.snap(s.y.target);
        s.w.snap(s.w.target);
        s.h.snap(s.h.target);
        s.snapRadii();
        s.angle.snap(s.angle.target);
        live = null;
        resting = true;
      }

      // Landing would show the element as it is now. Nor may the loop sleep: it
      // has to see the wait end if nobody calls play().
      if (resting && isHeld(track.texEntry)) resting = false;

      if (!resting) moving = true;

      if (resting && !track.keepAlive) {
        track.inTransition = false;
        // Land exactly on the live box before handing back to the DOM
        if (live) {
          track.spring.x.snap(live.x);
          track.spring.y.snap(live.y);
          track.spring.w.snap(live.w);
          track.spring.h.snap(live.h);
          track.spring.angle.snap(track.spring.angle.target);
        }
        track.spring.magX.snap(0);
        track.spring.magY.snap(0);
        track.spring.mix.snap(1);
        track.spring.effect = 0;
        if (track.parked) {
          // A parked element's snapshot is its real paint, so there is nothing to
          // dissolve. It stays drawn (statically) for a short reuse window.
          if (!track.preserve && this.options.parkIdleMs > 0) {
            track.idle = true;
            track.idleSince = now;
            newlyIdle = true;
            if (this._shouldRender(track)) toRender.push(track);
          } else {
            toFinish.push(track);
          }
        } else if (track.opaqueBg && !(track.fade?.target < 0.999)) {
          // (See-through elements skip it: overlay plus DOM would read denser)
          track.inHandoff = true;
          track.handoffOpacity = 1;
          moving = true;
          toReveal.push({ track, hide: false });
          if (this._shouldRender(track)) toRender.push(track);
        } else {
          toFinish.push(track);
        }
      } else if (this._shouldRender(track)) {
        toRender.push(track);
      }
    }

    // Phase 2: DOM writes (reveal settling elements, send finished ones home)
    for (const { track, hide } of toReveal) {
      if (hide) this._hide(track);
      else this._unhide(track);
    }
    for (const track of toFinish) this._finishTrack(track);
    for (const track of toDelete) this.active.delete(track.el);
    if (newlyIdle) this._scheduleIdleHome();

    if (this.glass.parking?.count) this._uploadParked(toRender);
    // Live controls take their size here. In the draw it would come after the
    // page's layout, and set off another round of resize notifications.
    for (const t of toRender) t.preserve?.update(t.spring.current);
    this._drawSoon();
    this.stats.frames++;

    // Resting keepAlive (driven) tracks don't keep the loop running: the last
    // frame stays on the glass and the loop sleeps until wake().
    const pendingUpload = toRender.some((t) => t.parked && t.needsUpload);
    if (moving || scrolled || pendingUpload) this._again = true;
    if (!this._again) this._sleeping = true;
  }

  dispose() {
    this._disposed = true;
    const drawn = this.active.size > 0 || this._graph || this._beforePaint.pending;
    if (this._rafId !== null) cancelAnimationFrame(this._rafId);
    window.removeEventListener("scroll", this._onScrollWake, { capture: true });
    window.removeEventListener("resize", this._onResizeHome);
    if (window.visualViewport) {
      window.visualViewport.removeEventListener("resize", this._onResizeHome);
    }
    clearTimeout(this._idleTimer);
    this._beforePaint.dispose();
    this._mql.removeEventListener("change", this._onMqlChange);
    for (const track of [...this.active.values()]) this._finishTrack(track);
    this.active.clear();
    if (this._onPaint) {
      const c = this.glass.canvas;
      c.removeEventListener("paint", this._onPaint);
      c.removeEventListener("pointerover", this._onCanvasIntent);
      c.removeEventListener("focusin", this._onCanvasIntent);
      if (this.glass.pool) this.glass.pool.onMutate = null;
    }
    this._graph?.dispose();
    this._graph = null;
    if (drawn) this.glass.clear(); // the last frame would stay up: nothing draws after this
    this.hud?.dispose();
    this.hud = null;
  }
}

export function createGlFlip(options) {
  return new GlFlip(options);
}

// Live interactive HTML drawn through the shader stack (WICG HTML-in-Canvas, CSS fallback)
export { DrawableSurface, supportsHtmlInCanvas } from "./core/DrawableSurface.js";
export { Parking } from "./core/Parking.js";

const FIELDS = "input,textarea,select";
// Opacity in flight: near-critically damped, so a fade never overshoots past its ends
const FADE = { stiffness: 170, damping: 25, mass: 1 };
// How long an interrupted card stays up with its old size and picture while its play() is still to come
const HOLD_MS = 1000;
// Per snapshot: window scroll and each newly captured element's own opacity (with its live style)
const SNAP_META = new WeakMap();
// Running animations of the no-WebGL fallback, per element
const CSS_FLIGHTS = new WeakMap();
