// Demo 18: Home Screen. Every app icon is ONE element that lives on the home
// grid, shrunk into a folder's 3x3 preview, or full size in the open folder.
// Dragging, grouping, opening, closing and taking an app back out all move
// those same elements, so a tap mid-flight retargets whatever is in the air.
import { flip } from "./app.js";

const TONES = {
  ink: ["#111111", "#ffffff", "#111111"],
  graphite: ["#3f3f3f", "#ffffff", "#3f3f3f"],
  steel: ["#737373", "#ffffff", "#737373"],
  fog: ["#d4d4d4", "#111111", "#d4d4d4"],
  paper: ["#fafafa", "#111111", "#e5e5e5"],
};

// [id, name, tone, category, glyph]
const APPS = [
  ["mail", "Mail", "ink", "Productivity", `<rect x="3" y="6" width="18" height="12" rx="2"/><path d="M3.5 7l8.5 6 8.5-6"/>`],
  ["calendar", "Calendar", "paper", "Productivity", `<rect x="4" y="5" width="16" height="15" rx="2"/><path d="M4 10h16M9 3v4M15 3v4"/>`],
  ["photos", "Photos", "fog", "Creativity", `<circle cx="12" cy="8" r="3"/><circle cx="8" cy="14.5" r="3"/><circle cx="16" cy="14.5" r="3"/>`],
  ["camera", "Camera", "graphite", "Creativity", `<rect x="3" y="7" width="18" height="12" rx="2"/><circle cx="12" cy="13" r="3.5"/><path d="M9 7l1.5-2h3L15 7"/>`],
  ["maps", "Maps", "steel", "Travel", `<path d="M4 6l5-2 6 2 5-2v14l-5 2-6-2-5 2z"/><path d="M9 4v14M15 6v14"/>`],
  ["weather", "Weather", "fog", "Travel", `<circle cx="9" cy="9" r="3"/><path d="M7 18h10a3 3 0 0 0 0-6 4.5 4.5 0 0 0-8.5 1A2.5 2.5 0 0 0 7 18z"/>`],
  ["clock", "Clock", "ink", "Utilities", `<circle cx="12" cy="12" r="8"/><path d="M12 7v5l3 2"/>`],
  ["notes", "Notes", "paper", "Productivity", `<path d="M7 4h10v16H7z"/><path d="M10 9h4M10 13h4M10 17h2"/>`],
  ["files", "Files", "steel", "Productivity", `<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>`],
  ["music", "Music", "graphite", "Entertainment", `<path d="M9 18V6l10-2v12"/><circle cx="7" cy="18" r="2"/><circle cx="17" cy="16" r="2"/>`],
  ["podcasts", "Podcasts", "ink", "Entertainment", `<circle cx="12" cy="10" r="2.5"/><path d="M12 14v6"/><path d="M7 14.5a7 7 0 1 1 10 0"/>`],
  ["books", "Books", "fog", "Entertainment", `<path d="M4 5h6a2 2 0 0 1 2 2v13a2 2 0 0 0-2-2H4z"/><path d="M20 5h-6a2 2 0 0 0-2 2v13a2 2 0 0 1 2-2h6z"/>`],
  ["stocks", "Stocks", "paper", "Finance", `<path d="M4 17l5-5 4 3 7-8"/><path d="M15 7h5v5"/>`],
  ["calculator", "Calculator", "graphite", "Utilities", `<rect x="6" y="3" width="12" height="18" rx="2"/><path d="M9 7h6M9 12h.01M12 12h.01M15 12h.01M9 16h.01M12 16h.01M15 16h.01"/>`],
  ["compass", "Compass", "paper", "Utilities", `<circle cx="12" cy="12" r="8"/><path d="M15 9l-2 4-4 2 2-4z"/>`],
  ["measure", "Measure", "steel", "Utilities", `<rect x="3" y="9" width="18" height="6" rx="1"/><path d="M7 9v3M11 9v3M15 9v3M19 9v2"/>`],
  ["memos", "Voice Memos", "ink", "Utilities", `<path d="M4 12h1M7 9v6M10 6v12M13 9v6M16 7v10M19 11v2"/>`],
];
const START_HOME = ["mail", "calendar", "photos", "camera", "maps", "weather", "clock", "@utilities", "notes", "files", "music", "podcasts", "books", "stocks"];
const START_FOLDER = ["calculator", "compass", "measure", "memos"];
const FOLDER_MAX = 9;

