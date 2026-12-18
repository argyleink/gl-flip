// Demo 12: Pick & Pack. Each product's thumbnail is ONE element (an <li>) that
// lives either in its shelf slot or in the bag. Adding, removing, opening the
// bag and emptying it all move those same elements, so every click retargets
// whatever is already in the air instead of spawning a copy.
import { flip } from "./app.js";

const ITEMS = [
  { id: "vessel", name: "Monolith Vessel", lot: 2346, price: 48,
    svg: `<svg viewBox="0 0 90 120"><rect x="26" y="14" width="38" height="92" rx="18" fill="#171717"/><circle cx="45" cy="40" r="5" fill="#525252"/><rect x="38" y="4" width="14" height="14" rx="6" fill="#171717"/></svg>` },
  { id: "canister", name: "Alloy Canister", lot: 2341, price: 36,
    svg: `<svg viewBox="0 0 90 120"><rect x="24" y="22" width="42" height="82" rx="8" fill="#a3a3a3"/><rect x="28" y="14" width="34" height="9" rx="3" fill="#737373"/><rect x="24" y="52" width="42" height="4" fill="#8a8a8a"/></svg>` },
  { id: "stylus", name: "Hex Stylus Set", lot: 2338, price: 24,
    svg: `<svg viewBox="0 0 110 110"><rect x="14" y="26" width="82" height="9" rx="3" fill="#262626"/><rect x="14" y="43" width="82" height="9" rx="3" fill="#737373"/><rect x="14" y="60" width="82" height="9" rx="3" fill="#a3a3a3"/><rect x="14" y="77" width="82" height="9" rx="3" fill="#171717"/></svg>` },
  { id: "sphere", name: "Lens Sphere 04", lot: 2335, price: 62,
    svg: `<svg viewBox="0 0 110 110"><circle cx="55" cy="52" r="32" fill="#d4d4d4" stroke="#171717" stroke-width="3"/><ellipse cx="44" cy="40" rx="9" ry="6" fill="#fafafa"/><rect x="38" y="88" width="34" height="6" rx="3" fill="#171717"/></svg>` },
  { id: "clamp", name: "Bench Clamp", lot: 2329, price: 29,
    svg: `<svg viewBox="0 0 110 110"><path d="M30 20h44v14H44v42h30v14H30z" fill="#262626"/><rect x="70" y="44" width="8" height="24" rx="2" fill="#737373"/><rect x="58" y="52" width="34" height="8" rx="4" fill="#a3a3a3"/></svg>` },
  { id: "tray", name: "Parts Tray", lot: 2322, price: 18,
    svg: `<svg viewBox="0 0 120 100"><rect x="12" y="34" width="96" height="40" rx="6" fill="#737373"/><rect x="18" y="40" width="26" height="28" rx="3" fill="#a3a3a3"/><rect x="47" y="40" width="26" height="28" rx="3" fill="#a3a3a3"/><rect x="76" y="40" width="26" height="28" rx="3" fill="#a3a3a3"/></svg>` },
];

const X = `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8"/></svg>`;
const money = (n) => `$${n}`;

const shelf = document.getElementById("pk-shelf");
const bag = document.getElementById("pk-bag");
const list = document.getElementById("pk-list");
const shell = bag.querySelector(".pk-shell");
const head = bag.querySelector(".pk-head");
const toggle = document.getElementById("pk-toggle");
const countEl = document.getElementById("pk-count");
const totalEl = document.getElementById("pk-total");
const status = document.getElementById("pk-status");
const btnAll = document.getElementById("pk-all");
const btnEmpty = document.getElementById("pk-empty");

const items = ITEMS.map((p) => {
  const card = document.createElement("article");
  card.className = "pk-card";
  card.innerHTML = `
    <div class="pk-slot"><span class="pk-ghost" aria-hidden="true">In the bag</span></div>
    <div class="pk-meta"><strong>${p.name}</strong><span>LOT ${p.lot}</span></div>
    <div class="pk-buy"><span class="pk-price">${money(p.price)}</span>
      <button type="button" class="pk-add" data-pk="add" data-id="${p.id}">Add</button></div>`;
  const li = document.createElement("div");
  li.className = "pk-item at-shelf";
  li.dataset.id = p.id;
  li.innerHTML = `
    <span class="pk-art" aria-hidden="true">${p.svg}</span>
    <span class="pk-text"><strong>${p.name}</strong><span>${money(p.price)} · LOT ${p.lot}</span></span>
    <button type="button" class="pk-remove" data-pk="remove" data-id="${p.id}" aria-label="Remove ${p.name} from the bag">${X}</button>`;
  const slot = card.querySelector(".pk-slot");
  slot.appendChild(li);
  shelf.appendChild(card);
  return { ...p, card, slot, li, btn: card.querySelector(".pk-add") };
});
const byId = new Map(items.map((it) => [it.id, it]));

let packed = []; // items in the bag, in the order they went in
let open = false;

