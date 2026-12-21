// Demo 14: Zoom Calendar. One week of plans seen at three zoom levels. Every
// plan is ONE <button> and every weekday label is ONE element for the whole
// demo: month, week and day only change which container they sit in, so a
// zoom is a single FLIP of the same elements and a click mid-flight turns
// everything in the air around from wherever it is drawn.
import { flip } from "./app.js";

const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const FULL = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const FIRST = 14; // the focus week is Mon 14 to Sun 20 December 2026
const TODAY = 1; // Tuesday the 15th
const H0 = 8; // week grid runs 8:00 to 20:00
const H1 = 20;

// [day, start, end, title, where, tone]
const PLANS = [
  [0, 9, 9.5, "Standup", "Studio B", "a"],
  [0, 13, 15, "Kiln firing", "Yard", "c"],
  [1, 9, 9.5, "Standup", "Studio B", "a"],
  [1, 10.5, 12, "Glaze tests", "Bench 3", "b"],
  [1, 16, 17.5, "Crit", "Gallery", "c"],
  [2, 8.5, 10, "Clay delivery", "Dock", "b"],
  [2, 14, 15, "Photo shoot", "Light box", "a"],
  [3, 9, 9.5, "Standup", "Studio B", "a"],
  [3, 11, 13.5, "Wheel class", "Studio A", "c"],
  [4, 12, 13, "Lunch with Ines", "Corner cafe", "b"],
  [4, 15, 18, "Open studio", "Everywhere", "a"],
  [5, 10, 12.5, "Market stall", "Pier 9", "c"],
  [6, 17, 19, "Pack orders", "Back room", "b"],
];

const fmt = (h) => {
  const m = Math.round((h % 1) * 60);
  return `${Math.floor(h)}:${String(m).padStart(2, "0")}`;
};

const root = document.getElementById("zc-cal");
const monthGrid = document.getElementById("zc-month");
const weekHead = document.getElementById("zc-week-head");
const weekBody = document.getElementById("zc-week-body");
const strip = document.getElementById("zc-strip");
const agenda = document.getElementById("zc-agenda");
const agendaTitle = document.getElementById("zc-agenda-title");
const tabs = [...document.querySelectorAll("[data-zc-view]")];
const pill = document.getElementById("zc-pill");
const status = document.getElementById("zc-status");
const stage = document.getElementById("zc-stage");

// --- The 7 weekday labels (shared) and the 7 places each one can live ------------
const labels = DAYS.map((d, i) => {
  const el = document.createElement("span");
  el.className = "zc-dl";
  el.innerHTML = `<b>${FIRST + i}</b><span>${d}</span>`;
  // Paper shows through a label (except where it wears its own today/on fill),
  // so the raster tier must not back it with white mid-flight
  el.setAttribute("data-gl-transparent", "");
  if (i === TODAY) el.classList.add("is-today");
  return el;
});

// Month: Monday-first December 2026 (Mon 30 Nov .. Sun 3 Jan); only the focus
// week's cells are live, the rest are paper.
const monthCells = []; // focus week: { head, list }
for (let r = 0; r < 5; r++) {
  for (let c = 0; c < 7; c++) {
    const n = r * 7 + c; // 0 = Mon 30 Nov
    const date = n === 0 ? 30 : n <= 31 ? n : n - 31;
    const cell = document.createElement("div");
    cell.className = "zc-mcell";
    if (n === 0 || n > 31) cell.classList.add("is-out");
    if (r === 2) {
      cell.classList.add("is-focus");
      const head = document.createElement("button");
      head.type = "button";
      head.className = "zc-mhead";
      head.dataset.zc = "day";
      head.dataset.day = String(c);
      head.setAttribute("aria-label", `${FULL[c]} ${date} December`);
      const list = document.createElement("div");
      list.className = "zc-mlist";
      cell.append(head, list);
      monthCells.push({ head, list });
    } else {
      const num = document.createElement("span");
      num.className = "zc-mnum";
      num.textContent = String(date);
      cell.append(num);
    }
    monthGrid.append(cell);
  }
}

