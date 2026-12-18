/**
 * Calibrated iOS 27 Liquid Glass Morph Physics Engine
 *
 * Driven by GlFlip's analytical damped harmonic oscillator (Spring) and calibrated
 * against 60fps iOS 27.0 CALayer.presentation() traces of
 * _UIMorphAnimationContainerView, MagicMorphView (#1 platter, #2 trigger),
 * and _UIContextMenuView.
 *
 * Supports two placement behaviors:
 * - "pulldown" (iOS 27 pull-down): invoking button stays full-width and full-opacity
 *   at its anchor with a crisp tactile scale bounce on press/open and catch on close.
 * - "aligned" (Nice Select): invoking button hides and morphs directly into/out of
 *   the selected-option-aligned popover with recoil and centered width splash.
 */

import { Spring } from "../../src/core/Physics.js";

// Calibrated iOS 27 primary spring configs (mass = 1.0)
export const IOS27_OPEN_SPRING = Object.freeze({ mass: 1, stiffness: 289.0, damping: 25.8 });  // w0 = 17, zeta ~= 0.76
export const IOS27_CLOSE_SPRING = Object.freeze({ mass: 1, stiffness: 324.0, damping: 31.0 }); // w0 = 18, zeta ~= 0.86
const CHEVRON_SPRING = Object.freeze({ mass: 1, stiffness: 260.0, damping: 20.0 }); // crisp spring spin with subtle overshoot

// Secondary parallel spring parameters (MagicMorphView #2 & _kickView)
const OPEN_TRIGGER_W0 = 25.0;
const OPEN_TRIGGER_ZETA = 0.94;
const CLOSE_TRIGGER_W0 = 13.0;
const CLOSE_TRIGGER_ZETA = 0.795;

const RECOIL_UNDER_W0 = 17.0;
const RECOIL_UNDER_ZETA = 0.70;
const RECOIL_CRIT_W0 = 18.0;
const RECOIL_RAW_PEAK = 0.139711;
const MAX_RECOIL_PX = 17.5;
const MENU_RECOIL_HALF_TRAVEL_PX = 8.0;
const IMPACT_HALF_TRAVEL_PX = 75.0;

// Opening geometry constants
const OPEN_MENU_W0 = 18.0;
const OPEN_MENU_ZETA = 0.74;
const OPEN_MENU_REF_SQUARE_H = 250.0;
const OPEN_MENU_MAX_BOUNDS_RATIO = 2.25;
const OPEN_MENU_MAX_BOUNDS_DELTA = 310.0;
const OPEN_OVERSHOOT_FADE_START = 0.29;
const OPEN_OVERSHOOT_FADE_DUR = 0.11;
const OPEN_ONSET_LAG = 0.02;
const OPEN_ROUNDNESS_HOLD = 0.14;
const OPEN_ROUNDNESS_RELAX = 0.145;

const OPEN_DRIFT_UNIT_PEAK = 0.2865;
const OPEN_DRIFT_PEAK_TALL = 39.5;
const OPEN_DRIFT_PEAK_MED = 44.0;
const OPEN_DRIFT_PEAK_COMPACT = 25.5;

// Closing teardrop constants
const CLOSE_ROUNDNESS_EXP = 2.2;
const CLOSE_CONTENT_BLUR_MAX = 7.5;
const CLOSE_HEIGHT_ENVELOPE_PX = 400.0;
const CLOSE_DRIFT_UNIT_PEAK = 0.2047;
const CLOSE_DRIFT_PEAK_MED = 49.0;
const CLOSE_DRIFT_PEAK_TALL = 62.0;

const BACK_OUT_BASE = 2.5;
const BACK_OUT_MIN = 0.7;
const ADAPTIVE_TRAVEL_THRESH = 100.0;

export function clamp(v, min, max) {
  return v < min ? min : (v > max ? max : v);
}

export function lerp(a, b, t) {
  return a + (b - a) * t;
}

export function smoothstep01(x) {
  const c = clamp(x, 0, 1);
  return c * c * (3 - 2 * c);
}

function smootherStep(t) {
  const c = clamp(t, 0, 1);
  return c * c * c * (c * (c * 6 - 15) + 10);
}

function backOut(t, amplitude) {
  const u = t - 1;
  return u * u * ((amplitude + 1) * u + amplitude) + 1;
}

/** Closed-form unit step response 0 -> 1 with v(0) = 0 for a damped harmonic oscillator. */
export function stepResponse(t, omega0, zeta) {
  if (t <= 0) return 0;
  if (zeta < 1 - 1e-6) {
    const r = zeta * omega0;
    const w = omega0 * Math.sqrt(1 - zeta * zeta);
    const c1 = -1;
    const c2 = -r / w;
    return 1 + Math.exp(-r * t) * (c1 * Math.cos(w * t) + c2 * Math.sin(w * t));
  }
  if (zeta > 1 + 1e-6) {
    const s = Math.sqrt(zeta * zeta - 1);
    const r1 = -omega0 * (zeta - s);
    const r2 = -omega0 * (zeta + s);
    const c2 = r1 / (r2 - r1);
    const c1 = -1 - c2;
    return 1 + c1 * Math.exp(r1 * t) + c2 * Math.exp(r2 * t);
  }
  return 1 - (1 + omega0 * t) * Math.exp(-omega0 * t);
}

/** Normalized parallel close trigger recoil pulse: 0 at t=0, 1.0 peak at ~183ms, 0 at ~483ms. */
export function recoilPulse(t) {
  if (t <= 0) return 0;
  const sUnder = stepResponse(t, RECOIL_UNDER_W0, RECOIL_UNDER_ZETA);
  const sCrit = stepResponse(t, RECOIL_CRIT_W0, 1.0);
  return (sUnder - sCrit) / RECOIL_RAW_PEAK;
}

/**
 * Tactile in-place scale bounce for stationary pull-down triggers:
 * quick press compression dip (~0.955 at ~42ms), lively spring rebound (~1.026 at ~165ms),
 * smoothly returning to exact 1.0 by 0.38s.
 */
