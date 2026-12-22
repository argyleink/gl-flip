// Serve the repository root, open /tests/resize.html and run all in Chrome
// with --enable-features=CanvasDrawElement. ?baseline expects the old flat
// default without changing the animation options. ?stretch tests the opt-out.
import { createGlFlip, supportsHtmlInCanvas } from "../src/index.js";
import { hitSlack } from "../src/core/GlassLayer.js";

const params = new URLSearchParams(location.search);
const preserve = !params.has("baseline") && !params.has("stretch");
const flip = window.flip = params.has("defaults") ? createGlFlip() : createGlFlip({
  vertexEffect: "none", fragmentEffect: "none", motionBlur: 0, parkIdleMs: 0,
  physics: { stiffness: 155, damping: 17, mass: 1, timeScale: 0.4 },
});
const stage = document.querySelector("main");
const output = document.querySelector("output");
const all = document.querySelector("#all");
const frame = () => new Promise(requestAnimationFrame);
// Give the content room to move sideways before the rows collapse vertically.
const horizontal = { pack: 0.6, notify: 0.6, overlap: 0.4, input: 0.55 };

function box(node) {
  if (node instanceof Element) return node.getBoundingClientRect();
  // Moving the root collapses live ranges. Remeasure the original raw text node.
  const range = document.createRange();
  range.selectNodeContents(node);
  return range.getBoundingClientRect();
}

function check(ok, message) {
  if (!ok) throw Error(message);
}

// Where the glass draws a part. box() reads its hit geometry, which trails the
// drawn layer or already sits at the landing spot (Promotion.syncGeometry).
function drawnBox(track, node) {
  const rect = box(node);
  const { layers } = track.preserve.plan;
  const p = layers.find((layer) => layer.el === node) ?? layers.find((layer) => layer.el.contains(node));
  if (!p?.synced) return rect;
  const { x, y, w, h } = p.item.spring.current;
  const sx = w / p.synced.w;
  const sy = h / p.synced.h;
  return { x: x + (rect.x - p.synced.x) * sx, y: y + (rect.y - p.synced.y) * sy, width: rect.width * sx, height: rect.height * sy };
}

// Fast cards put their hit boxes on the final layout, live ones on the glass
function checkHits(track, parts, last) {
  const landed = !hitSlack(track.spring) && !track.preserve.liveLayout;
  parts.forEach((node, i) => {
    const hit = box(node);
    const want = landed ? last[i] : drawnBox(track, node);
    for (const key of ["x", "y", "width", "height"]) {
      check(Math.abs(hit[key] - want[key]) < 3,
        `part ${i + 1} hit ${key}: ${hit[key].toFixed(1)}, expected ${want[key].toFixed(1)}`);
    }
  });
}

function compare(nodes, first, last = first, progress = 1, led = false, measure = box) {
  nodes.forEach((node, i) => {
    const rect = measure(node);
    for (const key of ["x", "y", "width", "height"]) {
      if (led && (key === "x" || key === "y")) continue;
      const expected = first[i][key] + (last[i][key] - first[i][key]) * progress;
      check(Math.abs(rect[key] - expected) < 2,
        `part ${i + 1} ${key}: ${rect[key].toFixed(1)}, expected ${expected.toFixed(1)}`);
    }
  });
}

async function resize(root) {
  root.classList.remove("wide");
  stage.replaceChildren(root);
  const field = root.querySelector("input");
  const value = field?.value;
  const parts = root.matches(".row") ? [...root.firstElementChild.childNodes] : [...root.children];
  await frame();
  const start = box(root);
  const first = parts.map(box);
  const axisLead = horizontal[root.className];
  let end, last;
  flip.transition(root, () => {
    root.classList.add("wide");
    end = box(root);
    last = parts.map(box);
  }, params.has("stretch") ? { contentFit: "stretch" } : { axisLead });

  let sampled = false;
  const deadline = performance.now() + 10000;
  while (flip.active.has(root)) {
    check(performance.now() < deadline, "transition never settled");
    await frame();
    const track = flip.active.get(root);
    if (!track || sampled) continue;
    const { w, h, radius } = track.spring.current;
    const t = (w - start.width) / (end.width - start.width);
    if (t < 0.45 || t > 0.65) continue;
    sampled = true;
    check(track.parked && root.parentNode === flip.glass.canvas, "root did not park");
    check(!!track.preserve === preserve, preserve ? "unexpected flat resize" : "unexpected promotion");
    if (!preserve) continue;
    check(root.querySelector("[drawable]"), "no nested drawable");
    // Resizing fields and curved clips need the current browser paint.
    if (track.preserve.pending) {
      await new Promise(resolve => flip.glass.canvas.addEventListener("paint", resolve, { once: true }));
    }
    checkHits(track, parts, last);
    compare(parts, first, last, t, !!axisLead, (node) => drawnBox(track, node));
    if (axisLead) {
      const i = root.matches(".overlap") ? 2 : 1;
      const x = drawnBox(track, parts[i]).x - track.spring.current.x;
      const linear = (first[i].x - start.x) * (1 - t) + (last[i].x - end.x) * t;
      check(x > linear, "horizontal placement did not lead the resize");
    }
    if (root.matches(".search")) {
      check(Math.abs(field.offsetWidth - box(field).width) < 2, "field scaled instead of resizing");
    }
    if (root.matches(".pill")) check(radius >= Math.min(w, h) / 2 - 1, "radius clamped too early");
    if (root.matches(".clip")) {
      const [front, back] = parts;
      const { x, y } = box(front);
      check(document.elementFromPoint(box(back).x + 8, y + 48) === front, "wrong stacking order");
      check(document.elementFromPoint(x + 1, y + 1) !== front, "hit outside rounded clip");
    }
  }
  check(sampled, "no midpoint sample");
  check(root.parentNode === stage && !root.querySelector("[drawable]"), "parking not cleaned up");
  check(!field || (field.value === value && !field.form && root.contains(field)), "field state lost");
  compare([root, ...parts], [end, ...last]);
}