// Week: an hour rail plus 7 columns of the focus week
const rail = document.createElement("div");
rail.className = "zc-rail";
rail.setAttribute("aria-hidden", "true");
for (let h = H0; h < H1; h += 2) {
  const t = document.createElement("span");
  t.style.setProperty("--at", String(h - H0));
  t.textContent = `${h}:00`;
  rail.append(t);
}
weekBody.append(rail);
const weekCols = DAYS.map((d, i) => {
  const head = document.createElement("button");
  head.type = "button";
  head.className = "zc-whead";
  head.dataset.zc = "day";
  head.dataset.day = String(i);
  head.setAttribute("aria-label", `${FULL[i]} ${FIRST + i} December`);
  weekHead.append(head);
  const col = document.createElement("div");
  col.className = "zc-wcol";
  if (i === TODAY) col.classList.add("is-today");
  weekBody.append(col);
  return { head, col };
});

// Day: a strip of 7 days (label + a row of dots for that day's plans)
const stripDays = DAYS.map((d, i) => {
  const cell = document.createElement("div");
  cell.className = "zc-sday";
  const head = document.createElement("button");
  head.type = "button";
  head.className = "zc-shead";
  head.dataset.zc = "day";
  head.dataset.day = String(i);
  head.setAttribute("aria-label", `${FULL[i]} ${FIRST + i} December`);
  const dots = document.createElement("div");
  dots.className = "zc-dots";
  cell.append(head, dots);
  strip.append(cell);
  return { cell, head, dots };
});

// --- The plans ------------------------------------------------------------------
const plans = PLANS.map(([day, start, end, title, where, tone], i) => {
  const el = document.createElement("button");
  el.type = "button";
  el.dataset.zc = "plan";
  el.dataset.i = String(i);
  el.innerHTML = `<span class="zc-time"></span><span class="zc-title">${title}</span><span class="zc-where">${where}</span>`;
  const p = { day, start, end, title, where, tone, el, time: el.firstElementChild };
  retime(p);
  return p;
});

// Text, label and week-grid position for a plan's current day and hours
function retime(p) {
  const dur = p.end - p.start;
  p.el.style.setProperty("--start", String(p.start - H0));
  p.el.style.setProperty("--dur", String(dur));
  p.size = dur <= 0.75 ? " is-short" : dur >= 2 ? " is-long" : "";
  p.time.innerHTML = `${fmt(p.start)}<span class="zc-end">&ndash;${fmt(p.end)}</span>`;
  p.el.setAttribute("aria-label", `${p.title}, ${FULL[p.day]} ${fmt(p.start)} to ${fmt(p.end)}, ${p.where}`);
}

// Week view: plans that overlap on a day share the column side by side
function lanes() {
  for (let d = 0; d < 7; d++) {
    const list = plans.filter((p) => p.day === d).sort((a, b) => a.start - b.start || a.end - b.end);
    let group = [];
    let groupEnd = -1;
    const flush = () => {
      const ends = []; // end time per lane
      for (const p of group) {
        let lane = ends.findIndex((e) => e <= p.start);
        if (lane < 0) lane = ends.push(0) - 1;
        ends[lane] = p.end;
        p.lane = lane;
      }
      for (const p of group) {
        p.el.style.setProperty("--lane", String(p.lane));
        p.el.style.setProperty("--lanes", String(ends.length));
      }
    };
    for (const p of list) {
      if (p.start >= groupEnd && group.length) { flush(); group = []; }
      group.push(p);
      groupEnd = Math.max(groupEnd, p.end);
    }
    if (group.length) flush();
  }
}
const inOrder = () => [...plans].sort((a, b) => a.day - b.day || a.start - b.start);

let view = "week";
let day = TODAY;
let picked = null; // the plan last opened from month/week, outlined in the day list

