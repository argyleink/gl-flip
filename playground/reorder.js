// Demo 9: drag-to-reorder setlist. While a row is dragged its neighbours make
// room live: every slot change re-plays them with flip.transition(), so a row
// already sliding one way gets retargeted mid-flight and keeps its velocity.
// The sort underline is one shared element that flies between the sort buttons.
import { flip } from "./app.js";

const SONGS = [
  { title: "Old Blue", tuning: "Open G", bpm: 104, secs: 192 },
  { title: "Cripple Creek", tuning: "Open G", bpm: 132, secs: 148 },
  { title: "Gerudo Valley", tuning: "Double C", bpm: 120, secs: 201 },
  { title: "Shady Grove", tuning: "Sawmill", bpm: 96, secs: 224 },
  { title: "Soldier's Joy", tuning: "Double D", bpm: 126, secs: 167 },
  { title: "Cluck Old Hen", tuning: "Sawmill", bpm: 118, secs: 139 },
  { title: "Angeline the Baker", tuning: "Double D", bpm: 100, secs: 183 },
  { title: "Song of Storms", tuning: "Double C", bpm: 140, secs: 158 },
];

const GRIP = `<svg viewBox="0 0 10 16" aria-hidden="true"><circle cx="2" cy="2" r="1.5"/><circle cx="8" cy="2" r="1.5"/><circle cx="2" cy="8" r="1.5"/><circle cx="8" cy="8" r="1.5"/><circle cx="2" cy="14" r="1.5"/><circle cx="8" cy="14" r="1.5"/></svg>`;
const fmt = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
const initials = (t) => t.split(/\s+/).filter((w) => /^[A-Z]/.test(w)).slice(0, 2).map((w) => w[0]).join("");

const list = document.getElementById("set-list");
const status = document.getElementById("set-status");
const sortBtns = [...document.querySelectorAll("#set-sorts .set-sort")];
const ink = document.getElementById("set-ink");
document.getElementById("set-total").textContent = `${SONGS.length} songs · ${fmt(SONGS.reduce((a, s) => a + s.secs, 0))}`;

const rows = SONGS.map((song, i) => {
  const li = document.createElement("li");
  li.className = "set-row";
  li.dataset.title = song.title;
  li.dataset.bpm = song.bpm;
  li.dataset.secs = song.secs;
  li.innerHTML = `
    <span class="set-glyph tone-${i % 3}" aria-hidden="true">${initials(song.title)}</span>
    <span class="set-text"><strong>${song.title}</strong><span>${song.tuning} · ${song.bpm} bpm</span></span>
    <span class="set-time">${fmt(song.secs)}</span>
    <button type="button" class="drag-handle" aria-label="Move ${song.title} (drag, or arrow keys)">${GRIP}</button>`;
  list.appendChild(li);
  return li;
});

let seq = [...rows]; // current visual order
let custom = [...rows]; // the order you arranged by hand
let sortKey = "custom";
let lastMoved = null;

const announce = (row) => {
  lastMoved = row;
  const b = document.createElement("b");
  b.textContent = row.dataset.title;
  status.replaceChildren(b, ` · ${seq.indexOf(row) + 1} of ${seq.length}`);
};

// --- Shared-element sort underline ------------------------------------------
function setSort(key, { instant = false } = {}) {
  if (key === sortKey && !instant) return;
  sortKey = key;
  const btn = sortBtns.find((b) => b.dataset.sort === key);
  sortBtns.forEach((b) => b.setAttribute("aria-pressed", String(b === btn)));
  if (instant) btn.appendChild(ink);
  else flip.transition(ink, () => btn.appendChild(ink), { physics: "snappy", vertexEffect: "rubberBand", fragmentEffect: "none" });
}

const SORTS = {
  custom: () => [...custom],
  title: () => [...rows].sort((a, b) => a.dataset.title.localeCompare(b.dataset.title)),
  tempo: () => [...rows].sort((a, b) => b.dataset.bpm - a.dataset.bpm),
  length: () => [...rows].sort((a, b) => a.dataset.secs - b.dataset.secs),
};

function applySeq(next, opts) {
  flip.transition(rows, () => {
    seq = next;
    seq.forEach((r) => list.appendChild(r));
  }, opts);
}

sortBtns.forEach((btn) => {
  btn.addEventListener("click", () => {
    if (btn.dataset.sort === sortKey || drag) return;
    setSort(btn.dataset.sort);
    // Toolbar physics: click sorts in quick succession to bend rows mid-flight
    applySeq(SORTS[sortKey]());
    if (lastMoved) announce(lastMoved);
  });
});

// --- Live drag reorder -----------------------------------------------------
// The dragged row never moves in the DOM while held (it is drawn on the glass
// layer, and may be parked in the canvas with a placeholder in its slot).
// Instead its neighbours get CSS `order` values around its own fixed order, so
// its slot travels through the list. The DOM order is rewritten on drop.
let drag = null; // { el, order, offsetY, index, start, pointerId, y }

