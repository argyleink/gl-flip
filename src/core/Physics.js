/**
 * Physics.js
 * Exact analytical Damped Harmonic Oscillator (Spring) solver with:
 * - Closed-form integration for framerate-independent motion (60Hz / 120Hz ProMotion)
 * - Momentum-carrying retargeting
 * - Independent X/Y spring configs (curved "swoop" trajectories)
 * - Smooth effect-intensity envelope for snap-free handoff on start & rest
 * - 0.1x Slow-Motion Debug preset (timeScale)
 * - Pointer velocity tracking for flick/throw gestures
 */

import { nearestTurn } from "./Rotation.js";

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

function smoothstep(edge0, edge1, x) {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

// Springs with the same config share the costly part of the analytical step.
// Keep only the last exact timestep. Positions and velocities stay per spring.
const coefficients = new WeakMap();
const MIX = { stiffness: 185, damping: 23, mass: 1 };
const MAGNET = { stiffness: 210, damping: 18, mass: 1 };
// Max distance (CSS px) a resting SpringRect may still stray from its target
const REST_REACH = 0.2;
// Springs without stiffness have no energy bound: keep the old threshold pair
const settled = (s) => (s.stiffness > 0 ? s.reach() < REST_REACH : s.isResting(0.14, 1.0));

function coefficientsFor(config, k, c, m) {
  const cached = coefficients.get(config);
  // setConfig accepts partial changes and callers can mutate a config in place.
  if (cached && cached.k === k && cached.c === c && cached.m === m) return cached;

  const s = { k, c, m, dt: NaN, mode: 0, decay: 0, cos: 0, sin: 0 };
  if (k === 0) {
    s.cm = c / m;
    s.mc = c > 0 ? m / c : 0;
  } else {
    const w0 = Math.sqrt(k / m);
    const zeta = c / (2 * Math.sqrt(k * m));
    if (zeta < 1 - 1e-5) {
      s.mode = 1; // underdamped
      s.zw = zeta * w0;
      s.wd = w0 * Math.sqrt(1 - zeta * zeta);
      s.invWd = 1 / s.wd;
    } else if (zeta > 1 + 1e-5) {
      const sqrtTerm = Math.sqrt(zeta * zeta - 1);
      s.mode = 2; // overdamped
      s.r1 = -w0 * (zeta - sqrtTerm);
      s.r2 = -w0 * (zeta + sqrtTerm);
      s.invDr = 1 / (s.r1 - s.r2);
      s.e1 = s.e2 = 0;
    } else {
      s.mode = 3; // critically damped
      s.w0 = w0;
    }
  }
  if (typeof config === "object") coefficients.set(config, s);
  return s;
}

export class Spring {
  constructor(initial = 0, config = PHYSICS_PRESETS.fluid) {
    this.value = initial;
    this.target = initial;
    this.velocity = 0;
    this.stiffness = config.stiffness ?? 155;
    this.damping = config.damping ?? 17;
    this.mass = Math.max(0.05, config.mass ?? 1.0);
    this._updateCoeffs(config);
  }

  _updateCoeffs(config) {
    this._coeffs = coefficientsFor(config, Math.max(0, this.stiffness), Math.max(0, this.damping), this.mass);
  }

  setConfig(config) {
    if (!config) return;
    let changed = false;
    if (config.stiffness !== undefined && config.stiffness !== this.stiffness) {
      this.stiffness = config.stiffness;
      changed = true;
    }
    if (config.damping !== undefined && config.damping !== this.damping) {
      this.damping = config.damping;
      changed = true;
    }
    if (config.mass !== undefined) {
      const m = Math.max(0.05, config.mass);
      if (m !== this.mass) {
        this.mass = m;
        changed = true;
      }
    }
    if (changed) this._updateCoeffs(config);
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
    if (dt <= 0) return this.value;
    const u0 = this.value - this.target;
    const v0 = this.velocity;
    if (u0 === 0 && v0 === 0) return this.value;

    const s = this._coeffs;
    let u;
    let v;
    if (s.mode === 1) {
      const { wd, zw } = s;
      if (s.dt !== dt) {
        s.dt = dt;
        s.decay = Math.exp(-zw * dt);
        s.cos = Math.cos(wd * dt);
        s.sin = Math.sin(wd * dt);
      }
      const { decay, cos, sin } = s;
      const b = (v0 + zw * u0) * s.invWd;
      u = decay * (u0 * cos + b * sin);
      v = decay * ((b * wd - u0 * zw) * cos - (u0 * wd + b * zw) * sin);
    } else if (s.mode === 2) {
      const { r1, r2 } = s;
      if (s.dt !== dt) {
        s.dt = dt;
        s.e1 = Math.exp(r1 * dt);
        s.e2 = Math.exp(r2 * dt);
      }
      const c1 = (v0 - r2 * u0) * s.invDr;
      const c2 = u0 - c1;
      u = c1 * s.e1 + c2 * s.e2;
      v = c1 * r1 * s.e1 + c2 * r2 * s.e2;
    } else if (s.mode === 3) {
      const w0 = s.w0;
      if (s.dt !== dt) {
        s.dt = dt;
        s.decay = Math.exp(-w0 * dt);
      }
      const b = v0 + w0 * u0;
      u = s.decay * (u0 + b * dt);
      v = s.decay * (v0 - b * w0 * dt);
    } else {
      if (s.c === 0) {
        this.value += v0 * dt;
      } else {
        if (s.dt !== dt) {
          s.dt = dt;
          s.decay = Math.exp(-s.cm * dt);
        }
        this.value += v0 * s.mc * (1 - s.decay);
        this.velocity = v0 * s.decay;
      }
      return this.value;
    }

    this.value = this.target + u;
    this.velocity = v;
    return this.value;
  }

  /**
   * Upper bound on how far the value can still stray from its target. A damped
   * spring never gains energy, so |value - target| stays within the amplitude
   * its current energy allows: sqrt(u^2 + m v^2 / k).
   */
  reach() {
    const u = this.value - this.target;
    if (this.stiffness <= 0) return u === 0 && this.velocity === 0 ? 0 : Infinity;
    return Math.sqrt(u * u + (this.mass * this.velocity * this.velocity) / this.stiffness);
  }

  isResting(posEpsilon = 0.08, velEpsilon = 0.6) {
    return (
      Math.abs(this.value - this.target) < posEpsilon &&
      Math.abs(this.velocity) < velEpsilon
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
    // Per-corner radii [tl, tr, br, bl], only while either end of the flight
    // has unequal corners (chat bubbles, sheets, tabs). null = use radius.
    this.corners = null;
    this._cornerCfg = config.w || config;
    // Degrees about the box centre (rotated elements and rotated ancestors)
    this.angle = new Spring(rect.angle ?? 0, config.w || config);
    this.mix = new Spring(1, MIX);
    this.magX = new Spring(0, MAGNET);
    this.magY = new Spring(0, MAGNET);
    // Smooth [0..1] shader effect envelope: starts at 0 for snap-free entry and decays to 0 before rest
    this.effect = 0;
    this._cur = { x: rect.x, y: rect.y, w: Math.max(1, rect.w), h: Math.max(1, rect.h), radius: Math.max(0, rect.radius ?? 0), corners: null, angle: rect.angle ?? 0 };
    if (rect.corners) this._setCorners(rect.corners, true);
    this._vel = { vx: 0, vy: 0 };
  }

  setConfig(config) {
    if (!config) return;
    this.timeScale = config.timeScale ?? 1.0;
    this.x.setConfig(config.x || config);
    this.y.setConfig(config.y || config);
    this.w.setConfig(config.w || config);
    this.h.setConfig(config.h || config);
    this.radius.setConfig(config.w || config);
    this.angle.setConfig(config.w || config);
    this._cornerCfg = config.w || config;
    if (this.corners) for (const c of this.corners) c.setConfig(this._cornerCfg);
  }

  _setCorners(target, snap = false) {
    if (!this.corners) {
      // From the radius as drawn: a pill's raw 999px would overshoot to 0
      const r = this.current.radius;
      this.corners = [0, 1, 2, 3].map((i) => new Spring(snap ? target[i] : r, this._cornerCfg));
      this._cur.corners = [0, 0, 0, 0];
    }
    for (let i = 0; i < 4; i++) {
      if (snap) this.corners[i].snap(target[i]);
      else this.corners[i].retarget(target[i]);
    }
  }

  /**
   * Target radius plus optional per-corner radii. `corners` undefined leaves
   * the corners alone; null means all four follow `radius`.
   */
  setRadiusTarget(radius, corners) {
    if (radius !== undefined) this.radius.retarget(radius);
    if (corners === undefined) return;
    if (corners) this._setCorners(corners);
    else if (this.corners) {
      // Same for the way back: springing to a raw 999px would snap to a pill
      const r = Math.min(this.radius.target, this.w.target * 0.5, this.h.target * 0.5);
      this._setCorners([r, r, r, r]);
    }
  }

  snapRadii() {
    this.radius.snap(this.radius.target);
    if (this.corners) for (const c of this.corners) c.snap(c.target);
  }

  retarget(rect, vx = 0, vy = 0) {
    this.x.retarget(rect.x, vx);
    this.y.retarget(rect.y, vy);
    this.w.retarget(rect.w);
    this.h.retarget(rect.h);
    this.setRadiusTarget(rect.radius, rect.corners);
    if (rect.angle !== undefined) this.angle.retarget(nearestTurn(rect.angle, this.angle.value));
  }

  shiftPosition(dx, dy) {
    if (dx !== 0) this.x.shift(dx);
    if (dy !== 0) this.y.shift(dy);
  }

  step(dt, { keepEffect = false } = {}) {
    if (dt <= 0) return;
    const scaledDt = dt * this.timeScale;
    this.x.step(scaledDt);
    this.y.step(scaledDt);
    this.w.step(scaledDt);
    this.h.step(scaledDt);
    this.radius.step(scaledDt);
    if (this.corners) for (const c of this.corners) c.step(scaledDt);
    this.angle.step(scaledDt);
    this.mix.step(scaledDt);
    this.magX.step(scaledDt);
    this.magY.step(scaledDt);

    let targetEffect = 1;
    if (!keepEffect) {
      const speed =
        Math.hypot(this.x.velocity + this.magX.velocity, this.y.velocity + this.magY.velocity) +
        Math.abs(this.w.velocity) +
        Math.abs(this.h.velocity);
      const disp = Math.max(
        Math.abs(this.x.value - this.x.target) + Math.abs(this.magX.value - this.magX.target),
        Math.abs(this.y.value - this.y.target) + Math.abs(this.magY.value - this.magY.target),
        Math.abs(this.w.value - this.w.target),
        Math.abs(this.h.value - this.h.target),
        Math.abs(this.angle.value - this.angle.target)
      );
      const mixVal = Math.max(0, Math.min(1, this.mix.value));
      const morphArc = Math.sin(mixVal * Math.PI);
      const energy = Math.max(speed / 160, disp / 20, morphArc * 2.0);
      targetEffect = smoothstep(0.06, 0.5, energy);
    }

    const rate = targetEffect > this.effect ? 32 : 22;
    const alpha = 1 - Math.exp(-rate * scaledDt);
    this.effect += (targetEffect - this.effect) * alpha;
    if (targetEffect === 0 && this.effect < 0.005) this.effect = 0;
    else if (targetEffect === 1 && this.effect > 0.996) this.effect = 1;
  }

  /**
   * Box and radius rest once their remaining energy can't carry them
   * REST_REACH px from the target. A position + velocity threshold pair kept
   * underdamped springs rendering an invisible sub-pixel wobble until a
   * turning point happened to dip under both.
   */
  geometryResting() {
    return (
      settled(this.x) &&
      settled(this.y) &&
      settled(this.w) &&
      settled(this.h) &&
      settled(this.radius) &&
      settled(this.angle) &&
      (!this.corners || this.corners.every(settled))
    );
  }

  isResting(keepEffect = false) {
    return (
      this.geometryResting() &&
      this.mix.isResting(0.008, 0.05) &&
      this.magX.isResting(0.08, 0.8) &&
      this.magY.isResting(0.08, 0.8) &&
      (keepEffect || this.effect < 0.006)
    );
  }

  get current() {
    const c = this._cur;
    c.x = this.x.value + this.magX.value;
    c.y = this.y.value + this.magY.value;
    c.w = this.w.value > 1 ? this.w.value : 1;
    c.h = this.h.value > 1 ? this.h.value : 1;
    // Resolve oversized CSS radii (e.g. 999px pills) against the current
    // bounds. Clamping each endpoint first loses the radius at mid-flight.
    c.radius = Math.max(0, Math.min(this.radius.value, c.w * 0.5, c.h * 0.5));
    if (this.corners) {
      const cap = Math.min(c.w, c.h) * 0.5;
      for (let i = 0; i < 4; i++) c.corners[i] = Math.max(0, Math.min(this.corners[i].value, cap));
    }
    c.angle = this.angle.value;
    return c;
  }

  get velocity() {
    const v = this._vel;
    v.vx = this.x.velocity + this.magX.velocity;
    v.vy = this.y.velocity + this.magY.velocity;
    return v;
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

  // A held pointer sends no moves. Check the release time without adding a
  // stationary sample that would slow down a fresh flick.
  getVelocity(time) {
    if (this.samples.length < 2) return { vx: 0, vy: 0 };
    const first = this.samples[0];
    const last = this.samples[this.samples.length - 1];
    if (time !== undefined && time - last.time > this.windowMs) return { vx: 0, vy: 0 };
    const dt = (last.time - first.time) / 1000;
    if (dt < 0.001) return { vx: 0, vy: 0 };
    return {
      vx: Math.max(-4500, Math.min(4500, (last.x - first.x) / dt)),
      vy: Math.max(-4500, Math.min(4500, (last.y - first.y) / dt)),
    };
  }
}