// Put every element where the state says, with no animation of its own
function render() {
  root.dataset.view = view;
  labels.forEach((el, i) => {
    const home = view === "month" ? monthCells[i].head : view === "week" ? weekCols[i].head : stripDays[i].head;
    if (el.parentNode !== home) home.append(el);
    el.className = `zc-dl at-${view}${i === TODAY ? " is-today" : ""}${view === "day" && i === day ? " is-on" : ""}`;
  });
  stripDays.forEach((s, i) => {
    s.head.setAttribute("aria-pressed", String(i === day));
    s.cell.classList.toggle("is-on", i === day);
  });
  lanes();
  for (const p of inOrder()) {
    let home;
    let place;
    if (view === "month") { home = monthCells[p.day].list; place = "at-month"; }
    else if (view === "week") { home = weekCols[p.day].col; place = "at-week"; }
    else if (p.day === day) { home = agenda; place = "at-row"; }
    else { home = stripDays[p.day].dots; place = "at-dot"; }
    // A home only ever holds one day's plans and they all arrive in the same
    // render, in time order; a plan already home is never DOM-moved, so
    // a focused one keeps focus.
    if (p.el.parentNode !== home) home.append(p.el);
    p.el.className = `zc-ev tone-${p.tone}${p.size} ${place}${p === picked && place === "at-row" ? " is-picked" : ""}`;
    // A dot is a picture of a plan, not a control: its day button is the way in
    const dot = place === "at-dot";
    p.el.tabIndex = dot ? -1 : 0;
    if (dot) p.el.setAttribute("aria-hidden", "true");
    else p.el.removeAttribute("aria-hidden");
  }
  const n = plans.filter((p) => p.day === day).length;
  agendaTitle.textContent = `${FULL[day]} ${FIRST + day} December · ${n} plan${n === 1 ? "" : "s"}`;
  const tab = tabs.find((t) => t.dataset.zcView === view);
  if (pill.parentNode !== tab) tab.prepend(pill);
  tabs.forEach((t) => t.setAttribute("aria-pressed", String(t === tab)));
}

// Springy on y only: x and size are critically damped (no overshoot), y keeps
// the bounce, so things drop and settle vertically but never wobble sideways.
const PHYS = {
  x: { stiffness: 260, damping: 32, mass: 1 },
  y: { stiffness: 220, damping: 14, mass: 1 },
  w: { stiffness: 260, damping: 32, mass: 1 },
  h: { stiffness: 260, damping: 32, mass: 1 },
  timeScale: 1,
};
const CHROME = { physics: PHYS, vertexEffect: "none", fragmentEffect: "none" };
// A held element is frozen where it is drawn (timeScale 0) until its turn
const HOLD = { stiffness: 1, damping: 1, mass: 1, timeScale: 0 };
const STEP = 26; // ms between neighbours in a stagger
let waits = [];

// Play a snapshot one element after another. Everything is handed to the glass
// at once (so nothing flashes at its new slot), the later ones frozen at their
// old look, then each is released with a fresh capture of where it is drawn.
// The held ones go to the glass in ONE play() call: each call parks its batch
// with its own forced layouts, so one call per element cost ~2 layouts apiece.
function playStaggered(snaps, opts) {
  const [first, ...rest] = snaps;
  if (!first) return;
  flip.play(new Map([first]), opts);
  if (!rest.length) return;
  flip.play(new Map(rest), { ...opts, physics: HOLD });
  rest.forEach(([el], i) => {
    waits.push(setTimeout(() => {
      flip.play(flip.capture([el], { contentChanged: true }), { ...opts, contentChanged: true });
    }, (i + 1) * STEP));
  });
}

