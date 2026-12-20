// Demo 20: Photo Pile. Six prints, each ONE <button>, live in a pile on a
// tilted tray (every print turned its own way, the tray turned again), in a
// flat contact grid, or enlarged in the lightbox. Tidy, Scatter, Shuffle and a
// tap on any print move those same elements, so each flight starts and ends at
// a different angle: the glass layer has to draw the real tilt, not the
// rotated element's (wider, angle-free) bounding box.
import { flip } from "./app.js";

const PRINTS = [
  { title: "Glencoe", sky: "#9fb7c9", land: "#4f6b4a", sun: "#f4e3b5" },
  { title: "Quiraing", sky: "#c9b6d6", land: "#6c7f56", sun: "#fbe6c7" },
  { title: "Old Man of Storr", sky: "#b9c7cf", land: "#59584f", sun: "#eef2f2" },
  { title: "Loch Ness", sky: "#7f97b2", land: "#2f4858", sun: "#ffd29b" },
  { title: "Neist Point", sky: "#f3b58f", land: "#40525e", sun: "#fff1c4" },
  { title: "Eilean Donan", sky: "#a8c3b8", land: "#5d4f43", sun: "#fdf6dc" },
];

const stage = document.getElementById("pp-stage");
const tray = document.getElementById("pp-tray");
const grid = document.getElementById("pp-grid");
const light = document.getElementById("pp-light");
const btnTidy = document.getElementById("pp-tidy");
const btnShuffle = document.getElementById("pp-shuffle");
const status = document.getElementById("pp-status");

const rand = (min, max) => min + Math.random() * (max - min);

const prints = PRINTS.map((p, i) => {
  const el = document.createElement("button");
  el.type = "button";
  el.className = "pp-print at-pile";
  el.style.setProperty("--sky", p.sky);
  el.style.setProperty("--land", p.land);
  el.style.setProperty("--sun", p.sun);
  el.innerHTML = `<span class="pp-photo" aria-hidden="true"><i></i></span><span class="pp-cap">${p.title}</span>`;
  el.setAttribute("aria-label", `${p.title}, open in the lightbox`);
  return { ...p, el, i };
});
const byEl = new Map(prints.map((p) => [p.el, p]));

let tidy = false;
let open = null; // the print in the lightbox

function scatter(p) {
  // A loose fan: alternate sides so neighbours never share a tilt
  const side = p.i % 2 ? 1 : -1;
  p.el.style.setProperty("--tilt", `${(side * rand(5, 17)).toFixed(1)}deg`);
  p.el.style.setProperty("--dx", `${rand(-26, 26).toFixed(0)}%`);
  p.el.style.setProperty("--dy", `${rand(-16, 16).toFixed(0)}%`);
}

// One class per place, never ancestor selectors: a print parked in the glass
// canvas mid-flight has left its container and must keep its own styles.
function place(p) {
  const where = p === open ? "light" : tidy ? "grid" : "pile";
  p.el.classList.remove("at-pile", "at-grid", "at-light");
  p.el.classList.add(`at-${where}`);
  const parent = where === "light" ? light : where === "grid" ? grid : tray;
  if (p.el.parentNode !== parent || where !== "light") parent.append(p.el);
  p.el.setAttribute("aria-label", `${p.title}, ${where === "light" ? "close the lightbox" : "open in the lightbox"}`);
}

function layout() {
  for (const p of prints) place(p);
  stage.dataset.open = String(Boolean(open));
  btnTidy.textContent = tidy ? "Scatter" : "Tidy";
  btnShuffle.disabled = tidy;
}

function move(mutate, say) {
  const els = prints.map((p) => p.el);
  flip.transition(els, () => {
    mutate();
    layout();
  }, { physics: "swoop", zIndex: 10 });
  status.textContent = say;
}

function toggleOpen(p) {
  const closing = open === p;
  move(() => { open = closing ? null : p; }, closing ? `${p.title} back to the ${tidy ? "grid" : "pile"}` : `${p.title} in the lightbox`);
  if (!closing) p.el.focus({ preventScroll: true });
}

stage.addEventListener("click", (e) => {
  const el = e.target.closest?.(".pp-print");
  const p = el && byEl.get(el);
  if (p) toggleOpen(p);
  else if (open && e.target === light) toggleOpen(open);
});
// A parked print sits in the glass canvas, outside the stage: catch its clicks too
document.addEventListener("click", (e) => {
  const el = e.target.closest?.(".pp-print");
  if (el && !stage.contains(el) && byEl.has(el)) toggleOpen(byEl.get(el));
});
// On the document: a focused print may be parked in the glass canvas mid-flight
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && open && (stage.contains(e.target) || byEl.has(e.target))) {
    e.preventDefault();
    const p = open;
    toggleOpen(p);
    p.el.focus({ preventScroll: true });
  }
});

btnTidy.addEventListener("click", () => {
  move(() => {
    tidy = !tidy;
    open = null;
    if (!tidy) prints.forEach(scatter);
  }, tidy ? "Prints scattered on the tray" : "Prints squared up in the grid");
});

btnShuffle.addEventListener("click", () => {
  move(() => {
    open = null;
    prints.forEach(scatter);
    // Deal a new stacking order too: the last print appended lands on top
    prints.sort(() => Math.random() - 0.5);
  }, "Pile shuffled");
});

prints.forEach(scatter);
layout();
