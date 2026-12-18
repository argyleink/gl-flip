/**
 * Demo 17: iOS 27 Liquid Glass Customizable <select>
 *
 * Bridges native customizable <select> (appearance: base-select) with the shared
 * playground GlFlip WebGL2 GlassLayer and GlassGoo smooth-union SDF renderer.
 */

import { flip } from "../app.js";
import { init as initNiceSelect, commitPendingOffset, refresh as refreshNiceSelect } from "./select.js";
import { Ios27SelectMorph } from "./ios27-morph.js";
import { BackdropCapture, SUPERELLIPSE_EXP, TriggerPainter, capturePickerContent } from "./raster.js";

const SUPPORTS_BASE_SELECT =
  typeof CSS !== "undefined" &&
  typeof CSS.supports === "function" &&
  CSS.supports("appearance", "base-select");

const SUPPORTS_SCROLL_STATE =
  typeof CSS !== "undefined" &&
  typeof CSS.supports === "function" &&
  CSS.supports("container-type", "scroll-state");

const stage = document.getElementById("sl-stage");
if (stage) {
  const bgCanvas = document.getElementById("sl-bg");
  const bgCtx = bgCanvas.getContext("2d");

  const gooSlider = document.getElementById("sl-goo-slider");
  const gooOut = document.getElementById("sl-goo-out");
  const tintSlider = document.getElementById("sl-tint-slider");
  const tintOut = document.getElementById("sl-tint-out");
  const speedGroup = document.getElementById("sl-speed-group");
  const placementGroup = document.getElementById("sl-placement-group");
  const themeGroup = document.getElementById("sl-theme-group");
  const statusReadout = document.getElementById("sl-status");

  const state = {
    gooDistance: gooSlider.valueAsNumber,
    glassTint: tintSlider.valueAsNumber,
    speedMultiplier: 1.0,
    placement: "aligned",
    theme: "light", // "light" (Aurora) | "dark" (Obsidian)
  };

  // Track input modality so focus rings appear for keyboard navigation without
  // flashing after mouse-click select dismissal.
  stage.dataset.input = "pointer";
  window.addEventListener("keydown", (e) => {
    if (e.key === "Tab" || e.key.startsWith("Arrow") || e.key === "Enter" || e.key === " ") {
      stage.dataset.input = "keyboard";
    }
  }, { capture: true, passive: true });
  window.addEventListener("pointerdown", () => {
    stage.dataset.input = "pointer";
  }, { capture: true, passive: true });

  function backdropId() {
    return state.theme === "dark" ? "dark" : "aurora";
  }

  function paintStageBackground() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const r = stage.getBoundingClientRect();
    const w = Math.max(1, r.width);
    const h = Math.max(1, r.height);
    const pw = Math.round(w * dpr);
    const ph = Math.round(h * dpr);
    if (bgCanvas.width !== pw || bgCanvas.height !== ph) {
      bgCanvas.width = pw;
      bgCanvas.height = ph;
    }
    bgCtx.setTransform(pw / w, 0, 0, ph / h, 0, 0);
    BackdropCapture.paintWallpaper(bgCtx, w, h, backdropId());
  }

  function applyThemeTokens() {
    stage.dataset.theme = state.theme;
    stage.dataset.placement = state.placement;
    stage.style.setProperty("--glass-tint", String(state.glassTint));
    paintStageBackground();
  }

  function formatTintLabel(v) {
    if (v <= 0.18) return "More Clear";
    if (v >= 0.82) return "More Tinted";
    if (Math.abs(v - 0.5) <= 0.1) return "Default";
    return `${Math.round(v * 100)}%`;
  }

  // ===========================================================================
  // SHARED GLFLIP GLASS LAYER + TOP-LAYER COORDINATION
  // ===========================================================================

  const gl = flip.glass.isWebGL2 ? flip.glass.gl : null;
  const backdrop = gl ? new BackdropCapture(gl) : null;
  const activeControllers = new Set();

  function raiseCanvasToTopLayer() {
    const canvas = flip.glass.canvas;
    if (!canvas || !("showPopover" in canvas)) return;
    try {
      if (!canvas.hasAttribute("popover")) canvas.popover = "manual";
      const vw = Math.max(1, document.documentElement.clientWidth || window.innerWidth);
      const docH = document.documentElement.clientHeight || window.innerHeight;
      const vh = Math.max(1, Math.min(docH, window.innerHeight || docH));
      canvas.style.width = `${vw}px`;
      canvas.style.height = `${vh}px`;
      if (canvas.matches(":popover-open")) canvas.hidePopover();
      canvas.showPopover();
      flip.glass.syncViewport(true);
    } catch { /* popover unsupported */ }
  }

  function lowerCanvasFromTopLayer() {
    if (activeControllers.size > 0) return;
    const canvas = flip.glass.canvas;
    if (!canvas || !("hidePopover" in canvas)) return;
    try {
      if (canvas.matches(":popover-open")) canvas.hidePopover();
      canvas.removeAttribute("popover");
      canvas.style.width = "100%";
      canvas.style.height = "100%";
      flip.glass.syncViewport(true);
    } catch { /* ignore */ }
  }

  function syncGlActiveFlag() {
    stage.dataset.glSelect = gl && SUPPORTS_BASE_SELECT && !flip.reducedMotion ? "active" : "fallback";
  }

  function isSelectOpen(select) {
    try {
      return select.matches(":open");
    } catch {
      return false;
    }
  }

  function syncScrollbarGutterClass(select) {
    if (SUPPORTS_SCROLL_STATE) return;
    const list = select.querySelector(".list");
    if (!list) return;
    const hasGutter = list.scrollHeight > list.clientHeight + 1 && (list.offsetWidth - list.clientWidth) > 0;
    select.classList.toggle("has-scrollbar-gutter", hasGutter);
  }

  function captureStageBackdrop(excludeSelect = null) {
    if (!backdrop) return;
    backdrop.capture({
      stage,
      theme: backdropId(),
      excludeSelect,
      canvas: flip.glass.canvas,
    });
  }

  // ===========================================================================
  // GEOMETRY HELPERS
  // ===========================================================================

  function measureTriggerRect(select) {
    const r = select.getBoundingClientRect();
    return { x: r.left, y: r.top, w: r.width, h: r.height };
  }

  function measurePickerRect(select) {
    const list = select.querySelector(".list");
    if (!list) return null;
    const lr = list.getBoundingClientRect();
    if (lr.width <= 0 || lr.height <= 0) return null;

    const ps = getComputedStyle(select, "::picker(select)");
    const pl = parseFloat(ps.paddingLeft) || 0;
    const pr = parseFloat(ps.paddingRight) || 0;
    const pt = parseFloat(ps.paddingTop) || 0;
    const pb = parseFloat(ps.paddingBottom) || 0;
    const bl = parseFloat(ps.borderLeftWidth) || 0;
    const br = parseFloat(ps.borderRightWidth) || 0;
    const bt = parseFloat(ps.borderTopWidth) || 0;
    const bb = parseFloat(ps.borderBottomWidth) || 0;

    const computedW = parseFloat(ps.width);
    const computedH = parseFloat(ps.height);
    return {
      x: lr.left - pl - bl,
      y: lr.top - pt - bt,
      w: Number.isFinite(computedW) && computedW > 0 ? computedW : (lr.width + pl + pr + bl + br),
      h: Number.isFinite(computedH) && computedH > 0 ? computedH : (lr.height + pt + pb + bt + bb),
    };
  }

  function measureCornerRadius(el, rect, fallback) {
    const cs = getComputedStyle(el);
    const raw = parseFloat(cs.borderTopLeftRadius);
    const r = Number.isFinite(raw) ? raw : fallback;
    return Math.min(r, rect.w * 0.5, rect.h * 0.5);
  }

  // ===========================================================================
  // PER-SELECT MORPH CONTROLLER
  // ===========================================================================

  let nextGroupId = 1;

  class SelectMorphController {
    constructor(select) {
      this.select = select;
      this.groupId = nextGroupId++;
      this.morph = new Ios27SelectMorph();
      this.isOpen = false;
      this.inHandoff = false;
      this.handoffOpacity = 1;
      this.cachedTriggerRect = null;
      this.cachedPickerRect = null;
      this.triggerRadius = 20;
      this.pickerRadius = 28;
      this.tracksActive = false;
      this.triggerPainter = new TriggerPainter();
      this.triggerTexMeta = { texCssW: 1, texCssH: 1, texShiftX: 0, texShiftY: 0 };
      this.pickerTexMeta = { texCssW: 1, texCssH: 1, texShiftX: 0, texShiftY: 0 };

      this.proxyA = document.createElement("span");
      this.proxyB = document.createElement("span");
      this.proxyA.hidden = true;
      this.proxyB.hidden = true;
      this.trackA = null;
      this.trackB = null;

      this.bodyA = this._createBody("trigger");
      this.bodyB = this._createBody("platter");

      select.addEventListener("transitionrun", (e) => {
        if (e.propertyName !== "--_open") return;
        this._onOpenStateChange(isSelectOpen(select));
      });

      const list = select.querySelector(".list");
      if (list) {
        list.addEventListener("scroll", () => {
          if (this.isOpen && gl && !this.morph.isActive) this._refreshOpenPickerSnapshot();
        }, { passive: true });
        list.addEventListener("pointerdown", () => {
          if (this.isOpen && gl) this._refreshOpenPickerSnapshot();
        }, { passive: true });
      }
      select.addEventListener("keydown", (e) => {
        if (this.isOpen && gl && (e.key === "Enter" || e.key === "Escape" || e.key === " ")) {
          this._refreshOpenPickerSnapshot();
        }
      });
    }

    _createBody(role) {
      const self = this;
      return {
        current: { x: 0, y: 0, w: 1, h: 1, radius: 0 },
        velocity: { vx: 0, vy: 0 },
        mix: { value: 1 },
        effect: 1,
        step(dt) {
          if (role === "trigger") self._stepFrame(dt);
        },
        isResting() {
          return !self.tracksActive;
        },
        setConfig() {},
        shiftPosition(dx, dy) {
          if (role === "trigger") {
            self.morph.triggerRect.x += dx;
            self.morph.triggerRect.y += dy;
            self.morph.restingRect.x += dx;
            self.morph.restingRect.y += dy;
            if (self.cachedTriggerRect) {
              self.cachedTriggerRect.x += dx;
              self.cachedTriggerRect.y += dy;
            }
            if (self.cachedPickerRect) {
              self.cachedPickerRect.x += dx;
              self.cachedPickerRect.y += dy;
            }
          }
        },
      };
    }

    _ensureTracks() {
      if (this.tracksActive || !gl) return;
      this.trackA = flip.drive(this.proxyA, this.bodyA, {
        vertexEffect: "goo",
        fragmentEffect: "none",
        gooDistance: state.gooDistance,
        zIndex: 910 + this.groupId * 2,
        cull: false,
        keepAlive: true,
        lazy: true,
      });
      this.trackB = flip.drive(this.proxyB, this.bodyB, {
        vertexEffect: "goo",
        fragmentEffect: "none",
        gooDistance: state.gooDistance,
        zIndex: 911 + this.groupId * 2,
        cull: false,
        keepAlive: true,
        lazy: true,
      });
      if (this.trackA && this.trackB) {
        this.tracksActive = true;
        activeControllers.add(this);
      }
    }

    _releaseTracks() {
      if (!this.tracksActive) return;
      this.tracksActive = false;
      activeControllers.delete(this);
      flip.release(this.proxyA);
      flip.release(this.proxyB);
      this.trackA = null;
      this.trackB = null;
      lowerCanvasFromTopLayer();
    }

    _refreshOpenPickerSnapshot() {
      if (!gl || !isSelectOpen(this.select)) return;
      syncScrollbarGutterClass(this.select);
      const pr = measurePickerRect(this.select);
      if (!pr) return;
      this.cachedPickerRect = pr;
      const slotB = flip.glass.pool.register(this.proxyB).texTo;
      this.pickerTexMeta = capturePickerContent(
        gl,
        slotB,
        this.select,
        pr,
        this.morph.anchorY,
        flip.glass._dpr,
      );
    }

    _onOpenStateChange(nowOpen) {
      if (!gl || flip.reducedMotion) {
        this.isOpen = nowOpen;
        delete this.select.dataset.morph;
        this._releaseTracks();
        return;
      }
      if (nowOpen === this.isOpen) return;
      this.isOpen = nowOpen;

      if (nowOpen) this._startOpen();
      else this._startClose();
    }

    _startOpen() {
      const select = this.select;
      const wasMorphing = select.dataset.morph;
      delete select.dataset.morph;

      syncScrollbarGutterClass(select);
      const triggerRect = measureTriggerRect(select);
      const pickerRect = measurePickerRect(select);
      if (!pickerRect || triggerRect.w <= 0 || triggerRect.h <= 0) {
        if (wasMorphing) select.dataset.morph = wasMorphing;
        return;
      }

      this.cachedTriggerRect = triggerRect;
      this.cachedPickerRect = pickerRect;
      this.triggerRadius = measureCornerRadius(select, triggerRect, triggerRect.h * 0.5);
      const ps = getComputedStyle(select, "::picker(select)");
      this.pickerRadius = Math.min(parseFloat(ps.borderTopLeftRadius) || 28, pickerRect.w * 0.5, pickerRect.h * 0.5);

      this._ensureTracks();
      if (!this.tracksActive) return;

      this.morph.open({
        triggerRect,
        restingRect: pickerRect,
        triggerRadius: this.triggerRadius,
        targetRadius: this.pickerRadius,
        speedMultiplier: state.speedMultiplier,
        keepTriggerVisible: state.placement !== "aligned",
      });

      raiseCanvasToTopLayer();
      captureStageBackdrop(select);
      const dpr = flip.glass._dpr;
      this.triggerTexMeta = this.triggerPainter.captureBase(select, triggerRect, dpr);
      this.triggerPainter.paintChevron(gl, this.trackA.texEntry.texTo, this.morph.chevronSpring.value, true);
      this.pickerTexMeta = capturePickerContent(gl, this.trackB.texEntry.texTo, select, pickerRect, this.morph.anchorY, dpr);

      select.dataset.morph = "opening";
      this.inHandoff = false;
      this.handoffOpacity = 1;
      this._openResyncCountdown = 2;

      this._syncTracksFromSample(this.morph.sample(state.gooDistance));
      flip._renderNow();
      flip.wake();
      this._updateReadout("Opening — iOS 27 Liquid Glass Goo morph");
    }

    _startClose() {
      const select = this.select;
      const triggerRect = measureTriggerRect(select);
      const pickerRect = this.cachedPickerRect || {
        x: triggerRect.x,
        y: triggerRect.y + triggerRect.h + 10,
        w: Math.max(220, triggerRect.w),
        h: 180,
      };

      delete select.dataset.morph;
      this._ensureTracks();
      if (!this.tracksActive) return;

      this.morph.close({
        triggerRect,
        restingRect: pickerRect,
        speedMultiplier: state.speedMultiplier,
        keepTriggerVisible: state.placement !== "aligned",
      });

      raiseCanvasToTopLayer();
      captureStageBackdrop(select);
      const dpr = flip.glass._dpr;
      this.triggerTexMeta = this.triggerPainter.captureBase(select, triggerRect, dpr);
      this.triggerPainter.paintChevron(gl, this.trackA.texEntry.texTo, this.morph.chevronSpring.value, true);
      if (this.trackB.texEntry.texTo.w <= 1) {
        this.pickerTexMeta = capturePickerContent(gl, this.trackB.texEntry.texTo, select, pickerRect, this.morph.anchorY, dpr);
      }

      select.dataset.morph = "closing";
      this.inHandoff = false;
      this.handoffOpacity = 1;

      this._syncTracksFromSample(this.morph.sample(state.gooDistance));
      flip._renderNow();
      flip.wake();
      this._updateReadout(
        state.placement === "aligned"
          ? "Closing — teardrop retract + recoil + splash"
          : "Closing — teardrop retract into button bounce",
      );
    }

    _stepFrame(dt) {
      if (!this.tracksActive) return;

      if (this._openResyncCountdown > 0 && this.isOpen && this.morph.phase === "opening") {
        this._openResyncCountdown--;
        if (this._openResyncCountdown === 0) {
          syncScrollbarGutterClass(this.select);
          const livePicker = measurePickerRect(this.select);
          const liveTrigger = measureTriggerRect(this.select);
          if (livePicker) {
            this.cachedPickerRect = livePicker;
            this.morph.restingRect = { ...livePicker };
            this.morph.triggerRect = { ...liveTrigger };
            this.cachedTriggerRect = liveTrigger;
            this.morph._syncAlign();
            this.pickerTexMeta = capturePickerContent(
              gl,
              this.trackB.texEntry.texTo,
              this.select,
              livePicker,
              this.morph.anchorY,
              flip.glass._dpr,
            );
          }
        }
      }

      if (this.inHandoff) {
        this.handoffOpacity = Math.max(0, this.handoffOpacity - dt / 0.055);
        const sampled = this.morph.sample(state.gooDistance);
        this._syncTracksFromSample(sampled);
        if (this.handoffOpacity <= 0.01) {
          this.inHandoff = false;
          if (this.isOpen) {
            this.select.dataset.morph = "open";
            this._refreshOpenPickerSnapshot();
            this._updateReadout("Settled — live native customizable <select> (0% GPU)");
          } else {
            this._updateReadout("Idle — 0% GPU");
          }
          this._releaseTracks();
        }
        return;
      }

      this.morph.step(dt);

      if (this.morph.phase === "open" && this.isOpen) {
        this.select.dataset.morph = "handoff";
        this.inHandoff = true;
        this.handoffOpacity = 1;
      } else if (this.morph.phase === "idle" && !this.isOpen) {
        delete this.select.dataset.morph;
        commitPendingOffset(this.select);
        this.inHandoff = true;
        this.handoffOpacity = 1;
      }

      const sampled = this.morph.sample(state.gooDistance);
      this._syncTracksFromSample(sampled);
    }

    _syncTracksFromSample(s) {
      if (!this.trackA || !this.trackB) return;

      if (s.showBlobA && s.trigger.contentOpacity > 0.01) {
        this.triggerPainter.paintChevron(gl, this.trackA.texEntry.texTo, s.trigger.chevronAngle);
      }

      const a = this.bodyA.current;
      a.x = s.trigger.rect.x;
      a.y = s.trigger.rect.y;
      a.w = s.trigger.rect.w;
      a.h = s.trigger.rect.h;
      a.radius = s.trigger.radius;

      const b = this.bodyB.current;
      b.x = s.platter.rect.x;
      b.y = s.platter.rect.y;
      b.w = s.platter.rect.w;
      b.h = s.platter.rect.h;
      b.radius = s.platter.radius;

      this.trackA.gooDistance = s.gooDistance;
      this.trackB.gooDistance = s.gooDistance;

      const shared = {
        group: this.groupId,
        tint: state.glassTint,
        darkMode: state.theme === "dark",
        superellipse: SUPERELLIPSE_EXP,
        groupOpacity: this.inHandoff ? this.handoffOpacity : 1,
        shadowScale: this.inHandoff ? 0 : 1,
        backdropTex: backdrop?.sharpTex || null,
        backdropBlurTex: backdrop?.blurTex || null,
      };

      this.trackA.glassGoo = {
        ...shared,
        role: "trigger",
        glassAlpha: s.trigger.glassAlpha,
        contentOpacity: s.trigger.contentOpacity,
        impactScale: s.trigger.impactScale,
        motionEnergy: s.trigger.motionEnergy,
        restW: this.triggerTexMeta.texCssW,
        restH: this.triggerTexMeta.texCssH,
        texShiftX: this.triggerTexMeta.texShiftX,
        texShiftY: this.triggerTexMeta.texShiftY,
      };

      this.trackB.glassGoo = {
        ...shared,
        role: "platter",
        glassAlpha: s.platter.glassAlpha,
        contentOpacity: s.platter.contentOpacity,
        contentBlur: s.platter.contentBlur,
        motionEnergy: s.platter.motionEnergy,
        contentScale: s.platter.contentScale,
        anchorY: s.platter.anchorY,
        restW: this.pickerTexMeta.texCssW,
        restH: this.pickerTexMeta.texCssH,
        texShiftX: this.pickerTexMeta.texShiftX,
        texShiftY: this.pickerTexMeta.texShiftY,
      };
    }

    _updateReadout(msg) {
      if (statusReadout) statusReadout.textContent = msg;
    }
  }

  // ===========================================================================
  // INITIALIZATION & CONTROLS
  // ===========================================================================

  initNiceSelect(stage);
  applyThemeTokens();
  syncGlActiveFlag();

  const controllers = SUPPORTS_BASE_SELECT
    ? [...stage.querySelectorAll("select.nice-select")].map((select) => new SelectMorphController(select))
    : [];

  window.__selectDemo = { flip, state, controllers, backdrop, stage };

  gooSlider.addEventListener("input", () => {
    state.gooDistance = gooSlider.valueAsNumber;
    gooOut.value = `${state.gooDistance}px`;
    flip.wake();
  });

  tintSlider.addEventListener("input", () => {
    state.glassTint = tintSlider.valueAsNumber;
    tintOut.value = formatTintLabel(state.glassTint);
    stage.style.setProperty("--glass-tint", String(state.glassTint));
    flip.wake();
  });

  const segPills = [...stage.querySelectorAll(".sl-seg-pill")];

  function wireSegmented(container, attr, onSelect, { contentChanged = false } = {}) {
    const pill = container.querySelector(".sl-seg-pill");
    container.addEventListener("click", (e) => {
      const btn = e.target.closest("button");
      if (!btn || !btn.dataset[attr] || btn.classList.contains("active")) return;

      const mutate = () => {
        for (const b of container.querySelectorAll("button")) {
          const on = b === btn;
          b.classList.toggle("active", on);
          b.setAttribute("aria-pressed", String(on));
        }
        if (pill && pill.parentNode !== btn) btn.prepend(pill);
        onSelect(btn.dataset[attr]);
      };

      if (pill) {
        flip.transition(pill, mutate, {
          physics: "snappy",
          vertexEffect: "rubberBand",
          fragmentEffect: "liquidGlass",
          contentChanged,
        });
      } else {
        mutate();
      }
    });
  }

  wireSegmented(speedGroup, "speed", (val) => {
    state.speedMultiplier = Number(val) || 1;
  });

  wireSegmented(placementGroup, "placement", (val) => {
    state.placement = val;
    stage.dataset.placement = val;
    for (const c of controllers) refreshNiceSelect(c.select);
  });

  wireSegmented(themeGroup, "theme", (val) => {
    state.theme = val;
    const dark = val === "dark";
    for (const p of segPills) p.classList.toggle("is-dark", dark);
    applyThemeTokens();
    if (backdrop && activeControllers.size > 0) {
      captureStageBackdrop();
    }
    flip.wake();
  }, { contentChanged: true });

  // Stay synced with both OS prefers-color-scheme/reduced-motion and playground toolbar toggle
  document.getElementById("btn-reduced")?.addEventListener("click", () => {
    queueMicrotask(syncGlActiveFlag);
  });
  matchMedia("(prefers-reduced-motion: reduce)").addEventListener("change", syncGlActiveFlag);

  const ro = new ResizeObserver(() => {
    paintStageBackground();
    if (backdrop && activeControllers.size > 0) {
      captureStageBackdrop();
    }
  });
  ro.observe(stage);

  window.addEventListener("scroll", () => {
    if (backdrop && activeControllers.size > 0) {
      captureStageBackdrop();
    }
  }, { passive: true });
}