export function computePressBounceScale(elapsedSec) {
  if (elapsedSec <= 0 || elapsedSec >= 0.40) return 1;
  const fade = 1 - smoothstep01((elapsedSec - 0.28) / 0.12);
  // Damped negative impulse response: sin(w*t) * exp(-r*t) with subtle initial dip
  const dip = -0.068 * Math.exp(-13.5 * elapsedSec) * Math.sin(24.0 * elapsedSec);
  return 1 + dip * fade;
}

/**
 * Subtle in-place catch scale bounce when a closing droplet merges back into
 * the stationary pull-down trigger (peaks around ~190ms, settles cleanly to 1.0 by 0.50s).
 */
export function computeCatchBounceScale(elapsedSec) {
  if (elapsedSec <= 0.08 || elapsedSec >= 0.52) return 1;
  const t = elapsedSec - 0.08;
  const fade = 1 - smoothstep01((elapsedSec - 0.38) / 0.14);
  const dip = -0.052 * Math.exp(-11.5 * t) * Math.sin(21.0 * t);
  return 1 + dip * fade;
}

export function computeScaleDelta(srcW, srcH, dstW, dstH) {
  const srcA = srcW * srcH;
  if (srcA <= 0) return 1;
  return Math.sqrt((dstW * dstH) / srcA);
}

export function computeAdaptiveBackOutAmplitude(dx, dy) {
  const travel = Math.hypot(dx, dy);
  if (travel <= ADAPTIVE_TRAVEL_THRESH) return BACK_OUT_BASE;
  return clamp((BACK_OUT_BASE * ADAPTIVE_TRAVEL_THRESH) / travel, BACK_OUT_MIN, BACK_OUT_BASE);
}

export function computeOpenDrift(elapsedSec, menuHeight = 250, openStartProgress = 0) {
  if (elapsedSec <= 0) return 0;
  const diff = stepResponse(elapsedSec, 24.0, 0.6) - stepResponse(elapsedSec, 20.0, 0.9);
  const fade = 1 - smoothstep01((elapsedSec - 0.26) / 0.14);
  let peak;
  if (menuHeight < 250) {
    const tinyScale = clamp((menuHeight - 48) / 56, 0, 1);
    const compactBase = OPEN_DRIFT_PEAK_COMPACT * tinyScale;
    const shortF = clamp((menuHeight - 104) / 146, 0, 1);
    peak = lerp(compactBase, OPEN_DRIFT_PEAK_MED, shortF);
  } else {
    const heightF = clamp((menuHeight - 250) / 270, 0, 1);
    peak = lerp(OPEN_DRIFT_PEAK_MED, OPEN_DRIFT_PEAK_TALL, heightF);
  }
  const remaining = 1 - clamp(openStartProgress, 0, 1);
  return (peak * diff / OPEN_DRIFT_UNIT_PEAK) * fade * remaining;
}

export function computeOpenCornerRadius(curW, curH, restW, restH, targetRadius, elapsedSec, openStartProgress = 0) {
  const shortestHalf = Math.max(0, Math.min(curW, curH) * 0.5);
  const restingHalf = Math.max(1e-3, Math.min(restW, restH) * 0.5);
  const rho0 = clamp(targetRadius / restingHalf, 0, 1);
  const heightF = clamp((restH - 250) / 270, 0, 1);
  const hold = OPEN_ROUNDNESS_HOLD * (1 - 0.5 * heightF);
  const relax = OPEN_ROUNDNESS_RELAX * (1 + 0.24 * heightF);
  const reopenAdvance = clamp(openStartProgress, 0, 1) * (hold + relax);
  const t = elapsedSec + reopenAdvance - OPEN_ONSET_LAG;
  const k = clamp((t - hold) / relax, 0, 1);
  const roundness = rho0 + (1 - rho0) * Math.pow(1 - k, 1.3);
  return shortestHalf * clamp(roundness, 0, 1);
}

export function computeOpenContentOpacity(elapsedSec, openStartProgress = 0) {
  const t = elapsedSec + clamp(openStartProgress, 0, 1) * 0.17 - OPEN_ONSET_LAG;
  return smoothstep01((t - 0.07) / 0.10);
}

export function computeOpenContentBlur(elapsedSec, openStartProgress = 0) {
  const t = elapsedSec + clamp(openStartProgress, 0, 1) * 0.17 - OPEN_ONSET_LAG;
  return CLOSE_CONTENT_BLUR_MAX * (1 - smoothstep01((t - 0.08) / 0.10));
}