const screen = document.getElementById("hs-screen");
const grid = document.getElementById("hs-grid");
const scrim = document.getElementById("hs-scrim");
const panel = document.getElementById("hs-panel");
const pTitle = document.getElementById("hs-ptitle");
const pBox = document.getElementById("hs-pbox");
const pGrid = document.getElementById("hs-pgrid");
const status = document.getElementById("hs-status");
const btnReset = document.getElementById("hs-reset");

const byEl = new Map(); // element -> app or folder
// Keyboard (and the no-WebGL2 fallback) activate icons through click. A pointer
// tap with WebGL2 is read in onDrop instead: a pressed icon is lifted onto the
// glass layer, so the click lands on whatever is under the pointer, not on it.
const pointerClick = (e) => e.detail > 0 && flip.glass?.isWebGL2;
function tapEntry(entry, { pointer = false } = {}) {
  if (entry.kind === "folder") setOpen(open === entry ? null : entry, { ring: !pointer });
  else say(entry.name, " would open here. Drag it instead.");
}

// --- Apps -------------------------------------------------------------------
const apps = APPS.map(([id, name, tone, cat, d]) => {
  const [bg, fg, bd] = TONES[tone];
  const el = document.createElement("button");
  el.type = "button";
  el.className = "hs-app at-home";
  // No background of its own: without this the raster tier backs it with white
  el.setAttribute("data-gl-transparent", "");
  el.innerHTML = `<span class="hs-glyph" style="background:${bg};border-color:${bd}"><svg viewBox="0 0 24 24" fill="none" stroke="${fg}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg></span><span class="hs-label">${name}</span>`;
  const app = { kind: "app", id, name, cat, el, folder: null };
  byEl.set(el, app);
  // Bound per element: a parked (in-flight) icon's clicks never pass through the grid
  el.addEventListener("click", (e) => { if (!pointerClick(e)) tapEntry(app); });
  el.addEventListener("keydown", (e) => onKey(e, app));
  flip.makeDraggable(el, { vertexEffect: "cloth", fragmentEffect: "glassSheen", onDrop });
  return app;
});
const appById = new Map(apps.map((a) => [a.id, a]));

// --- Folders ----------------------------------------------------------------
let folders = [];
let fseq = 0;
function makeFolder(name, members) {
  const el = document.createElement("div");
  el.className = "hs-folder";
  el.innerHTML = `<div class="hs-fbox"><div class="hs-fbg at-tile" aria-hidden="true"></div><div class="hs-mini"></div><button type="button" class="hs-fopen" aria-expanded="false" aria-controls="hs-panel"></button></div><span class="hs-fslot"></span>`;
  const fname = document.createElement("span");
  fname.className = "hs-fname at-tile";
  fname.setAttribute("data-gl-transparent", "");
  fname.textContent = name;
  el.querySelector(".hs-fslot").append(fname);
  const f = {
    kind: "folder", id: `f${++fseq}`, name, apps: [...members], el, fname,
    box: el.querySelector(".hs-fbox"), bg: el.querySelector(".hs-fbg"),
    mini: el.querySelector(".hs-mini"), btn: el.querySelector(".hs-fopen"), slot: el.querySelector(".hs-fslot"),
  };
  members.forEach((a) => { a.folder = f; });
  byEl.set(el, f);
  f.btn.addEventListener("click", (e) => { if (!pointerClick(e)) tapEntry(f); });
  f.btn.addEventListener("keydown", (e) => onKey(e, f));
  f.unbind = flip.makeDraggable(el, { handle: ".hs-fopen", vertexEffect: "cloth", fragmentEffect: "glassSheen", onDrop });
  folders.push(f);
  return f;
}
const utilities = makeFolder("Utilities", START_FOLDER.map((id) => appById.get(id)));

let home = START_HOME.map((id) => (id === "@utilities" ? utilities : appById.get(id)));
let open = null;

const where = (a) => (a.folder ? (open === a.folder ? "panel" : `mini:${a.folder.id}`) : "home");
const folderName = (a, b) => (a.cat === b.cat ? a.cat : "Favorites");

