// Demo 12: scroll-linked collapsing header. Scroll the tracklist and the album
// header folds into a compact bar: the cover, title, artist and both buttons are
// the same elements in both layouts, flown between them by GlFlip. The switch
// has hysteresis (collapse past 56px, expand under 16px), so scrolling back and
// forth across it retargets the springs mid-flight instead of restarting them.
// The buttons change shape (pill to circle), so they cross-fade old and new.
import { flip } from "./app.js";

const TRACKS = [
  ["Graveyard Shift", 194], ["Sodium Lights", 221], ["Last Bus Home", 178], ["Vending Machine Glow", 246],
  ["Static on Channel 9", 203], ["Overpass", 167], ["Four A.M. Diner", 232], ["Fog Machine", 189],
  ["Night Bus Ballad", 214], ["Under the Bridge Lights", 251], ["Pale Blue Hours", 198], ["Closing Time Again", 207],
  ["Neon Pharmacy", 185], ["Payphone", 172], ["Skyline at Low Tide", 239], ["Morning Shift", 263],
];
const fmt = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;

const card = document.getElementById("ch-card");
const head = document.getElementById("ch-head");
const list = document.getElementById("ch-list");
const cover = document.getElementById("ch-cover");
const title = document.getElementById("ch-title");
const artist = document.getElementById("ch-artist");
const play = document.getElementById("ch-play");
const save = document.getElementById("ch-save");
const status = document.getElementById("ch-status");

document.getElementById("ch-meta").textContent =
  `Album · 2026 · ${TRACKS.length} songs · ${Math.round(TRACKS.reduce((a, [, s]) => a + s, 0) / 60)} min`;

const rows = TRACKS.map(([name, secs], i) => {
  const li = document.createElement("li");
  li.innerHTML = `<button type="button" class="ch-track">
    <span class="ch-num">${i + 1}</span><span class="ch-bars" aria-hidden="true"><i></i><i></i><i></i></span>
    <span class="ch-name">${name}</span><span class="ch-dur">${fmt(secs)}</span></button>`;
  list.appendChild(li);
  return li.firstElementChild;
});

// --- The fold -----------------------------------------------------------------
const COLLAPSE_AT = 56;
const EXPAND_AT = 16;
const SOLID = [cover, title, artist]; // same picture, new rect: scale it
const MORPH = [play, save]; // pill <-> circle: cross-fade old and new content
const MOVE = { physics: "snappy", vertexEffect: "none", fragmentEffect: "none" };
let compact = false;
cover.inert = true;
card.toggleAttribute("data-calm", flip.reducedMotion);

function setCompact(next) {
  if (next === compact) return;
  compact = next;
  // The header height and meta fade are CSS; keep them in step with GlFlip's own
  // reduced-motion state (OS setting or the toolbar toggle)
  card.toggleAttribute("data-calm", flip.reducedMotion);
  // Both halves are captured before the one mutation, so a fold that lands
  // mid-flight picks every element up from where it is drawn right now
  const a = flip.capture(SOLID);
  const b = flip.capture(MORPH, { contentChanged: true });
  head.toggleAttribute("data-compact", next);
  // Only the compact cover is a control; the big one is artwork
  cover.tabIndex = next ? 0 : -1;
  cover.inert = !next;
  flip.play(a, MOVE);
  flip.play(b, { ...MOVE, contentChanged: true });
}

let ticking = false;
list.addEventListener("scroll", () => {
  if (ticking) return;
  ticking = true;
  requestAnimationFrame(() => {
    ticking = false;
    const y = list.scrollTop;
    if (!compact && y > COLLAPSE_AT) setCompact(true);
    else if (compact && y < EXPAND_AT) setCompact(false);
  });
}, { passive: true });

// A wheel over the header scrolls the tracklist (the header sits outside it)
head.addEventListener("wheel", (e) => {
  const room = e.deltaY > 0 ? list.scrollHeight - list.clientHeight - list.scrollTop : list.scrollTop;
  if (e.ctrlKey || Math.abs(e.deltaY) < Math.abs(e.deltaX) || room < 1) return;
  e.preventDefault();
  const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? list.clientHeight : 1;
  list.scrollBy({ top: e.deltaY * unit, behavior: "instant" });
}, { passive: false });

// The compact cover is a "back to top" button, like tapping a phone's status bar
cover.addEventListener("click", () => {
  if (!compact) return;
  list.scrollTo({ top: 0, behavior: flip.reducedMotion ? "auto" : "smooth" });
  rows[0].focus({ preventScroll: true });
});

// --- Playback state (it keeps working while the buttons are in flight) ----------
let current = -1;
let playing = false;

// A label change resizes the pill (Play -> Pause, Save -> Saved): fly it too, so
// it also retargets a fold already in flight instead of jumping
const relabel = (btn, mutate) => flip.transition(btn, mutate, { ...MOVE, contentChanged: true });

function render() {
  rows.forEach((r, i) => {
    if (i === current) r.setAttribute("aria-current", "true");
    else r.removeAttribute("aria-current");
  });
  card.toggleAttribute("data-playing", playing);
  if (play.getAttribute("aria-pressed") !== String(playing)) {
    relabel(play, () => {
      play.setAttribute("aria-pressed", String(playing));
      play.querySelector(".ch-label").textContent = playing ? "Pause" : "Play";
    });
  }
  if (current >= 0) {
    const b = document.createElement("b");
    b.textContent = TRACKS[current][0];
    status.replaceChildren(playing ? "Playing " : "Paused on ", b, ` · ${current + 1} of ${TRACKS.length}`);
  }
}

rows.forEach((row, i) => row.addEventListener("click", () => {
  playing = !(i === current && playing);
  current = i;
  render();
}));

play.addEventListener("click", () => {
  if (current < 0) current = 0;
  playing = !playing;
  render();
});

save.addEventListener("click", () => {
  const on = save.getAttribute("aria-pressed") !== "true";
  relabel(save, () => {
    save.setAttribute("aria-pressed", String(on));
    save.querySelector("svg").setAttribute("fill", on ? "currentColor" : "none");
    save.querySelector(".ch-label").textContent = on ? "Saved" : "Save";
  });
  status.textContent = on ? "Saved to your library" : "Removed from your library";
});