export function computeOpeningPlatterGeometry(originRect, restingRect, targetRadius, elapsedSec, openStartProgress = 0) {
  const targetW = restingRect.w;
  const targetH = restingRect.h;
  if (targetW <= 1e-3 || targetH <= 1e-3) {
    return { rect: { ...restingRect }, radius: clamp(targetRadius, 0, Math.min(targetW, targetH) * 0.5), progress: 1 };
  }

  const clampedStart = clamp(openStartProgress, 0, 1);
  const remaining = 1 - clampedStart;
  const t = Math.max(0, elapsedSec);
  const settleSec = OPEN_OVERSHOOT_FADE_START + OPEN_OVERSHOOT_FADE_DUR;

  let rUnit;
  if (t <= 0) rUnit = 0;
  else if (t >= settleSec) rUnit = 1;
  else {
    const rawStep = stepResponse(t, OPEN_MENU_W0, OPEN_MENU_ZETA);
    if (rawStep <= 1) rUnit = rawStep;
    else {
      const overshootFade = 1 - smoothstep01((t - OPEN_OVERSHOOT_FADE_START) / OPEN_OVERSHOOT_FADE_DUR);
      rUnit = 1 + (rawStep - 1) * overshootFade;
    }
  }

  if (remaining <= 0 || t >= settleSec) {
    return {
      rect: { ...restingRect },
      radius: clamp(targetRadius, 0, Math.min(targetW, targetH) * 0.5),
      progress: 1,
    };
  }

  const r = clampedStart + remaining * rUnit;
  const coreW = originRect.w;
  const coreH = originRect.h;
  const tinyFloor = Math.max(coreH, 48);
  const tinySpan = Math.max(104 - tinyFloor, 1);
  const tinyScale = clamp((targetH - tinyFloor) / tinySpan, 0, 1);
  const clampedRef = clamp(
    OPEN_MENU_REF_SQUARE_H,
    targetH - OPEN_MENU_MAX_BOUNDS_DELTA,
    targetH * OPEN_MENU_MAX_BOUNDS_RATIO,
  );
  const hb0 = Math.max(lerp(targetH, clampedRef, tinyScale), Math.max(coreH, 1));

  const scW = (coreW / targetW) + (1 - coreW / targetW) * r;
  const scH = (coreH / hb0) + (1 - coreH / hb0) * r;
  const hb = hb0 + (targetH - hb0) * r;
  const width = r === 0 ? coreW : Math.max(0, targetW * scW);
  const height = r === 0 ? coreH : Math.max(0, hb * scH);

  const origCx = originRect.x + originRect.w * 0.5;
  const origCy = originRect.y + originRect.h * 0.5;
  const restCx = restingRect.x + restingRect.w * 0.5;
  const restCy = restingRect.y + restingRect.h * 0.5;
  const totalDy = restCy - origCy;
  const dirScale = clamp(totalDy / 16, -1, 1);
  const linearH = coreH + (targetH - coreH) * r;
  const ty = computeOpenDrift(t, targetH, clampedStart);

  const cx = origCx + (restCx - origCx) * r;
  const cy = origCy + totalDy * r + dirScale * (0.5 * (height - linearH) + 0.5 * r * (targetH - hb) + ty);
  const radius = computeOpenCornerRadius(width, height, targetW, targetH, targetRadius, t, clampedStart);

  return {
    rect: { x: cx - width * 0.5, y: cy - height * 0.5, w: width, h: height },
    radius,
    progress: r,
  };
}

export function computeCloseCornerRadius(curW, curH, restW, restH, targetRadius, sizeProgress) {
  const shortestHalf = Math.max(0, Math.min(curW, curH) * 0.5);
  const restingHalf = Math.max(1e-3, Math.min(restW, restH) * 0.5);
  const rho0 = clamp(targetRadius / restingHalf, 0, 1);
  const s = clamp(sizeProgress, 0, 1);
  const roundness = 1 - (1 - rho0) * Math.pow(s, CLOSE_ROUNDNESS_EXP);
  return shortestHalf * clamp(roundness, 0, 1);
}

export function computeCloseGlassScale(rawValue, minTriggerSide, menuWidth) {
  const u = clamp(rawValue, 0, 1);
  if (menuWidth <= 0) return clamp(0.20 + 0.80 * u, 0.08, 1);
  const tailScale = clamp((0.56 * minTriggerSide) / menuWidth, 0.08, 0.20);
  const floor = lerp(tailScale, 0.20, smoothstep01(u / 0.24));
  return clamp(floor + (1 - floor) * u, 0.08, 1);
}

export function computeCloseHeightEnvelope(coreHeight, rawValue, restingHeight = 0) {
  const u = clamp(rawValue, 0, 1);
  const baseEnvelope = coreHeight + CLOSE_HEIGHT_ENVELOPE_PX * Math.pow(u, 1.1);
  const extra = Math.max(0, restingHeight - (coreHeight + CLOSE_HEIGHT_ENVELOPE_PX));
  return baseEnvelope + extra * Math.pow(u, 2.5);
}

export function computeCloseDrift(elapsedSec, menuHeight = 250, closeStartProgress = 1) {
  if (elapsedSec <= 0 || closeStartProgress <= 0.001) return 0;
  const unit = stepResponse(elapsedSec, 20.0, 1.0) * (1 - stepResponse(elapsedSec, 24.0, 1.0));
  let peak;
  if (menuHeight < 250) {
    const shortF = clamp((menuHeight - 95) / 155, 0, 1);
    peak = CLOSE_DRIFT_PEAK_MED * shortF;
  } else {
    const heightF = clamp((menuHeight - 250) / 270, 0, 1);
    peak = lerp(CLOSE_DRIFT_PEAK_MED, CLOSE_DRIFT_PEAK_TALL, heightF);
  }
  return (peak * unit / CLOSE_DRIFT_UNIT_PEAK) * clamp(closeStartProgress, 0, 1);
}

/** Euclidean SDF gap between a rounded box `platterRect` and a point `(px, py)`. */
function roundedBoxPointGap(rect, radius, px, py) {
  const r = Math.min(radius, Math.min(rect.w, rect.h) * 0.5);
  const innerL = rect.x + r;
  const innerR = rect.x + rect.w - r;
  const innerT = rect.y + r;
  const innerB = rect.y + rect.h - r;
  const ddx = Math.max(innerL - px, px - innerR, 0);
  const ddy = Math.max(innerT - py, py - innerB, 0);
  return Math.max(0, Math.hypot(ddx, ddy) - r);
}

export function computeCloseBlobAEmergence(platterRect, platterRadius, trigCx, trigCy, rawValue, maxGap = 24) {
  const u = clamp(rawValue, 0, 1);
  const gap = roundedBoxPointGap(platterRect, platterRadius, trigCx, trigCy);
  const byTime = smoothstep01((0.44 - u) / 0.14);
  const reach = Math.max(24, maxGap * 1.15);
  const byGap = smoothstep01((reach - gap) / Math.max(11, reach * 0.45));
  const emerge = Math.min(byTime, byGap);
  return emerge <= 0.001 ? 0 : (0.45 + 0.55 * emerge);
}

export function computeCloseBlend(rawValue, maxBlend = 22) {
  const u = clamp(rawValue, 0, 1);
  const rampIn = smoothstep01((0.97 - u) / 0.20);
  const rampOut = 1 - smoothstep01((0.16 - u) / 0.16);
  return maxBlend * rampIn * rampOut;
}

