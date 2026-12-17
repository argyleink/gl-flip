// Demo 10: notification stack. One list, two layouts: a collapsed deck (every
// card in the same grid cell, peeking out by depth) and an open list. Every
// change is a plain DOM/class change wrapped in flip.transition(), so tapping
// the deck mid-flight, pinging while it opens or throwing a card while the
// rest are still settling all retarget the springs instead of restarting them.
// A thrown card flies off-screen from wherever you let go, carrying your speed.
import { flip } from "./app.js";

const POOL = [
  { app: "Printer", glyph: "3D", title: "Print finished", body: "Lightning bolt charm · 1h 42m · ready to pull" },
  { app: "GitHub", glyph: "GH", title: "Review requested", body: "Notification stack demo · all checks passed" },
  { app: "Calendar", glyph: "31", title: "Practice in 30 min", body: "Field 4 · bring the orange cones" },
  { app: "Messages", glyph: "JN", title: "Jen", body: "Lunch moved to 1:00, still good?" },
  { app: "Weather", glyph: "WX", title: "Rain from 4 PM", body: "46° and steady through the evening" },
  { app: "Banjo", glyph: "BJ", title: "Practice streak: 6 days", body: "Old Blue in Double C is up next" },
  { app: "Doorbell", glyph: "DB", title: "Package delivered", body: "Front porch · 2 boxes" },
  { app: "Deploys", glyph: "CI", title: "Deploy succeeded", body: "Production · 38s · no errors" },
];
const MAX = 5; // a ping past this throws the oldest card out
const X = `<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M2.5 2.5l7 7M9.5 2.5l-7 7"/></svg>`;

const stage = document.getElementById("nst-stage");
const list = document.getElementById("nst-list");
const btnToggle = document.getElementById("nst-toggle");
const btnPing = document.getElementById("nst-ping");
const btnClear = document.getElementById("nst-clear");
const status = document.getElementById("nst-status");

let cards = []; // newest first; thrown cards leave this array at once
let open = false;
let nextPool = 0;
let made = 0;
let expanded = null; // the one open card showing its actions (open list only)

const MOVE = { physics: "snappy", vertexEffect: "jelly", fragmentEffect: "none" };
// Anything that throws a card out uses rubberBand: jelly bows the mesh by velocity, which at
// throw speed drags the middle of the card (initials, text) sideways off its own box
const THROW = { ...MOVE, vertexEffect: "rubberBand" };

function make({ app, glyph, title, body }, time) {
  const li = document.createElement("li");
  li.className = "nst-card";
  li.dataset.title = title;
  li.innerHTML = `
    <span class="nst-glyph tone-${made++ % 3}" aria-hidden="true">${glyph}</span>
    <button type="button" class="nst-text nst-main">
      <span class="nst-meta"><b>${app}</b><span>${time}</span></span>
      <strong>${title}</strong>
      <span class="nst-body">${body}</span>
    </button>
    <button type="button" class="nst-x" aria-label="Dismiss: ${title}">${X}</button>
    <span class="nst-more">
      <button type="button" class="nst-act" data-act="snooze">Snooze</button>
      <button type="button" class="nst-act" data-act="read">Mark read</button>
    </span>`;
  // Buttons inside the card are buttons, not drag starts
  li.querySelectorAll(".nst-x, .nst-act").forEach((b) => b.addEventListener("pointerdown", (e) => e.stopPropagation()));
  li.querySelector(".nst-x").addEventListener("click", () => {
    if (cards.includes(li)) dismiss(li, 1);
  });
  li.querySelector('[data-act="read"]').addEventListener("click", () => {
    if (cards.includes(li)) dismiss(li, -1, "marked read");
  });
  li.querySelector('[data-act="snooze"]').addEventListener("click", () => {
    if (cards.includes(li)) snooze(li);
  });
  // Keyboard (and the CSS fallback) activate the card through its main button.
  // A pointer tap with WebGL2 is read in onThrow instead: a lifted card is
  // parked in the glass canvas, so the click lands on whatever is under the
  // pointer, not on the card.
  li.querySelector(".nst-main").addEventListener("click", (e) => {
    if (e.detail > 0 && flip.glass?.isWebGL2) return;
    tap(li);
  });
  flip.makeDraggable(li, { vertexEffect: "cloth", fragmentEffect: "glassSheen", onDrop: onThrow });
  return li;
}

