/**
 * GlFlip v3 — High-Performance WebGL2 FLIP & Physics UI Library
 */

import { GlassLayer } from "./core/GlassLayer.js";
import { SpringRect, VelocityTracker, PHYSICS_PRESETS } from "./core/Physics.js";
import { VERTEX_PRESETS, FRAGMENT_PRESETS } from "./core/ShaderPipeline.js";
import { DebugHUD } from "./core/DebugHUD.js";

export { PHYSICS_PRESETS, VERTEX_PRESETS, FRAGMENT_PRESETS, VelocityTracker };

export class GlFlip {
  constructor(options = {}) {
    this.options = {
      vertexEffect: "cloth",
      fragmentEffect: "liquidGlass",
      physics: "fluid",
      motionBlur: 0.65,
      segments: 28,
      maxVramMB: 128,
      debug: false, // Telemetry OFF by default
      ...options,
    };

    // Strict 1 shared fixed glass layer across the entire page
    this.glass = GlassLayer.getInstance({
      segments: this.options.segments,
      maxVramMB: this.options.maxVramMB,
    });
    this.hud = new DebugHUD();
    this.hud.setVisible(Boolean(this.options.debug));

    this._mql = window.matchMedia("(prefers-reduced-motion: reduce)");
    this.reducedMotion = this._mql.matches;
    this._onMqlChange = (e) => { this.reducedMotion = e.matches; };
    this._mql.addEventListener("change", this._onMqlChange);

    this.glass.onContextLostCallback = () => {
      for (const el of this.active.keys()) el.style.opacity = "";
      this.active.clear();
    };

    this.active = new Map();
    this._rafId = null;
    this._lastTime = 0;
    this._sleeping = true;

    this._lastScrollX = window.scrollX;
    this._lastScrollY = window.scrollY;

    this._onScrollWake = () => {
      if (this.active.size > 0) this._wake();
    };
    window.addEventListener("scroll", this._onScrollWake, { passive: true });
    // A resize clears the glass canvas, so resting (sleeping) keepAlive tracks must redraw
    window.addEventListener("resize", this._onScrollWake, { passive: true });
  }