// --- Render: put every element where the state says ---------------------------
// An element still parked in the glass canvas (settling after an earlier move)
// and not part of this move keeps its slot: pulling it out would drop its flight.
const parkedElsewhere = (el, moving) => !moving.has(el) && el.parentNode === flip.glass?.canvas;

function arrange(parent, els, moving) {
  // Already in order (parked ones aside): touch nothing. A parked element leaves
  // a placeholder in its slot, and inserting around that would shuffle it.
  const want = els.filter((el) => !parkedElsewhere(el, moving));
  const have = [...parent.children].filter((el) => byEl.has(el));
  if (want.length === have.length && want.every((el, i) => have[i] === el)) return;
  let prev = null;
  for (const el of els) {
    if (parkedElsewhere(el, moving)) continue;
    const want = prev ? prev.nextSibling : parent.firstChild;
    if (el !== want) parent.insertBefore(el, want);
    prev = el;
  }
}

function render(moving = new Set()) {
  const inHome = new Set(home);
  folders = folders.filter((f) => {
    if (inHome.has(f)) return true;
    f.el.remove();
    f.bg.remove();
    f.fname.remove();
    byEl.delete(f.el);
    // Utilities can come back on Reset; a folder made by grouping never does
    if (f !== utilities) f.unbind?.();
    return false;
  });
  home.forEach((h) => { h.el.style.order = ""; });
  arrange(grid, home.map((h) => h.el), moving);
  for (const f of folders) {
    const isOpen = open === f;
    if (isOpen) { if (f.bg.parentNode !== pBox) pBox.prepend(f.bg); }
    else if (f.bg.parentNode !== f.box && !parkedElsewhere(f.bg, moving)) f.box.prepend(f.bg);
    f.bg.className = `hs-fbg ${isOpen ? "at-panel" : "at-tile"}`;
    if (!parkedElsewhere(f.fname, moving)) (isOpen ? pTitle : f.slot).append(f.fname);
    f.fname.className = `hs-fname ${isOpen ? "at-panel" : "at-tile"}`;
    f.fname.textContent = f.name;
    arrange(isOpen ? pGrid : f.mini, f.apps.map((a) => a.el), moving);
    f.btn.setAttribute("aria-expanded", String(isOpen));
    f.btn.setAttribute("aria-label", `${f.name} folder, ${f.apps.length} apps`);
  }
  for (const a of apps) {
    const at = where(a);
    a.el.className = `hs-app ${at === "home" ? "at-home" : at === "panel" ? "at-panel" : "at-mini"}`;
    a.el.inert = at.startsWith("mini");
  }
  // The open folder owns the keyboard: the grid behind the scrim is out of reach
  grid.inert = Boolean(open);
  panel.hidden = !open;
  screen.dataset.open = String(Boolean(open));
  if (open) panel.setAttribute("aria-label", `${open.name} folder`);
}

// --- Commit: one state change, captured before and played after ---------------
// Travellers (apps changing place) fly on top; a folder's backdrop and name
// morph between the tile and the panel; grid neighbours reflow on snappy.
const CHROME = { physics: "snappy", vertexEffect: "none", fragmentEffect: "none" };

function commit(mutate, { skip = null, physics = "snappy", vertexEffect = "none" } = {}) {
  const L0 = new Map(apps.map((a) => [a, where(a)]));
  const openBefore = open;
  const homeBefore = [...home];
  mutate();
  const travel = apps.filter((a) => a !== skip && L0.get(a) !== where(a));
  const chrome = [];
  if (openBefore !== open) {
    for (const f of [openBefore, open]) if (f && home.includes(f)) chrome.push(f.bg, f.fname);
  }
  const reflow = homeBefore.length !== home.length || homeBefore.some((h, i) => home[i] !== h);
  const neighbours = reflow ? homeBefore.filter((h) => h !== skip && home.includes(h)).map((h) => h.el) : [];
  const travelEls = travel.map((a) => a.el);
  const moving = new Set([...travelEls, ...chrome, ...neighbours, ...(skip ? [skip.el] : [])]);
  const sTravel = flip.capture(travelEls, { contentChanged: true });
  const sChrome = flip.capture(chrome, { contentChanged: true });
  const sNeighbours = flip.capture(neighbours);
  render(moving);
  flip.play(sNeighbours, CHROME);
  flip.play(sChrome, { ...CHROME, contentChanged: true, zIndex: 5 });
  flip.play(sTravel, { physics, vertexEffect, fragmentEffect: "none", contentChanged: true, zIndex: 10 });
}