// Depth, stacking and reachability follow the array; CSS turns depth into the peek
function layout() {
  cards.forEach((c, i) => {
    c.dataset.depth = String(Math.min(i, 3));
    c.style.zIndex = String(cards.length - i);
    // Cards hidden under the top one are out of the Tab order and the a11y tree
    c.inert = !open && i > 0;
    c.classList.toggle("is-expanded", c === expanded);
    // In the deck the main button opens the whole list, not this card
    const main = c.querySelector(".nst-main");
    if (open) main.setAttribute("aria-expanded", String(c === expanded));
    else main.removeAttribute("aria-expanded");
  });
  list.classList.toggle("is-open", open);
  stage.dataset.count = String(cards.length);
  btnToggle.setAttribute("aria-expanded", String(open));
  btnToggle.textContent = open ? "Collapse" : `Show all${cards.length > 1 ? ` (${cards.length})` : ""}`;
  btnToggle.disabled = cards.length < 2 && !open;
  btnClear.disabled = cards.length === 0;
}

const say = (msg, title) => {
  const parts = [];
  if (title) { const b = document.createElement("b"); b.textContent = title; parts.push(b, " · "); }
  parts.push(msg);
  status.replaceChildren(...parts);
};
const left = () => `${cards.length} left`;

// A thrown card leaves the flow at once (absolutely placed, off the edge of the
// viewport) so its neighbours close the gap in the same transition.
function throwOut(el, dir) {
  const r = el.getBoundingClientRect();
  const l = list.getBoundingClientRect();
  el.style.top = `${r.top - l.top}px`;
  el.style.width = `${r.width}px`;
  el.style.margin = "0"; // the deck depth margins would offset it from where it was measured
  el.style.left = dir > 0 ? `${window.innerWidth - l.left + 32}px` : `${-l.left - r.width - 32}px`;
  el.classList.add("is-gone");
  el.inert = true;
  if (expanded === el) expanded = null;
  cards = cards.filter((c) => c !== el);
  removeWhenLanded(el);
}