// Put every element where the state says, with no animation of its own
function render() {
  for (const it of items) {
    const inBag = packed.includes(it);
    // A shelf item still parked in the glass canvas (settling after it landed)
    // keeps its shelf slot: pulling it out would make Parking drop the track.
    if (!inBag && it.li.parentNode !== it.slot && it.li.parentNode !== flip.glass.canvas) it.slot.appendChild(it.li);
    it.card.classList.toggle("is-out", inBag);
    it.btn.textContent = inBag ? "Remove" : "Add";
    it.btn.classList.toggle("is-in", inBag);
    it.btn.setAttribute("aria-label", `${inBag ? "Remove" : "Add"} ${it.name}`);
  }
  packed.forEach((it) => list.appendChild(it.li));
  const n = packed.length;
  const inBagAs = open && n > 0 ? "at-row" : "at-chip";
  for (const it of items) {
    const inBag = packed.includes(it);
    it.li.className = `pk-item ${inBag ? inBagAs : "at-shelf"}`;
    // On the shelf the card already names it; in the bag it is a named list item
    it.li.setAttribute("role", inBag ? "listitem" : "none");
    if (inBag) it.li.setAttribute("aria-label", `${it.name}, ${money(it.price)}`);
    else it.li.removeAttribute("aria-label");
  }
  bag.dataset.open = String(open && n > 0);
  bag.classList.toggle("is-empty", n === 0);
  toggle.setAttribute("aria-expanded", String(open && n > 0));
  toggle.disabled = n === 0;
  countEl.textContent = n ? `${n} item${n > 1 ? "s" : ""}` : "Bag is empty";
  totalEl.textContent = n ? money(packed.reduce((a, it) => a + it.price, 0)) : "";
  btnAll.disabled = n === items.length;
  btnEmpty.disabled = n === 0;
}

const CHROME = { physics: "snappy", vertexEffect: "none", fragmentEffect: "none" };

// One mutation, three motion groups. Travellers (changing container) arc over
// on swoop with the toolbar's effects; bag neighbours reflow on snappy; the
// bag's backdrop and header morph with no effects. Every group is captured
// before the single DOM write, so an element already in flight is picked up
// from wherever it is drawn right now and keeps its velocity.
//
// Neighbours are only the items in the bag: an item resting on the shelf never
// joins in, so it is never redrawn on the glass layer over the bag. They always
// pass contentChanged, because a chip, a row and a shelf plate are different
// pictures of the same element and a cached texture may be the wrong one.
function commit(mutate, { travel = [] } = {}) {
  const movers = travel.map((it) => it.li);
  const before = [...packed];
  const sTravel = flip.capture(movers, { contentChanged: true });
  const sShell = flip.capture(shell);
  const sHead = flip.capture(head, { contentChanged: true });
  const sOthers = flip.capture(before.map((it) => it.li).filter((li) => !movers.includes(li)), { contentChanged: true });
  mutate();
  render();
  // zIndex: the glass layer sorts by it, so a traveller stays above the chips it passes the whole flight
  flip.play(sTravel, { physics: "swoop", contentChanged: true, zIndex: 10 });
  flip.play(sOthers, { ...CHROME, contentChanged: true });
  flip.play(sShell, CHROME);
  flip.play(sHead, { ...CHROME, contentChanged: true });
}

function say(text) {
  const n = packed.length;
  const b = document.createElement("b");
  b.textContent = text;
  status.replaceChildren(b, n ? ` · ${countEl.textContent} · ${totalEl.textContent}` : " · bag is empty");
}

function add(it) {
  if (packed.includes(it)) return;
  commit(() => { packed = [...packed, it]; }, { travel: [it] });
  say(`${it.name} packed`);
}

function remove(it, { refocus = false } = {}) {
  if (!packed.includes(it)) return;
  commit(() => {
    packed = packed.filter((x) => x !== it);
    if (!packed.length) open = false;
  }, { travel: [it] });
  // The × that had focus just flew back to the shelf, where it is hidden
  if (refocus) it.btn.focus({ preventScroll: true });
  say(`${it.name} back on the shelf`);
}

function setOpen(next) {
  if (next === open || (!packed.length && next)) return;
  commit(() => { open = next; });
}

function addAll() {
  const rest = items.filter((it) => !packed.includes(it));
  if (!rest.length) return;
  commit(() => { packed = [...packed, ...rest]; }, { travel: rest });
  // Add all just went disabled under the pointer or keyboard: hand focus on
  if (document.activeElement === btnAll) toggle.focus({ preventScroll: true });
  say(`${rest.length} packed`);
}

function empty() {
  if (!packed.length) return;
  const all = [...packed];
  const focusInBag = bag.contains(document.activeElement) || document.activeElement?.classList.contains("pk-remove");
  commit(() => { packed = []; open = false; }, { travel: all });
  // Empty bag just went disabled under the pointer or keyboard: hand focus on
  if (focusInBag || document.activeElement === btnEmpty) btnAll.focus({ preventScroll: true });
  say("Everything back on the shelf");
}

// Delegated on the window: a bag row or the bag header may be parked in the
// glass canvas while it settles, and a parked element's clicks bubble
// canvas -> body, never through the bag.
window.addEventListener("click", (e) => {
  const btn = e.target instanceof Element && e.target.closest("[data-pk]");
  if (!btn || btn.disabled) return;
  const it = byId.get(btn.dataset.id);
  switch (btn.dataset.pk) {
    case "add": packed.includes(it) ? remove(it) : add(it); break;
    case "remove": remove(it, { refocus: true }); break;
    case "toggle": setOpen(!open); break;
    case "all": addAll(); break;
    case "empty": empty(); break;
  }
});

window.addEventListener("keydown", (e) => {
  if (e.key !== "Escape" || !open) return;
  const t = e.target;
  if (!(t instanceof Element) || !(bag.contains(t) || t.closest(".pk-item"))) return;
  setOpen(false);
  toggle.focus({ preventScroll: true });
});

render();