function say(name, rest = "") {
  const b = document.createElement("b");
  b.textContent = name;
  status.replaceChildren(b, rest);
}

// --- Folder open / close ------------------------------------------------------
function dissolveIfSmall(f) {
  if (f.apps.length > 1) return;
  const i = home.indexOf(f);
  const last = f.apps[0];
  if (last) { last.folder = null; home = home.with(i, last); }
  else home = home.filter((h) => h !== f);
  f.apps = [];
}

// Focus follows the panel either way; the ring only shows for keyboard users
function setOpen(f, { focus = true, ring = true } = {}) {
  if (f === open) return;
  const closing = open;
  commit(() => {
    open = f;
    if (closing) dissolveIfSmall(closing);
  });
  if (f) {
    say(f.name, ` open · ${f.apps.length} apps`);
    if (focus) f.apps[0]?.el.focus({ preventScroll: true, focusVisible: ring });
  } else if (closing) {
    say(closing.name, " closed");
    if (focus) (home.includes(closing) ? closing.btn : grid.querySelector(".hs-app"))?.focus({ preventScroll: true, focusVisible: ring });
  }
}

scrim.addEventListener("click", (e) => setOpen(null, { ring: e.detail === 0 }));

// --- Grouping and taking apps out ------------------------------------------------
function group(app, target, { skip = null, base = home } = {}) {
  let made = null;
  commit(() => {
    const rest = base.filter((h) => h !== app);
    if (target.kind === "folder") {
      target.apps = [...target.apps, app];
      app.folder = target;
      home = rest;
    } else {
      made = makeFolder(folderName(target, app), [target, app]);
      home = rest.map((h) => (h === target ? made : h));
    }
  }, { skip, physics: "swoop", vertexEffect: "jelly" });
  const f = made || target;
  if (made) made.bg.classList.add("is-new");
  say(f.name, made ? ` made from ${target.name} and ${app.name}` : ` · ${app.name} filed (${f.apps.length} apps)`);
  return f;
}

function takeOut(app, { skip = null } = {}) {
  const f = app.folder;
  if (!f) return;
  commit(() => {
    f.apps = f.apps.filter((a) => a !== app);
    app.folder = null;
    const i = home.indexOf(f);
    home = [...home.slice(0, i + 1), app, ...home.slice(i + 1)];
    open = null;
    dissolveIfSmall(f);
  }, { skip, physics: "swoop" });
  say(app.name, ` back on the home screen${home.includes(f) ? "" : ` · ${f.name} folder dissolved`}`);
}

// --- Drag ------------------------------------------------------------------------
// The held element never moves in the DOM while dragged (it is drawn on the glass
// layer, maybe parked in the canvas). Home neighbours get CSS `order` values
// around its own fixed order instead, so its slot travels through the grid; the
// DOM order is rewritten on drop. Re-appending a parked held element would drop
// its pointer capture.
let drag = null;
let seq = [];
const REST_MS = 160;

function gridMetrics() {
  const r = grid.getBoundingClientRect();
  const cs = getComputedStyle(grid);
  const cols = cs.gridTemplateColumns.split(" ").length;
  const colGap = parseFloat(cs.columnGap) || 0;
  const rowGap = parseFloat(cs.rowGap) || 0;
  const rowH = parseFloat(cs.gridAutoRows) || 80;
  return { r, cols, cw: (r.width + colGap) / cols, colGap, ch: rowH + rowGap };
}

function setTarget(t) {
  if (drag.target === t) return;
  drag.target?.el.classList.remove("is-target");
  drag.target = t;
  t?.el.classList.add("is-target");
}