async function reverseClip(root) {
  stage.replaceChildren(root);
  const original = root.style.cssText;
  try {
    flip.transition(root, () => root.classList.remove("wide"));
    // At 25% progress the old, stretched destination clip would reject a
    // point four pixels inside the current curve, even on the front button.
    for (let i = 0; i < 60; i++) {
      await frame();
      const track = flip.active.get(root);
      check(track?.preserve, "reverse clip did not promote");
      const { x, y, w, radius } = track.spring.current;
      if (w > 350) continue;
      await new Promise(resolve => flip.glass.canvas.addEventListener("paint", resolve, { once: true }));
      const inset = radius - (radius - 5 - 4) * Math.SQRT1_2;
      check(document.elementFromPoint(x + inset, y + inset) === root.firstElementChild,
        "destination radius clipped the moving button");
      return;
    }
    throw Error("no reverse clip sample");
  } finally {
    flip.release(root);
    check(root.style.cssText === original && getComputedStyle(root).overflow === "hidden", "root clip leaked");
  }
}

async function lifecycle(root) {
  // Reverse a moving field without replacing the node or losing selection.
  root.classList.remove("wide");
  stage.replaceChildren(root);
  const field = root.querySelector("input");
  const original = root.outerHTML;
  field.focus({ preventScroll: true });
  field.setSelectionRange(1, 4);
  const toggle = () => root.classList.toggle("wide");
  try {
    flip.transition(root, toggle);
    for (let i = 0; i < 10; i++) await frame();
    const before = flip.active.get(root);
    check(before?.preserve, "field did not promote");
    const width = before.spring.current.w;
    flip.transition(root, toggle);
    const after = flip.active.get(root);
    check(after?.preserve && Math.abs(after.spring.current.w - width) < 1, "reversal jumped");
    await frame();
    flip.release(root);
    check(root.outerHTML === original && root.parentNode === stage, "styles or attributes leaked");
    check(field === document.activeElement && field.selectionStart === 1 && field.selectionEnd === 4,
      "focus or selection lost");
    check(!flip.glass.pool.entries.has(field), "field texture retained");
    for (const options of [{ children: false }, { contentChanged: true }, { vertexEffect: "cloth" }]) {
      flip.transition(root, toggle, options);
      const track = flip.active.get(root);
      check(track && !track.preserve, "expected a flat transition");
      flip.release(root);
    }
    // A later upload can evict a sibling in the same frame. Never leave a
    // button or field missing on the glass when the whole group cannot fit.
    const pool = flip.glass.pool;
    const budget = pool.maxBytes;
    try {
      pool.maxBytes = 1;
      flip.transition(root, toggle);
      check(flip.active.get(root)?.preserve, "expected promotion before upload");
      for (let i = 0; i < 3; i++) await frame();
      check(!flip.active.has(root) && root.parentNode === stage && !root.querySelector("[drawable]"),
        "eviction left a partial card");
    } finally {
      pool.maxBytes = budget;
    }
  } finally {
    flip.release(root);
    field.blur();
  }
}

const cases = [...document.querySelector("template").content.children];
const results = new Map();
async function run(roots) {
  const buttons = document.querySelectorAll("#all, li button");
  for (const button of buttons) button.disabled = true;
  for (const root of roots) {
    const result = results.get(root);
    result.textContent = "Running";
    try {
      await resize(root);
      result.textContent = "PASS";
    } catch (error) {
      flip.release(root);
      result.textContent = `FAIL: ${error.message}`;
    }
  }
  if (preserve && roots === cases) {
    try {
      await reverseClip(cases.find(root => root.matches(".clip")));
      await lifecycle(cases.find(root => root.matches(".search")));
      output.textContent = "Lifecycle PASS";
    } catch (error) {
      output.textContent = `Lifecycle FAIL: ${error.message}`;
    }
  }
  for (const button of buttons) button.disabled = false;
}

if (!supportsHtmlInCanvas() || !flip.glass.isWebGL2) {
  all.disabled = true;
  output.textContent = "Requires WebGL2 and Chrome with --enable-features=CanvasDrawElement";
} else {
  output.textContent = `Expect ${preserve ? "preserved" : "flat"} resize`;
  for (const root of cases) {
    const item = document.createElement("li");
    const button = document.createElement("button");
    const result = document.createElement("output");
    results.set(root, result);
    button.textContent = button.value = root.className;
    button.onclick = () => run([root]);
    item.append(button, result);
    document.querySelector("ol").append(item);
  }
  stage.append(cases[0]);
  all.onclick = () => run(cases);
}