  setEffects({ vertexEffect, fragmentEffect } = {}) {
    if (vertexEffect) this.options.vertexEffect = vertexEffect;
    if (fragmentEffect) this.options.fragmentEffect = fragmentEffect;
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

  setDebug(enabled) {
    this.hud.setVisible(enabled);
    this._updateHud(0);
  }

  setReducedMotionOverride(val) {
    this.reducedMotion = Boolean(val);
  }

  _resolvePhysics(p) {
    if (this.reducedMotion) return PHYSICS_PRESETS.reduced;
    if (typeof p === "string") return PHYSICS_PRESETS[p] || PHYSICS_PRESETS.fluid;
    return p || PHYSICS_PRESETS.fluid;
  }

  _measure(el) {
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    return {
      x: r.left,
      y: r.top,
      w: r.width,
      h: r.height,
      radius: parseFloat(cs.borderRadius) || 0,
    };
  }

  _isOnScreen(rect, margin = 48) {
    return !(
      rect.y + rect.h < -margin ||
      rect.y > window.innerHeight + margin ||
      rect.x + rect.w < -margin ||
      rect.x > window.innerWidth + margin
    );
  }

  _isFixed(el) {
    let cur = el;
    while (cur && cur !== document.body) {
      if (getComputedStyle(cur).position === "fixed") return true;
      cur = cur.parentElement;
    }
    return false;
  }

  _getZIndex(el) {
    const z = parseInt(getComputedStyle(el).zIndex, 10);
    return Number.isFinite(z) ? z : 1;
  }

  capture(elements) {
    const list = Array.isArray(elements) ? elements : [elements];
    const snapshot = new Map();

    for (const el of list) {
      if (!el) continue;
      const existing = this.active.get(el);
      if (existing) {
        // Keep current GPU texture safely copied into texFrom so retargeting never loses content
        if (this.glass.isWebGL2) this.glass.pool.snapshotToFrom(el);
        snapshot.set(el, { rect: existing.spring.current, interrupted: true });
      } else {
        const rect = this._measure(el);
        if (rect.w === 0 || rect.h === 0) continue;
        snapshot.set(el, { rect, interrupted: false });
      }
    }
    return snapshot;
  }

  play(snapshot, opts = {}) {
    const physicsCfg = this._resolvePhysics(opts.physics || this.options.physics);
    const vFx = this.reducedMotion ? "none" : (opts.vertexEffect || this.options.vertexEffect);
    const fFx = this.reducedMotion ? "none" : (opts.fragmentEffect || this.options.fragmentEffect);
    const contentChanged = Boolean(opts.contentChanged || opts.forceUpload);

    for (const [el, info] of snapshot.entries()) {
      const targetRect = this._measure(el);
      const hiddenOrOffscreen =
        targetRect.w === 0 ||
        targetRect.h === 0 ||
        (!this._isOnScreen(info.rect) && !this._isOnScreen(targetRect));

      if (hiddenOrOffscreen) {
        // Restore opacity cleanly if this element was previously active in WebGL
        if (this.active.has(el)) {
          el.style.opacity = "";
          this.active.delete(el);
        }
        continue;
      }

      const moved =
        Math.abs(targetRect.x - info.rect.x) > 0.5 ||
        Math.abs(targetRect.y - info.rect.y) > 0.5;
      const resized =
        Math.abs(targetRect.w - info.rect.w) > 0.5 ||
        Math.abs(targetRect.h - info.rect.h) > 0.5;

      // Stationary culling: don't pull unmoved elements into WebGL textures!
      if (!moved && !resized && !contentChanged && !info.interrupted) {
        continue;
      }

      if (!this.glass.isWebGL2) {
        this._cssFallbackFlip(el, info.rect, targetRect);
        continue;
      }

      // Only snapshot texFrom if content/size changed; otherwise keep crisp single texture
      if (contentChanged || resized) {
        this.glass.pool.upload(el, { force: false });
        this.glass.pool.snapshotToFrom(el);
      }

      const texEntry = this.glass.pool.upload(el, { force: contentChanged || resized });
      const fixed = this._isFixed(el);
      let track = this.active.get(el);

      if (track) {
        // Clear magnetic hover lock on transition so clicked magnetic cards settle cleanly
        track.hovered = false;
        track.spring.magX.retarget(0);
        track.spring.magY.retarget(0);
        track.spring.setConfig(physicsCfg);
        track.spring.retarget(targetRect, opts.vx || 0, opts.vy || 0);
        // Only cross-fade if content actually changed (prevents unwanted fade-out/in on retarget)
        if (contentChanged) {
          track.spring.mix.value = 0;
          track.spring.mix.velocity = 0;
          track.spring.mix.target = 1;
        } else {
          track.spring.mix.snap(1);
        }
        track.vertexEffect = vFx;
        track.fragmentEffect = fFx;
        track.zIndex = opts.zIndex ?? this._getZIndex(el);
        track.isFixed = fixed;
      } else {
        const spring = new SpringRect(info.rect, physicsCfg);
        if (contentChanged) {
          spring.mix.value = 0;
          spring.mix.target = 1;
        } else {
          spring.mix.snap(1);
        }
        spring.retarget(targetRect, opts.vx || 0, opts.vy || 0);

        // Use opacity: 0 instead of visibility: hidden so pointer events & child styles stay intact
        el.style.opacity = "0";
        track = {
          el,
          spring,
          texEntry,
          vertexEffect: vFx,
          fragmentEffect: fFx,
          zIndex: opts.zIndex ?? this._getZIndex(el),
          isFixed: fixed,
          dragging: false,
          hovered: false,
          keepAlive: Boolean(opts.keepAlive),
        };
        this.active.set(el, track);
      }
    }

    if (this.active.size > 0) this._wake();
  }

  transition(elements, mutateFn, opts = {}) {
    const snap = this.capture(elements);
    mutateFn();
    this.play(snap, opts);
  }

  attachMagnetic(el, { strength = 12, vertexEffect = "cloth", fragmentEffect = "liquidGlass" } = {}) {
    const onMove = (e) => {
      if (this.reducedMotion || !this.glass.isWebGL2) return;
      const r = this._measure(el);
      if (!this._isOnScreen(r)) return;

      const dx = (e.clientX - (r.x + r.w / 2)) / Math.max(1, r.w / 2);
      const dy = (e.clientY - (r.y + r.h / 2)) / Math.max(1, r.h / 2);

      let track = this.active.get(el);
      if (!track) {
        const texEntry = this.glass.pool.upload(el, { force: false });
        const spring = new SpringRect(r, this._resolvePhysics("snappy"));
        spring.mix.snap(1);
        el.style.opacity = "0";
        track = {
          el, spring, texEntry,
          vertexEffect, fragmentEffect,
          zIndex: this._getZIndex(el) + 10,
          isFixed: this._isFixed(el),
          dragging: false,
          hovered: true,
          keepAlive: false,
        };
        this.active.set(el, track);
      } else {
        track.hovered = true;
      }
      track.spring.magX.retarget(dx * strength);
      track.spring.magY.retarget(dy * strength);
      this._wake();
    };

    const onLeave = () => {
      const track = this.active.get(el);
      if (track) {
        track.hovered = false;
        if (!track.dragging) {
          track.spring.magX.retarget(0);
          track.spring.magY.retarget(0);
          this._wake();
        }
      }
    };

    el.addEventListener("pointermove", onMove);
    el.addEventListener("pointerleave", onLeave);
    return () => {
      el.removeEventListener("pointermove", onMove);
      el.removeEventListener("pointerleave", onLeave);
    };
  }

  makeDraggable(el, { onDrop, vertexEffect = "cloth", fragmentEffect = "liquidGlass" } = {}) {
    const tracker = new VelocityTracker();
    let offsetX = 0, offsetY = 0;

    const onDown = (e) => {
      if (e.button !== 0 || !this.glass.isWebGL2) return;
      e.preventDefault();
      el.setPointerCapture(e.pointerId);

      let track = this.active.get(el);
      const rect = track ? track.spring.current : this._measure(el);

      if (!track) {
        const texEntry = this.glass.pool.upload(el, { force: false });
        const spring = new SpringRect(rect, this._resolvePhysics("whip"));
        spring.mix.snap(1);
        el.style.opacity = "0";
        track = {
          el, spring, texEntry,
          vertexEffect, fragmentEffect,
          zIndex: 500,
          isFixed: this._isFixed(el),
          dragging: true,
          hovered: false,
          keepAlive: false,
        };
        this.active.set(el, track);
      } else {
        track.dragging = true;
        track.zIndex = 500;
        track.vertexEffect = vertexEffect;
        track.fragmentEffect = fragmentEffect;
      }

      offsetX = e.clientX - rect.x;
      offsetY = e.clientY - rect.y;
      tracker.reset();
      tracker.add(e.clientX, e.clientY);
      this._wake();
    };

    const onMove = (e) => {
      const track = this.active.get(el);
      if (!track || !track.dragging) return;
      tracker.add(e.clientX, e.clientY);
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
      track.zIndex = this._getZIndex(el);

      const { vx, vy } = tracker.getVelocity();
      if (onDrop) onDrop(el, { x: e.clientX, y: e.clientY, vx, vy });

      const dest = this._measure(el);
      track.isFixed = this._isFixed(el);
      track.spring.setConfig(this._resolvePhysics(this.options.physics));
      track.spring.retarget(dest, vx * 0.45, vy * 0.45);
      this._wake();
    };

    el.addEventListener("pointerdown", onDown);
    el.addEventListener("pointermove", onMove);
    el.addEventListener("pointerup", onUp);
    el.addEventListener("pointercancel", onUp);

    return () => {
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
    zIndex = 1,
    params = null,
    cull = true,
    keepAlive = true,
  } = {}) {
    if (!this.glass.isWebGL2 || !el || !body) return null;
    const texEntry = this.glass.pool.upload(el, { force: false });
    el.style.opacity = "0";
    const track = {
      el,
      spring: body,
      texEntry,
      vertexEffect,
      fragmentEffect,
      zIndex,
      isFixed: this._isFixed(el),
      dragging: false,
      hovered: false,
      keepAlive,
      params,
      cull,
      visible: true,
    };
    this.active.set(el, track);
    this._wake();
    return track;
  }

  /** Return a driven (or any active) element to plain DOM rendering. */
  release(el) {
    if (!this.active.has(el)) return;
    el.style.opacity = "";
    this.active.delete(el);
    if (this.active.size > 0) this._wake();
    else if (this.glass.isWebGL2) this.glass.clear();
  }

  /** Wake the render loop after mutating a driven body. */
  wake() {
    if (this.active.size > 0) this._wake();
  }

  _cssFallbackFlip(el, from, to) {
    const dx = from.x - to.x;
    const dy = from.y - to.y;
    const sx = from.w / Math.max(1, to.w);
    const sy = from.h / Math.max(1, to.h);
    el.animate(
      [
        { transformOrigin: "top left", transform: `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})` },
        { transformOrigin: "top left", transform: "none" },
      ],
      { duration: this.reducedMotion ? 120 : 420, easing: "cubic-bezier(0.22, 1, 0.36, 1)" }
    );
  }

  _wake() {
    if (this._rafId !== null) return;
    this._sleeping = false;
    this._lastTime = performance.now();
    this._lastScrollX = window.scrollX;
    this._lastScrollY = window.scrollY;
    this._rafId = requestAnimationFrame((now) => this._tick(now));
  }

  _tick(now) {
    const dt = Math.min((now - this._lastTime) / 1000, 0.033);
    this._lastTime = now;

    const scrollDx = window.scrollX - this._lastScrollX;
    const scrollDy = window.scrollY - this._lastScrollY;
    this._lastScrollX = window.scrollX;
    this._lastScrollY = window.scrollY;

    const scrolled = scrollDx !== 0 || scrollDy !== 0;
    const toRender = [];
    let allIdle = true;
    for (const [el, track] of this.active.entries()) {
      if (scrolled && !track.dragging && !track.isFixed) {
        track.spring.shiftPosition(-scrollDx, -scrollDy);
      }

      track.spring.step(dt);

      const resting = !track.dragging && !track.hovered && track.spring.isResting();
      if (resting && !track.keepAlive) {
        el.style.opacity = "";
        this.active.delete(el);
        continue;
      }
      if (!resting) allIdle = false;
      if (track.visible !== false && (track.cull === false || this._isOnScreen(track.spring.current))) {
        toRender.push(track);
      }
    }

    const blurAmt = this.reducedMotion ? 0 : this.options.motionBlur;
    const draws = this.glass.renderItems(toRender, now * 0.001, blurAmt);
    this._updateHud(draws);

    if (this.active.size > 0 && !(allIdle && !scrolled)) {
      this._rafId = requestAnimationFrame((t) => this._tick(t));
    } else if (this.active.size > 0) {
      // Only resting keepAlive tracks remain: keep the last frame on the glass and sleep (0% GPU)
      this._rafId = null;
      this._sleeping = true;
      this._updateHud(draws);
    } else {
      this.glass.clear();
      this._rafId = null;
      this._sleeping = true;
      this._updateHud(0);
    }
  }

  _updateHud(drawCalls) {
    this.hud.update({
      activeCount: this.active.size,
      drawCalls,
      sleeping: this._sleeping,
      poolStats: this.glass.isWebGL2
        ? this.glass.pool.getStats()
        : { tier: "Tier 3 (CSS FLIP)", vramMB: "0.00", budgetMB: "0", cachedElements: 0 },
      shaderStats: this.glass.isWebGL2 ? this.glass.pipeline.getStats() : null,
      reducedMotion: this.reducedMotion,
    });
  }

  dispose() {
    if (this._rafId !== null) cancelAnimationFrame(this._rafId);
    window.removeEventListener("scroll", this._onScrollWake);
    window.removeEventListener("resize", this._onScrollWake);
    this._mql.removeEventListener("change", this._onMqlChange);
    for (const el of this.active.keys()) el.style.opacity = "";
    this.active.clear();
    this.hud.dispose();
  }
}

export function createGlFlip(options) {
  return new GlFlip(options);
}

// Live interactive HTML drawn through the shader stack (WICG HTML-in-Canvas, CSS fallback)
export { DrawableSurface, supportsHtmlInCanvas } from "./core/DrawableSurface.js";