function placeAt(index) {
  const { entry, order } = drag;
  const next = seq.filter((h) => h !== entry);
  next.splice(index, 0, entry);
  const siblings = next.filter((h) => h !== entry).map((h) => h.el);
  flip.transition(siblings, () => {
    next.forEach((h, j) => { if (h !== entry) h.el.style.order = String(order + j - index); });
  }, { physics: "snappy", vertexEffect: "jelly", fragmentEffect: "none" });
  seq = next;
  drag.index = index;
}

function track() {
  const { r, cols, cw, colGap, ch } = gridMetrics();
  const icon = drag.icon;
  // Where the held icon's centre is, not the finger
  const cx = drag.x - drag.offX - r.left;
  const cy = drag.y - drag.offY - r.top;
  const rows = Math.ceil(seq.length / cols);
  const col = Math.max(0, Math.min(cols - 1, Math.floor(cx / cw)));
  const row = Math.max(0, Math.min(rows - 1, Math.floor(cy / ch)));
  const index = Math.max(0, Math.min(seq.length - 1, row * cols + col));
  const dx = cx - col * cw - (cw - colGap) / 2;
  const dy = cy - row * ch - icon / 2;
  const over = seq[index];
  const canGroup = drag.entry.kind === "app" && over !== drag.entry &&
    (over.kind === "app" || over.apps.length < FOLDER_MAX);
  if (canGroup && Math.abs(dx) < icon * 0.36 && Math.abs(dy) < icon * 0.36) { clearPending(); setTarget(over); return; }
  setTarget(null);
  // Make room only once the icon rests between two others: on the way to an
  // icon you mean to group with, the neighbours stay put
  if (index === drag.index) { clearPending(); return; }
  if (drag.pending?.index === index) return;
  clearPending();
  const pending = { index, timer: setTimeout(() => {
    if (drag?.pending !== pending) return;
    drag.pending = null;
    placeAt(index);
  }, REST_MS) };
  drag.pending = pending;
}
function clearPending() {
  if (!drag?.pending) return;
  clearTimeout(drag.pending.timer);
  drag.pending = null;
}

window.addEventListener("pointerdown", (e) => {
  if (!flip.glass?.isWebGL2 || !(e.target instanceof Element)) return;
  const el = e.target.closest(".hs-app") || e.target.closest(".hs-fopen")?.closest(".hs-folder");
  const entry = el && byEl.get(el);
  if (!entry || el.inert) return;
  // One icon at a time: a second finger never lifts another
  if (drag) { e.stopPropagation(); return; }
  if (e.pointerType === "mouse" && e.button !== 0) return;
  const from = entry.kind === "app" && entry.folder ? "panel" : "home";
  if (from === "panel" && open !== entry.folder) return;
  if (from === "home" && open) return;
  const face = el.querySelector(".hs-glyph, .hs-fbox").getBoundingClientRect();
  drag = {
    el, entry, from, pointerId: e.pointerId, target: null, cancelled: false, moved: false,
    x0: e.clientX, y0: e.clientY, x: e.clientX, y: e.clientY, icon: face.width,
    offX: e.clientX - (face.left + face.width / 2), offY: e.clientY - (face.top + face.height / 2),
  };
  if (from === "home") {
    const index = home.indexOf(entry);
    // Spaced so the neighbours always have room on both sides
    const order = index * 2 + home.length * 2;
    seq = [...home];
    const setOrders = () => seq.forEach((h, j) => { h.el.style.order = String(order + j - index); });
    // Neighbours still settling may be parked with a placeholder in their old slot
    const els = seq.map((h) => h.el);
    if (els.some((x) => flip.active.has(x))) flip.transition(els.filter((x) => x !== el), setOrders, { physics: "snappy" });
    else setOrders();
    Object.assign(drag, { index, start: index, order });
  }
}, { capture: true });

window.addEventListener("pointermove", (e) => {
  if (!drag || e.pointerId !== drag.pointerId) return;
  drag.x = e.clientX;
  drag.y = e.clientY;
  if (!drag.moved && Math.hypot(drag.x - drag.x0, drag.y - drag.y0) > 6) drag.moved = true;
  if (drag.moved && drag.from === "home") track();
});
window.addEventListener("scroll", () => { if (drag?.moved && drag.from === "home") track(); }, { passive: true });
// The engine calls onDrop on pointercancel too: note it first (capture phase)
window.addEventListener("pointercancel", (e) => { if (drag && e.pointerId === drag.pointerId) drag.cancelled = true; }, { capture: true });

