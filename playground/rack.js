// Demo 16: Word Rack. Six letter tiles, each ONE <button> that lives either in
// its rack slot or in the word row. Typing, clicking, Backspace, Shuffle and
// Enter all move those same elements, so a fast typist retargets tiles that
// are still in the air. A found word is filed as a chip that grows out of the
// word row while its tiles fly home.
import { flip } from "./app.js";

const LETTERS = ["S", "T", "R", "E", "A", "M"];
const POINTS = { S: 1, T: 1, R: 1, E: 1, A: 1, M: 3 };
const WORDS = new Set(`
  master stream tamers
  steam teams meats mates tames smear trams smart marts stare tears rates aster tares tamer reams mares terms
  mate meat team tame mast mats tams stem term arms rams mars star rats arts tsar east eats seat teas sate rate tear
  tare sear ears eras rest mare ream same seam mesa tram mart
  arm ram mar art rat tar eat tea ate eta sea sat met set mat tam are ear era rem
`.trim().split(/\s+/).map((w) => w.toUpperCase()));


const stage = document.getElementById("wr-stage");
const row = document.getElementById("wr-word");
const rack = document.getElementById("wr-rack");
const foundList = document.getElementById("wr-found");
const foundN = document.getElementById("wr-found-n");
const scoreEl = document.getElementById("wr-score");
const status = document.getElementById("wr-status");
const btnSubmit = document.getElementById("wr-submit");
const btnClear = document.getElementById("wr-clear");
document.getElementById("wr-total").textContent = String(WORDS.size);

const homes = LETTERS.map(() => {
  const slot = document.createElement("div");
  slot.className = "wr-home";
  rack.appendChild(slot);
  return slot;
});

const tiles = LETTERS.map((ch, i) => {
  const el = document.createElement("button");
  el.type = "button";
  el.className = "wr-tile at-rack";
  el.innerHTML = `<b aria-hidden="true">${ch}</b><small aria-hidden="true">${POINTS[ch]}</small>`;
  return { ch, pts: POINTS[ch], el, home: i };
});
const byEl = new Map(tiles.map((t) => [t.el, t]));

let word = []; // tiles in the word row, in spelling order
const found = new Map(); // word -> chip <li>
let score = 0;

const sortFound = () => [...found.entries()]
  .sort(([a], [b]) => b.length - a.length || a.localeCompare(b))
  .map(([, li]) => li);

// Put every element where the state says, with no animation of its own.
// Only moves what is out of place: re-appending a focused button blurs it.
function render() {
  for (const t of tiles) {
    const slot = homes[t.home];
    if (!word.includes(t) && t.el.parentNode !== slot) slot.appendChild(t.el);
  }
  word.forEach((t, i) => { if (row.children[i] !== t.el) row.insertBefore(t.el, row.children[i] || null); });
  for (const t of tiles) {
    const k = word.indexOf(t);
    t.el.className = `wr-tile ${k === -1 ? "at-rack" : "at-word"}`;
    t.el.setAttribute("aria-label", k === -1
      ? `${t.ch}, ${t.pts} point${t.pts > 1 ? "s" : ""}, add to word`
      : `${t.ch}, letter ${k + 1} of ${word.length}, take back`);
  }
  homes.forEach((slot) => slot.classList.toggle("is-empty", !slot.firstElementChild));
  sortFound().forEach((li, i) => { if (foundList.children[i] !== li) foundList.insertBefore(li, foundList.children[i] || null); });
  foundN.textContent = String(found.size);
  scoreEl.textContent = `${score} pt${score === 1 ? "" : "s"}`;
  btnSubmit.disabled = word.length === 0;
  btnClear.disabled = word.length === 0;
  row.setAttribute("aria-label", word.length ? `Your word: ${word.map((t) => t.ch).join("")}` : "Your word, empty");
}

const CHROME = { physics: "snappy", vertexEffect: "none", fragmentEffect: "none" };

// One state change, one capture of everything that can move, one DOM write.
// Travellers (changing place) arc on swoop with the toolbar's effects; tiles
// that only slide along the word row and the found chips reflow on snappy.
// A tile already in flight is captured where it is drawn right now, so it
// turns around with its velocity instead of restarting.
function commit(mutate, { travel = [], file = null } = {}) {
  const movers = travel.map((t) => t.el);
  const sliders = word.filter((t) => !travel.includes(t)).map((t) => t.el);
  const chips = [...found.values()];
  const focused = document.activeElement;
  const sTravel = flip.capture(movers);
  const sSlide = flip.capture(sliders);
  const sChips = flip.capture(chips);
  // A new chip starts as the word row it came from: borrow the row's rect
  const sFrom = file ? flip.capture(row).get(row) : null;
  mutate();
  render();
  // zIndex: the glass layer sorts by it, so travellers stay above what they pass
  flip.play(sTravel, { physics: "swoop", zIndex: 10 });
  flip.play(sSlide, CHROME);
  flip.play(sChips, CHROME);
  if (file && sFrom) {
    const chip = found.get(file);
    flip.play(new Map([[chip, { ...sFrom, interrupted: false, fromReady: false }]]),
      { ...CHROME, physics: "fluid", contentChanged: true, zIndex: 5 });
  }
  // Reparenting a focused tile blurs it: hand focus back to the same tile
  if (focused !== document.activeElement && byEl.has(focused)) focused.focus({ preventScroll: true });
}

