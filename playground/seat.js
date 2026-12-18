// Demo 17: Seating Plan. Fourteen guests, each ONE <button> that lives in a
// seat around one of three round tables or in the lobby. A table re-spaces its
// ring whenever someone sits down or gets up, so a single move slides everyone
// already seated there around the circle while the mover arcs in. Drag a guest
// onto a table (onto a full one and you swap with whoever is nearest), or tap
// a guest, then a table, the lobby or another guest. Seat by party, Shuffle
// and Everyone up move the whole room; press again mid-flight and every guest
// in the air turns toward their newest seat.
import { flip } from "./app.js";

const CAP = 6;
const PARTIES = [
  { id: "hale", name: "Hale", guests: ["Iris", "Owen", "June", "Theo"] },
  { id: "moreno", name: "Moreno", guests: ["Lucia", "Mateo", "Ines"] },
  { id: "quist", name: "Quist", guests: ["Nora", "Sven", "Edda"] },
  { id: "lund", name: "Lund", guests: ["Kai", "Mira"] },
  { id: "abara", name: "Abara", guests: ["Femi", "Zola"] },
];
// Where the room starts: table index per guest name, missing = lobby
const START = { Iris: 0, Owen: 0, Lucia: 0, Nora: 0, June: 1, Mateo: 1, Sven: 1, Kai: 2, Femi: 2 };

const stage = document.getElementById("sp-stage");
const lobby = document.getElementById("sp-lobby");
const lobbyEmpty = document.getElementById("sp-lobby-empty");
const status = document.getElementById("sp-status");
const tables = [...stage.querySelectorAll(".sp-table")].map((root, i) => ({
  i,
  root,
  ring: root.querySelector(".sp-ring"),
  top: root.querySelector(".sp-top"),
  count: root.querySelector(".sp-count"),
  slots: [],
}));

const guests = [];
for (const p of PARTIES) {
  for (const name of p.guests) {
    const el = document.createElement("button");
    el.type = "button";
    el.className = `sp-guest p-${p.id}`;
    el.textContent = name[0] + p.name[0];
    el.title = `${name} ${p.name}`;
    guests.push({ name, party: p, el, at: START[name] ?? -1, order: guests.length });
  }
}
const byEl = new Map(guests.map((g) => [g.el, g]));
let picked = null;
let preview = null; // { g, t, k }: a dragged guest hovering a table opens seat k there

const seated = (t) => guests.filter((g) => g.at === t).sort((a, b) => a.order - b.order);
const where = (at) => (at === -1 ? "the lobby" : `table ${at + 1}`);

// Seats are spaced evenly for however many sit at a table, starting at 12
// o'clock. Every table keeps CAP static seat <div>s (spares hidden); only
// guests animate.
function layoutRing(t, n) {
  while (t.slots.length < CAP) {
    const s = document.createElement("div");
    s.className = "sp-seat";
    t.ring.appendChild(s);
    t.slots.push(s);
  }
  t.slots.forEach((s, k) => {
    s.hidden = k >= n;
    const a = -Math.PI / 2 + (k / Math.max(n, 1)) * Math.PI * 2;
    s.style.left = `${(50 + Math.cos(a) * 41).toFixed(2)}%`;
    s.style.top = `${(50 + Math.sin(a) * 41).toFixed(2)}%`;
  });
}

// Put every element where the state says, with no animation of its own. Only
// moves what is out of place: re-appending a focused button blurs it.
// `hold`: a guest under the pointer. It may be parked in the glass canvas
// with pointer capture, and moving it in the DOM would drop the drag.
function render({ hold = null } = {}) {
  // Lobby first so leaving guests free their seat before rings shrink
  seated(-1).filter((g) => g !== hold).forEach((g, k) => {
    if (lobby.children[k] !== g.el) lobby.insertBefore(g.el, lobby.children[k] || null);
  });
  for (const t of tables) {
    const list = seated(t.i);
    const gap = preview && preview.t === t.i ? preview.k : -1;
    layoutRing(t, list.length + (gap === -1 ? 0 : 1));
    list.forEach((g, k) => {
      if (g === hold) return;
      const slot = t.slots[gap !== -1 && k >= gap ? k + 1 : k];
      if (g.el.parentNode !== slot) slot.appendChild(g.el);
    });
    t.root.classList.toggle("is-hover", gap !== -1);
    t.count.textContent = `${list.length}/${CAP}`;
    t.root.classList.toggle("is-full", list.length >= CAP);
    const full = list.length >= CAP;
    t.top.setAttribute("aria-label", `Table ${t.i + 1}, ${list.length} of ${CAP} seated${
      picked && picked.at !== t.i ? (full ? `, swap ${picked.name} in` : `, seat ${picked.name} here`) : ""}`);
  }
  lobbyEmpty.hidden = guests.some((g) => g.at === -1);
  for (const g of guests) {
    g.el.className = `sp-guest p-${g.party.id}${g === picked ? " is-picked" : ""}${g.el === held ? " is-held" : ""}`;
    g.el.setAttribute("aria-pressed", String(g === picked));
    g.el.setAttribute("aria-label", `${g.name} ${g.party.name}, ${where(g.at)}`);
  }
  stage.classList.toggle("has-pick", Boolean(picked));
}

