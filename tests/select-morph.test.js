import assert from "node:assert/strict";
import test from "node:test";
import {
  Ios27SelectMorph,
  computeCatchBounceScale,
  computeCloseBlobAEmergence,
  computePressBounceScale,
  recoilPulse,
} from "../playground/select/ios27-morph.js";

const triggerRect = { x: 200, y: 120, w: 180, h: 40 };
const downRestingRect = { x: 200, y: 170, w: 230, h: 260 };
const upRestingRect = { x: 200, y: 20, w: 230, h: 90 };
const alignedRestingRect = { x: 192, y: 80, w: 230, h: 240 };

function assertRectClose(actual, expected, eps = 0.05) {
  for (const k of ["x", "y", "w", "h"]) {
    assert.ok(
      Math.abs(actual[k] - expected[k]) < eps,
      `${k}: got ${actual[k]}, expected ${expected[k]}`,
    );
  }
}

test("pulldown mode: button stays full opacity with press/catch bounce and 0px handoff shifts", () => {
  const morph = new Ios27SelectMorph();
  morph.open({
    triggerRect,
    restingRect: downRestingRect,
    triggerRadius: 20,
    targetRadius: 28,
    keepTriggerVisible: true,
  });

  let minPressScale = 1;
  let maxPressScale = 1;
  let maxGooOpen = 0;
  let sawMidOpenChevron = false;

  for (let ms = 0; ms <= 460; ms += 10) {
    if (ms > 0) morph.step(0.01);
    const s = morph.sample(28);
    assert.equal(s.showBlobA, true, `Blob A hidden at open ${ms}ms`);
    assert.equal(s.trigger.glassAlpha, 1, `Blob A glass faded at open ${ms}ms`);
    assert.equal(s.trigger.contentOpacity, 1, `Blob A content faded at open ${ms}ms`);
    if (s.trigger.chevronAngle > 0.6 && s.trigger.chevronAngle < 2.5) sawMidOpenChevron = true;
    if (s.trigger.impactScale < minPressScale) minPressScale = s.trigger.impactScale;
    if (s.trigger.impactScale > maxPressScale) maxPressScale = s.trigger.impactScale;
    if (s.gooDistance > maxGooOpen) maxGooOpen = s.gooDistance;
    assert.ok(s.platter.contentScale <= 1.0, `contentScale exceeded 1.0: ${s.platter.contentScale}`);
    assert.equal(s.platter.warpDisplacement, 0);
    assert.equal(s.platter.contentBlur, 0);
  }

  assert.equal(morph.phase, "open");
  assert.equal(sawMidOpenChevron, true, "expected chevron to spin smoothly through mid-open angles");
  assert.ok(Math.abs(morph.sample(28).trigger.chevronAngle - Math.PI) < 0.01);
  assert.ok(minPressScale < 0.975, `expected tactile press dip < 0.975, got ${minPressScale}`);
  assert.ok(maxPressScale > 1.005, `expected tactile bounce > 1.005, got ${maxPressScale}`);
  assert.ok(maxGooOpen > 18, `expected strong goo bridge on open, got ${maxGooOpen}`);

  const openSettled = morph.sample(28);
  assertRectClose(openSettled.platter.rect, downRestingRect, 0.01);
  assertRectClose(openSettled.trigger.rect, triggerRect, 0.01);

  // Start close: Frame 0 MUST match downRestingRect to 0.00px (zero start-of-close shift!)
  morph.close({ triggerRect, restingRect: downRestingRect, keepTriggerVisible: true });
  const closeFrame0 = morph.sample(28);
  assertRectClose(closeFrame0.platter.rect, downRestingRect, 0.01);

  let minCatchScale = 1;
  let contentZeroBeforeVanish = false;
  for (let ms = 1; ms <= 560; ms++) {
    morph.step(0.001);
    const s = morph.sample(28);
    assert.equal(s.showBlobA, true);
    assert.equal(s.trigger.contentOpacity, 1);
    if (s.trigger.impactScale < minCatchScale) minCatchScale = s.trigger.impactScale;
    if (s.isPlatterActive && s.rawValue < 0.25 && s.platter.contentOpacity === 0) {
      contentZeroBeforeVanish = true;
    }
  }

  assert.equal(morph.phase, "idle");
  assert.ok(minCatchScale < 0.985, `expected catch bounce dip < 0.985, got ${minCatchScale}`);
  assert.equal(contentZeroBeforeVanish, true, "expected blue checked content faded out before merging into button");
});

