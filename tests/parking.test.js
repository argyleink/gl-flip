import test from "node:test";
import assert from "node:assert/strict";

import { inheritedValue } from "../src/core/Parking.js";

const cs = { getPropertyValue: (p) => ({ "line-height": "20px", color: "red" })[p] };
const typed = (value) => ({ computedStyleMap: () => new Map([["line-height", value]]) });

test("inheritedValue keeps a unitless line-height as its ratio", () => {
  assert.equal(inheritedValue(typed({ unit: "number", value: 1.25 }), cs, "line-height"), "1.25");
  assert.equal(inheritedValue(typed({ unit: "number", value: 0 }), cs, "line-height"), "0");
});

test("inheritedValue tells a ratio from a length that resolves to the same px", () => {
  const ratio = inheritedValue(typed({ unit: "number", value: 2 }), cs, "line-height");
  const length = inheritedValue(typed({ unit: "px", value: 20 }), cs, "line-height");
  assert.equal(length, "20px");
  assert.notEqual(ratio, length);
});

test("inheritedValue falls back to the computed value", () => {
  assert.equal(inheritedValue(typed({ value: "normal" }), cs, "line-height"), "20px");
  assert.equal(inheritedValue({}, cs, "line-height"), "20px");
  assert.equal(inheritedValue({ computedStyleMap() { throw new Error("detached"); } }, cs, "line-height"), "20px");
  assert.equal(inheritedValue(typed({ unit: "number", value: 2 }), cs, "color"), "red");
});