const SLIDE = { physics: "snappy", vertexEffect: "none", fragmentEffect: "none" };

// One state change, one capture of every guest, one DOM write. Guests that
// change table (or leave the lobby) arc on swoop with the toolbar's effects;
// the ones that only shuffle round their own ring slide on snappy. A guest
// already in flight is captured where it is drawn right now, so it turns
// around with its velocity instead of restarting.
function commit(mutate, { skip = null } = {}) {
  const before = new Map(guests.map((g) => [g, g.at]));
  const focused = document.activeElement;
  const els = guests.filter((g) => g.el !== skip).map((g) => g.el);
  const snap = flip.capture(els);
  // No-WebGL drag: the held guest flies home from where it was let go
  if (held) { held.style.translate = ""; held.classList.remove("is-held"); held = null; }
  preview = null;
  mutate();
  render();
  const travel = new Map();
  const slide = new Map();
  for (const [el, rect] of snap) (byEl.get(el).at !== before.get(byEl.get(el)) ? travel : slide).set(el, rect);
  // zIndex: the glass layer sorts by it, so travellers pass over seated guests
  flip.play(travel, { physics: "swoop", zIndex: 10 });
  flip.play(slide, SLIDE);
  // Reparenting a focused guest blurs it: hand focus back to the same guest
  if (focused !== document.activeElement && byEl.has(focused)) focused.focus({ preventScroll: true });
}

function say(text, tail = "") {
  const b = document.createElement("b");
  b.textContent = text;
  status.replaceChildren(b, tail);
}

// Seat g at table t (or the lobby, t = -1). A full table swaps g with the
// seated guest nearest to `near` (a drop point), else the last to sit down.
function move(g, t, near = null, { skip = null } = {}) {
  if (g.at === t) { say(`${g.name} is already at ${where(t)}`); return; }
  const list = t === -1 ? [] : seated(t);
  if (list.length >= CAP) {
    let other = list[list.length - 1];
    if (near) {
      let best = Infinity;
      for (const o of list) {
        const r = o.el.getBoundingClientRect();
        const d = Math.hypot(near.x - (r.left + r.width / 2), near.y - (r.top + r.height / 2));
        if (d < best) { best = d; other = o; }
      }
    }
    swap(g, other, { skip });
    return;
  }
  const from = g.at;
  // Dropped where a seat opened up: sit between the two neighbours there
  const k = preview && preview.g === g && preview.t === t ? preview.k : list.length;
  const order = k >= list.length ? nextOrder() : k === 0 ? list[0].order - 1 : (list[k - 1].order + list[k].order) / 2;
  commit(() => { g.at = t; g.order = order; picked = null; }, { skip });
  say(`${g.name} ${t === -1 ? "gets up" : `sits at table ${t + 1}`}`, from === -1 ? "" : ` · from ${where(from)}`);
}

function swap(a, b, { skip = null } = {}) {
  if (a === b) return;
  if (a.at === b.at) {
    // Same table (or both in the lobby): trade places
    commit(() => { [a.order, b.order] = [b.order, a.order]; picked = null; }, { skip });
    say(`${a.name} and ${b.name} trade ${a.at === -1 ? "places in the lobby" : "seats"}`);
    return;
  }
  commit(() => {
    [a.at, b.at] = [b.at, a.at];
    [a.order, b.order] = [b.order, a.order];
    picked = null;
  }, { skip });
  say(`${a.name} and ${b.name} swap`, ` · ${a.name} to ${where(a.at)}, ${b.name} to ${where(b.at)}`);
}

let orderSeq = guests.length;
const nextOrder = () => ++orderSeq;

function pick(g) {
  if (picked === g) {
    picked = null;
    render();
    say(`${g.name} stays put`);
    return;
  }
  if (picked) { swap(picked, g); return; }
  picked = g;
  render();
  say(`${g.name} picked`, " · tap a table, the lobby or another guest (1-3, 0 from the keyboard)");
}