const pitch = () => {
  const cs = getComputedStyle(list.closest(".set-card"));
  return parseFloat(cs.getPropertyValue("--row-h")) + parseFloat(cs.getPropertyValue("--row-gap"));
};

function placeAt(index) {
  const { el, order } = drag;
  const next = seq.filter((r) => r !== el);
  next.splice(index, 0, el);
  const siblings = next.filter((r) => r !== el);
  flip.transition(siblings, () => {
    next.forEach((r, j) => {
      if (r !== el) r.style.order = String(order + j - index);
    });
  }, { physics: "snappy", vertexEffect: "jelly", fragmentEffect: "none" });
  seq = next;
  drag.index = index;
}

// Capture phase on the window: runs before makeDraggable's own pointerdown on
// the row, so every `order` is in place before the row is lifted off the page.
// (Not on the list: a row still settling may be parked in the glass canvas.)
window.addEventListener("pointerdown", (e) => {
  const handle = e.target instanceof Element && e.target.closest(".drag-handle");
  if (!handle || !flip.glass?.isWebGL2) return;
  // One row at a time: a second finger on another grip never lifts it
  if (drag) { if (handle.closest(".set-row")) e.stopPropagation(); return; }
  if (e.pointerType === "mouse" && e.button !== 0) return;
  const el = handle.closest(".set-row");
  const index = seq.indexOf(el);
  if (index === -1) return;
  // Spaced so the neighbours always have room on both sides
  const order = index * 2 + seq.length * 2;
  const setOrders = () => seq.forEach((r, j) => { r.style.order = String(order + j - index); });
  // Rows still flying (a sort, a previous drop) can be parked in the canvas with
  // a placeholder holding their old slot: capture() brings them home first.
  if (seq.some((r) => flip.active.has(r))) flip.transition(seq, setOrders, { physics: "snappy" });
  else setOrders();
  const top = list.getBoundingClientRect().top + index * pitch();
  drag = { el, order, index, start: index, offsetY: e.clientY - top, pointerId: e.pointerId, y: e.clientY };
}, { capture: true });

// On the window: a lifted row may be parked in the glass canvas, outside the list
function track(y) {
  const raw = (y - drag.offsetY - list.getBoundingClientRect().top) / pitch();
  const index = Math.max(0, Math.min(seq.length - 1, Math.round(raw)));
  if (index !== drag.index) placeAt(index);
}
window.addEventListener("pointermove", (e) => {
  if (!drag || e.pointerId !== drag.pointerId) return;
  drag.y = e.clientY;
  track(e.clientY);
});
// The list scrolls under a held finger: re-pick the slot
window.addEventListener("scroll", () => { if (drag) track(drag.y); }, { passive: true });

// Rewrites the visual order into the DOM (Tab order, screen readers). The
// neighbours keep flying through the rewrite; `el` (if any) is left to its owner.
function settle(el) {
  flip.transition(rows.filter((r) => r !== el), () => {
    seq.forEach((r) => { r.style.order = ""; list.appendChild(r); });
  }, { physics: "snappy" });
}

// Backstop: a pointer that ended without reaching the row's drop handler
const endDrag = (e) => {
  if (!drag || e.pointerId !== drag.pointerId) return;
  queueMicrotask(() => { if (drag && drag.pointerId === e.pointerId) { drag = null; settle(null); } });
};
window.addEventListener("pointerup", endDrag);
window.addEventListener("pointercancel", endDrag);

rows.forEach((row) => {
  flip.makeDraggable(row, {
    handle: ".drag-handle",
    vertexEffect: "cloth",
    fragmentEffect: "glassSheen",
    onDrop(el) {
      if (!drag) return;
      const moved = drag.index !== drag.start;
      drag = null;
      // The row is home here (makeDraggable re-measures it after this returns)
      settle(el);
      if (moved) {
        custom = [...seq];
        setSort("custom");
      }
      announce(el);
    },
  });

  // Keyboard: arrows on the grip move the row one slot (Home/End: ends)
  const handle = row.querySelector(".drag-handle");
  handle.addEventListener("keydown", (e) => {
    const i = seq.indexOf(row);
    const to = { ArrowUp: i - 1, ArrowDown: i + 1, Home: 0, End: seq.length - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    if (drag) return;
    if (to < 0 || to >= seq.length || to === i) return;
    const next = seq.filter((r) => r !== row);
    next.splice(to, 0, row);
    applySeq(next, { physics: "snappy" });
    custom = [...seq];
    setSort("custom");
    handle.focus({ preventScroll: true });
    announce(row);
  });
});

setSort("custom", { instant: true });
