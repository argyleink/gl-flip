// Demo 19: Darkroom Notes. An accordion where every step is ONE card that
// grows and shrinks in place. Opening a step resizes its card and slides the
// cards below it; with "One at a time" on, the step that was open shrinks in
// the same flight. Each card is a plain solid card with a uniform radius and a
// clipped body, so on the HTML-in-Canvas tier the engine keeps the header and
// body at their own size while the frame resizes around them (no stretched
// text). Clicks, arrows and the walkthrough all retarget cards in the air.
import { flip } from "./app.js";

const STEPS = [
  {
    title: "Develop", time: "8:00",
    text: "Pour in one smooth motion and start the clock. The developer turns exposed silver halide into metallic silver, so time and temperature decide your contrast.",
    spec: [["Temp", "20 °C"], ["Agitate", "10 s / min"], ["Dilution", "1+9"]],
  },
  {
    title: "Stop", time: "0:30",
    text: "A weak acid bath halts development the moment it hits the film. Skip it and the developer keeps working in the fixer.",
    spec: [["Temp", "20 °C"], ["Agitate", "Constant"], ["Bath", "Citric 2%"]],
  },
  {
    title: "Fix", time: "5:00",
    text: "Fixer dissolves the silver that never saw light, which makes the image safe to view. Under-fixed negatives keep a milky pink cast.",
    spec: [["Temp", "20 °C"], ["Agitate", "10 s / min"], ["Reuse", "15 rolls"]],
  },
  {
    title: "Wash", time: "10:00",
    text: "Fill and dump the tank, inverting 5, 10, then 20 times. Leftover fixer stains and fades a negative over the years.",
    spec: [["Temp", "18–24 °C"], ["Changes", "3"], ["Last", "Wetting agent"]],
  },
  {
    title: "Dry", time: "2:00:00",
    text: "Hang the strip from a clip in a dust-free room, weighted at the bottom so it dries flat. Then sleeve it and make a contact sheet.",
    spec: [["Where", "Dust-free"], ["Weight", "Bottom clip"], ["Then", "Sleeve"]],
  },
];

const list = document.getElementById("dr-list");
const status = document.getElementById("dr-status");
const btnOne = document.getElementById("dr-one");
const btnAll = document.getElementById("dr-all");
const btnWalk = document.getElementById("dr-walk");

const items = STEPS.map((step, i) => {
  const n = String(i + 1).padStart(2, "0");
  const el = document.createElement("li");
  el.className = "dr-item";
  el.innerHTML = `
    <h3 class="dr-h">
      <button type="button" class="dr-head" id="dr-head-${n}" aria-controls="dr-body-${n}" aria-expanded="false">
        <span class="dr-num">${n}</span>
        <span class="dr-title">${step.title}</span>
        <span class="dr-time">${step.time}</span>
        <span class="dr-mark" aria-hidden="true"></span>
      </button>
    </h3>
    <div class="dr-body" id="dr-body-${n}" role="region" aria-labelledby="dr-head-${n}">
      <p>${step.text}</p>
      <dl class="dr-spec">${step.spec.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join("")}</dl>
    </div>`;
  list.appendChild(el);
  return { ...step, el, head: el.querySelector(".dr-head"), body: el.querySelector(".dr-body") };
});
const heads = new Set(items.map((it) => it.head));

let open = new Set([items[0]]);
let exclusive = true;
let walkTimer = 0;

// Put the DOM where the state says. No animation of its own.
function render() {
  for (const it of items) {
    const isOpen = open.has(it);
    it.el.classList.toggle("is-open", isOpen);
    it.head.setAttribute("aria-expanded", String(isOpen));
    // A closed body stays laid out (clipped by its card) so both ends of the
    // resize measure the same children; inert keeps it out of tab order and AT
    it.body.inert = !isOpen;
  }
  btnOne.setAttribute("aria-pressed", String(exclusive));
  btnOne.classList.toggle("active", exclusive);
  btnAll.textContent = open.size === items.length ? "Collapse all" : "Expand all";
  btnWalk.setAttribute("aria-pressed", String(Boolean(walkTimer)));
  btnWalk.classList.toggle("active", Boolean(walkTimer));
  btnWalk.textContent = walkTimer ? "Stop" : "Walk through";
}