function settle(el) {
  flip.transition(home.map((h) => h.el).filter((x) => x !== el), () => render(new Set(home.map((h) => h.el))), { physics: "snappy" });
}

function onDrop(el) {
  const d = drag;
  if (!d || d.el !== el) return;
  // Dropped between two icons before the neighbours moved: take that slot now
  if (d.pending && !d.cancelled && !d.target) { clearTimeout(d.pending.timer); placeAt(d.pending.index); }
  clearPending();
  drag = null;
  d.target?.el.classList.remove("is-target");
  // A tap: handled once makeDraggable has sent the icon home
  if (!d.moved && !d.cancelled) queueMicrotask(() => tapEntry(d.entry, { pointer: true }));
  if (d.from === "panel") {
    const r = pBox.getBoundingClientRect();
    const outside = d.x < r.left || d.x > r.right || d.y < r.top || d.y > r.bottom;
    if (d.moved && !d.cancelled && outside) takeOut(d.entry, { skip: d.entry });
    return;
  }
  if (d.moved && !d.cancelled && d.target) { group(d.entry, d.target, { skip: d.entry, base: seq }); return; }
  home = [...seq];
  settle(el);
  if (d.index !== d.start) say(d.entry.name, ` moved to spot ${home.indexOf(d.entry) + 1}`);
}

// Backstop: a pointer that ended without reaching the element's drop handler
const endDrag = (e) => {
  if (!drag || e.pointerId !== drag.pointerId) return;
  queueMicrotask(() => {
    if (!drag || drag.pointerId !== e.pointerId) return;
    clearPending();
    drag.target?.el.classList.remove("is-target");
    if (drag.from === "home") home = [...seq];
    drag = null;
    settle(null);
  });
};
window.addEventListener("pointerup", endDrag);
window.addEventListener("pointercancel", endDrag);

// --- Keyboard: the library adds no keyboard dragging ---------------------------------
function onKey(e, entry) {
  if (e.key === "Escape" && open) {
    e.preventDefault();
    setOpen(null);
    return;
  }
  if (drag) return;
  const inPanel = entry.kind === "app" && entry.folder && open === entry.folder;
  if (inPanel) {
    if (e.key !== "Delete" && e.key !== "Backspace") return;
    e.preventDefault();
    takeOut(entry);
    entry.el.focus({ preventScroll: true });
    return;
  }
  if (open) return;
  const i = home.indexOf(entry);
  if (i === -1) return;
  const { cols } = gridMetrics();
  if (e.key === "g" || e.key === "G") {
    const next = home[i + 1];
    if (entry.kind !== "app" || !next || (next.kind === "folder" && next.apps.length >= FOLDER_MAX)) return;
    e.preventDefault();
    group(entry, next).btn.focus({ preventScroll: true });
    return;
  }
  const to = { ArrowLeft: i - 1, ArrowRight: i + 1, ArrowUp: i - cols, ArrowDown: i + cols, Home: 0, End: home.length - 1 }[e.key];
  if (to === undefined) return;
  e.preventDefault();
  if (to < 0 || to >= home.length || to === i) return;
  const focused = document.activeElement;
  commit(() => {
    const next = home.filter((h) => h !== entry);
    next.splice(to, 0, entry);
    home = next;
  });
  // Re-ordering the DOM blurs the moved element: hand focus straight back
  focused?.focus({ preventScroll: true });
  say(entry.name, ` moved to spot ${to + 1}`);
}

// --- Reset: every icon flies home from wherever it is ---------------------------------
btnReset.addEventListener("click", () => {
  if (drag) return;
  commit(() => {
    open = null;
    apps.forEach((a) => { a.folder = null; });
    utilities.apps = START_FOLDER.map((id) => appById.get(id));
    utilities.apps.forEach((a) => { a.folder = utilities; });
    if (!folders.includes(utilities)) folders.push(utilities), byEl.set(utilities.el, utilities);
    home = START_HOME.map((id) => (id === "@utilities" ? utilities : appById.get(id)));
  }, { physics: "swoop" });
  say("Home screen", " reset");
});

render();
