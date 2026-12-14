// Demo 16: Now Playing. One player, two layouts: a docked mini bar and a full
// sheet. Every piece (sheet, art, title, scrubber, buttons, each queue row) is
// its own element with a place class, so opening and closing is one
// flip.transition() over all of them: the rows spill out of the bar, the art
// grows out of its thumbnail, the scrubber stretches from a hairline into a
// track. Each queue row is the same element as that track's "now playing"
// slot (tucked under the big art), so skipping or picking a row sends it into
// the art while the old track travels to the end of the queue. Click again
// mid-flight, or drag the sheet down, and everything in the air retargets.
import { flip } from "./app.js";
import { FRAGMENT_PRESETS } from "../src/index.js";

// The per-second tick: a soft inverted band sweeps along the fill bar (masked to
// its ink) while the old digits give way to the new ones; mixVal is the sweep
// position (the cross-fade progress).
FRAGMENT_PRESETS.tick = `
  vec4 applyFragmentEffect(sampler2D tFrom, sampler2D tTo, vec2 uv, vec3 normal, vec2 vel, float mixVal, float time, float sdf, float effect) {
    vec4 c = sampleBase(tFrom, tTo, uv, vel, mixVal);
    float m = clamp(mixVal, 0.0, 1.0);
    float d = (uv.x - (-0.15 + m * 1.3)) * 9.0;
    float band = exp(-d * d);
    // Masked to the ink of the fill bar itself: only dark pixels in the top
    // strip (where the line sits) catch the light, so the track, the digits
    // and the element's edges are never touched.
    float luma = dot(c.rgb, vec3(0.299, 0.587, 0.114)) / max(c.a, 0.001);
    float onFill = step(0.5, c.a) * (1.0 - smoothstep(0.25, 0.55, luma)) * (1.0 - smoothstep(0.38, 0.46, uv.y));
    vec3 rgb = c.rgb + vec3(0.85) * band * onFill * c.a;
    return vec4(rgb, c.a);
  }
`;
const TICK = { physics: "snappy", vertexEffect: "none", fragmentEffect: "tick", contentChanged: true };