export function computeClosingTeardropGeometry({
  rawValue,
  pathT,
  triggerRect,
  restingRect,
  targetRadius,
  pushDx,
  pushDy,
  elapsedSec,
  closeStartProgress = 1,
  alignX = 0,
}) {
  const u = clamp(rawValue, 0, 1);
  const tw = triggerRect.w;
  const th = triggerRect.h;
  const minTriggerSide = Math.min(tw, th);
  const trigCx = triggerRect.x + tw * 0.5;
  const trigCy = triggerRect.y + th * 0.5;
  const menuW = restingRect.w;
  const menuH = restingRect.h;

  const closeScale = computeCloseGlassScale(rawValue, minTriggerSide, menuW);
  const taperedCoreH = minTriggerSide * (0.65 + 0.35 * smoothstep01(u / 0.24));
  const maxH = computeCloseHeightEnvelope(taperedCoreH, rawValue, menuH);

  // Unclamped fractional pivot (matching CALayer.anchorPoint): guarantees exact 0.000px
  // match with restingRect at rawValue = 1.0 even when trigger sits above or below menu.
  const fx = menuW > 0 ? (trigCx - restingRect.x) / menuW : 0.5;
  const fy = menuH > 0 ? (trigCy - restingRect.y) / menuH : 0.5;
  const baseW = clamp(menuW * closeScale, 0, menuW);
  const baseH = clamp(Math.min(menuH * closeScale, maxH), 0, menuH);
  const baseLeft = trigCx - fx * baseW;
  const baseTop = trigCy - fy * baseH;

  const tailScale = menuW > 0 ? clamp((0.56 * minTriggerSide) / menuW, 0.08, 0.20) : 0.20;
  const closeSizeProgress = clamp((closeScale - tailScale) / Math.max(1e-4, 1 - tailScale), 0, 1);
  const radius = computeCloseCornerRadius(baseW, baseH, menuW, menuH, targetRadius, closeSizeProgress);

  const posT = clamp(pathT, 0, 1);
  const recoilCatchX = pushDx * (1 - posT);
  const recoilCatchY = pushDy * (1 - posT);
  const restCy = restingRect.y + menuH * 0.5;
  const dirY = restCy >= trigCy ? 1 : -1;
  const closeDriftY = dirY * computeCloseDrift(elapsedSec, menuH, closeStartProgress);

  const rawCx = baseLeft + baseW * 0.5 + recoilCatchX;
  const rawCy = baseTop + baseH * 0.5 + recoilCatchY + closeDriftY;
  const convergeX = smoothstep01((0.36 - u) / 0.28);
  const convergeY = smoothstep01((0.26 - u) / 0.22);
  const shiftedTrigCx = trigCx + pushDx;
  const shiftedTrigCy = trigCy + pushDy;
  let cx = lerp(rawCx, shiftedTrigCx, convergeX);
  const cy = lerp(rawCy, shiftedTrigCy, convergeY);
  // Gently swallow the closing droplet completely inside Blob A's bounds over the final
  // u in [0.18, 0.0] so turning Blob B off at u <= 0.001 changes zero pixels (zero circle flicker).
  const swallow = smoothstep01((0.18 - u) / 0.16);
  const finalW = lerp(baseW, Math.min(baseW, minTriggerSide * 0.62), swallow);
  const finalH = lerp(baseH, Math.min(baseH, minTriggerSide * 0.62), swallow);
  const finalR = Math.min(radius, Math.min(finalW, finalH) * 0.5);

  // Only clamp outer edges once convergence is active so u = 1.0 never shifts restingRect.x
  if (convergeX > 0.001) {
    if (alignX < -0.1) {
      const trigLeft = shiftedTrigCx - tw * 0.5;
      cx = lerp(cx, Math.max(cx, trigLeft + finalW * 0.5), convergeX);
    } else if (alignX > 0.1) {
      const trigRight = shiftedTrigCx + tw * 0.5;
      cx = lerp(cx, Math.min(cx, trigRight - finalW * 0.5), convergeX);
    }
  }

  return {
    rect: { x: cx - finalW * 0.5, y: cy - finalH * 0.5, w: finalW, h: finalH },
    radius: finalR,
  };
}

function delayedCloseWidthProgress(w) {
  const c = clamp(w, 0, 1.05);
  if (c >= 0.92) return c;
  const t = clamp(c / 0.92, 0, 1);
  return 0.92 * t * t * (1.8 - 0.8 * t);
}

/**
 * Stateful per-select iOS 27 Liquid Morph lifecycle controller.
 */
export class Ios27SelectMorph {
  constructor() {
    this.spring = new Spring(0, IOS27_OPEN_SPRING);
    this.chevronSpring = new Spring(0, CHEVRON_SPRING); // radians: 0 closed -> PI open
    this.phase = "idle"; // "idle" | "opening" | "open" | "closing"
    this.elapsedSec = 0;
    this.speedMultiplier = 1.0;
    this.hasHandedOff = false;
    this.keepTriggerVisible = true; // true for pulldown, false for aligned

    this.triggerRect = { x: 0, y: 0, w: 120, h: 40 };
    this.restingRect = { x: 0, y: 0, w: 220, h: 200 };
    this.triggerRadius = 20;
    this.targetRadius = 28;
    this.alignX = 0;
    this.anchorY = 0;

    // C0 mid-flight reversal continuity state
    this.openStartProgress = 0;
    this.closeStartProgress = 1;
    this.phaseStartTriggerWidth = 1;
    this.residualPushX = 0;
    this.residualPushY = 0;
    this.lastPushX = 0;
    this.lastPushY = 0;
    this.lastPlatterRect = null;
    this.lastPlatterRadius = null;
    this.lastContentOpacity = 0;
    this.lastContentBlur = 0;
    this.lastTriggerWidth = 1;

    this.interruptDx = 0;
    this.interruptDy = 0;
    this.interruptDw = 0;
    this.interruptDh = 0;
    this.interruptDr = 0;
    this.reopenStartOpacity = null;
    this.reopenStartBlur = null;
    this.closeStartContentOpacity = 1;
    this.closeStartContentBlur = 0;
  }

