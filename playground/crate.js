// Demo 22: Crate Digging. Every record is ONE element the whole time. Type or
// pick a genre and the records that stop matching fade out where they stand
// (pinned, out of the flow), while the ones that still match close ranks.
// Opacity flies with the move: a record that comes back fades in on its way
// from where it left to its new slot, and typing mid-flight turns every fade
// and every glide around from wherever it is.
import { flip } from "./app.js";

// [title, artist, genre, bpm, sleeve tone, label tone]
const RECORDS = [
  ["Night Shift", "Lumen Trio", "Jazz", 92, "#111111", "#fafafa"],
  ["Low Orbit", "Sable", "Electronic", 124, "#3f3f3f", "#d4d4d4"],
  ["Paper Moons", "June Arcade", "Soul", 88, "#d4d4d4", "#111111"],
  ["Slow Burn", "The Kettles", "Funk", 104, "#737373", "#fafafa"],
  ["Glasshouse", "Sable", "Electronic", 118, "#fafafa", "#3f3f3f"],
  ["Blue Hour", "Lumen Trio", "Jazz", 76, "#3f3f3f", "#fafafa"],
  ["Hold Steady", "Marisol", "Soul", 96, "#111111", "#d4d4d4"],
  ["Breakbeat Tea", "DJ Hollis", "Funk", 112, "#d4d4d4", "#3f3f3f"],
  ["Static Bloom", "Ferro", "Electronic", 130, "#737373", "#111111"],
  ["Last Train", "June Arcade", "Soul", 84, "#fafafa", "#737373"],
  ["Brass Tacks", "The Kettles", "Funk", 108, "#111111", "#737373"],
  ["Modal Weather", "Iko Brandt", "Jazz", 68, "#d4d4d4", "#737373"],
];

const grid = document.getElementById("cr-grid");
const search = document.getElementById("cr-search");
const status = document.getElementById("cr-status");
const undoBtn = document.getElementById("cr-undo");
document.querySelector(".cr-stage").classList.toggle("is-css", !flip.glass.isWebGL2);
const chips = [...document.querySelectorAll("[data-cr-genre]")];

let genre = "All";
let query = "";
const pulled = []; // records taken out with ✕, newest last

const cards = RECORDS.map(([title, artist, g, bpm, tone, label], i) => {
  const el = document.createElement("article");
  el.className = "cr-card";
  el.setAttribute("role", "listitem");
  el.dataset.text = `${title} ${artist} ${g}`.toLowerCase();
  el.dataset.genre = g;
  el.innerHTML = `
    <svg class="cr-sleeve" viewBox="0 0 100 100" aria-hidden="true">
      <rect width="100" height="100" rx="6" fill="${tone}" />
      <circle cx="50" cy="50" r="34" fill="#1a1a1a" />
      <circle cx="50" cy="50" r="13" fill="${label}" />
      <circle cx="50" cy="50" r="2.5" fill="#1a1a1a" />
    </svg>
    <div class="cr-meta">
      <strong class="cr-title">${title}</strong>
      <span class="cr-artist">${artist}</span>
      <span class="cr-tags"><span>${g}</span><span>${bpm} bpm</span></span>
    </div>
    <button type="button" class="cr-pull" aria-label="Pull ${title}">&times;</button>`;
  el.style.order = String(i);
  grid.appendChild(el);
  // Bound per card: a delegated listener on the grid misses clicks on a card
  // that is parked in the glass canvas mid-flight
  el.querySelector(".cr-pull").addEventListener("click", () => pull(el));
  return el;
});

const matches = (el) =>
  !pulled.includes(el) &&
  (genre === "All" || el.dataset.genre === genre) &&
  (!query || el.dataset.text.includes(query));

function render() {
  flip.transition(cards, () => {
    // capture() has homed every parked card, so offsets are real slots here.
    // Read every pin first, then write: a write between reads forces layout.
    const pins = [];
    for (const el of cards) {
      if (!matches(el) && !el.classList.contains("is-out")) {
        pins.push([el, el.offsetLeft, el.offsetTop, el.offsetWidth, el.offsetHeight]);
      }
    }
    for (const [el, x, y, w, h] of pins) {
      el.style.left = `${x}px`;
      el.style.top = `${y}px`;
      el.style.width = `${w}px`;
      el.style.height = `${h}px`;
    }
    for (const el of cards) {
      const show = matches(el);
      if (show && el.classList.contains("is-out")) {
        el.style.left = el.style.top = el.style.width = el.style.height = "";
      }
      el.classList.toggle("is-out", !show);
      el.inert = !show;
      el.setAttribute("aria-hidden", String(!show));
    }
  });
  const shown = cards.filter(matches).length;
  status.textContent = `${shown} of ${cards.length} records` + (pulled.length ? `, ${pulled.length} pulled` : "");
  // A disabled button drops focus: hand it to the search box first
  if (!pulled.length && document.activeElement === undoBtn) search.focus({ preventScroll: true });
  undoBtn.disabled = pulled.length === 0;
}

function pull(el) {
  if (pulled.includes(el)) return;
  const hadFocus = el.contains(document.activeElement);
  pulled.push(el);
  render();
  if (hadFocus) {
    // Keep keyboard users in the crate: next visible record's ✕, else the search box
    const next = cards.slice(cards.indexOf(el) + 1).concat(cards).find(matches);
    (next ? next.querySelector(".cr-pull") : search).focus({ preventScroll: true });
  }
}

search.addEventListener("input", () => {
  query = search.value.trim().toLowerCase();
  render();
});

for (const chip of chips) {
  chip.addEventListener("click", () => {
    genre = chip.dataset.crGenre;
    for (const c of chips) c.setAttribute("aria-pressed", String(c === chip));
    render();
  });
}

undoBtn.addEventListener("click", () => {
  pulled.pop();
  render();
});

document.getElementById("cr-reset").addEventListener("click", () => {
  pulled.length = 0;
  query = search.value = "";
  genre = "All";
  for (const c of chips) c.setAttribute("aria-pressed", String(c.dataset.crGenre === "All"));
  render();
});

status.textContent = `${cards.length} of ${cards.length} records`;
