// Demo 13: The Opera Game. Every piece is ONE element for the whole game. A
// step, a jump of twenty plies or turning the board round moves those same
// elements, so a piece already in the air retargets from where it is drawn.
// Captured pieces leave the board for their captor's tray and come back out of
// it when you scrub backwards. The last-move marks, the coordinates and the
// move-list cursor are shared elements too: there is one of each.
import { flip } from "./app.js";

// Paul Morphy (White) v the Duke of Brunswick and Count Isouard, Paris, 1858.
// [san, from, to, rookFrom, rookTo] (the rook pair only for castling)
const PLIES = [
  ["e4", "e2", "e4"], ["e5", "e7", "e5"],
  ["Nf3", "g1", "f3"], ["d6", "d7", "d6"],
  ["d4", "d2", "d4"], ["Bg4", "c8", "g4"],
  ["dxe5", "d4", "e5"], ["Bxf3", "g4", "f3"],
  ["Qxf3", "d1", "f3"], ["dxe5", "d6", "e5"],
  ["Bc4", "f1", "c4"], ["Nf6", "g8", "f6"],
  ["Qb3", "f3", "b3"], ["Qe7", "d8", "e7"],
  ["Nc3", "b1", "c3"], ["c6", "c7", "c6"],
  ["Bg5", "c1", "g5"], ["b5", "b7", "b5"],
  ["Nxb5", "c3", "b5"], ["cxb5", "c6", "b5"],
  ["Bxb5+", "c4", "b5"], ["Nbd7", "b8", "d7"],
  ["O-O-O", "e1", "c1", "a1", "d1"], ["Rd8", "a8", "d8"],
  ["Rxd7", "d1", "d7"], ["Rxd7", "d8", "d7"],
  ["Rd1", "h1", "d1"], ["Qe6", "e7", "e6"],
  ["Bxd7+", "b5", "d7"], ["Nxd7", "f6", "d7"],
  ["Qb8+", "b3", "b8"], ["Nxb8", "d7", "b8"],
  ["Rd8#", "d1", "d8"],
];
// Ply number (1 = White's first move) -> a line for the readout
const NOTES = {
  0: "Paris Opera, 1858. Morphy has White against two consulting aristocrats.",
  19: "Morphy gives a knight for a pawn to open the lines.",
  25: "A rook for a knight, and the bishop still pins d7.",
  31: "The queen goes. Nxb8 is the only reply.",
  33: "Checkmate. The bishop on g5 guards d8.",
};
const GLYPH = { K: "♚", Q: "♛", R: "♜", B: "♝", N: "♞", P: "♟" };
const NAME = { K: "king", Q: "queen", R: "rook", B: "bishop", N: "knight", P: "pawn" };
const FILES = "abcdefgh";
const sq = (s) => [FILES.indexOf(s[0]), Number(s[1]) - 1];
const key = ([f, r]) => `${FILES[f]}${r + 1}`;

const board = document.getElementById("op-board");
const moves = document.getElementById("op-moves");
const readout = document.getElementById("op-status");
const trays = { w: document.getElementById("op-tray-w"), b: document.getElementById("op-tray-b") };
const btnPlay = document.getElementById("op-play");
const btnFlip = document.getElementById("op-flip");

// --- The cast: 32 pieces, 16 coordinates, 2 marks, 1 cursor ------------------
const pieces = [];
const BACK = "RNBQKBNR";
for (const side of ["w", "b"]) {
  for (let f = 0; f < 8; f++) {
    pieces.push({ side, type: BACK[f], start: [f, side === "w" ? 0 : 7] });
    pieces.push({ side, type: "P", start: [f, side === "w" ? 1 : 6] });
  }
}
for (const p of pieces) {
  p.el = document.createElement("span");
  // Each side has its own class and never changes it, so a parked piece keeps its look
  p.el.className = `op-piece op-${p.side}`;
  // Text presentation selector: never the emoji pawn
  p.el.textContent = GLYPH[p.type] + "︎";
  p.el.setAttribute("aria-hidden", "true");
  // Pieces sit on both square colours: the raster tier must not back them with white
  p.el.dataset.glTransparent = "";
}

