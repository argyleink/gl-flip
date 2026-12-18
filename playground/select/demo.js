/**
 * GlFlip x Nice Select — iOS 27 Liquid Glass Goo Demo
 *
 * Bridges native customizable <select> (appearance: base-select) with GlFlip's
 * shared WebGL2 GlassLayer and GlassGoo smooth-union SDF renderer using the
 * calibrated iOS 27 Liquid Morph physics engine.
 */

import { createGlFlip } from "../../src/index.js";
import { init as initNiceSelect, commitPendingOffset, refresh as refreshNiceSelect } from "./select.js";
import { Ios27SelectMorph } from "./ios27-morph.js";
import { BackdropCapture, TriggerPainter, capturePickerContent } from "./raster.js";

// =============================================================================
// STATE & CONTROLS
// =============================================================================

const root = document.documentElement;
const bgCanvas = document.getElementById("bg-canvas");
const bgCtx = bgCanvas.getContext("2d");

const gooSlider = document.getElementById("goo-slider");
const gooOut = document.getElementById("goo-out");
const tintSlider = document.getElementById("tint-slider");
const tintOut = document.getElementById("tint-out");
const speedGroup = document.getElementById("speed-group");
const placementGroup = document.getElementById("placement-group");
const btnHud = document.getElementById("btn-hud");
const btnReduced = document.getElementById("btn-reduced");
const statusReadout = document.getElementById("morph-status");

const darkMql = matchMedia("(prefers-color-scheme: dark)");

const state = {
  gooDistance: gooSlider.valueAsNumber,
  glassTint: tintSlider.valueAsNumber,
  speedMultiplier: 1.0,
  placement: "aligned",
  backdrop: darkMql.matches ? "dark" : "aurora",
  reducedOverride: false,
};

// Track input modality so focus rings appear for keyboard users without
// flashing blue after mouse-click select dismissal.
root.dataset.input = "pointer";
window.addEventListener("keydown", (e) => {
  if (e.key === "Tab" || e.key.startsWith("Arrow") || e.key === "Enter" || e.key === " ") {
    root.dataset.input = "keyboard";
  }
}, { capture: true, passive: true });
window.addEventListener("pointerdown", () => {
  root.dataset.input = "pointer";
}, { capture: true, passive: true });

function isDarkBackdrop(theme) {
  return theme === "dark";
}

function paintPageBackground() {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = Math.max(1, document.documentElement.clientWidth || window.innerWidth);
  const h = Math.max(1, document.documentElement.clientHeight || window.innerHeight);
  const pw = Math.round(w * dpr);
  const ph = Math.round(h * dpr);
  if (bgCanvas.width !== pw || bgCanvas.height !== ph) {
    bgCanvas.width = pw;
    bgCanvas.height = ph;
  }
  bgCtx.setTransform(pw / w, 0, 0, ph / h, 0, 0);
  BackdropCapture.paintWallpaper(bgCtx, w, h, state.backdrop);
}

function applyThemeTokens() {
  const dark = isDarkBackdrop(state.backdrop);
  root.dataset.theme = dark ? "dark" : "light";
  root.dataset.placement = state.placement;
  root.style.setProperty("--glass-tint", String(state.glassTint));
  paintPageBackground();
}

function formatTintLabel(v) {
  if (v <= 0.18) return "More Clear";
  if (v >= 0.82) return "More Tinted";
  if (Math.abs(v - 0.5) <= 0.1) return "Default";
  return `${Math.round(v * 100)}%`;
}

// =============================================================================
// GLFLIP ENGINE + TOP-LAYER CANVAS COORDINATION
// =============================================================================

const flip = createGlFlip({
  vertexEffect: "goo",
  fragmentEffect: "none",
  gooDistance: state.gooDistance,
  motionBlur: 0,
  htmlInCanvas: false,
});

const gl = flip.glass.isWebGL2 ? flip.glass.gl : null;
const backdrop = gl ? new BackdropCapture(gl) : null;
const activeControllers = new Set();

// Promote GlFlip's shared glass canvas via popover="manual" ONLY while a select
// morph is flying so it paints cleanly above native ::picker(select) in the Top Layer.
if (flip.glass.canvas && "popover" in flip.glass.canvas) {
  flip.glass.canvas.popover = "manual";
}

function raiseCanvasToTopLayer() {
  const canvas = flip.glass.canvas;
  if (!canvas || !("showPopover" in canvas)) return;
  try {
    // Pin Top-Layer canvas to exact document clientWidth x clientHeight (excluding any classic
    // scrollbar width) and force-sync WebGL viewport so uResolution is 1.0000:1 with CSS pixels!
    const vw = Math.max(1, document.documentElement.clientWidth || window.innerWidth);
    const vh = Math.max(1, document.documentElement.clientHeight || window.innerHeight);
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
    canvas.style.width = "100%";
    canvas.style.height = "100%";
    flip.glass.syncViewport(true);
  } catch { /* ignore */ }
}