// One mutation, three motion groups, all captured before the single DOM write
// so anything already in flight is picked up where it is drawn and keeps its
// velocity. Plans that change place fly with the toolbar's physics and
// effects; plans that stay (a day list reflowing) and the weekday labels move
// as plain chrome; the tab pill slides on snappy. Every plan and label passes
// contentChanged: a bar, a block, a dot and a row are different pictures of
// the same element.
function commit(mutate, next = view) {
  // Anything still waiting its turn is picked up where it is held, like the rest
  waits.forEach(clearTimeout);
  waits = [];
  const where = new Map(plans.map((p) => [p, p.el.parentNode]));
  const homeOf = new Map(labels.map((el) => [el, el.parentNode]));
  // Labels keep one size from week to day, so there they glide as plain DOM (see
  // glideLabels) and the text is never re-drawn by the glass; month changes their
  // size. The target view is known before the capture, so a label that will glide
  // is not captured at all: capture(contentChanged) rasterises a picture the glide
  // never reads (7 labels on every week/day switch).
  const glides = ["week", "day"].includes(view) && ["week", "day"].includes(next)
    && !labels.some((el) => flip.active.has(el));
  const before = glides ? new Map(labels.map((el) => [el, el.getBoundingClientRect()])) : null;
  const sPlans = flip.capture(plans.map((p) => p.el), { contentChanged: true });
  const sLabels = glides ? before : flip.capture(labels, { contentChanged: true });
  const sPill = flip.capture(pill);
  mutate();
  for (const el of labels) el.getAnimations().forEach((a) => a.cancel());
  render();
  const travel = new Map();
  const stay = new Map();
  for (const p of plans) {
    const snap = sPlans.get(p.el);
    if (!snap) continue;
    (where.get(p) === p.el.parentNode ? stay : travel).set(p.el, snap);
  }
  const order = (m) => new Map(inOrder().filter((p) => m.has(p.el)).map((p) => [p.el, m.get(p.el)]));
  playStaggered(order(travel), { physics: PHYS, contentChanged: true, zIndex: 10 });
  flip.play(stay, { ...CHROME, contentChanged: true });
  // A label that keeps its home (the active day changing) just restyles in place:
  // handing it to the glass and back would nudge its text by a sub-pixel
  const moved = new Map([...sLabels].filter(([el]) => homeOf.get(el) !== el.parentNode));
  if (glides) glideLabels(before, moved);
  else playStaggered(moved, { ...CHROME, contentChanged: true });
  flip.play(sPill, CHROME);
}

// The PHYS springs sampled into keyframes: x critically damped, y underdamped
const SPRING = (() => {
  const wx = Math.sqrt(260);
  const w0 = Math.sqrt(220);
  const z = 14 / (2 * w0);
  const wd = w0 * Math.sqrt(1 - z * z);
  const X = (t) => (1 + wx * t) * Math.exp(-wx * t);
  const Y = (t) => Math.exp(-z * w0 * t) * (Math.cos(wd * t) + (z / Math.sqrt(1 - z * z)) * Math.sin(wd * t));
  const N = 36;
  const T = 0.85;
  return { X, Y, N, T };
})();
const reduced = matchMedia("(prefers-reduced-motion: reduce)");

// Week and day draw a label identically, so it travels as the real element
// (translate only) and its text is never rasterised or handed back from the glass.
function glideLabels(before, moved) {
  if (reduced.matches) return;
  [...moved.keys()].forEach((el, i) => {
    const a = before.get(el);
    const b = el.getBoundingClientRect();
    const dx = a.left - b.left;
    const dy = a.top - b.top;
    if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) return;
    const frames = Array.from({ length: SPRING.N + 1 }, (_, k) => {
      const t = (k / SPRING.N) * SPRING.T;
      return { translate: `${dx * SPRING.X(t)}px ${dy * SPRING.Y(t)}px` };
    });
    el.animate(frames, { duration: SPRING.T * 1000, delay: i * STEP, fill: "backwards", easing: "linear" });
  });
}

function say(text) {
  const b = document.createElement("b");
  b.textContent = text;
  status.replaceChildren(b, ` · ${view} view`);
}

function setView(next, { toDay = day, plan = null } = {}) {
  if (next === view && toDay === day && plan === picked) return;
  const from = view;
  const had = document.activeElement;
  const hadFocus = had instanceof Element && (stage.contains(had) || had.closest(".zc-ev, .zc-dl"));
  commit(() => { view = next; day = toDay; picked = plan; }, next);
  // Re-parenting blurs, and the control that had focus may now sit in a hidden
  // zoom level or be a dot: put focus back on it if it is still a visible
  // control, else on the same day in the new zoom level
  if (hadFocus && (document.activeElement !== had || !had.checkVisibility() || had.tabIndex < 0)) {
    const keep = had.checkVisibility() && had.tabIndex >= 0;
    const to = keep ? had : next === "month" ? monthCells[day].head : next === "week" ? weekCols[day].head
      : picked?.el ?? stripDays[day].head;
    to.focus({ preventScroll: true });
  }
  if (next === "day") say(from === "day" ? `${FULL[day]} ${FIRST + day}` : `Zoomed into ${FULL[day]} ${FIRST + day}`);
  else say(next === "month" ? "Zoomed out to December" : "The week of the 14th");
}