// Removed only once the glass layer lets go of it (CSS fallback: after its 420ms)
function removeWhenLanded(el) {
  const t0 = performance.now();
  const tick = () => {
    const age = performance.now() - t0;
    if ((age > 480 && !flip.active.has(el)) || age > 4000) {
      flip.forget(el);
      el.remove();
      return;
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

function toggle() {
  if (cards.length < 2 && !open) return;
  flip.transition(cards, () => { open = !open; expanded = null; layout(); }, MOVE);
  say(open ? "Open" : "Stacked", `${cards.length} notifications`);
}

// Tap: the deck opens; in the open list a card grows to show its actions
// (one at a time) while its neighbours make room
function tap(el) {
  if (!cards.includes(el)) return;
  if (!open) { if (cards.length > 1) toggle(); else expand(el); return; }
  expand(el);
}
function expand(el) {
  const next = expanded === el ? null : el;
  flip.transition(cards, () => { expanded = next; layout(); }, MOVE);
  say(next ? "details" : "folded", el.dataset.title);
}

// Snooze sends a card to the bottom of the list (or the back of the deck)
function snooze(el) {
  const wasFocused = el.contains(document.activeElement);
  flip.transition(cards, () => {
    cards = [...cards.filter((c) => c !== el), el];
    list.appendChild(el);
    expanded = null;
    layout();
  }, { ...MOVE, physics: "swoop" });
  if (wasFocused) el.querySelector(".nst-main").focus({ preventScroll: true });
  say("snoozed to the bottom", el.dataset.title);
}

function dismiss(el, dir, verb = "dismissed") {
  const rest = cards.filter((c) => c !== el);
  const wasFocused = el.contains(document.activeElement);
  flip.transition([el, ...rest], () => { throwOut(el, dir); layout(); }, THROW);
  if (wasFocused) (cards[0]?.querySelector(".nst-main") || btnPing).focus({ preventScroll: true });
  say(`${verb} · ${left()}`, el.dataset.title);
}

function ping() {
  const data = POOL[nextPool++ % POOL.length];
  const el = make(data, "now");
  // Starts just above the list, out of the flow, so nothing moves before capture
  el.classList.add("is-entering");
  el.dataset.depth = "0";
  el.style.zIndex = String(cards.length + 2);
  list.prepend(el);
  const oldest = cards.length >= MAX ? cards[cards.length - 1] : null;
  flip.transition([el, ...cards], () => {
    if (oldest) throwOut(oldest, 1);
    el.classList.remove("is-entering");
    cards.unshift(el);
    if (!open) expanded = null;
    layout();
  }, { ...(oldest ? THROW : MOVE), physics: "bouncy" });
  say(oldest ? `new · ${oldest.dataset.title} made room` : "new", data.title);
}

function clearAll() {
  // Staggered, newest first; each throw is its own transition, so the rest keep
  // closing the gap while the next one leaves
  [...cards].forEach((c, i) => setTimeout(() => { if (cards.includes(c)) dismiss(c, 1); }, i * 70));
}

// --- Swipe to dismiss ------------------------------------------------------
// The pointer is tracked on the window (capture phase): a held card may be
// parked inside the glass canvas, outside the list, while it is dragged.
let press = null; // { el, id, x, lastX, moved, cancelled }

window.addEventListener("pointerdown", (e) => {
  const el = e.target instanceof Element && e.target.closest(".nst-card");
  if (!el || !cards.includes(el) || e.target.closest(".nst-x, .nst-act")) { press = null; return; }
  press = { el, id: e.pointerId, x: e.clientX, y: e.clientY, lastX: e.clientX, moved: false, cancelled: false };
}, { capture: true });
window.addEventListener("pointermove", (e) => {
  if (!press || e.pointerId !== press.id) return;
  press.lastX = e.clientX;
  if (Math.hypot(e.clientX - press.x, e.clientY - press.y) > 6) press.moved = true;
}, { capture: true });
// Touch: a vertical page scroll cancels the pointer; that is never a throw
window.addEventListener("pointercancel", (e) => {
  if (press && e.pointerId === press.id) press.cancelled = true;
}, { capture: true });

function onThrow(el, { vx }) {
  if (!press || press.el !== el || press.cancelled || !cards.includes(el)) return;
  if (!press.moved) {
    // A tap: handled once makeDraggable has sent the card home
    queueMicrotask(() => tap(el));
    return;
  }
  const dx = press.lastX - press.x;
  const w = el.getBoundingClientRect().width;
  const flung = Math.abs(vx) > 900 && Math.abs(dx) > 16 && Math.sign(vx) === Math.sign(dx);
  if (!flung && Math.abs(dx) < Math.min(140, w * 0.4)) return; // springs home
  const dir = flung ? Math.sign(vx) : Math.sign(dx);
  // makeDraggable flies `el` from the drop point to its new (off-screen) slot
  // with the release velocity; the rest close the gap around it
  flip.transition(cards.filter((c) => c !== el), () => { throwOut(el, dir); layout(); }, THROW);
  say(`swiped away · ${left()}`, el.dataset.title);
}

btnToggle.addEventListener("click", toggle);
btnPing.addEventListener("click", ping);
btnClear.addEventListener("click", clearAll);

// Initial deck, no animation
cards = POOL.slice(0, 4).map((d, i) => make(d, ["2m", "9m", "24m", "1h"][i]));
nextPool = 4;
cards.forEach((c) => list.appendChild(c));
layout();