  get isActive() {
    return this.phase === "opening" || this.phase === "closing";
  }

  open({
    triggerRect,
    restingRect,
    triggerRadius,
    targetRadius,
    speedMultiplier = 1,
    keepTriggerVisible = true,
  }) {
    const wasInFlight = this.phase === "closing" || this.phase === "opening";
    const hasPrevPlatter = Boolean(wasInFlight && this.lastPlatterRect && this.spring.value > 0.005);

    this.keepTriggerVisible = keepTriggerVisible;
    this.speedMultiplier = speedMultiplier;
    this.triggerRect = { ...triggerRect };
    this.restingRect = { ...restingRect };
    this.triggerRadius = triggerRadius;
    this.targetRadius = targetRadius;
    this._syncAlign();

    const prevRect = hasPrevPlatter ? { ...this.lastPlatterRect } : null;
    const prevRadius = hasPrevPlatter ? this.lastPlatterRadius : null;
    const prevOp = hasPrevPlatter ? this.lastContentOpacity : null;
    const prevBlur = hasPrevPlatter ? this.lastContentBlur : null;

    this.openStartProgress = hasPrevPlatter ? clamp(this.spring.value, 0, 1) : 0;
    this.phaseStartTriggerWidth = keepTriggerVisible ? 1 : (wasInFlight ? clamp(this.lastTriggerWidth, 0, 1) : 1);
    this.residualPushX = wasInFlight ? this.lastPushX : 0;
    this.residualPushY = wasInFlight ? this.lastPushY : 0;

    this.phase = "opening";
    this.hasHandedOff = false;
    this.elapsedSec = 0;
    this.spring.setConfig(IOS27_OPEN_SPRING);
    if (!hasPrevPlatter) this.spring.snap(0);
    this.spring.target = 1;
    this.spring.velocity = 0;
    if (!wasInFlight) this.chevronSpring.snap(0);
    this.chevronSpring.target = Math.PI;

    this.interruptDx = this.interruptDy = this.interruptDw = this.interruptDh = this.interruptDr = 0;
    this.reopenStartOpacity = null;
    this.reopenStartBlur = null;
    this.closeStartContentOpacity = 1;
    this.closeStartContentBlur = 0;

    if (prevRect) {
      const next = this._basePlatterGeometry(this._computeCoreState(0));
      this.interruptDx = (prevRect.x + prevRect.w * 0.5) - (next.rect.x + next.rect.w * 0.5);
      this.interruptDy = (prevRect.y + prevRect.h * 0.5) - (next.rect.y + next.rect.h * 0.5);
      this.interruptDw = prevRect.w - next.rect.w;
      this.interruptDh = prevRect.h - next.rect.h;
      this.interruptDr = (prevRadius ?? next.radius) - next.radius;
      this.reopenStartOpacity = prevOp;
      this.reopenStartBlur = prevBlur;
    }
  }

  close({ triggerRect, restingRect, speedMultiplier = 1, keepTriggerVisible } = {}) {
    if (triggerRect) this.triggerRect = { ...triggerRect };
    if (restingRect) this.restingRect = { ...restingRect };
    if (keepTriggerVisible !== undefined) this.keepTriggerVisible = keepTriggerVisible;
    this._syncAlign();

    const wasOpen = this.phase === "open";
    const wasOpening = this.phase === "opening";
    const prevRect = wasOpening && this.lastPlatterRect ? { ...this.lastPlatterRect } : null;
    const prevRadius = wasOpening ? this.lastPlatterRadius : null;

    this.speedMultiplier = speedMultiplier;
    this.closeStartProgress = wasOpen ? 1 : clamp(this.spring.value, 0, 1);
    this.phaseStartTriggerWidth = this.keepTriggerVisible
      ? 1
      : (wasOpen ? 0 : clamp(this.lastTriggerWidth, 0, 1));
    this.residualPushX = wasOpening ? this.lastPushX : 0;
    this.residualPushY = wasOpening ? this.lastPushY : 0;
    this.closeStartContentOpacity = wasOpening ? clamp(this.lastContentOpacity, 0.05, 1) : 1;
    this.closeStartContentBlur = wasOpening ? this.lastContentBlur : 0;
    this.reopenStartOpacity = null;
    this.reopenStartBlur = null;

    this.phase = "closing";
    this.elapsedSec = 0;
    this.hasHandedOff = this.closeStartProgress <= 0.001;
    this.spring.setConfig(IOS27_CLOSE_SPRING);
    if (wasOpen) this.spring.snap(1);
    this.spring.target = 0;
    this.spring.velocity = 0;
    if (wasOpen) this.chevronSpring.snap(Math.PI);
    this.chevronSpring.target = 0;

    this.interruptDx = this.interruptDy = this.interruptDw = this.interruptDh = this.interruptDr = 0;
    if (prevRect) {
      const next = this._basePlatterGeometry(this._computeCoreState(0));
      this.interruptDx = (prevRect.x + prevRect.w * 0.5) - (next.rect.x + next.rect.w * 0.5);
      this.interruptDy = (prevRect.y + prevRect.h * 0.5) - (next.rect.y + next.rect.h * 0.5);
      this.interruptDw = prevRect.w - next.rect.w;
      this.interruptDh = prevRect.h - next.rect.h;
      this.interruptDr = (prevRadius ?? next.radius) - next.radius;
    }
  }

  _syncAlign() {
    const trigCx = this.triggerRect.x + this.triggerRect.w * 0.5;
    const restCx = this.restingRect.x + this.restingRect.w * 0.5;
    const dx = restCx - trigCx;
    this.alignX = Math.abs(dx) < 8 ? 0 : (dx > 0 ? -1 : 1);

    const trigCy = this.triggerRect.y + this.triggerRect.h * 0.5;
    const restTop = this.restingRect.y;
    const restH = Math.max(1, this.restingRect.h);
    this.anchorY = clamp((trigCy - restTop) / restH, 0, 1) > 0.65 ? 1 : 0;
  }