// Delegated on the window: an element may be parked in the glass canvas while
// it settles, and a parked element's clicks bubble canvas -> body, never
// through the calendar.
window.addEventListener("click", (e) => {
  const btn = e.target instanceof Element && e.target.closest("[data-zc], [data-zc-view]");
  if (!btn) return;
  // The click that ends a drag is not a tap
  if (press.moved && btn === press.el && e.detail) { press.moved = false; return; }
  if (btn.dataset.zcView) return setView(btn.dataset.zcView);
  if (btn.dataset.zc === "day") return setView("day", { toDay: Number(btn.dataset.day), plan: null });
  if (btn.dataset.zc === "plan") {
    const p = plans[Number(btn.dataset.i)];
    if (view !== "day") setView("day", { toDay: p.day, plan: p });
  }
});

// --- Drag to reschedule (week view) ---------------------------------------------
// makeDraggable lifts a week block onto the glass and flings it; on release it
// lands on the nearest day column, snapped to the quarter hour, and the plans
// it now overlaps (or left behind) slide into shared lanes in the same beat.
// The press is read in the capture phase so it is known before makeDraggable's
// own pointerdown, and a lifted block's events bubble canvas -> body.
const press = { id: null, el: null, x: 0, y: 0, grabY: 0, moved: false };
window.addEventListener("pointerdown", (e) => {
  const el = e.target instanceof Element && e.target.closest(".zc-ev.at-week");
  press.el = el || null;
  press.moved = false;
  if (!el) return;
  // A block still in flight is drawn at its spring, not at its slot
  const top = flip.active.get(el)?.spring.current.y ?? el.getBoundingClientRect().top;
  Object.assign(press, { id: e.pointerId, x: e.clientX, y: e.clientY, grabY: e.clientY - top });
}, { capture: true });
window.addEventListener("pointermove", (e) => {
  if (!press.el || e.pointerId !== press.id || press.moved) return;
  if (Math.hypot(e.clientX - press.x, e.clientY - press.y) > 5) press.moved = true;
}, { capture: true });
// While held, a dashed slot in the week grid shows where the block will land.
// It is plain DOM under the glass: the lifted block is a texture, so its own
// text cannot preview the new time.
const ghost = document.createElement("div");
ghost.className = "zc-ghost";
ghost.hidden = true;
ghost.setAttribute("aria-hidden", "true");
window.addEventListener("pointermove", (e) => {
  if (!press.el || e.pointerId !== press.id || !press.moved || view !== "week") return;
  const p = plans[Number(press.el.dataset.i)];
  const { to, start } = slotAt(p, e.clientX, e.clientY);
  if (ghost.parentNode !== weekCols[to].col) weekCols[to].col.append(ghost);
  ghost.style.setProperty("--start", String(start - H0));
  ghost.style.setProperty("--dur", String(p.end - p.start));
  ghost.textContent = `${DAYS[to]} ${fmt(start)}`;
  ghost.hidden = false;
});
const hideGhost = (e) => {
  if (e.pointerId !== press.id) return;
  press.id = null; // Keep el and moved to suppress the click after a drag.
  ghost.hidden = true;
};
window.addEventListener("pointerup", hideGhost);
window.addEventListener("pointercancel", hideGhost);

// Nearest day column, snapped to the quarter hour, kept inside the day
function slotAt(p, x, y) {
  const rects = weekCols.map((w) => w.col.getBoundingClientRect());
  const mid = (r) => r.left + r.width / 2;
  let to = 0;
  rects.forEach((r, i) => { if (Math.abs(x - mid(r)) < Math.abs(x - mid(rects[to]))) to = i; });
  const r = rects[to];
  const dur = p.end - p.start;
  const hour = H0 + Math.round(((y - press.grabY - r.top) / (r.height / (H1 - H0))) * 4) / 4;
  return { to, start: Math.min(H1 - dur, Math.max(H0, hour)) };
}

function onDrop(el, { x, y }) {
  const p = plans[Number(el.dataset.i)];
  ghost.hidden = true;
  if (view !== "week" || press.el !== el || !press.moved) return; // a tap: springs home, click zooms in
  const { to, start } = slotAt(p, x, y);
  // makeDraggable flies the block itself from the drop point with the fling,
  // using the global physics it reads right after this returns: borrow ours
  const prev = flip.options.physics;
  flip.setPhysics(PHYS);
  queueMicrotask(() => flip.setPhysics(prev));
  reschedule(p, to, start, { fly: false });
}

