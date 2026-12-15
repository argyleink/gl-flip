// Demos 08 + 09: real inputs drawn through WebGL with HTML-in-Canvas (DrawableSurface).
import { DrawableSurface } from "../src/index.js";

const forceFallback = new URLSearchParams(location.search).has("nohic");
const reducedBtn = document.getElementById("btn-reduced");
const surfaces = [];

const PAD = 16;
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const esc = (s) => s.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]);
const modeLabel = (s) =>
  s.mode === "html-in-canvas"
    ? `<b>HTML-in-Canvas</b> · texElementSubImage2D uploads ${s.stats.uploads}`
    : "<b>CSS fallback</b> (no HTML-in-Canvas here: real element, spring-driven transform, no shader)";

function describeFocus(root) {
  const el = document.activeElement;
  if (!el || !root.contains(el)) return "focus: <b>outside</b>";
  const name = el.name || el.getAttribute("aria-label") || el.tagName.toLowerCase();
  let out = `focus: <b>${esc(name)}</b>`;
  if (el.type === "checkbox" || el.type === "radio") out += ` · checked ${el.checked}`;
  else if ("value" in el) {
    const v = String(el.value);
    out += ` · value "${esc(v.length > 36 ? v.slice(0, 35) + "…" : v)}"`;
    if (typeof el.selectionStart === "number" && el.type !== "range") {
      out += el.selectionStart === el.selectionEnd
        ? ` · caret ${el.selectionStart}`
        : ` · selection ${el.selectionStart}–${el.selectionEnd}`;
    }
  }
  return out;
}

function watchReadout(surface, root, readout) {
  let queued = false;
  let pollTimer = 0;
  let lastHtml = "";
  const render = () => {
    queued = false;
    const resting = surface.resting;
    const flight = resting ? "resting" : "<b>in flight</b>";
    const html = `${modeLabel(surface)} · ${flight} · ${describeFocus(root)}`;
    if (html !== lastHtml) {
      lastHtml = html;
      readout.innerHTML = html;
    }
    // Only poll while a spring is actually in flight so resting surfaces burn 0% CPU
    if (!resting && !pollTimer) {
      pollTimer = setTimeout(() => {
        pollTimer = 0;
        queue();
      }, 180);
    }
  };
  const queue = () => {
    if (!queued) { queued = true; requestAnimationFrame(render); }
  };
  for (const type of ["input", "focusin", "focusout", "keyup", "keydown", "pointerup", "change"]) {
    root.addEventListener(type, queue);
  }
  document.addEventListener("selectionchange", () => {
    if (root.contains(document.activeElement)) queue();
  });
  render();
  return queue;
}