const coords = [];
for (let i = 0; i < 8; i++) {
  coords.push({ kind: "rank", i, el: Object.assign(document.createElement("span"), { className: "op-coord op-rank", textContent: i + 1 }) });
  coords.push({ kind: "file", i, el: Object.assign(document.createElement("span"), { className: "op-coord op-file", textContent: FILES[i] }) });
}
const markFrom = Object.assign(document.createElement("span"), { className: "op-mark op-from" });
const markTo = Object.assign(document.createElement("span"), { className: "op-mark op-to" });
for (const c of coords) { c.el.setAttribute("aria-hidden", "true"); c.el.dataset.glTransparent = ""; }
markFrom.setAttribute("aria-hidden", "true");
markTo.setAttribute("aria-hidden", "true");
board.append(markFrom, markTo, ...coords.map((c) => c.el), ...pieces.map((p) => p.el));

// Move list: "1. e4 e5 2. Nf3 d6 ..." with one cursor that travels between plies
const plyBtns = [];
const startBtn = Object.assign(document.createElement("button"), { type: "button", className: "op-ply op-start", textContent: "Start" });
startBtn.dataset.ply = "0";
plyBtns.push(startBtn);
moves.append(startBtn);
PLIES.forEach(([san], i) => {
  if (i % 2 === 0) {
    const n = Object.assign(document.createElement("span"), { className: "op-num", textContent: `${i / 2 + 1}.` });
    n.setAttribute("aria-hidden", "true");
    moves.append(n);
  }
  const b = Object.assign(document.createElement("button"), { type: "button", className: "op-ply" });
  b.dataset.ply = String(i + 1);
  b.innerHTML = `<span>${san}</span>`;
  b.setAttribute("aria-label", `${Math.floor(i / 2) + 1}${i % 2 ? "..." : "."} ${san}`);
  plyBtns.push(b);
  moves.append(b);
});
const cursor = Object.assign(document.createElement("span"), { className: "op-cursor" });
cursor.setAttribute("aria-hidden", "true");

// --- Positions, precomputed for every ply --------------------------------------
// where[ply] = Map(piece -> { at: [f, r] } | { tray: side, slot: n })
const where = [];
{
  const onSq = new Map(pieces.map((p) => [key(p.start), p]));
  const taken = { w: [], b: [] };
  const snap = () => {
    const m = new Map();
    for (const [k, p] of onSq) m.set(p, { at: sq(k) });
    for (const side of ["w", "b"]) taken[side].forEach((p, slot) => m.set(p, { tray: side, slot }));
    return m;
  };
  where.push(snap());
  for (const [, from, to, rFrom, rTo] of PLIES) {
    const mover = onSq.get(from);
    const victim = onSq.get(to);
    if (victim) taken[mover.side].push(victim);
    onSq.delete(from);
    onSq.set(to, mover);
    if (rFrom) { onSq.set(rTo, onSq.get(rFrom)); onSq.delete(rFrom); }
    where.push(snap());
  }
}

let ply = 0;
let flipped = false;
let timer = 0;

const cell = ([f, r]) => (flipped ? { row: r + 1, col: 8 - f } : { row: 8 - r, col: f + 1 });
// Pieces held at their old square while a board turn staggers them one by one
const held = new Set();
let turnTimers = [];
function place(el, at) {
  const { row, col } = cell(at);
  el.style.gridArea = `${row} / ${col}`;
}

