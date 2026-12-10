/**
 * GlFlip v3 — High-Performance WebGL2 FLIP & Physics UI Library
 */

import { GlassLayer } from "./core/GlassLayer.js";
import { SpringRect, VelocityTracker, PHYSICS_PRESETS } from "./core/Physics.js";
import { VERTEX_PRESETS, FRAGMENT_PRESETS } from "./core/ShaderPipeline.js";
import { DebugHUD } from "./core/DebugHUD.js";

export { PHYSICS_PRESETS, VERTEX_PRESETS, FRAGMENT_PRESETS, VelocityTracker };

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
    if (window.visualViewport) {
      window.visualViewport.addEventListener("resize", this._onScrollWake, { passive: true });
    }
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
    const rawRadius = parseFloat(cs.borderRadius) || 0;
    return {
      x: r.left,
      y: r.top,
      w: r.width,
      h: r.height,
      radius: Math.min(rawRadius, r.width * 0.5, r.height * 0.5),
      shadow: parseBoxShadow(cs.boxShadow),
      opaqueBg: Boolean(el.dataset.glGrad) || isOpaqueColor(cs.backgroundColor),
    };
  }

  _isOnScreen(rect, margin = 48) {
    const vw = this.glass?._cssRect?.width || window.innerWidth;
    const vh = this.glass?._cssRect?.height || window.innerHeight;
    return !(
      rect.y + rect.h < -margin ||
      rect.y > vh + margin ||
      rect.x + rect.w < -margin ||
      rect.x > vw + margin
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

  capture(elements, opts = {}) {
    const list = Array.isArray(elements) ? elements : [elements];
    const snapshot = new Map();
    const wantPreSnapshot = Boolean(opts.contentChanged || opts.forceUpload);

    for (const el of list) {
      if (!el) continue;
      const existing = this.active.get(el);
      if (existing) {
        // Keep current GPU texture safely copied into texFrom so retargeting never loses content
        if (this.glass.isWebGL2) this.glass.pool.snapshotToFrom(el);
        snapshot.set(el, {
          rect: existing.spring.current,
          interrupted: true,
          hadPreTexture: this.glass.isWebGL2 && this.glass.pool.hasTexture(el),
        });
      } else {
        const rect = this._measure(el);
        if (rect.w === 0 || rect.h === 0) continue;
        let hadPreTexture = false;
        if (this.glass.isWebGL2 && this._isOnScreen(rect)) {
          if (wantPreSnapshot) {
            this.glass.pool.upload(el, { force: false });
            this.glass.pool.snapshotToFrom(el);
            hadPreTexture = true;
          } else if (this.glass.pool.hasTexture(el)) {
            this.glass.pool.snapshotToFrom(el);
            hadPreTexture = true;
          }
        }
        snapshot.set(el, { rect, interrupted: false, hadPreTexture });
      }
    }
    return snapshot;
  }

  play(snapshot, opts = {}) {
    const physicsCfg = this._resolvePhysics(opts.physics || this.options.physics);
    const vFx = this.reducedMotion ? "none" : (opts.vertexEffect || this.options.vertexEffect);
    const fFx = this.reducedMotion ? "none" : (opts.fragmentEffect || this.options.fragmentEffect);
    const contentChanged = Boolean(opts.contentChanged || opts.forceUpload);

    // Sync viewport & scroll baseline AFTER DOM mutation so any scroll clamping
    // caused by layout changes never shifts freshly measured targets in _tick().
    if (this.glass.isWebGL2) this.glass.syncViewport();
    this._lastScrollX = window.scrollX;
    this._lastScrollY = window.scrollY;

    // Phase 1: Pure DOM reads & texture uploads (zero style writes to avoid layout thrashing)
    const toCleanup = [];
    const cssFallbacks = [];
    const pending = [];

    for (const [el, info] of snapshot.entries()) {
      const targetRect = this._measure(el);
      const hiddenOrOffscreen =
        targetRect.w === 0 ||
        targetRect.h === 0 ||
        (!this._isOnScreen(info.rect) && !this._isOnScreen(targetRect));

      if (hiddenOrOffscreen) {
        if (this.active.has(el)) toCleanup.push(el);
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
        cssFallbacks.push({ el, from: info.rect, to: targetRect });
        continue;
      }

      const shouldCrossfade = contentChanged || (resized && info.hadPreTexture);
      if ((contentChanged || resized) && !info.hadPreTexture) {
        this.glass.pool.upload(el, { force: false });
        this.glass.pool.snapshotToFrom(el);
      }

      const texEntry = this.glass.pool.upload(el, { force: contentChanged || resized });
      const fixed = this._isFixed(el);
      const zIndex = opts.zIndex ?? this._getZIndex(el);

      pending.push({
        el,
        info,
        targetRect,
        texEntry,
        fixed,
        zIndex,
        shouldCrossfade,
      });
    }

    // Phase 2: Pure DOM style writes (batched together)
    for (const el of toCleanup) {
      el.style.opacity = "";
      this.active.delete(el);
    }

    for (const { el, info, targetRect, texEntry, fixed, zIndex, shouldCrossfade } of pending) {
      let track = this.active.get(el);
      if (track) {
        // Clear magnetic hover lock and any in-progress settle dissolve on retarget
        if (track.inHandoff) {
          el.style.opacity = "0";
          track.inHandoff = false;
          track.handoffOpacity = 1;
        }
        track.hovered = false;
        track.inTransition = true;
        track.spring.magX.retarget(0);
        track.spring.magY.retarget(0);
        track.spring.setConfig(physicsCfg);
        track.spring.retarget(targetRect, opts.vx || 0, opts.vy || 0);
        if (shouldCrossfade) {
          track.spring.mix.value = 0;
          track.spring.mix.velocity = 0;
          track.spring.mix.target = 1;
        } else {
          track.spring.mix.snap(1);
        }
        track.texEntry = texEntry;
        track.vertexEffect = vFx;
        track.fragmentEffect = fFx;
        track.zIndex = zIndex;
        track.isFixed = fixed;
        track.shadow = targetRect.shadow;
        track.opaqueBg = targetRect.opaqueBg;
      } else {
        const spring = new SpringRect(info.rect, physicsCfg);
        if (shouldCrossfade) {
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
    }

    for (const fb of cssFallbacks) {
      this._cssFallbackFlip(fb.el, fb.from, fb.to);
    }

    if (this.active.size > 0) {
      // Paint Frame 0 synchronously so WebGL covers newly hidden DOM elements on the very same commit
      this._sleeping = false;
      this._renderActiveFrame(performance.now());
      this._wake();
    } else if (toCleanup.length > 0 && this.glass.isWebGL2) {
      this.glass.clear();
    }
  }

  transition(elements, mutateFn, opts = {}) {
    const snap = this.capture(elements, opts);
    mutateFn();
    this.play(snap, opts);
  }

  attachMagnetic(el, { strength = 12, vertexEffect = "cloth", fragmentEffect = "liquidGlass" } = {}) {
    const onMove = (e) => {
      // Touch pointers do not have reliable hover/pointerleave semantics on iOS Safari
      if (e.pointerType === "touch" || this.reducedMotion || !this.glass.isWebGL2) return;

      let track = this.active.get(el);
      // Do not hijack an element while a layout transition or drag is in flight
      if (track && (track.dragging || (track.inTransition && !track.inHandoff))) return;

      const r = this._measure(el);
      if (!this._isOnScreen(r)) return;

      const dx = (e.clientX - (r.x + r.w / 2)) / Math.max(1, r.w / 2);
      const dy = (e.clientY - (r.y + r.h / 2)) / Math.max(1, r.h / 2);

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
        this._lastScrollX = window.scrollX;
        this._lastScrollY = window.scrollY;
        this._sleeping = false;
        this._renderActiveFrame(performance.now());
      } else {
        if (track.inHandoff) {
          el.style.opacity = "0";
          track.inHandoff = false;
          track.handoffOpacity = 1;
        }
        track.inTransition = false;
        track.hovered = true;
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
    return () => {
      el.removeEventListener("pointermove", onMove);
      el.removeEventListener("pointerleave", releaseHover);
      el.removeEventListener("pointercancel", releaseHover);
      el.removeEventListener("pointerdown", releaseHover);
    };
  }

  makeDraggable(el, { onDrop, vertexEffect = "cloth", fragmentEffect = "liquidGlass" } = {}) {
    const tracker = new VelocityTracker();
    let offsetX = 0, offsetY = 0;

    const onDown = (e) => {
      if (!this.glass.isWebGL2) return;
      if (e.pointerType === "mouse" && e.button !== 0) return;
      e.preventDefault();
      try { el.setPointerCapture(e.pointerId); } catch (_) {}

      let track = this.active.get(el);
      const measured = this._measure(el);
      const rect = track ? track.spring.current : measured;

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
          shadow: measured.shadow,
          opaqueBg: measured.opaqueBg,
          dragging: true,
          hovered: false,
          inTransition: false,
          inHandoff: false,
          handoffOpacity: 1,
          keepAlive: false,
        };
        this.active.set(el, track);
      } else {
        if (track.inHandoff) {
          el.style.opacity = "0";
          track.inHandoff = false;
          track.handoffOpacity = 1;
        }
        track.dragging = true;
        track.hovered = false;
        track.inTransition = false;
        track.zIndex = 500;
        track.vertexEffect = vertexEffect;
        track.fragmentEffect = fragmentEffect;
        track.spring.setConfig(this._resolvePhysics("whip"));
        track.spring.magX.retarget(0);
        track.spring.magY.retarget(0);
      }

      this._lastScrollX = window.scrollX;
      this._lastScrollY = window.scrollY;
      offsetX = e.clientX - rect.x;
      offsetY = e.clientY - rect.y;
      tracker.reset();
      tracker.add(e.clientX, e.clientY);
      this._sleeping = false;
      this._renderActiveFrame(performance.now());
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
      track.inTransition = true;
      track.zIndex = this._getZIndex(el);

      const prevW = track.spring.w.target;
      const prevH = track.spring.h.target;
      const { vx, vy } = tracker.getVelocity();
      if (onDrop) onDrop(el, { x: e.clientX, y: e.clientY, vx, vy });

      const dest = this._measure(el);
      if (Math.abs(dest.w - prevW) > 0.5 || Math.abs(dest.h - prevH) > 0.5) {
        this.glass.pool.snapshotToFrom(el);
        track.texEntry = this.glass.pool.upload(el, { force: true });
        track.spring.mix.value = 0;
        track.spring.mix.velocity = 0;
        track.spring.mix.target = 1;
      }

      this._lastScrollX = window.scrollX;
      this._lastScrollY = window.scrollY;
      track.isFixed = this._isFixed(el);
      track.shadow = dest.shadow;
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
      driven: true,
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

  _renderActiveFrame(now) {
    if (!this.glass.isWebGL2) return 0;
    const toRender = [];
    for (const track of this.active.values()) {
      if (this._isOnScreen(track.spring.current)) toRender.push(track);
    }
    const blurAmt = this.reducedMotion ? 0 : this.options.motionBlur;
    const draws = this.glass.renderItems(toRender, now * 0.001, blurAmt);
    this._updateHud(draws);
    return draws;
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
    this._rafId = null;
    // Guard against negative dt when Safari's rAF display timestamp precedes performance.now()
    const dt = Math.max(0, Math.min((now - this._lastTime) / 1000, 0.033));
    this._lastTime = now;

    const scrollDx = window.scrollX - this._lastScrollX;
    const scrollDy = window.scrollY - this._lastScrollY;
    this._lastScrollX = window.scrollX;
    this._lastScrollY = window.scrollY;

    // Phase 1: Pure DOM reads to reconcile live target geometry (handles scroll clamping,
    // nested scrollers, window resize, and iOS dynamic toolbar shifts with zero layout thrash)
    const toRelease = [];
    const toReveal = [];
    const toDelete = [];
    const toRender = [];
    const scrolled = scrollDx !== 0 || scrollDy !== 0;
    let allIdle = true;

    for (const [el, track] of this.active.entries()) {
      if (scrolled && !track.dragging && !track.isFixed) {
        track.spring.shiftPosition(-scrollDx, -scrollDy);
      }

      // Custom-driven bodies (drive()) own their geometry: no live reconcile or handoff
      if (track.driven) {
        track.spring.step(dt);
        const drivenResting = !track.dragging && !track.hovered && track.spring.isResting();
        if (drivenResting && !track.keepAlive) {
          toRelease.push(el);
          continue;
        }
        if (!drivenResting) allIdle = false;
        if (track.visible !== false && (track.cull === false || this._isOnScreen(track.spring.current))) {
          toRender.push(track);
        }
        continue;
      }

      let live = null;
      if (!track.dragging) {
        live = el.getBoundingClientRect();
        if (live.width === 0 || live.height === 0) {
          toRelease.push(el);
          continue;
        }
        const dx = live.left - track.spring.x.target;
        const dy = live.top - track.spring.y.target;
        const dw = live.width - track.spring.w.target;
        const dh = live.height - track.spring.h.target;

        if (Math.abs(dw) > 0.5 || Math.abs(dh) > 0.5) {
          const measured = this._measure(el);
          track.spring.x.target = measured.x;
          track.spring.y.target = measured.y;
          track.spring.w.target = measured.w;
          track.spring.h.target = measured.h;
          track.spring.radius.target = measured.radius;
          track.shadow = measured.shadow;
          track.opaqueBg = measured.opaqueBg;
          if (track.inHandoff) {
            track.inHandoff = false;
            track.handoffOpacity = 1;
            el.style.opacity = "0";
          }
          if (this.glass.isWebGL2) {
            this.glass.pool.snapshotToFrom(el);
            track.texEntry = this.glass.pool.upload(el, { force: true });
          }
        } else if (Math.abs(dx) > 0.05 || Math.abs(dy) > 0.05) {
          if (scrolled) {
            // Keep locked to scrolling page even across subpixel/rubber-band rounding
            track.spring.shiftPosition(dx, dy);
          } else {
            // Smoothly retarget to updated layout / iOS dynamic toolbar position
            track.spring.x.target = live.left;
            track.spring.y.target = live.top;
          }
        }
      }

      if (track.inHandoff) {
        if (live) {
          track.spring.x.snap(live.left);
          track.spring.y.snap(live.top);
          track.spring.w.snap(live.width);
          track.spring.h.snap(live.height);
        }
        track.spring.effect = 0;
        allIdle = false;
        track.handoffOpacity -= dt / 0.055;
        if (track.handoffOpacity <= 0.01) {
          toDelete.push(el);
        } else if (track.visible !== false && this._isOnScreen(track.spring.current)) {
          toRender.push(track);
        }
        continue;
      }

      const keepEffect = track.dragging || track.hovered || track.keepAlive;
      track.spring.step(dt, { keepEffect });

      // keepAlive tracks only sleep once their held effect has fully ramped in
      const resting =
        !track.dragging &&
        !track.hovered &&
        track.spring.isResting(keepEffect) &&
        (!keepEffect || track.spring.effect >= 1);
      if (!resting) allIdle = false;

      if (!keepEffect && resting) {
        if (track.opaqueBg) {
          if (live) {
            track.spring.x.snap(live.left);
            track.spring.y.snap(live.top);
            track.spring.w.snap(live.width);
            track.spring.h.snap(live.height);
          }
          track.spring.magX.snap(0);
          track.spring.magY.snap(0);
          track.spring.mix.snap(1);
          track.spring.effect = 0;
          track.inHandoff = true;
          track.handoffOpacity = 1;
          allIdle = false;
          toReveal.push(el);
          if (this._isOnScreen(track.spring.current)) {
            toRender.push(track);
          }
        } else {
          toRelease.push(el);
        }
      } else if (track.visible !== false && this._isOnScreen(track.spring.current)) {
        toRender.push(track);
      }
    }

    // Phase 2: Pure DOM writes (restore opacity on settling & released elements)
    for (const el of toReveal) {
      el.style.opacity = "";
    }
    for (const el of toRelease) {
      el.style.opacity = "";
      this.active.delete(el);
    }
    for (const el of toDelete) {
      this.active.delete(el);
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
    if (window.visualViewport) {
      window.visualViewport.removeEventListener("resize", this._onScrollWake);
    }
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