  step(dtSec) {
    if (!this.isActive || dtSec <= 0) return;
    const scaledDt = dtSec * this.speedMultiplier;
    this.elapsedSec += scaledDt;
    this.spring.step(scaledDt);
    this.chevronSpring.step(scaledDt);

    if (this.phase === "opening") {
      if (this.elapsedSec >= 0.42 && this.spring.isResting(0.004, 0.10)) {
        this.spring.snap(1);
        this.chevronSpring.snap(Math.PI);
        this.phase = "open";
      }
    } else if (this.phase === "closing") {
      if (this.spring.value <= 0.001 && !this.hasHandedOff) {
        this.hasHandedOff = true;
      }
      const minSettle = this.keepTriggerVisible ? 0.50 : 0.55;
      if (this.elapsedSec >= minSettle && this.spring.isResting(0.0008, 0.012)) {
        this.spring.snap(0);
        this.chevronSpring.snap(0);
        this.phase = "idle";
        this.lastPlatterRect = null;
        this.lastPlatterRadius = null;
        this.lastPushX = 0;
        this.lastPushY = 0;
        this.lastTriggerWidth = 1;
      }
    }
  }

  _computeCoreState(elapsed) {
    const rawValue = this.spring.value;
    const u = clamp(rawValue, 0, 1);
    const isClosing = this.phase === "closing";

    const tw = this.triggerRect.w;
    const th = this.triggerRect.h;
    const minSide = Math.min(tw, th);
    const finalDx = (this.restingRect.x + this.restingRect.w * 0.5) - (this.triggerRect.x + tw * 0.5);
    const finalDy = (this.restingRect.y + this.restingRect.h * 0.5) - (this.triggerRect.y + th * 0.5);
    const scaleDelta = computeScaleDelta(minSide, minSide, this.restingRect.w, this.restingRect.h);
    const amp = computeAdaptiveBackOutAmplitude(finalDx, finalDy);

    const pathT = isClosing ? u : backOut(u, amp);
    const sizeT = isClosing
      ? u * (0.62 + 0.38 * u)
      : (scaleDelta > 3 ? smootherStep(u) : (1 - Math.pow(1 - u, 2)));

    // Recoil & width springs:
    // - In "aligned" mode: full parallel ~183ms trigger catch recoil + width collapse/splash
    // - In "pulldown" mode: trigger stays anchored in place and bounces scale cleanly
    let triggerPushDx = 0;
    let triggerPushDy = 0;
    let triggerImpactScale = 1;

    if (this.keepTriggerVisible) {
      triggerImpactScale = isClosing
        ? computeCatchBounceScale(elapsed)
        : (this.phase === "opening" ? computePressBounceScale(elapsed) : 1);
    } else if (isClosing && this.closeStartProgress > 0.001) {
      const pulse = recoilPulse(elapsed) * this.closeStartProgress;
      const pureY = Math.abs(finalDy) > 1;
      const effDx = pureY ? 0 : finalDx;
      const effMag = pureY ? Math.abs(finalDy) : Math.hypot(finalDx, finalDy);
      const denom = effMag + MENU_RECOIL_HALF_TRAVEL_PX;
      triggerPushDx = -(MAX_RECOIL_PX * effDx / denom) * pulse;
      triggerPushDy = -(MAX_RECOIL_PX * finalDy / denom) * pulse;
      const travelMag = Math.hypot(finalDx, finalDy);
      const impactDepth = 0.025 + 0.015 * (travelMag / (travelMag + IMPACT_HALF_TRAVEL_PX));
      triggerImpactScale = clamp(1 - impactDepth * pulse, 0.92, 1.02);
    }

    let triggerWidthProgress;
    if (this.keepTriggerVisible || this.phase === "idle") {
      triggerWidthProgress = 1;
    } else if (isClosing) {
      const sWidth = stepResponse(elapsed, CLOSE_TRIGGER_W0, CLOSE_TRIGGER_ZETA);
      triggerWidthProgress = this.phaseStartTriggerWidth + (1 - this.phaseStartTriggerWidth) * sWidth;
    } else if (this.phase === "open") {
      triggerWidthProgress = 0;
    } else {
      const sWidth = stepResponse(elapsed, OPEN_TRIGGER_W0, OPEN_TRIGGER_ZETA);
      triggerWidthProgress = clamp(this.phaseStartTriggerWidth * (1 - sWidth), 0, 1);
    }

    const isPlatterActive = isClosing
      ? (!this.hasHandedOff && rawValue > 0.001)
      : (this.phase === "open" || (this.phase === "opening" && rawValue > 0.001));
    // Keep the closing droplet solid glass (1.0) all the way until it is 100% swallowed
    // inside solid Blob A, eliminating any semi-transparent circle flicker in both modes.
    const platterOpacity = isPlatterActive ? 1 : 0;

    const anchorScale = clamp(1 - u / 0.4, 0, 1);
    const blendAtten = scaleDelta <= 3 ? 1 : clamp(3 / scaleDelta, 0.35, 1);
    const openSep = Math.abs(pathT - sizeT);
    const openBlendFactor = clamp(openSep * 5.2 * blendAtten, 0, 1);

    return {
      rawValue,
      u,
      isClosing,
      finalDx,
      finalDy,
      scaleDelta,
      pathT,
      sizeT,
      triggerPushDx,
      triggerPushDy,
      triggerImpactScale,
      triggerWidthProgress,
      isPlatterActive,
      platterOpacity,
      anchorScale,
      openBlendFactor,
    };
  }

