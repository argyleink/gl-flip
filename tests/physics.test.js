import assert from "node:assert/strict";
import test from "node:test";
import { PHYSICS_PRESETS, Spring, SpringRect, VelocityTracker } from "../src/core/Physics.js";

const start = { x: 20, y: 60, w: 50, h: 70, radius: 10 };
const end = { x: -40, y: 200, w: 110, h: 40, radius: 999 };
const axes = ["x", "y", "w", "h", "radius", "mix", "magX", "magY"];

function close(actual, expected) {
  assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} vs ${expected}`);
}

test("a pause before release cancels momentum without slowing a fresh flick", () => {
  const tracker = new VelocityTracker(50);
  tracker.add(0, 0, 100);
  tracker.add(40, -20, 120);
  const flick = { vx: 2000, vy: -1000 };
  assert.deepEqual(tracker.getVelocity(), flick);
  assert.deepEqual(tracker.getVelocity(130), flick);
  assert.deepEqual(tracker.getVelocity(171), { vx: 0, vy: 0 });
});

test("one full step matches two half steps across presets and interruptions", () => {
  for (const config of Object.values(PHYSICS_PRESETS)) {
    const full = new SpringRect(start, config);
    const half = new SpringRect(start, config);
    for (const rect of [full, half]) {
      rect.retarget(end, 20, -30);
      rect.mix.snap(0);
      rect.mix.retarget(1);
      rect.magX.retarget(7);
      rect.magY.retarget(-8);
    }
    for (const dt of [1 / 60, 1 / 120, 0.019, 0.033, 1 / 60]) {
      full.step(dt);
      half.step(dt / 2);
      half.step(dt / 2);
      for (const key of axes) {
        close(full[key].value, half[key].value);
        close(full[key].velocity, half[key].velocity);
      }
      if (dt === 0.019) {
        full.retarget(start, -60, 10);
        half.retarget(start, -60, 10);
      }
    }
  }
});

test("a shared partial update preserves each spring's stiffness and mass", () => {
  const configs = [{ stiffness: 4 }, { stiffness: 0 }, { stiffness: 12, mass: 2 }];
  const springs = configs.map(config => new Spring(0, config));
  const update = { damping: 4 };
  for (const damping of [4, 12, 0]) {
    update.damping = damping;
    for (const spring of springs) spring.setConfig(update);
    for (const [i, spring] of springs.entries()) {
      const reference = new Spring(0, { ...configs[i], damping });
      for (const s of [reference, spring]) {
        s.snap(0);
        s.retarget(30, 20);
        s.step(1 / 60);
      }
      assert.equal(spring.value, reference.value);
      assert.equal(spring.velocity, reference.velocity);
    }
  }
});

test("identical axes share phase calculations until the timestep changes", t => {
  const config = { ...PHYSICS_PRESETS.fluid };
  const cards = Array.from({ length: 12 }, () => new SpringRect(start, config));
  const cos = t.mock.method(Math, "cos");
  for (const card of cards) {
    card.retarget(end);
    card.step(1 / 60);
  }
  assert.equal(cos.mock.callCount(), 1);
  for (const card of cards) card.step(1 / 120);
  assert.equal(cos.mock.callCount(), 2);
});

test("Spring.reach() bounds every later excursion from the target", () => {
  for (const name of ["snappy", "bouncy", "whip", "heavy", "fluid"]) {
    const s = new Spring(0, PHYSICS_PRESETS[name]);
    s.target = 400;
    s.velocity = -2500; // thrown the wrong way first, then pulled to the target
    let bound = s.reach();
    for (let i = 0; i < 240; i++) {
      s.step(1 / 60);
      const away = Math.abs(s.value - s.target);
      assert.ok(away <= bound + 1e-6, `${name} frame ${i}: ${away} > ${bound}`);
      const next = s.reach();
      assert.ok(next <= bound + 1e-6, `${name} frame ${i}: reach grew ${bound} -> ${next}`);
      bound = next;
    }
    assert.ok(bound < 0.5, `${name} settles inside its reach`);
  }
  const rest = new Spring(12, PHYSICS_PRESETS.snappy);
  assert.equal(rest.reach(), 0);
});

test("a resting rect stays within a fifth of a pixel and rests without a sub-pixel tail", () => {
  for (const [name, config] of Object.entries(PHYSICS_PRESETS)) {
    if (name === "debugSlow") continue;
    const rect = new SpringRect(start, config);
    rect.retarget({ ...end, radius: start.radius }, 400, -300);
    let frames = 0;
    let lastVisible = 0;
    while (!rect.isResting() && frames < 2000) {
      rect.step(1 / 60);
      frames++;
      const off = Math.max(...["x", "y", "w", "h"].map((k) => Math.abs(rect[k].value - rect[k].target)));
      if (off >= 0.5) lastVisible = frames;
    }
    assert.ok(frames < 2000, `${name} never rested`);
    // Rest comes soon after the last half-pixel of travel, not after a long wobble
    assert.ok(frames - lastVisible <= 19, `${name}: ${frames - lastVisible} sub-pixel frames`);
    // Left running (no snap), it never strays a fifth of a pixel again
    for (let i = 0; i < 240; i++) {
      rect.step(1 / 60);
      for (const k of ["x", "y", "w", "h"]) assert.ok(Math.abs(rect[k].value - rect[k].target) < 0.2, `${name}.${k}`);
    }
  }
});

test("per-corner radii spring from one shape to the other and rest with the box", () => {
  const bubble = [18, 18, 4, 18];
  const joined = [18, 4, 4, 18];
  const rect = new SpringRect({ ...start, radius: 18, corners: bubble }, PHYSICS_PRESETS.snappy);
  assert.deepEqual(rect.current.corners, bubble);
  rect.retarget({ ...end, radius: 18, corners: joined });
  rect.step(1 / 60);
  const mid = rect.current.corners[1];
  assert.ok(mid < 18 && mid > 4, `top-right corner in flight: ${mid}`);
  assert.equal(rect.current.corners[0], 18);
  for (let i = 0; i < 600 && !rect.geometryResting(); i++) rect.step(1 / 60);
  assert.ok(rect.geometryResting());
  rect.snapRadii();
  assert.deepEqual(rect.current.corners, joined);
  // A uniform target folds all four corners back to the radius
  rect.retarget({ ...start, radius: 10, corners: null });
  for (let i = 0; i < 600 && !rect.geometryResting(); i++) rect.step(1 / 60);
  rect.snapRadii();
  assert.deepEqual(rect.current.corners, [10, 10, 10, 10]);
  // A uniform rect grows corner springs mid-flight, starting from its radius
  const chip = new SpringRect({ ...start, radius: 17 }, PHYSICS_PRESETS.snappy);
  chip.retarget({ ...end, radius: 18, corners: [18, 5, 18, 18] });
  assert.deepEqual(chip.current.corners, [17, 17, 17, 17]);
  for (let i = 0; i < 600 && !chip.geometryResting(); i++) chip.step(1 / 60);
  chip.snapRadii();
  assert.deepEqual(chip.current.corners, [18, 5, 18, 18]);
  // A uniform flight never grows corner springs
  assert.equal(new SpringRect(start).corners, null);
});

test("a pill and an unequal shape morph through every radius between them", () => {
  const box = { x: 0, y: 0, w: 100, h: 36 };
  // An interrupted pill still carries its raw CSS radius (999px)
  const pill = new SpringRect({ ...box, radius: 18 }, PHYSICS_PRESETS.fluid);
  pill.radius.snap(999);
  pill.retarget({ ...box, x: 200, radius: 18, corners: [18, 5, 18, 18] });
  for (let i = 0; i < 90; i++) {
    pill.step(1 / 60);
    const [tl, tr] = pill.current.corners;
    assert.ok(tl > 17.5, `top-left stays round: ${tl}`);
    assert.ok(tr > 3, `top-right never goes square: ${tr}`);
  }
  const joined = new SpringRect({ ...box, radius: 18, corners: [18, 5, 18, 18] }, PHYSICS_PRESETS.fluid);
  joined.retarget({ ...box, x: 200, radius: 999, corners: null });
  joined.step(1 / 60);
  assert.ok(joined.current.corners[1] < 8, `no snap to a pill: ${joined.current.corners[1]}`);
});
