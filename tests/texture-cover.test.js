import test from "node:test";
import assert from "node:assert/strict";
import { TexturePool } from "../src/core/TexturePool.js";

const el = {};
const pool = (entry) => Object.assign(Object.create(TexturePool.prototype), {
  entries: new Map([[el, { texTo: { w: 200 }, dirty: false, cover: null, version: 0, ...entry }]]),
});

test("a parked snapshot still covers after a subpixel resize report", () => {
  const p = pool({ lastCssW: 0, lastCssH: 0, cover: { w: 151.771, h: 112, look: "light" } });
  p._resized(el, { w: 151.78125, h: 112 });
  assert.equal(p.hasValidTexture(el), false);
  assert.equal(p.hasCover(el, "light"), true);
});

test("after a subpixel resize report, a snapshot in another theme does not cover", () => {
  const cover = { w: 151, h: 112, look: "light" };
  assert.equal(pool({ dirty: true, cover }).hasCover(el, "dark"), false);
  assert.equal(pool({ cover }).hasCover(el, "dark"), true);
});

test("a real resize drops the cover", () => {
  const p = pool({ lastCssW: 0, lastCssH: 0, cover: { w: 151.771, h: 112, look: "light" } });
  p._resized(el, { w: 180, h: 112 });
  assert.equal(p.hasCover(el, "light"), false);
});

test("a mutation or an evicted texture drops the cover", () => {
  const p = pool({ cover: { w: 151, h: 112, look: "light" } });
  p.markDirty(el);
  assert.equal(p.hasCover(el, "light"), false);
  assert.equal(pool({ texTo: { w: 1 }, cover: { w: 151, h: 112, look: "light" } }).hasCover(el, "light"), false);
});

test("without a recorded look (rasters, form fields) only a clean texture covers", () => {
  assert.equal(pool({}).hasCover(el, null), true);
  assert.equal(pool({ dirty: true }).hasCover(el, null), false);
});
