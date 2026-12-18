// Demo 18: Code Morph. One snippet refactored in four steps. Every token is
// ONE <span> for as long as it survives: a step change matches tokens by text
// (longest common subsequence first, then same-text leftovers in reading
// order), moves the survivors into their new lines in a single DOM write and
// flies them there with one capture/play. New tokens fade in, dropped ones
// fade out where they were drawn. Step again mid-flight and every token in the
// air turns from wherever it is drawn right now.
import { flip } from "./app.js";

const STEPS = [
  { name: "Loop", note: "A plain loop with a running sum.", code:
`function total(items) {
  let sum = 0;
  for (const item of items) {
    sum += item.price;
  }
  return sum;
}` },
  { name: "Reduce", note: "The loop folds into reduce; sum and item keep their identity.", code:
`function total(items) {
  return items.reduce(
    (sum, item) => sum + item.price,
    0,
  );
}` },
  { name: "Arrow", note: "Function becomes a const arrow, price is destructured.", code:
`const total = (items) =>
  items.reduce(
    (sum, { price }) => sum + price,
    0,
  );` },
  { name: "Tax", note: "A tax rate joins the signature and scales the sum.", code:
`const total = (items, tax = 0) =>
  items.reduce(
    (sum, { price }) => sum + price,
    0,
  ) * (1 + tax);` },
];

const KEYWORDS = new Set(["function", "const", "let", "for", "of", "return"]);
const TOKEN = /(\s+)|(\d+(?:\.\d+)?)|([A-Za-z_$][\w$]*)|(=>|\+=|[{}()[\];,.=+*])/g;

// "line text" -> [{ ws } | { text, cls }]
function lex(line) {
  const out = [];
  let prev = "";
  for (const m of line.matchAll(TOKEN)) {
    const [text, ws, num, word] = m;
    if (ws) { out.push({ ws }); continue; }
    let cls = "t-p";
    if (num) cls = "t-num";
    else if (word) cls = KEYWORDS.has(word) ? "t-kw" : prev === "." ? "t-prop" : "t-id";
    out.push({ text, cls });
    prev = text;
  }
  return out;
}
const parse = (code) => code.split("\n").map(lex);

