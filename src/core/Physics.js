/**
 * Physics.js
 * Damped Harmonic Oscillator (Spring) solver with:
 * - Fixed-timestep sub-stepping (<= 8ms) for unconditional stability at any refresh rate
 * - Momentum-carrying retargeting
 * - Independent X/Y spring configs (curved "swoop" trajectories)
 * - 0.1x Slow-Motion Debug preset (timeScale)
 * - Pointer velocity tracking for flick/throw gestures
 */

export const PHYSICS_PRESETS = {
  snappy:    { stiffness: 290, damping: 26, mass: 1.0, timeScale: 1.0 },
  fluid:     { stiffness: 155, damping: 17, mass: 1.0, timeScale: 1.0 },
  bouncy:    { stiffness: 220, damping: 11, mass: 1.0, timeScale: 1.0 },
  heavy:     { stiffness: 115, damping: 19, mass: 1.8, timeScale: 1.0 },
  whip:      { stiffness: 360, damping: 20, mass: 0.8, timeScale: 1.0 },
  swoop:     {
    x: { stiffness: 190, damping: 16, mass: 0.9 },
    y: { stiffness: 95,  damping: 15, mass: 1.35 },
    w: { stiffness: 160, damping: 18, mass: 1.0 },
    h: { stiffness: 160, damping: 18, mass: 1.0 },
    timeScale: 1.0,
  },
  debugSlow: { stiffness: 110, damping: 16, mass: 1.6, timeScale: 0.1 },
  reduced:   { stiffness: 650, damping: 54, mass: 1.0, timeScale: 1.0 },
};

const MAX_SUBSTEP = 0.008; // 8ms max integration step

export class Spring {
  constructor(initial = 0, config = PHYSICS_PRESETS.fluid) {
    this.value = initial;
    this.target = initial;
    this.velocity = 0;
    this.stiffness = config.stiffness ?? 155;
    this.damping = config.damping ?? 17;
    this.mass = Math.max(0.05, config.mass ?? 1.0);
  }

  setConfig(config) {
    if (!config) return;
    if (config.stiffness !== undefined) this.stiffness = config.stiffness;
    if (config.damping !== undefined) this.damping = config.damping;
    if (config.mass !== undefined) this.mass = Math.max(0.05, config.mass);
  }

  retarget(newTarget, impulseVelocity = 0) {
    this.target = newTarget;
    this.velocity += impulseVelocity;
  }

  shift(delta) {
    this.value += delta;
    this.target += delta;
  }

  snap(val) {
    this.value = val;
    this.target = val;
    this.velocity = 0;
  }

  step(dt) {
    let remaining = dt;
    while (remaining > 0) {
      const h = remaining > MAX_SUBSTEP ? MAX_SUBSTEP : remaining;
      const force = -this.stiffness * (this.value - this.target) - this.damping * this.velocity;
      const accel = force / this.mass;
      this.velocity += accel * h;
      this.value += this.velocity * h;
      remaining -= h;
    }
    return this.value;
  }

  isResting(epsilon = 0.05) {
    return (
      Math.abs(this.value - this.target) < epsilon &&
      Math.abs(this.velocity) < epsilon * 2
    );
  }
}

export class SpringRect {
  constructor(rect, config = PHYSICS_PRESETS.fluid) {
    this.timeScale = config.timeScale ?? 1.0;
    this.x = new Spring(rect.x, config.x || config);
    this.y = new Spring(rect.y, config.y || config);
    this.w = new Spring(rect.w, config.w || config);
    this.h = new Spring(rect.h, config.h || config);
    this.radius = new Spring(rect.radius ?? 0, config.w || config);
    this.mix = new Spring(1, { stiffness: 130, damping: 19, mass: 1 });
    this.magX = new Spring(0, { stiffness: 210, damping: 18, mass: 1 });
    this.magY = new Spring(0, { stiffness: 210, damping: 18, mass: 1 });
  }

  setConfig(config) {
    if (!config) return;
    this.timeScale = config.timeScale ?? 1.0;
    this.x.setConfig(config.x || config);
    this.y.setConfig(config.y || config);
    this.w.setConfig(config.w || config);
    this.h.setConfig(config.h || config);
    this.radius.setConfig(config.w || config);
  }

  retarget(rect, vx = 0, vy = 0) {
    this.x.retarget(rect.x, vx);
    this.y.retarget(rect.y, vy);
    this.w.retarget(rect.w);
    this.h.retarget(rect.h);
    if (rect.radius !== undefined) this.radius.retarget(rect.radius);
  }

  shiftPosition(dx, dy) {
    if (dx !== 0) this.x.shift(dx);
    if (dy !== 0) this.y.shift(dy);
  }

  step(dt) {
    const scaledDt = dt * this.timeScale;
    this.x.step(scaledDt);
    this.y.step(scaledDt);
    this.w.step(scaledDt);
    this.h.step(scaledDt);
    this.radius.step(scaledDt);
    this.mix.step(scaledDt);
    this.magX.step(scaledDt);
    this.magY.step(scaledDt);
  }

  isResting() {
    return (
      this.x.isResting(0.12) &&
      this.y.isResting(0.12) &&
      this.w.isResting(0.12) &&
      this.h.isResting(0.12) &&
      this.radius.isResting(0.15) &&
      this.mix.isResting(0.005) &&
      this.magX.isResting(0.08) &&
      this.magY.isResting(0.08)
    );
  }

  get current() {
    return {
      x: this.x.value + this.magX.value,
      y: this.y.value + this.magY.value,
      w: Math.max(1, this.w.value),
      h: Math.max(1, this.h.value),
      radius: Math.max(0, this.radius.value),
    };
  }

  get velocity() {
    return {
      vx: this.x.velocity + this.magX.velocity,
      vy: this.y.velocity + this.magY.velocity,
    };
  }
}

export class VelocityTracker {
  constructor(windowMs = 90) {
    this.windowMs = windowMs;
    this.samples = [];
  }

  reset() {
    this.samples.length = 0;
  }

  add(x, y, time = performance.now()) {
    this.samples.push({ x, y, time });
    const cutoff = time - this.windowMs;
    while (this.samples.length > 2 && this.samples[0].time < cutoff) {
      this.samples.shift();
    }
  }

  getVelocity() {
    if (this.samples.length < 2) return { vx: 0, vy: 0 };
    const first = this.samples[0];
    const last = this.samples[this.samples.length - 1];
    const dt = (last.time - first.time) / 1000;
    if (dt < 0.001) return { vx: 0, vy: 0 };
    return {
      vx: Math.max(-4500, Math.min(4500, (last.x - first.x) / dt)),
      vy: Math.max(-4500, Math.min(4500, (last.y - first.y) / dt)),
    };
  }
}