function seatByParty() {
  // Largest party first, each into the first table with room for all of it;
  // a party that fits nowhere waits in the lobby rather than splitting up
  const free = tables.map(() => CAP);
  const plan = new Map();
  for (const p of [...PARTIES].sort((a, b) => b.guests.length - a.guests.length)) {
    const t = free.findIndex((f) => f >= p.guests.length);
    if (t !== -1) free[t] -= p.guests.length;
    plan.set(p, t);
  }
  commit(() => {
    picked = null;
    guests.forEach((g, k) => { g.at = plan.get(g.party); g.order = k; });
  });
  say("Seated by party", " · nobody sits apart from their own");
}

function shuffled(list) {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function shuffle() {
  const seats = shuffled(tables.flatMap((t) => Array(CAP).fill(t.i)));
  commit(() => {
    picked = null;
    shuffled(guests).forEach((g, k) => { g.at = seats[k]; g.order = nextOrder(); });
  });
  say("Shuffled", ` · ${guests.length} guests, ${tables.length * CAP} seats`);
}

function allUp() {
  if (!guests.some((g) => g.at !== -1)) { say("Everyone is already up"); return; }
  commit(() => { picked = null; guests.forEach((g) => { g.at = -1; }); });
  say("Everyone up", " · the room is empty");
}

// Taps with WebGL2 arrive through makeDraggable's onDrop: a grabbed guest is
// parked in the glass canvas, so a click on it does not come from the seat
// it was in. Keyboard clicks (detail 0) and the no-WebGL tier come through
// here. Bound on the window: a parked guest's events bubble canvas -> body,
// never through a table.
const dragOn = () => flip.glass.isWebGL2;
window.addEventListener("click", (e) => {
  if (!(e.target instanceof Element)) return;
  const gEl = e.target.closest(".sp-guest");
  const g = gEl && byEl.get(gEl);
  if (g) {
    if (e.detail === 0 || (!dragOn() && !(g.el === quiet.el && performance.now() < quiet.until))) pick(g);
    return;
  }
  const top = e.target.closest(".sp-top");
  if (top) {
    const t = tables.find((x) => x.top === top);
    if (picked) move(picked, t.i);
    else say(`Table ${t.i + 1}`, ` · ${seated(t.i).map((x) => x.name).join(", ") || "nobody yet"}`);
    return;
  }
  if (e.target.closest("#sp-lobby-zone")) {
    if (picked) move(picked, -1);
    else if (e.target.closest(".sp-lobby-btn")) say("Lobby", ` · ${seated(-1).map((x) => x.name).join(", ") || "nobody waiting"}`);
    return;
  }
  const btn = e.target.closest("[data-sp]");
  if (!btn) return;
  if (btn.dataset.sp === "party") seatByParty();
  else if (btn.dataset.sp === "shuffle") shuffle();
  else if (btn.dataset.sp === "up") allUp();
});

// The drop zone (table ring or lobby) under a point, or null
function zoneAt(x, y) {
  const zones = [
    ...tables.map((t) => ({ t: t.i, r: t.ring.getBoundingClientRect() })),
    { t: -1, r: document.getElementById("sp-lobby-zone").getBoundingClientRect() },
  ];
  return zones.find(({ r }) => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom)?.t ?? null;
}

const quiet = { el: null, until: 0 }; // swallow the click a no-WebGL drag ends with
let held = null; // the guest a no-WebGL drag is moving with CSS translate

// While a guest is dragged over a table with room, that table opens a seat at
// the pointer's angle and everyone there slides apart for it. Only the seated
// guests move (snappy); the held guest stays with the pointer.
// Which of n evenly spaced seats round table t is nearest the point
function seatIndexAt(t, n, x, y) {
  const r = tables[t].ring.getBoundingClientRect();
  const a = Math.atan2(y - (r.top + r.height / 2), x - (r.left + r.width / 2)) + Math.PI / 2;
  return ((Math.round((a / (Math.PI * 2)) * n) % n) + n) % n;
}

// Dropped back on its own table: take the seat nearest the drop, and the
// guests in between shift one seat round to make room
function turnTo(g, x, y, skip) {
  const others = seated(g.at).filter((o) => o !== g);
  const k = seatIndexAt(g.at, others.length + 1, x, y);
  const order = k >= others.length ? nextOrder() : k === 0 ? others[0].order - 1 : (others[k - 1].order + others[k].order) / 2;
  const moved = seated(g.at).indexOf(g) !== k;
  commit(() => { picked = null; g.order = order; }, { skip });
  if (moved) say(`${g.name} moves round table ${g.at + 1}`);
}

function hover(g, x, y) {
  let next = null;
  const t = zoneAt(x, y);
  if (t != null && t !== -1 && t !== g.at && seated(t).length < CAP) {
    next = { g, t, k: seatIndexAt(t, seated(t).length + 1, x, y) };
  }
  if ((next && preview && next.t === preview.t && next.k === preview.k) || (!next && !preview)) return;
  const affected = new Set([next?.t, preview?.t]);
  const els = guests.filter((o) => o !== g && affected.has(o.at)).map((o) => o.el);
  const snap = flip.capture(els);
  preview = next;
  render({ hold: g });
  flip.play(snap, SLIDE);
}

function endHover() {
  if (!preview) return;
  const { t, g } = preview;
  const snap = flip.capture(seated(t).map((o) => o.el));
  preview = null;
  render({ hold: g });
  flip.play(snap, SLIDE);
}

function dropAt(g, x, y, vx, vy, skip) {
  const px = x + vx * 0.12, py = y + vy * 0.12;
  // Dropped onto another guest: swap with them
  const onto = guests.find((o) => {
    if (o === g) return false;
    const r = o.el.getBoundingClientRect();
    return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
  });
  if (onto) { swap(g, onto, { skip }); return; }
  // The table that opened a seat wins; else wherever the flick points; else
  // wherever it was let go. Let go over nothing and the guest goes back.
  const t = preview && preview.g === g ? preview.t : zoneAt(px, py) ?? zoneAt(x, y);
  if (t != null && t !== -1 && t === g.at) { turnTo(g, x, y, skip); return; }
  if (t == null || t === g.at) { commit(() => { picked = null; }, { skip }); return; }
  move(g, t, { x, y }, { skip });
}

for (const g of guests) {
  let down = null;
  let cancelled = false;
  g.el.addEventListener("pointerdown", (e) => {
    cancelled = false;
    down = e.pointerType === "mouse" && e.button !== 0 ? null : { x: e.clientX, y: e.clientY };
  });
  // The engine ends a drag on pointercancel with the same onDrop: undo instead
  g.el.addEventListener("pointercancel", () => { if (down) cancelled = true; });
  // Pointer capture keeps moves on the guest even while it is parked
  g.el.addEventListener("pointermove", (e) => {
    if (!down || !dragOn() || Math.hypot(e.clientX - down.x, e.clientY - down.y) < 6) return;
    hover(g, e.clientX, e.clientY);
  });
  flip.makeDraggable(g.el, {
    vertexEffect: "cloth",
    fragmentEffect: "glassSheen",
    onDrop(el, { x, y, vx, vy }) {
      const start = down;
      down = null;
      if (!start || Math.hypot(x - start.x, y - start.y) < 6) { endHover(); pick(g); return; }
      if (cancelled) { cancelled = false; commit(() => { picked = null; }, { skip: el }); return; }
      dropAt(g, x, y, vx, vy, el);
    },
  });
  // No WebGL: makeDraggable is off, so the guest follows the finger in CSS
  // and the drop runs the same FLIP (the engine falls back to the DOM)
  g.el.addEventListener("pointerdown", (e) => {
    if (dragOn() || (e.pointerType === "mouse" && e.button !== 0)) return;
    const sx = e.clientX, sy = e.clientY;
    let moved = false;
    g.el.setPointerCapture(e.pointerId);
    const onMove = (m) => {
      if (!moved && Math.hypot(m.clientX - sx, m.clientY - sy) < 6) return;
      moved = true;
      held = g.el;
      g.el.classList.add("is-held");
      g.el.style.translate = `${m.clientX - sx}px ${m.clientY - sy}px`;
      hover(g, m.clientX, m.clientY);
    };
    const onUp = (u) => {
      g.el.removeEventListener("pointermove", onMove);
      g.el.removeEventListener("pointerup", onUp);
      g.el.removeEventListener("pointercancel", onUp);
      if (!moved) return;
      // The click that follows a drag must not also pick the guest
      quiet.el = g.el;
      quiet.until = performance.now() + 400;
      if (u.type === "pointercancel") { commit(() => {}); return; }
      dropAt(g, u.clientX, u.clientY, 0, 0, null);
    };
    g.el.addEventListener("pointermove", onMove);
    g.el.addEventListener("pointerup", onUp);
    g.el.addEventListener("pointercancel", onUp);
  });
}

// Capture phase, so the playground's page shortcuts (Space shuffles the bento)
// never act behind the plan while a guest has focus.
window.addEventListener("keydown", (e) => {
  if (!(e.target instanceof Element) || e.ctrlKey || e.metaKey || e.altKey) return;
  const g = byEl.get(e.target);
  const k = e.key;
  let handled = true;
  if (k === "Escape" && picked && (g || stage.contains(e.target))) { picked = null; render(); say("Pick cleared"); }
  else if (g && /^[1-3]$/.test(k)) move(g, Number(k) - 1);
  else if (g && k === "0") move(g, -1);
  else handled = false;
  if (handled) { e.preventDefault(); e.stopImmediatePropagation(); }
}, true);

render();
say("Drag a guest to a table", ` · ${guests.length} guests in ${PARTIES.length} parties, ${tables.length} tables of ${CAP}`);