// Leave effects at "none" so the engine can keep the content at its own size
// (contentFit "preserve" needs no vertex/fragment effect on the card)
const OPTS = { physics: "snappy", vertexEffect: "none", fragmentEffect: "none" };

// One state change, one capture of every card, one DOM write. A card that is
// still resizing is captured where it is drawn, so it turns around in place.
function commit(mutate) {
  const els = items.map((it) => it.el);
  const focused = document.activeElement;
  const snap = flip.capture(els, OPTS);
  mutate();
  render();
  flip.play(snap, OPTS);
  if (focused !== document.activeElement && heads.has(focused)) focused.focus({ preventScroll: true });
}

function say(text, tail = "") {
  const b = document.createElement("b");
  b.textContent = text;
  status.replaceChildren(b, tail);
}

function total() {
  const secs = [...open].reduce((s, it) => s + it.time.split(":").reduce((a, p) => a * 60 + Number(p), 0), 0);
  const h = Math.floor(secs / 3600);
  const m = Math.floor((secs % 3600) / 60);
  const s = secs % 60;
  return h ? `${h}h ${String(m).padStart(2, "0")}m` : `${m}:${String(s).padStart(2, "0")}`;
}

function report() {
  if (!open.size) return say("All steps closed");
  const names = items.filter((it) => open.has(it)).map((it) => it.title);
  say(names.length === 1 ? `${names[0]} open` : `${names.length} steps open`, ` · ${total()} on the clock`);
}

function toggle(it) {
  commit(() => {
    if (open.has(it)) open = new Set([...open].filter((x) => x !== it));
    else open = exclusive ? new Set([it]) : new Set([...open, it]);
  });
  report();
}

function stopWalk() {
  if (!walkTimer) return;
  clearInterval(walkTimer);
  walkTimer = 0;
  render();
}

// Steps through the process faster than a card settles, so each flight is
// interrupted by the next: the walkthrough doubles as a retargeting demo
function walk() {
  if (walkTimer) { stopWalk(); say("Walkthrough stopped"); return; }
  let i = 0;
  const step = () => {
    if (i >= items.length) { stopWalk(); say("Walkthrough done", " · every flight retargeted the last"); return; }
    const it = items[i++];
    commit(() => { open = new Set([it]); });
  };
  exclusive = true;
  walkTimer = setInterval(step, flip.reducedMotion ? 900 : 320);
  step();
  render();
  say("Walking through", " · five steps"); // one announcement, not one per step
}

// Listeners live on each header, not the list: a card in flight is parked in
// the glass canvas, outside the list, and a delegated click would be lost
for (const it of items) {
  it.head.addEventListener("click", () => {
    stopWalk();
    toggle(it);
  });
  // WAI-ARIA accordion keys: arrows walk the headers, Home / End jump
  it.head.addEventListener("keydown", (e) => {
    const i = items.indexOf(it);
    const to = { ArrowDown: i + 1, ArrowUp: i - 1, Home: 0, End: items.length - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    items[(to + items.length) % items.length].head.focus();
  });
}

btnOne.addEventListener("click", () => {
  stopWalk();
  exclusive = !exclusive;
  if (exclusive && open.size > 1) {
    // Keep the first open step, fold the rest away in one flight
    const keep = items.find((it) => open.has(it));
    commit(() => { open = new Set([keep]); });
  } else render();
  say(exclusive ? "One at a time" : "Any number open");
});

btnAll.addEventListener("click", () => {
  stopWalk();
  const expand = open.size !== items.length;
  if (expand) exclusive = false;
  commit(() => { open = new Set(expand ? items : []); });
  report();
});

btnWalk.addEventListener("click", walk);

render();
report();