// Pair new tokens with old ones: LCS keeps the order-preserving majority in
// place, then leftovers with the same text pair up in reading order, so a
// token that jumped lines (sum, price) still travels instead of blinking.
function match(oldTexts, newTexts) {
  const n = oldTexts.length, m = newTexts.length;
  const dp = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      dp[i][j] = oldTexts[i] === newTexts[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const pair = new Array(m).fill(-1);
  const used = new Set();
  for (let i = 0, j = 0; i < n && j < m;) {
    if (oldTexts[i] === newTexts[j]) { pair[j] = i; used.add(i); i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) i++;
    else j++;
  }
  for (let j = 0; j < m; j++) {
    if (pair[j] !== -1) continue;
    for (let i = 0; i < n; i++) {
      if (!used.has(i) && oldTexts[i] === newTexts[j]) { pair[j] = i; used.add(i); break; }
    }
  }
  return pair;
}

const stage = document.getElementById("mm-stage");
const win = document.getElementById("mm-window");
const code = document.getElementById("mm-code");
const exits = document.getElementById("mm-exits");
const steps = document.getElementById("mm-steps");
const note = document.getElementById("mm-note");
const status = document.getElementById("mm-status");
const reduced = matchMedia("(prefers-reduced-motion: reduce)");

let tokens = []; // [{ el, text }] in reading order
let at = -1;
let lit = "";

function makeToken(text, cls) {
  const el = document.createElement("span");
  el.className = `mm-tok ${cls}`;
  el.dataset.glTransparent = "";
  el.textContent = text;
  // Drop the entrance class once it has played: one stable className per look
  el.addEventListener("animationend", () => el.classList.remove("is-new"));
  return el;
}

const stepBtns = STEPS.map((s, i) => {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "pill mm-step";
  b.dataset.mm = String(i);
  b.innerHTML = `<b>${i + 1}</b><span class="mm-name"> ${s.name}</span>`;
  b.setAttribute("aria-label", `Step ${i + 1}, ${s.name}`);
  steps.append(b);
  return b;
});

function go(i, { animate = true } = {}) {
  i = (i + STEPS.length) % STEPS.length;
  if (i === at) return;
  const lines = parse(STEPS[i].code);
  const next = lines.flat().filter((p) => !p.ws);
  const pair = match(tokens.map((t) => t.text), next.map((t) => t.text));
  const kept = new Set(pair.filter((p) => p !== -1));
  const leaving = tokens.filter((_, k) => !kept.has(k));

  // One capture of everything on screen: survivors to fly, leavers so their
  // fade-out ghost starts where the token is drawn right now (maybe mid-air)
  const snap = animate ? flip.capture(tokens.map((t) => t.el)) : new Map();
  const box = exits.getBoundingClientRect();
  for (const t of leaving) {
    const r = snap.get(t.el)?.rect;
    snap.delete(t.el);
    flip.forget(t.el);
    if (!animate || !r || reduced.matches) continue;
    const ghost = t.el.cloneNode(true);
    ghost.removeAttribute("style");
    ghost.classList.add("mm-ghost");
    ghost.style.left = `${r.x - box.left}px`;
    ghost.style.top = `${r.y - box.top}px`;
    ghost.addEventListener("animationend", () => ghost.remove(), { once: true });
    exits.append(ghost);
  }

  // One DOM write: survivors move into their new lines, new tokens appear
  let k = 0;
  let born = 0;
  const nextTokens = [];
  const rows = lines.map((parts) => {
    const row = document.createElement("div");
    row.className = "mm-line";
    for (const p of parts) {
      if (p.ws) { row.append(p.ws); continue; }
      const from = pair[k++];
      let el;
      if (from === -1) {
        el = makeToken(p.text, p.cls);
        if (animate) { el.classList.add("is-new"); born++; }
      } else {
        el = tokens[from].el;
        // Keep a half-played entrance running instead of snapping it opaque
        el.className = `mm-tok ${p.cls}${el.classList.contains("is-new") ? " is-new" : ""}`;
      }
      nextTokens.push({ el, text: p.text });
      row.append(el);
    }
    return row;
  });
  code.replaceChildren(...rows);
  tokens = nextTokens;
  at = i;

  if (animate && snap.size) flip.play(snap, { physics: "snappy", vertexEffect: "none", fragmentEffect: "none" });

  stepBtns.forEach((b, j) => b.setAttribute("aria-pressed", String(j === i)));
  note.textContent = STEPS[i].note;
  win.setAttribute("aria-label", `Code, step ${i + 1} of ${STEPS.length}, ${STEPS[i].name}. Arrow keys step`);
  // The rebuilt tokens lost any hover highlight: put it back on the new set
  const held = lit;
  lit = "";
  light(held);
  if (animate) {
    const b = document.createElement("b");
    b.textContent = `Step ${i + 1} · ${STEPS[i].name}`;
    status.replaceChildren(b, ` · ${snap.size} kept, ${born} in, ${leaving.length} out`);
  }
}

// Bound on each element: a step button never parks, but the window may be
// re-rendered under the pointer mid-flight
for (const b of stepBtns) b.addEventListener("click", () => go(Number(b.dataset.mm)));
document.getElementById("mm-prev").addEventListener("click", () => go(at - 1));
document.getElementById("mm-next").addEventListener("click", () => go(at + 1));

stage.addEventListener("keydown", (e) => {
  if (e.altKey || e.ctrlKey || e.metaKey) return;
  let to = null;
  if (e.key === "ArrowRight") to = at + 1;
  else if (e.key === "ArrowLeft") to = at - 1;
  else if (e.key === "Home") to = 0;
  else if (e.key === "End") to = STEPS.length - 1;
  else if (/^[1-9]$/.test(e.key) && Number(e.key) <= STEPS.length) to = Number(e.key) - 1;
  if (to === null) return;
  e.preventDefault();
  const wasStep = document.activeElement?.classList.contains("mm-step");
  go(to);
  if (wasStep) stepBtns[at].focus({ preventScroll: true });
});

// Same-name identifiers light up together, even while they are in the air:
// the class change repaints each token where it is drawn
function light(text) {
  if (text === lit) return;
  lit = text;
  for (const t of tokens) t.el.classList.toggle("is-twin", Boolean(text) && t.text === text);
}
window.addEventListener("pointerover", (e) => {
  const t = e.target instanceof Element && e.target.closest(".mm-tok");
  light(t && (t.classList.contains("t-id") || t.classList.contains("t-prop")) ? t.textContent : "");
});

go(0, { animate: false });