  _basePlatterGeometry(core) {
    const tw = this.triggerRect.w;
    const th = this.triggerRect.h;
    const minSide = Math.min(tw, th);
    const trigCx = this.triggerRect.x + tw * 0.5;
    const trigCy = this.triggerRect.y + th * 0.5;
    const originRect = {
      x: trigCx - minSide * 0.5,
      y: trigCy - minSide * 0.5,
      w: minSide,
      h: minSide,
    };

    const resDecay = (this.residualPushX !== 0 || this.residualPushY !== 0)
      ? Math.exp(-18 * this.elapsedSec)
      : 0;
    const pushDx = core.triggerPushDx + this.residualPushX * resDecay;
    const pushDy = core.triggerPushDy + this.residualPushY * resDecay;

    if (core.isClosing) {
      const geo = computeClosingTeardropGeometry({
        rawValue: core.rawValue,
        pathT: core.pathT,
        triggerRect: this.triggerRect,
        restingRect: this.restingRect,
        targetRadius: this.targetRadius,
        pushDx,
        pushDy,
        elapsedSec: this.elapsedSec,
        closeStartProgress: this.closeStartProgress,
        alignX: this.alignX,
      });
      return { rect: geo.rect, radius: geo.radius, anchorDriftX: 0, anchorDriftY: 0, pushDx, pushDy };
    }

    const openGeo = computeOpeningPlatterGeometry(
      originRect,
      this.restingRect,
      this.targetRadius,
      this.elapsedSec,
      this.openStartProgress,
    );
    const clampedP = clamp(openGeo.progress, 0, 1);
    const detachRelease = 1 - core.anchorScale * 0.65;
    // Fade anchor drift smoothly to exact 0 by 0.40s so handoff lands at 0.000px delta
    const driftFade = 1 - smoothstep01((this.elapsedSec - OPEN_OVERSHOOT_FADE_START) / OPEN_OVERSHOOT_FADE_DUR);
    const anchorDriftX = clamp(core.finalDx * (core.pathT - clampedP) * detachRelease, -14, 14) * driftFade;
    const anchorDriftY = clamp(core.finalDy * (core.pathT - clampedP) * detachRelease, -14, 14) * driftFade;
    return {
      rect: {
        x: openGeo.rect.x + anchorDriftX,
        y: openGeo.rect.y,
        w: openGeo.rect.w,
        h: openGeo.rect.h,
      },
      radius: openGeo.radius,
      anchorDriftX,
      anchorDriftY,
      pushDx,
      pushDy,
    };
  }