// Put every element where the state says, with no animation of its own
function render() {
  const pos = where[ply];
  for (const p of pieces) {
    const w = pos.get(p);
    if (w.at) {
      // A piece still parked in the glass canvas (in flight, or settling from
      // the last move) keeps its slot on the board: pulling it out would make
      // Parking drop the track, snapping it home mid-flight.
      if (p.el.parentNode !== board && p.el.parentNode !== flip.glass.canvas) board.append(p.el);
      if (!held.has(p.el)) place(p.el, w.at);
    } else {
      p.el.style.gridArea = "";
    }
  }
  // Trays in capture order: a piece taken earlier sits further left
  for (const side of ["w", "b"]) {
    const inTray = pieces.filter((p) => pos.get(p).tray === side).sort((a, b) => pos.get(a).slot - pos.get(b).slot);
    // Only move what is out of order, so a resting tray piece is never re-inserted
    inTray.forEach((p, i) => { if (trays[side].children[i] !== p.el) trays[side].insertBefore(p.el, trays[side].children[i] ?? null); });
  }
  // Coordinates ride the edge of the board: ranks down the left, files along the bottom
  for (const c of coords) place(c.el, c.kind === "rank" ? [flipped ? 7 : 0, c.i] : [c.i, flipped ? 7 : 0]);
  const last = PLIES[ply - 1];
  markFrom.classList.toggle("is-on", Boolean(last));
  markTo.classList.toggle("is-on", Boolean(last));
  if (last) { place(markFrom, sq(last[1])); place(markTo, sq(last[2])); }
  plyBtns[ply].append(cursor);
  plyBtns.forEach((b, i) => b.toggleAttribute("aria-current", i === ply));
  btnFlip.setAttribute("aria-pressed", String(flipped));
  document.querySelectorAll("[data-op-step]").forEach((b) => {
    const to = target(b.dataset.opStep);
    // aria-disabled, not disabled: a focused Next stays focused at the last move
    b.setAttribute("aria-disabled", String(to === ply));
  });
  btnPlay.textContent = timer ? "Pause" : ply === PLIES.length ? "Replay" : "Play";
  btnPlay.classList.toggle("active", Boolean(timer));
  say();
}

function say() {
  const last = PLIES[ply - 1];
  let text = "Starting position";
  if (last) {
    const p = [...where[ply]].find(([, w]) => w.at && key(w.at) === last[2])[0];
    const took = pieces.find((q) => where[ply - 1].get(q).at && key(where[ply - 1].get(q).at) === last[2] && where[ply].get(q).tray);
    text = `${Math.ceil(ply / 2)}${ply % 2 ? "." : "..."} ${last[0]}: ${p.side === "w" ? "White" : "Black"} ${NAME[p.type]} to ${last[2]}${took ? `, takes the ${NAME[took.type]}` : ""}`;
  }
  const b = document.createElement("b");
  b.textContent = text;
  const note = NOTES[ply];
  readout.replaceChildren(b, note ? ` · ${note}` : "");
  board.setAttribute("aria-label", `Board after ${ply ? `${Math.ceil(ply / 2)}${ply % 2 ? "." : "..."} ${last[0]}` : "the start"}${flipped ? ", Black at the bottom" : ""}`);
}

// Pieces take physics, vertex and fragment effects from the toolbar (flip's defaults);
// only the stacking order is ours. Marks, coordinates and the cursor stay plain.
const PIECE = { zIndex: 10 };
const TURN_STAGGER = 30; // ms between pieces when the board turns
const CHROME = { physics: "snappy", vertexEffect: "none", fragmentEffect: "none" };
const same = (a, b) => (a.at && b.at ? a.at[0] === b.at[0] && a.at[1] === b.at[1] : a.tray === b.tray && a.slot === b.slot);