// Glyphs carry stroke/fill presentation attributes so the Canvas2D raster tier
// draws them mid-flight (it does not resolve the CSS that styles them).
const G = (d, fill = "none") =>
  `<svg viewBox="0 0 48 48" aria-hidden="true"><path d="${d}" fill="${fill}" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const TRACKS = [
  { title: "Old Blue", artist: "Old-time · Open G", len: 154, glyph: G("M30 10a14 14 0 1 0 8 25 16 16 0 0 1-8-25z") },
  { title: "Cripple Creek", artist: "Old-time · Clawhammer", len: 128, glyph: G("M6 30c6-8 12-8 18 0s12 8 18 0M6 20c6-8 12-8 18 0s12 8 18 0") },
  { title: "Gerudo Valley", artist: "Video game · Ocarina of Time", len: 201, glyph: G("M24 8v6M24 34v6M8 24h6M34 24h6M24 30a6 6 0 1 0 0-12 6 6 0 0 0 0 12z") },
  { title: "Song of Storms", artist: "Video game · Ocarina of Time", len: 96, glyph: G("M27 6L13 27h10l-3 15 15-22H25z") },
  { title: "Shady Grove", artist: "Old-time · Fiddle tune", len: 172, glyph: G("M24 42V22M24 22c-9 0-14-6-14-14 9 0 14 6 14 14zM24 28c8 0 12-5 12-12-8 0-12 5-12 12z") },
];
const fmt = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
const ICON = {
  play: G("M17 12l20 12-20 12z", "currentColor"),
  pause: G("M17 12v24M31 12v24"),
  prev: G("M34 14L18 24l16 10zM14 13v22", "currentColor"),
  next: G("M14 14l16 10-16 10zM34 13v22", "currentColor"),
  down: G("M14 20l10 9 10-9"),
};

const device = document.getElementById("np-device");
const np = document.getElementById("np");
const library = document.getElementById("np-library");
const status = document.getElementById("np-status");

const cover = (i) => `<span class="np-cover tone-${i}" aria-hidden="true">${TRACKS[i].glyph}</span>`;
const el = (tag, cls, html = "") => {
  const n = document.createElement(tag);
  n.className = cls;
  n.innerHTML = html;
  return n;
};

const sheet = el("div", "np-sheet");
sheet.setAttribute("aria-hidden", "true");
const grip = el("button", "np-grip np-drag", ICON.down);
grip.type = "button";
grip.setAttribute("aria-label", "Close Now Playing");
const art = el("div", "np-art np-drag");
const meta = el("button", "np-meta np-drag", `<strong></strong><span></span>`);
meta.type = "button";
const scrub = el("div", "np-scrub", `<span class="np-line"><span class="np-fill"></span></span><span class="np-time"></span><span class="np-time"></span>`);
scrub.tabIndex = 0;
scrub.setAttribute("role", "slider");
scrub.setAttribute("aria-label", "Seek");
const prev = el("button", "np-ctl np-prev", ICON.prev);
const play = el("button", "np-ctl np-play", ICON.play);
const next = el("button", "np-ctl np-next", ICON.next);
for (const [b, label] of [[prev, "Previous track"], [next, "Next track"]]) { b.type = "button"; b.setAttribute("aria-label", label); }
play.type = "button";
const upnext = el("div", "np-upnext np-drag", "Up next");
const rows = TRACKS.map((t, i) => {
  const r = el("button", "np-row", `${cover(i)}<span class="np-row-text"><strong>${t.title}</strong><span>${t.artist}</span></span><span class="np-row-len">${fmt(t.len)}</span>`);
  r.type = "button";
  r.setAttribute("aria-label", `Play ${t.title}`);
  r.addEventListener("click", () => pick(i));
  return r;
});
const fixed = [grip, art, meta, scrub, prev, play, next, upnext];
np.append(sheet, ...fixed, ...rows);

// Library tiles under the mini bar: tap one to play it from there
TRACKS.forEach((t, i) => {
  const b = el("button", "np-tile", `${cover(i)}<strong>${t.title}</strong><span>${t.artist}</span>`);
  b.type = "button";
  b.addEventListener("click", () => pick(i));
  library.appendChild(b);
});

let full = false;
let cur = 0;
let playing = false;
let pos = 0; // seconds into the current track

const all = () => [sheet, ...fixed, ...rows];
const MOVE = { physics: "snappy", vertexEffect: "jelly", fragmentEffect: "none" };

// Every element is styled by its own place class (never an ancestor selector):
// a parked element sits in the glass canvas, outside .np, while it flies.
function place() {
  const p = full ? "is-full" : "is-mini";
  np.className = `np ${p}`;
  sheet.className = `np-sheet ${p}`;
  for (const n of fixed) n.classList.remove("is-full", "is-mini"), n.classList.add(p);
  // In the bar only the art, title, play and next show; the rest wait under the sheet
  for (const n of [grip, upnext, prev]) n.inert = !full;
  scrub.inert = !full;
  meta.tabIndex = full ? -1 : 0;
  if (full) meta.removeAttribute("aria-expanded");
  else meta.setAttribute("aria-expanded", "false");
  meta.setAttribute("aria-label", full ? `${TRACKS[cur].title}, ${TRACKS[cur].artist}` : `Open Now Playing: ${TRACKS[cur].title}`);
  library.inert = full;
  rows.forEach((r, i) => {
    const q = (i - cur + TRACKS.length) % TRACKS.length; // 0 = now playing
    const at = !full ? "at-bar" : q === 0 ? "at-art" : "at-queue";
    r.className = `np-row ${at}`;
    r.style.gridRow = at === "at-queue" ? String(6 + q) : "";
    r.inert = at !== "at-queue";
  });
}

function renderNow(withTime = true) {
  const t = TRACKS[cur];
  art.innerHTML = cover(cur);
  meta.querySelector("strong").textContent = t.title;
  meta.querySelector("span").textContent = t.artist;
  library.querySelectorAll(".np-tile").forEach((b, i) => b.setAttribute("aria-current", String(i === cur)));
  if (withTime) renderTime();
}

function renderTime() {
  const len = TRACKS[cur].len;
  scrub.style.setProperty("--p", String(pos / len));
  const [a, b] = scrub.querySelectorAll(".np-time");
  a.textContent = fmt(pos);
  b.textContent = `-${fmt(len - pos)}`;
  scrub.setAttribute("aria-valuemin", "0");
  scrub.setAttribute("aria-valuemax", String(len));
  scrub.setAttribute("aria-valuenow", String(Math.floor(pos)));
  scrub.setAttribute("aria-valuetext", `${fmt(pos)} of ${fmt(len)}`);
}

function renderPlay(animate = false) {
  if (animate) { flip.transition(play, () => renderPlay(), { physics: "snappy", vertexEffect: "none", fragmentEffect: "none", contentChanged: true }); return; }
  play.innerHTML = playing ? ICON.pause : ICON.play;
  play.setAttribute("aria-label", playing ? "Pause" : "Play");
}

const say = (msg, title) => {
  const parts = [];
  if (title) { const b = document.createElement("b"); b.textContent = title; parts.push(b, " · "); }
  parts.push(msg);
  status.replaceChildren(...parts);
};

// The queue rows ride between the sheet and the bar's own pieces for the whole
// flight (z 3: above the sheet, below art/title/buttons). By default a row
// takes its z from where it ends up, which painted rows over the bar's content
// as it opened and under the sheet as it closed.
function layered(mutate, opts) {
  const others = flip.capture(all().filter((n) => !rows.includes(n)), opts);
  const queue = flip.capture(rows, opts);
  mutate();
  flip.play(others, opts);
  flip.play(queue, { ...opts, zIndex: 3 });
}

function setFull(next, opts = {}) {
  if (next === full) return;
  const keyboard = device.contains(document.activeElement) && document.activeElement !== document.body;
  layered(() => { full = next; np.style.transform = ""; place(); }, { ...MOVE, ...opts });
  if (keyboard) (full ? grip : meta).focus({ preventScroll: true });
  say(full ? "Now Playing" : "docked", TRACKS[cur].title);
}

// Changing track: the art and title cross-fade with a sideways shove, and the
// rows rotate (the new track's row dives under the art, the old one rides out
// to the end of the queue).
const SWAP = { physics: "snappy", vertexEffect: "none", fragmentEffect: "none" };
function go(k, dir, verb, vx = dir * 420) {
  if (k === cur) return;
  const rowFocused = rows.some((r) => r.contains(document.activeElement));
  flip.transition([art, meta], () => { cur = k; pos = 0; lastSec = -1; unshove(); renderNow(false); }, { ...SWAP, contentChanged: true, vx });
  // The clock rolls back to 0:00 on its own beat instead of snapping
  flip.transition(scrub, renderTime, { ...SWAP, contentChanged: true });
  flip.transition(rows, place, SWAP);
  // The picked row just went under the art (inert): keep focus in the player
  if (rowFocused && !rows.some((r) => r.contains(document.activeElement))) play.focus({ preventScroll: true });
  say(verb, TRACKS[cur].title);
}
const step = (d, vx) => go((cur + d + TRACKS.length) % TRACKS.length, d, d > 0 ? "skipped ahead" : "back one", vx);
function pick(i) {
  if (i === cur) { togglePlay(); return; }
  const d = (i - cur + TRACKS.length) % TRACKS.length;
  if (!playing) { playing = true; renderPlay(true); }
  go(i, d <= TRACKS.length / 2 ? 1 : -1, "playing");
}

function togglePlay() {
  playing = !playing;
  renderPlay(true);
  // A little press on the art: it settles back into place
  flip.transition(art, () => {}, { ...MOVE, physics: "bouncy", vy: playing ? -260 : 260, contentChanged: true });
  say(playing ? "playing" : "paused", TRACKS[cur].title);
}

// Playback clock: real elapsed time, rendered at most once a second
let last = 0;
let lastSec = -1;
function tick(now) {
  if (playing) {
    if (last) pos += Math.min(250, now - last) / 1000; // a hidden tab does not fast-forward
    if (pos >= TRACKS[cur].len) go((cur + 1) % TRACKS.length, 1, "up next");
    else {
      // The fill advances every frame (a smooth glide, not a once-a-second step)
      scrub.style.setProperty("--p", String(pos / TRACKS[cur].len));
      if (Math.floor(pos) !== lastSec) {
        lastSec = Math.floor(pos);
        // On the full sheet each second is a shader moment; mid-flight or in the bar it is just text
        if (full && !drag && !flip.active.has(scrub)) flip.transition(scrub, renderTime, TICK);
        else renderTime();
      }
    }
  }
  last = now;
  requestAnimationFrame(tick);
}

function seek(s) {
  pos = Math.max(0, Math.min(TRACKS[cur].len - 1, s));
  lastSec = Math.floor(pos);
  renderTime();
}

art.addEventListener("click", () => { if (!full && !dragged) setFull(true); });
meta.addEventListener("click", () => { if (!full && !dragged) setFull(true); });
grip.addEventListener("click", () => setFull(false));
play.addEventListener("click", togglePlay);
prev.addEventListener("click", () => step(-1));
next.addEventListener("click", () => step(1));
scrub.addEventListener("keydown", (e) => {
  const len = TRACKS[cur].len;
  const to = { ArrowRight: pos + 5, ArrowUp: pos + 5, ArrowLeft: pos - 5, ArrowDown: pos - 5, Home: 0, End: len - 1, PageUp: pos + 30, PageDown: pos - 30 }[e.key];
  if (to === undefined) return;
  e.preventDefault();
  seek(to);
});
scrub.addEventListener("pointerdown", (e) => {
  if (!full) return;
  const line = scrub.querySelector(".np-line").getBoundingClientRect();
  seek(((e.clientX - line.left) / line.width) * TRACKS[cur].len);
});

// Escape closes the sheet when focus is inside this demo; it is captured first
// so the page's other Escape handlers never act behind it
window.addEventListener("keydown", (e) => {
  if (e.key !== "Escape" || !full || !device.contains(document.activeElement)) return;
  e.stopImmediatePropagation();
  e.preventDefault();
  setFull(false);
}, { capture: true });

// --- Gestures ----------------------------------------------------------------
// Full sheet: drag down to dock it, or swipe the art sideways to skip.
// Mini bar: swipe up to open it. The axis locks after a few pixels. Tracked on
// the window (capture phase): a parked piece lives in the glass canvas, so its
// pointer events never bubble through .np.
let drag = null; // { id, x, y, dx, dy, t, vx, vy, axis, onArt }
let dragged = false;
window.addEventListener("pointerdown", (e) => {
  const t = e.target instanceof Element && e.target.closest(".np-drag, .np-sheet");
  if (!t || !device.contains(t) || e.button > 0) return;
  if (drag || (!full && t === grip)) return; // one finger at a time
  drag = { id: e.pointerId, x: e.clientX, y: e.clientY, dx: 0, dy: 0, t: performance.now(), vx: 0, vy: 0, axis: null, onArt: t === art };
  dragged = false;
}, { capture: true });
window.addEventListener("pointermove", (e) => {
  if (!drag || e.pointerId !== drag.id) return;
  const dx = e.clientX - drag.x;
  const dy = e.clientY - drag.y;
  const now = performance.now();
  const dt = Math.max(1, now - drag.t);
  drag.vx = 0.7 * ((dx - drag.dx) / dt) * 1000 + 0.3 * drag.vx;
  drag.vy = 0.7 * ((dy - drag.dy) / dt) * 1000 + 0.3 * drag.vy;
  drag.dx = dx;
  drag.dy = dy;
  drag.t = now;
  if (!drag.axis && Math.hypot(dx, dy) > 8) {
    drag.axis = full && drag.onArt && Math.abs(dx) > Math.abs(dy) ? "x" : "y";
    dragged = true;
    // Grabbed: anything still in flight comes home so what you hold moves as one
    // (a plain tap never gets here, so tapping mid-flight still retargets)
    for (const n of all()) if (flip.active.has(n)) flip.release(n);
  }
  if (drag.axis === "x") {
    art.style.translate = `${dx}px 0`;
    art.style.rotate = `${dx / 40}deg`;
  } else if (drag.axis === "y") {
    // Full: down follows the finger, up is resisted. Mini: up is the way.
    const y = full ? (dy > 0 ? dy : dy / 4) : Math.max(-140, Math.min(dy / 3, dy * 0.6));
    np.style.transform = `translateY(${y}px)`;
  }
  if (drag.axis) np.classList.add("is-dragging");
}, { capture: true });
const endDrag = (e) => {
  if (!drag || e.pointerId !== drag.id) return;
  const { dx, dy, vx, vy, axis } = drag;
  drag = null;
  np.classList.remove("is-dragging");
  if (!dragged) return;
  setTimeout(() => { dragged = false; }); // swallow the click that ends a drag
  if (e.type === "pointercancel") { // never commit a cancelled gesture
    flip.transition(all(), () => { np.style.transform = ""; unshove(); }, MOVE);
    return;
  }
  if (axis === "x") {
    const flung = Math.abs(vx) > 600 && Math.sign(vx) === Math.sign(dx);
    if (flung || Math.abs(dx) > 80) { step(dx < 0 ? 1 : -1, Math.max(-3000, Math.min(3000, vx))); return; }
    flip.transition(art, unshove, { ...MOVE, vx: -vx * 0.3 });
  } else if (full) {
    if (dy > 110 || (vy > 700 && dy > 24)) setFull(false, { vy: Math.min(vy, 3000) });
    else flip.transition(all(), () => { np.style.transform = ""; }, { ...MOVE, vy: -Math.abs(vy) * 0.3 });
  } else if (dy < -40 || (vy < -600 && dy < -12)) setFull(true, { vy: Math.max(vy, -3000) });
  else flip.transition(all(), () => { np.style.transform = ""; }, MOVE);
};
const unshove = () => { art.style.translate = ""; art.style.rotate = ""; };
window.addEventListener("pointerup", endDrag, { capture: true });
window.addEventListener("pointercancel", endDrag, { capture: true });

renderNow();
renderPlay();
place();
requestAnimationFrame(tick);