test("upward-flipped and aligned menus start close at exact 0.00px delta to restingRect", () => {
  for (const [rest, keep] of [[upRestingRect, true], [alignedRestingRect, false]]) {
    const morph = new Ios27SelectMorph();
    morph.open({ triggerRect, restingRect: rest, triggerRadius: 20, targetRadius: 28, keepTriggerVisible: keep });
    for (let i = 0; i < 50; i++) morph.step(0.01);
    assert.equal(morph.phase, "open");
    assertRectClose(morph.sample(28).platter.rect, rest, 0.01);

    morph.close({ triggerRect, restingRect: rest, keepTriggerVisible: keep });
    assertRectClose(morph.sample(28).platter.rect, rest, 0.01);
  }
});

test("aligned mode preserves hide-trigger morph, ~183ms recoil, and +1.6% splash ~400ms", () => {
  const morph = new Ios27SelectMorph();
  morph.open({
    triggerRect,
    restingRect: downRestingRect,
    triggerRadius: 20,
    targetRadius: 28,
    keepTriggerVisible: false,
  });
  for (let i = 0; i < 50; i++) morph.step(0.01);
  assert.equal(morph.phase, "open");
  assert.equal(morph.sample(28).showBlobA, false);

  morph.close({ triggerRect, restingRect: downRestingRect, keepTriggerVisible: false });

  let vanishMs = null;
  let peakRecoilMag = 0;
  let peakRecoilMs = 0;
  let peakSplash = 0;
  let peakSplashMs = 0;

  for (let ms = 1; ms <= 600; ms++) {
    morph.step(0.001);
    const s = morph.sample(28);
    if (vanishMs === null && !s.isPlatterActive) vanishMs = ms;
    const rec = Math.abs(s.pushDy);
    if (rec > peakRecoilMag) { peakRecoilMag = rec; peakRecoilMs = ms; }
    if (s.trigger.widthProgress > peakSplash) { peakSplash = s.trigger.widthProgress; peakSplashMs = ms; }
  }

  assert.equal(morph.phase, "idle");
  // Sampling after resting in idle (during close handoff dissolve) MUST return full triggerRect
  // with zero platter and widthProgress === 1 (never collapsing into a 40x40 circle!).
  const idleSample = morph.sample(28);
  assert.equal(idleSample.isPlatterActive, false);
  assert.equal(idleSample.showBlobA, true);
  assert.equal(idleSample.trigger.widthProgress, 1);
  assert.equal(idleSample.trigger.contentOpacity, 1);
  assertRectClose(idleSample.trigger.rect, triggerRect, 0.01);
  assert.ok(vanishMs >= 240 && vanishMs <= 310, `expected platter vanish ~283ms, got ${vanishMs}ms`);
  assert.ok(peakRecoilMs >= 170 && peakRecoilMs <= 195, `expected recoil peak ~183ms, got ${peakRecoilMs}ms`);
  assert.ok(peakRecoilMag >= 14 && peakRecoilMag <= 18, `expected menu recoil ~16-17px, got ${peakRecoilMag}`);
  assert.ok(peakSplash >= 1.012 && peakSplash <= 1.022, `expected +1.6% splash, got ${peakSplash}`);
  assert.ok(peakSplashMs >= 370 && peakSplashMs <= 430, `expected splash peak ~400ms, got ${peakSplashMs}ms`);
});

test("bounce and recoil helper curves settle cleanly to rest", () => {
  assert.equal(computePressBounceScale(0), 1);
  assert.equal(computePressBounceScale(0.45), 1);
  assert.equal(computeCatchBounceScale(0), 1);
  assert.equal(computeCatchBounceScale(0.55), 1);
  assert.ok(recoilPulse(0.183) > 0.98);
});

test("gap-gated Blob A emergence stays 0 far away and emerges inside bridge reach", () => {
  assert.equal(computeCloseBlobAEmergence({ x: 200, y: 320, w: 120, h: 120 }, 40, 260, 140, 0.30, 28), 0);
  assert.ok(computeCloseBlobAEmergence({ x: 210, y: 150, w: 90, h: 90 }, 38, 255, 140, 0.25, 28) > 0.8);
});

test("mid-flight open -> close and close -> open reversals maintain C0 continuity", () => {
  const morph = new Ios27SelectMorph();
  morph.open({ triggerRect, restingRect: downRestingRect, triggerRadius: 20, targetRadius: 28, keepTriggerVisible: true });
  for (let i = 0; i < 14; i++) morph.step(0.01);
  const beforeClose = morph.sample(28);

  morph.close({ triggerRect, restingRect: downRestingRect, keepTriggerVisible: true });
  assertRectClose(morph.sample(28).platter.rect, beforeClose.platter.rect, 0.5);

  for (let i = 0; i < 10; i++) morph.step(0.01);
  const beforeReopen = morph.sample(28);
  morph.open({ triggerRect, restingRect: downRestingRect, triggerRadius: 20, targetRadius: 28, keepTriggerVisible: true });
  assertRectClose(morph.sample(28).platter.rect, beforeReopen.platter.rect, 0.5);
});
