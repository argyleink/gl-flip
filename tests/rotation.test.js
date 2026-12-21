import assert from "node:assert/strict";
import { test } from "node:test";
import { SpringRect } from "../src/core/Physics.js";
import { nearestTurn, netMatrix, TurnedFrame, turnedSize, turnOf, unrotatedBox } from "../src/core/Rotation.js";

const near = (actual, expected, eps = 1e-6) =>
  assert.ok(Math.abs(actual - expected) < eps, `${actual} is not ${expected}`);

// Just enough DOM for the style walk
globalThis.document = { documentElement: {} };
globalThis.getComputedStyle = (el) => ({
  rotate: "none", scale: "none", transform: "none", boxSizing: "border-box",
  width: `${el.w}px`, height: `${el.h}px`, ...el.css,
});
const node = (css, parentElement = null, w = 180, h = 90) =>
  ({ css, parentElement, w, h, offsetWidth: Math.round(w), offsetHeight: Math.round(h) });
const boundsFor = (w, h, angle) => {
  const b = turnedSize(w, h, angle);
  return { left: 100, top: 50, width: b.w, height: b.h };
};
const angleOf = (...chain) => turnOf(netMatrix(chain.reduce((parent, css) => node(css, parent), null)))?.angle;

test("net turn multiplies the transforms instead of adding angles", () => {
  near(angleOf({ rotate: "-4deg" }, { rotate: "17deg" }), 13);
  near(angleOf({ rotate: "z 0.25turn" }), 90);
  near(angleOf({ rotate: "0 0 -1 30deg" }), -30);
  near(angleOf({ transform: "matrix(0, 1, -1, 0, 0, 0)" }), 90);
  // A mirrored ancestor reverses the turns inside it
  near(angleOf({ scale: "-1 1" }, { rotate: "20deg" }), -20);
});

test("mirrors, 3D flips and shears are not turns", () => {
  near(angleOf({ transform: "matrix(-1, 0, 0, 1, 0, 0)" }), 0);
  near(angleOf({ rotate: "y 180deg" }), 0);
  near(angleOf({ transform: "matrix3d(-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, -1, 0, 0, 0, 0, 1)" }), 0);
  assert.equal(angleOf({ transform: "matrix(1, 0.4, 0, 1, 0, 0)" }), undefined);
});

test("unrotatedBox recovers uneven scales and fractional sizes", () => {
  const uneven = unrotatedBox(node({ rotate: "12deg", scale: "1.4 1" }), boundsFor(252, 90, 12));
  near(uneven.w, 252);
  near(uneven.h, 90);
  near(uneven.angle, 12);
  const fraction = unrotatedBox(node({ rotate: "8deg" }, null, 150.45, 70.5), boundsFor(150.45, 70.5, 8));
  near(fraction.w, 150.45);
  near(fraction.h, 70.5);
});

test("TurnedFrame reads a line of text upright", () => {
  for (const angle of [-30, 17, 45, 90, 135]) {
    const box = { x: 0, y: 0, w: 180, h: 90, angle };
    const root = boundsFor(180, 90, angle);
    // 80 x 16 at (10, 20) in the card, turned with it about the card's centre
    const rad = angle * Math.PI / 180;
    const dx = 10 + 40 - 90;
    const dy = 20 + 8 - 45;
    const b = turnedSize(80, 16, angle);
    const x = root.left + root.width / 2 + dx * Math.cos(rad) - dy * Math.sin(rad);
    const y = root.top + root.height / 2 + dx * Math.sin(rad) + dy * Math.cos(rad);
    const line = new TurnedFrame(root, box).line({ left: x - b.w / 2, top: y - b.h / 2, width: b.w, height: b.h }, 16);
    near(line.left, 10);
    near(line.top, 20);
    near(line.width, 80);
  }
});

test("a retarget across 180 degrees takes the short way round", () => {
  assert.equal(nearestTurn(-170, 170), 190);
  assert.equal(nearestTurn(10, 725), 730);
  assert.equal(nearestTurn(90, 0), 90);
  const spring = new SpringRect({ x: 0, y: 0, w: 10, h: 10, angle: 170 });
  spring.retarget({ x: 0, y: 0, w: 10, h: 10, angle: -170 });
  assert.equal(spring.angle.target, 190);
});