function syncGlActiveFlag() {
  const active = Boolean(gl && !flip.reducedMotion);
  root.dataset.glSelect = active ? "active" : "fallback";
}

// =============================================================================
// GEOMETRY HELPERS
// =============================================================================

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

// =============================================================================
// PER-SELECT GLFLIP + iOS 27 MORPH CONTROLLER
// =============================================================================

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

    // Two lightweight proxy elements driven through GlFlip's native drive() loop
    // so <select> itself never receives opacity: 0 (which would dim ::picker(select)).
    this.proxyA = document.createElement("span");
    this.proxyB = document.createElement("span");
    this.proxyA.hidden = true;
    this.proxyB.hidden = true;
    this.trackA = null;
    this.trackB = null;

    this.bodyA = this._createBody("trigger");
    this.bodyB = this._createBody("platter");

    // Detect every open & close (mouse, keyboard Space/Enter/Arrows, Escape, outside click)
    select.addEventListener("transitionrun", (e) => {
      if (e.propertyName !== "--_open") return;
      this._onOpenStateChange(select.matches(":open"));
    });

    // Keep live picker texture fresh when scrolling or pressing an option before close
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
    if (!gl || !this.select.matches(":open")) return;
    const pr = measurePickerRect(this.select);
    if (!pr) return;
    this.cachedPickerRect = pr;
    const slotB = flip.glass.pool.register(this.proxyB).texTo;
    this.pickerTexMeta = capturePickerContent(gl, slotB, this.select, pr, this.morph.anchorY);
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
    // Measure & capture live foreground while full opacity (same synchronous task before paint)
    delete select.dataset.morph;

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

    // Start morph first so anchorY & initial chevronAngle are synced for pixel-snapped capture
    this.morph.open({
      triggerRect,
      restingRect: pickerRect,
      triggerRadius: this.triggerRadius,
      targetRadius: this.pickerRadius,
      speedMultiplier: state.speedMultiplier,
      keepTriggerVisible: state.placement !== "aligned",
    });

    // Capture live viewport backdrop + pixel-snapped trigger & menu foregrounds
    backdrop.capture({ theme: state.backdrop, excludeSelect: select });
    this.triggerTexMeta = this.triggerPainter.captureBase(select, triggerRect);
    this.triggerPainter.paintChevron(gl, this.trackA.texEntry.texTo, this.morph.chevronSpring.value, true);
    this.pickerTexMeta = capturePickerContent(gl, this.trackB.texEntry.texTo, select, pickerRect, this.morph.anchorY);

    // Hide native trigger chrome & ::picker(select) before the browser paints Frame 0
    select.dataset.morph = "opening";
    this.inHandoff = false;
    this.handoffOpacity = 1;
    // @container scroll-state(scrollable: y) updates after the first rendered frame,
    // so resync on frame 2 (while contentOpacity is still 0) to capture flush option widths!
    this._openResyncCountdown = 2;

    raiseCanvasToTopLayer();
    this._syncTracksFromSample(this.morph.sample(flip.options.gooDistance));
    // Paint Frame 0 synchronously before Chrome commits the paint where data-morph hides DOM,
    // eliminating any 1-frame shadow/button dropout before the transition begins.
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

    // Capture fresh trigger content (already updated with any newly chosen <option>!)
    delete select.dataset.morph;
    this._ensureTracks();
    if (!this.tracksActive) return;

    this.morph.close({
      triggerRect,
      restingRect: pickerRect,
      speedMultiplier: state.speedMultiplier,
      keepTriggerVisible: state.placement !== "aligned",
    });

    backdrop.capture({ theme: state.backdrop, excludeSelect: select });
    this.triggerTexMeta = this.triggerPainter.captureBase(select, triggerRect);
    this.triggerPainter.paintChevron(gl, this.trackA.texEntry.texTo, this.morph.chevronSpring.value, true);
    if (this.trackB.texEntry.texTo.w <= 1) {
      this.pickerTexMeta = capturePickerContent(gl, this.trackB.texEntry.texTo, select, pickerRect, this.morph.anchorY);
    }

    select.dataset.morph = "closing";
    this.inHandoff = false;
    this.handoffOpacity = 1;

    raiseCanvasToTopLayer();
    this._syncTracksFromSample(this.morph.sample(flip.options.gooDistance));
    // Paint Close Frame 0 synchronously before Chrome commits the paint where picker disappears!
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

    // Two frames after open starts, Chrome has painted once and evaluated
    // @container scroll-state(scrollable: y). Resync restingRect and re-capture
    // picker content (flush option widths + scrollbar thumb) while content is still invisible.
    if (this._openResyncCountdown > 0 && this.isOpen && this.morph.phase === "opening") {
      this._openResyncCountdown--;
      if (this._openResyncCountdown === 0) {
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
          );
        }
      }
    }

    if (this.inHandoff) {
      // 55ms seamless dissolve over the newly revealed native DOM (picker on open, trigger on close)
      this.handoffOpacity = Math.max(0, this.handoffOpacity - dt / 0.055);
      const sampled = this.morph.sample(flip.options.gooDistance);
      this._syncTracksFromSample(sampled);
      if (this.handoffOpacity <= 0.01) {
        this.inHandoff = false;
        if (this.isOpen) {
          this.select.dataset.morph = "open";
          // Lock final settled rect & texture so close starts at 0.00px delta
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

    // Flip inHandoff BEFORE _syncTracksFromSample so shadowScale drops to 0 on the
    // EXACT same frame the live DOM shadow is revealed (zero 1-frame 200% shadow flash!).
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

    const sampled = this.morph.sample(flip.options.gooDistance);
    this._syncTracksFromSample(sampled);
  }

  _syncTracksFromSample(s) {
    if (!this.trackA || !this.trackB) return;

    // Smoothly spin the chevron on Blob A every frame while the chevron spring is moving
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
      darkMode: isDarkBackdrop(state.backdrop),
      superellipse: 2.38, // exact CSS superellipse(1.25) = 2^1.25
      groupOpacity: this.inHandoff ? this.handoffOpacity : 1,
      // Suppress WebGL shadow during the 55ms handoff dissolve because the live DOM
      // shadow is already revealed underneath at 100% (prevents a 2x shadow flash).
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

// =============================================================================
// INITIALIZATION & STUDIO CONTROLS
// =============================================================================

initNiceSelect();
applyThemeTokens();
syncGlActiveFlag();

const controllers = [...document.querySelectorAll("select.nice-select")].map(
  (select) => new SelectMorphController(select),
);

// Export debug hook for automated frame-by-frame verification
window.__selectDemo = { flip, state, controllers, backdrop };

// Goo distance slider -> directly updates GlFlip's Goo distance
gooSlider.addEventListener("input", () => {
  state.gooDistance = gooSlider.valueAsNumber;
  gooOut.value = `${state.gooDistance}px`;
  flip.setEffects({ gooDistance: state.gooDistance });
});

// iOS 27 Liquid Glass customization slider (More Clear <-> Default <-> More Tinted)
tintSlider.addEventListener("input", () => {
  state.glassTint = tintSlider.valueAsNumber;
  tintOut.value = formatTintLabel(state.glassTint);
  root.style.setProperty("--glass-tint", String(state.glassTint));
  flip.wake();
});

function wireSegmented(container, attr, onSelect) {
  container.addEventListener("click", (e) => {
    const btn = e.target.closest("button");
    if (!btn || !btn.dataset[attr]) return;
    for (const b of container.querySelectorAll("button")) {
      const on = b === btn;
      b.classList.toggle("active", on);
      b.setAttribute("aria-pressed", String(on));
    }
    onSelect(btn.dataset[attr]);
  });
}

wireSegmented(speedGroup, "speed", (val) => {
  state.speedMultiplier = Number(val) || 1;
});

wireSegmented(placementGroup, "placement", (val) => {
  state.placement = val;
  root.dataset.placement = val;
  for (const c of controllers) refreshNiceSelect(c.select);
});

darkMql.addEventListener("change", (e) => {
  state.backdrop = e.matches ? "dark" : "aurora";
  applyThemeTokens();
  if (backdrop) backdrop.capture({ theme: state.backdrop });
  flip.wake();
});

let hudOn = false;
btnHud.addEventListener("click", () => {
  hudOn = !hudOn;
  btnHud.classList.toggle("active", hudOn);
  btnHud.setAttribute("aria-pressed", String(hudOn));
  flip.setDebug(hudOn);
});

btnReduced.addEventListener("click", () => {
  state.reducedOverride = !state.reducedOverride;
  btnReduced.classList.toggle("active", state.reducedOverride);
  btnReduced.setAttribute("aria-pressed", String(state.reducedOverride));
  flip.setReducedMotionOverride(state.reducedOverride);
  syncGlActiveFlag();
});

matchMedia("(prefers-reduced-motion: reduce)").addEventListener("change", syncGlActiveFlag);

window.addEventListener("resize", () => {
  paintPageBackground();
  if (backdrop && activeControllers.size > 0) backdrop.capture({ theme: state.backdrop });
}, { passive: true });

window.addEventListener("scroll", () => {
  if (backdrop && activeControllers.size > 0) backdrop.capture({ theme: state.backdrop });
}, { passive: true });