/* ---------- 08 · Form in Flight ---------- */
{
  const stage = document.getElementById("form-flight-stage");
  const card = document.getElementById("form-flight-card");
  const fx = document.getElementById("form-flight-fx");
  function effects() {
    const [vertexEffect, fragmentEffect] = fx.value.split("|");
    return { vertexEffect, fragmentEffect };
  }
  const surface = new DrawableSurface(stage, {
    ...effects(),
    physics: "bouncy",
    motionBlur: 0.1, // keep the text you're typing legible mid-flight
    forceFallback,
  });
  surfaces.push(surface);

  // 3x3 grid of resting spots, recomputed from the live stage + card size
  let col = 1;
  let row = 1;
  const spot = (c, r) => {
    const { w, h } = surface.size;
    const cw = card.offsetWidth;
    const ch = card.offsetHeight;
    return {
      x: clamp(PAD + ((w - cw - PAD * 2) * c) / 2, PAD, Math.max(PAD, w - cw - PAD)),
      y: clamp(PAD + ((h - ch - PAD * 2) * r) / 2, PAD, Math.max(PAD, h - ch - PAD)),
    };
  };
  const go = (c, r, fling = 1) => {
    const from = surface.rectOf(card);
    col = clamp(c, 0, 2);
    row = clamp(r, 0, 2);
    const to = spot(col, row);
    surface.moveTo(card, to, { vx: (to.x - from.x) * 1.4 * fling, vy: (to.y - from.y) * 1.4 * fling });
  };
  surface.moveTo(card, spot(1, 1));
  surface.items.get(card).spring.x.snap(spot(1, 1).x);
  surface.items.get(card).spring.y.snap(spot(1, 1).y);
  new ResizeObserver(() => go(col, row, 0)).observe(stage);

  // Alt+arrows move the card without ever taking focus out of the field you're in
  card.addEventListener("keydown", (e) => {
    if (!e.altKey) return;
    const d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    if (!d) return;
    e.preventDefault();
    go(col + d[0], row + d[1]);
  });

  const hours = card.elements.hours;
  hours.addEventListener("input", () => { card.elements.hoursOut.value = hours.value; });
  card.addEventListener("submit", (e) => e.preventDefault());

  fx.addEventListener("change", () => surface.setEffects(effects()));

  // Turbulence: re-target every ~700ms, usually before the last flight has settled
  const turb = document.getElementById("btn-turbulence");
  let timer = 0;
  const hop = () => {
    let c, r;
    do {
      c = Math.floor(Math.random() * 3);
      r = Math.floor(Math.random() * 3);
    } while (c === col && r === row);
    go(c, r);
  };
  turb.addEventListener("click", () => {
    const on = !timer;
    turb.classList.toggle("active", on);
    turb.setAttribute("aria-pressed", String(on));
    if (on) {
      hop();
      timer = setInterval(hop, 700);
    } else {
      clearInterval(timer);
      timer = 0;
    }
  });

  const queueReadout = watchReadout(surface, card, document.getElementById("form-flight-readout"));
  fx.addEventListener("change", queueReadout);
  turb.addEventListener("click", queueReadout);
}

/* ---------- 09 · Keystroke Jelly ---------- */
{
  const stage = document.getElementById("jelly-stage");
  const card = document.getElementById("jelly-card");
  const text = card.querySelector("textarea");
  const surface = new DrawableSurface(stage, {
    vertexEffect: "jelly",
    fragmentEffect: "none",
    physics: "bouncy",
    motionBlur: 0.2,
    forceFallback,
  });
  surfaces.push(surface);

  let compact = false;
  const place = (fling = 0) => {
    const scale = compact ? 0.74 : 1;
    const { w, h } = surface.size;
    const cw = card.offsetWidth * scale;
    const ch = card.offsetHeight * scale;
    const x = compact ? w - cw - PAD : (w - cw) / 2;
    const y = compact ? h - ch - PAD : (h - ch) / 2;
    surface.moveTo(card, { x: Math.max(PAD, x), y: Math.max(PAD, y), scale }, { vx: fling * 600, vy: fling * 300 });
  };
  place();
  const { spring } = surface.items.get(card);
  spring.x.snap(spring.x.target);
  spring.y.snap(spring.y.target);
  new ResizeObserver(() => place()).observe(stage);

  text.addEventListener("keydown", (e) => {
    // One kick per real press: no auto-repeat pile-up, no shortcuts, no IME composition
    if (e.repeat || e.isComposing || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === "Enter") surface.kick(card, 0, 900);
    else if (e.key === "Backspace" || e.key === "Delete") surface.kick(card, -520, 0);
    else if (e.key.length === 1) surface.kick(card, (Math.random() - 0.5) * 520, -220 - Math.random() * 160);
  });

  card.addEventListener("change", (e) => {
    const t = e.target;
    if (t.name === "jelly-v") surface.setEffects({ vertexEffect: t.value });
    if (t.name === "jelly-f") surface.setEffects({ fragmentEffect: t.value });
    if (t.name === "compact") {
      compact = t.checked;
      place(compact ? 1 : -1);
    }
  });

  watchReadout(surface, card, document.getElementById("jelly-readout"));
}

function syncReducedMotion() {
  const on = reducedBtn.classList.contains("active");
  for (const s of surfaces) s.setReducedMotionOverride(on);
}
if (reducedBtn) {
  syncReducedMotion();
  reducedBtn.addEventListener("click", syncReducedMotion);
}

// Handle for tests and the console.
window.glFlipSurfaces = surfaces;