  sample(baseGooDistance = 28) {
    const core = this._computeCoreState(this.elapsedSec);
    const base = this._basePlatterGeometry(core);
    const tw = this.triggerRect.w;
    const th = this.triggerRect.h;
    const minSide = Math.min(tw, th);
    const trigCx = this.triggerRect.x + tw * 0.5;
    const trigCy = this.triggerRect.y + th * 0.5;

    this.lastPushX = base.pushDx;
    this.lastPushY = base.pushDy;
    this.lastTriggerWidth = core.triggerWidthProgress;

    const hasInterrupt =
      this.interruptDx !== 0 || this.interruptDy !== 0 ||
      this.interruptDw !== 0 || this.interruptDh !== 0 ||
      this.interruptDr !== 0 || this.reopenStartOpacity !== null;
    const intDecay = hasInterrupt ? Math.exp(-22 * this.elapsedSec) : 0;

    const curW = Math.max(1, base.rect.w + this.interruptDw * intDecay);
    const curH = Math.max(1, base.rect.h + this.interruptDh * intDecay);
    const curCx = base.rect.x + base.rect.w * 0.5 + this.interruptDx * intDecay;
    const curCy = base.rect.y + base.rect.h * 0.5 + this.interruptDy * intDecay;
    const curR = clamp(base.radius + this.interruptDr * intDecay, 0, Math.min(curW, curH) * 0.5);

    const platterRect = { x: curCx - curW * 0.5, y: curCy - curH * 0.5, w: curW, h: curH };
    if (core.isPlatterActive) {
      this.lastPlatterRect = platterRect;
      this.lastPlatterRadius = curR;
    } else {
      this.lastPlatterRect = null;
      this.lastPlatterRadius = null;
    }

    // Blob A (Trigger pill)
    let triggerRectNow;
    let blobAR;
    let showBlobA;
    let triggerContentOpacity;

    if (this.keepTriggerVisible || this.phase === "idle") {
      // Pull-down mode (and settled idle handoff in aligned mode!): trigger stays full-width
      // and full-opacity at triggerRect so aligned close handoff never collapses to a circle.
      const sc = this.phase === "idle" ? 1 : core.triggerImpactScale;
      const bw = Math.max(1, tw * sc);
      const bh = Math.max(1, th * sc);
      blobAR = Math.min(this.triggerRadius * sc, Math.min(bw, bh) * 0.5);
      triggerRectNow = { x: trigCx - bw * 0.5, y: trigCy - bh * 0.5, w: bw, h: bh };
      showBlobA = true;
      triggerContentOpacity = 1;
    } else {
      // Aligned mode: trigger contracts into the emerging aligned popover and splashes back on close
      const widthProgress = core.isClosing
        ? (core.isPlatterActive ? delayedCloseWidthProgress(core.triggerWidthProgress) : core.triggerWidthProgress)
        : core.triggerWidthProgress;
      const blobAWRaw = Math.max(1, lerp(minSide, tw, widthProgress));
      const blobAHRaw = Math.max(1, th);

      const openAnchorScale = tw > th * 1.15
        ? clamp(1 - (core.u - 0.25) / 0.35, 0, 1)
        : clamp(1 - core.u / 0.50, 0, 1);

      const closeBlobAGrow = core.isClosing
        ? (core.isPlatterActive
            ? computeCloseBlobAEmergence(platterRect, curR, trigCx + base.pushDx, trigCy + base.pushDy, core.rawValue, baseGooDistance)
            : 1.0)
        : 1.0;

      const blobAScale = core.isClosing
        ? core.triggerImpactScale * closeBlobAGrow
        : openAnchorScale;
      showBlobA = core.isClosing
        ? (core.isPlatterActive ? closeBlobAGrow > 0.001 : true)
        : openAnchorScale > 0.08;

      const blobAW = Math.max(1, blobAWRaw * blobAScale);
      const blobAH = Math.max(1, blobAHRaw * blobAScale);
      blobAR = Math.min(this.triggerRadius, Math.min(blobAW, blobAH) * 0.5);
      const blobACx = trigCx + base.pushDx + (core.isClosing ? 0 : base.anchorDriftX * (1 - openAnchorScale) * 0.5);
      const blobACy = trigCy + base.pushDy + (core.isClosing ? 0 : base.anchorDriftY * (1 - openAnchorScale) * 0.5);
      triggerRectNow = { x: blobACx - blobAW * 0.5, y: blobACy - blobAH * 0.5, w: blobAW, h: blobAH };

      if (core.isClosing) {
        triggerContentOpacity = core.isPlatterActive
          ? smoothstep01((widthProgress - 0.58) / 0.36) * smoothstep01((closeBlobAGrow - 0.55) / 0.45)
          : 1.0;
      } else {
        triggerContentOpacity = clamp(1 - core.u / 0.22, 0, 1);
      }
    }

    // Menu rows opacity and Gaussian blur (zero artificial UV corner distortion on blue :checked pill!)
    let contentOpacity;
    let contentBlur;

    if (core.isClosing) {
      const c = clamp(this.closeStartProgress, 0.05, 1);
      const normU = clamp(core.rawValue / c, 0, 1);
      // Dissolve rows completely before the collapsing glass droplet enters Blob A so the
      // blue :checked highlight never bleeds or flickers behind the trigger button.
      const cleanFade = smoothstep01((normU - 0.26) / 0.64);
      contentOpacity = core.isPlatterActive ? cleanFade * this.closeStartContentOpacity : 0;
      contentBlur = core.isPlatterActive
        ? Math.max(clamp(10 * (1 - normU), 0, 3.5), this.closeStartContentBlur)
        : 0;
    } else {
      const baseOp = Math.min(
        clamp((core.sizeT - 0.14) / 0.86, 0, 1),
        computeOpenContentOpacity(this.elapsedSec, this.openStartProgress),
      );
      // Keep option typography razor sharp during opening (zero blurry text!)
      contentOpacity = this.reopenStartOpacity !== null
        ? lerp(baseOp, this.reopenStartOpacity, intDecay)
        : baseOp;
      contentBlur = 0;
    }

    this.lastContentOpacity = contentOpacity;
    this.lastContentBlur = contentBlur;

    // Goo smooth-union distance:
    // Stretches a concave liquid bridge during launch and retracts cleanly before settle.
    let gooDistance = 0;
    if (showBlobA && core.isPlatterActive && baseGooDistance > 0) {
      if (core.isClosing) {
        gooDistance = computeCloseBlend(core.rawValue, baseGooDistance * 0.92);
      } else {
        const launchEnv = smoothstep01(core.u / 0.08) * (1 - smoothstep01((core.u - 0.36) / 0.34));
        const sepEnv = core.openBlendFactor * (1 - smoothstep01((core.u - 0.58) / 0.24));
        gooDistance = baseGooDistance * clamp(Math.max(launchEnv, sepEnv), 0, 1);
      }
    }

    // Dynamic Liquid Glass optical energy envelope:
    // Strictly 0 at exact rest endpoints (open t=0, open settle >=0.38s, close t=0, close settle)
    // so GPU <-> DOM handoff matches CSS backdrop-filter pixel-for-pixel, while ramping smoothly
    // to 1 during mid-flight bubble expansion, teardrop retraction, and Goo bridge stretching.
    let motionEnergyB = 0;
    let motionEnergyA = 0;
    if (this.phase === "opening") {
      const rampIn = smoothstep01(this.elapsedSec / 0.045);
      const rampOut = 1 - smoothstep01((this.elapsedSec - 0.24) / 0.14);
      motionEnergyB = clamp(rampIn * rampOut, 0, 1);
      // In pulldown mode keep Blob A's highlight identical to resting CSS (0);
      // only the goo neck itself picks up subtle liquid sheen via `neck` in GlassGoo.
      motionEnergyA = this.keepTriggerVisible ? 0 : motionEnergyB;
    } else if (this.phase === "closing") {
      const rampIn = smoothstep01(this.elapsedSec / 0.055);
      const rampOutB = core.isPlatterActive ? (1 - smoothstep01((0.06 - core.u) / 0.06)) : 0;
      motionEnergyB = clamp(rampIn * rampOutB, 0, 1);
      motionEnergyA = this.keepTriggerVisible
        ? 0
        : clamp(rampIn * (1 - smoothstep01((this.elapsedSec - 0.34) / 0.16)), 0, 1);
    }

    // Strict uniform scaling clamped to <= 1.0 so option pills keep crisp aspect ratios & radii
    const contentScale = this.restingRect.w > 0 ? clamp(curW / this.restingRect.w, 0.35, 1.0) : 1;

    return {
      phase: this.phase,
      rawValue: core.rawValue,
      elapsedSec: this.elapsedSec,
      showBlobA,
      isPlatterActive: core.isPlatterActive,
      trigger: {
        rect: triggerRectNow,
        radius: blobAR,
        glassAlpha: showBlobA ? 1 : 0,
        contentOpacity: triggerContentOpacity,
        impactScale: core.triggerImpactScale,
        widthProgress: core.triggerWidthProgress,
        motionEnergy: motionEnergyA,
        chevronAngle: this.chevronSpring.value,
      },
      platter: {
        rect: platterRect,
        radius: curR,
        glassAlpha: core.platterOpacity,
        contentOpacity,
        contentBlur,
        warpDisplacement: 0,
        warpBevel: 1,
        contentScale,
        anchorY: this.anchorY,
        motionEnergy: motionEnergyB,
      },
      gooDistance,
      pushDx: base.pushDx,
      pushDy: base.pushDy,
    };
  }
}