// One DOM write, four motion groups, all captured first so anything already in
// the air is picked up from where it is drawn and keeps its velocity:
// - pieces that change square fly with the toolbar's physics and effects, above the rest
// - pieces leaving or entering a tray fly lower, so the captor lands on top of its victim
// - tray neighbours close up or make room (a tray only ever reorders when you scrub back)
// - marks, coordinates and the cursor glide with no effects
// A piece that stays put is never captured, so it never leaves the DOM.
function commit({ ply: nextPly = ply, flipped: nextFlipped = flipped }) {
  // Anything still waiting its turn in a staggered board turn lands where it is going first
  turnTimers.forEach(clearTimeout);
  turnTimers = [];
  held.clear();
  const before = where[ply], after = where[nextPly];
  const turned = nextFlipped !== flipped;
  const fliers = [], trayFolk = [], staggered = [];
  for (const p of pieces) {
    const a = before.get(p), b = after.get(p);
    if (turned && nextPly === ply && a.at && b.at) { staggered.push(p); continue; }
    if (same(a, b) && !(turned && b.at)) {
      // A resting tray piece still slides when its tray reflows
      if (b.tray && !turned) trayFolk.push(p.el);
      continue;
    }
    (a.at && b.at ? fliers : trayFolk).push(p.el);
  }
  // The marks only travel between two real moves; from or to the start they just show or hide
  const marks = ply && nextPly && (turned || ply !== nextPly) ? [markFrom, markTo] : [];
  const sPieces = flip.capture(fliers);
  const sTray = flip.capture(trayFolk);
  const sChrome = flip.capture([...marks, ...(turned ? [...coords.map((c) => c.el)] : [])]);
  const sCursor = flip.capture(cursor);
  ply = nextPly;
  flipped = nextFlipped;
  staggered.forEach((p) => held.add(p.el));
  render();
  flip.play(sTray, { zIndex: 5 });
  flip.play(sPieces, PIECE);
  flip.play(sChrome, CHROME);
  flip.play(sCursor, CHROME);
  // A board turn sends the pieces across one after another, sweeping from the far rank
  staggered.sort((p, q) => cell(after.get(p).at).row - cell(after.get(q).at).row || cell(after.get(p).at).col - cell(after.get(q).at).col);
  staggered.forEach((p, i) => turnTimers.push(setTimeout(() => {
    const snap = flip.capture([p.el]);
    held.delete(p.el);
    place(p.el, where[ply].get(p).at);
    flip.play(snap, PIECE);
  }, i * TURN_STAGGER)));
}

function target(step) {
  return { start: 0, back: Math.max(0, ply - 1), next: Math.min(PLIES.length, ply + 1), end: PLIES.length }[step];
}
function go(n) {
  n = Math.max(0, Math.min(PLIES.length, n));
  if (n === ply) return;
  commit({ ply: n });
}
function stop() {
  if (!timer) return;
  clearInterval(timer);
  timer = 0;
  render();
}
function play() {
  if (timer) return stop();
  if (ply === PLIES.length) go(0);
  timer = setInterval(() => {
    go(ply + 1);
    if (ply >= PLIES.length) stop();
  }, 900);
  render();
}
function turn() {
  commit({ flipped: !flipped });
}

// Delegated on the window: the cursor's button can be parked in the glass
// canvas while it settles, and a parked element's clicks bubble canvas -> body.
window.addEventListener("click", (e) => {
  const t = e.target instanceof Element ? e.target : null;
  const plyBtn = t?.closest(".op-ply");
  if (plyBtn && moves.contains(plyBtn)) { stop(); go(Number(plyBtn.dataset.ply)); return; }
  const btn = t?.closest("[data-op-step], #op-play, #op-flip");
  if (!btn || btn.getAttribute("aria-disabled") === "true") return;
  if (btn === btnPlay) return play();
  if (btn === btnFlip) return turn();
  stop();
  go(target(btn.dataset.opStep));
});

// The board owns its keys while it has focus; stopPropagation keeps the
// playground's page shortcuts (Space shuffles the bento) from acting behind it.
const KEYS = { ArrowLeft: "back", ArrowRight: "next", Home: "start", End: "end" };
board.addEventListener("keydown", (e) => {
  if (e.altKey || e.ctrlKey || e.metaKey) return;
  if (KEYS[e.key]) { stop(); go(target(KEYS[e.key])); }
  else if (e.key === " ") play();
  else if (e.key === "f" || e.key === "F") turn();
  else return;
  e.preventDefault();
  e.stopPropagation();
});

render();
