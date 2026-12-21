import { test } from "node:test";
import assert from "node:assert/strict";
import { clampShift } from "../src/core/Scroll.js";

test("a page that got shorter reports how far its scroll was clamped", () => {
  assert.equal(clampShift(2000, 1500, 1500), -500);
  assert.equal(clampShift(2000, 1499.5, 1500), -500.5); // fractional scroll, rounded limit
  assert.equal(clampShift(300, 0, 0), -300); // nothing left to scroll
  assert.equal(clampShift(-400, -100, 100), 300); // RTL: scrollX runs negative
});

test("a scroll the author made is not a clamp", () => {
  assert.equal(clampShift(600, 0, 2100), 0); // scrollTo(0, 0)
  assert.equal(clampShift(0, 600, 600), 0); // scroll restored, all the way down
  assert.equal(clampShift(600, 600, 2100), 0);
});