// Move a plan to another day/time; the plans it lands on or leaves slide into
// their new lanes. `fly` also flies the plan itself (keyboard moves).
function reschedule(p, to, start, { fly }) {
  if (to === p.day && start === p.start) return say(`${p.title} stays put`);
  const dur = p.end - p.start;
  const others = plans.filter((q) => q !== p && (q.day === p.day || q.day === to)).map((q) => q.el);
  const snap = flip.capture(others, { contentChanged: true });
  const sSelf = fly ? flip.capture(p.el, { contentChanged: true }) : null;
  const focused = document.activeElement === p.el;
  Object.assign(p, { day: to, start, end: start + dur });
  retime(p);
  render();
  flip.play(snap, { ...CHROME, contentChanged: true });
  if (sSelf) flip.play(sSelf, { ...CHROME, contentChanged: true, zIndex: 10 });
  if (focused) p.el.focus({ preventScroll: true }); // re-parenting blurred it
  say(`${p.title} moved to ${FULL[to]} ${fmt(start)}`);
}
for (const p of plans) {
  flip.makeDraggable(p.el, { handle: ".zc-ev.at-week", vertexEffect: "cloth", fragmentEffect: "glassSheen", onDrop });
}

// Keys while focus is inside the demo: M / W / D zoom, arrows walk the days in
// day view. Capture phase so the playground's global shortcuts never act behind it.
window.addEventListener("keydown", (e) => {
  if (e.altKey || e.ctrlKey || e.metaKey) return;
  const t = e.target;
  if (!(t instanceof Element) || !(stage.contains(t) || t.closest(".zc-ev, .zc-dl"))) return;
  const k = e.key.toLowerCase();
  const plan = view === "week" && e.shiftKey && t.closest(".zc-ev.at-week");
  if (plan && e.key.startsWith("Arrow")) {
    // Shift+arrows reschedule the focused block: a day sideways, 15 minutes up/down
    const p = plans[Number(plan.dataset.i)];
    const dur = p.end - p.start;
    const dd = e.key === "ArrowLeft" ? -1 : e.key === "ArrowRight" ? 1 : 0;
    const dh = e.key === "ArrowUp" ? -0.25 : e.key === "ArrowDown" ? 0.25 : 0;
    reschedule(p, Math.min(6, Math.max(0, p.day + dd)), Math.min(H1 - dur, Math.max(H0, p.start + dh)), { fly: true });
  } else if (k === "m" || k === "w" || k === "d") setView({ m: "month", w: "week", d: "day" }[k]);
  else if (view === "day" && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
    const next = Math.min(6, Math.max(0, day + (e.key === "ArrowLeft" ? -1 : 1)));
    if (next === day) return;
    setView("day", { toDay: next, plan: null });
    if (stripDays.some((s) => s.head === t)) stripDays[next].head.focus({ preventScroll: true });
  } else if (e.key === "Escape" && view === "day") {
    setView("week");
  } else return;
  e.preventDefault();
  e.stopImmediatePropagation();
}, true);

render();

// Fractional columns make the same text land on a different sub-pixel in the glass
// than in the page, so a label looks like it nudges when it settles. Keep every
// week and day column an even whole number of pixels (and whole-pixel offsets),
// so a label box centred in one always sits on whole pixels.
function snapColumns() {
  const w = root.clientWidth;
  const small = matchMedia("(max-width: 900px)").matches;
  const rail = small ? 30 : 44;
  const cw = 2 * Math.floor((w - rail) / 14);
  const pad = small ? 10 : 16;
  const inner = w - 2 * pad - 36; // 6 gaps of 6px
  const cs = 2 * Math.floor(inner / 14);
  root.style.setProperty("--cw", `${cw}px`);
  root.style.setProperty("--sl", `${Math.floor((w - rail - 7 * cw) / 2)}px`);
  root.style.setProperty("--cs", `${cs}px`);
  root.style.setProperty("--ssl", `${Math.floor((inner - 7 * cs) / 2)}px`);
}
new ResizeObserver(snapColumns).observe(root);
snapColumns();