function say(text, tail = "") {
  const b = document.createElement("b");
  b.textContent = text;
  status.replaceChildren(b, tail);
}

function place(t) {
  if (word.includes(t)) return;
  commit(() => { word = [...word, t]; }, { travel: [t] });
}

function takeBack(t) {
  if (!word.includes(t)) return;
  commit(() => { word = word.filter((x) => x !== t); }, { travel: [t] });
}

function typeLetter(ch) {
  const t = tiles.filter((x) => x.ch === ch && !word.includes(x)).sort((a, b) => a.home - b.home)[0];
  if (t) place(t);
  else say(`No ${ch} left on the rack`);
}

function clear(msg = "Rack restored") {
  if (!word.length) return;
  const all = [...word];
  commit(() => { word = []; }, { travel: all });
  say(msg);
}

function shuffle() {
  // A new home for every tile; resting ones fly to it, placed ones will return there
  let order;
  do order = tiles.map((_, i) => i).sort(() => Math.random() - 0.5);
  while (order.every((h, i) => h === tiles[i].home));
  const resting = tiles.filter((t) => !word.includes(t));
  commit(() => tiles.forEach((t, i) => { t.home = order[i]; }), { travel: resting });
  say("Shuffled");
}

// One timer per flagged element: a chip's "again" pulse and the row's
// "wrong" flash can overlap without one cancelling the other's cleanup
const flagTimers = new WeakMap();
function flag(cls, el = row.parentElement) {
  el.classList.remove(cls);
  void el.offsetWidth; // restart the CSS animation
  el.classList.add(cls);
  clearTimeout(flagTimers.get(el));
  flagTimers.set(el, setTimeout(() => el.classList.remove(cls), 700));
}

function submit() {
  const w = word.map((t) => t.ch).join("");
  if (!w) return;
  if (w.length < 3) { flag("is-wrong"); say(`${w} is too short`, " · three letters or more"); return; }
  if (found.has(w)) { flag("is-again", found.get(w)); say(`${w} already found`); return; }
  if (!WORDS.has(w)) { flag("is-wrong"); say(`${w} is not in the list`); return; }
  const pts = word.reduce((a, t) => a + t.pts, 0) + (w.length === 6 ? 5 : 0);
  const li = document.createElement("li");
  li.className = "wr-chip";
  li.innerHTML = `${w}<span>${pts}</span>`;
  li.setAttribute("aria-label", `${w}, ${pts} points`);
  const all = [...word];
  commit(() => {
    word = [];
    found.set(w, li);
    score += pts;
  }, { travel: all, file: w });
  say(w.length === 6 ? `${w}! All six, +${pts}` : `${w} +${pts}`,
    found.size === WORDS.size ? " · every word found" : ` · ${found.size} of ${WORDS.size}`);
}

// Delegated on the window: a tile may be parked in the glass canvas while it
// settles, and a parked element's clicks bubble canvas -> body, never through
// the rack or the word row.
window.addEventListener("click", (e) => {
  if (!(e.target instanceof Element)) return;
  const tileEl = e.target.closest(".wr-tile");
  const t = tileEl && byEl.get(tileEl);
  if (t) {
    // Pointer picks leave Enter free to file the word. Keyboard users can
    // still Tab to a tile and activate it with Enter or Space.
    if (e.detail > 0) stage.focus({ preventScroll: true });
    word.includes(t) ? takeBack(t) : place(t);
    return;
  }
  const btn = e.target.closest("[data-wr]");
  if (!btn || btn.disabled) return;
  if (btn.dataset.wr === "submit") submit();
  else if (btn.dataset.wr === "clear") clear();
  else if (btn.dataset.wr === "shuffle") shuffle();
});

// Capture phase, so the playground's page shortcuts (Space shuffles the bento)
// never act behind the rack while it has focus.
window.addEventListener("keydown", (e) => {
  const t = e.target;
  if (!(t instanceof Element) || e.ctrlKey || e.metaKey || e.altKey) return;
  if (!stage.contains(t) && !byEl.has(t)) return;
  const k = e.key;
  let handled = true;
  if (/^[a-z]$/i.test(k)) {
    if (byEl.has(t)) stage.focus({ preventScroll: true });
    typeLetter(k.toUpperCase());
  }
  else if (k === "Backspace") word.length ? takeBack(word[word.length - 1]) : say("Nothing to take back");
  // Enter and Space on a focused tile keep their native click. Enter on the
  // Enter button lands here too: submit() runs once and preventDefault below
  // swallows the native click, so it never submits twice.
  else if (k === "Enter" && !byEl.has(t)) submit();
  else if (k === "Escape") clear();
  else if (k === "/" || (k === " " && t === stage)) shuffle();
  else handled = false;
  if (handled) { e.preventDefault(); e.stopImmediatePropagation(); }
}, true);

render();
say("Type a word", ` · ${WORDS.size} hidden in S T R E A M`);
