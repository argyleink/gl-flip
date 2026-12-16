// Demo 19: Live Island. A phone-style status island that morphs between live
// activities (music, a timer, a call). Every piece of content is ONE element the
// whole time: the album art is the same <span> as the 22px chip in the pill,
// the 64px cover in the expanded player and the dot in the side bubble. Each
// state is a set of boxes computed here and written as inline px, so a piece
// keeps its size while it is parked in the glass canvas (no container %, no
// container custom properties). Any click mid-flight retargets every piece.
import { flip } from "./app.js";

const screen = document.getElementById("li-screen");
const status = document.getElementById("li-status");
const panel = document.getElementById("li-panel");
const clock = document.getElementById("li-clock");

const svg = (d, extra = "") => `<svg viewBox="0 0 24 24" aria-hidden="true"${extra}>${d}</svg>`;
const ICON = {
  prev: svg(`<path d="M7 6v12" stroke="#fff" stroke-width="2.4" stroke-linecap="round"/><path d="M19 6.5v11L9.5 12z" fill="#fff"/>`),
  next: svg(`<path d="M17 6v12" stroke="#fff" stroke-width="2.4" stroke-linecap="round"/><path d="M5 6.5v11l9.5-5.5z" fill="#fff"/>`),
  play: svg(`<path d="M8 5.5v13l10.5-6.5z" fill="#fff"/>`),
  pause: svg(`<rect x="6.5" y="5.5" width="4" height="13" rx="1.2" fill="#fff"/><rect x="13.5" y="5.5" width="4" height="13" rx="1.2" fill="#fff"/>`),
  x: svg(`<path d="M7 7l10 10M17 7L7 17" stroke="#fff" stroke-width="2.4" stroke-linecap="round"/>`),
  timer: svg(`<circle cx="12" cy="13.5" r="7" fill="none" stroke="#fff" stroke-width="2.2"/><path d="M12 13.5V9.5M9.5 3.5h5" stroke="#fff" stroke-width="2.2" stroke-linecap="round"/>`),
  phone: svg(`<path d="M6.6 3.8l2.6-.4 1.6 4-1.9 1.4a11 11 0 0 0 6.3 6.3l1.4-1.9 4 1.6-.4 2.6a2 2 0 0 1-2.1 1.6A16 16 0 0 1 5 6a2 2 0 0 1 1.6-2.2z" fill="#fff"/>`),
  hang: svg(`<path d="M3.2 13.6c4.8-4.4 12.8-4.4 17.6 0l-.9 2.6-3.9-.9-.3-2.4a10 10 0 0 0-7.4 0l-.3 2.4-3.9.9z" fill="#fff"/>`),
  art: svg(`<circle cx="12" cy="12" r="6.5" fill="none" stroke="#fff" stroke-opacity=".85" stroke-width="1.6"/><circle cx="12" cy="12" r="2" fill="#fff"/>`),
};

// --- The pieces: created once, never re-parented -----------------------------
// Picture-only pieces take no pointer events, so a tap on the art or the timer
// text lands on whichever shell is under it (the pill opens, the bubble swaps).
function piece(tag, cls, html = "", attrs = {}) {
  const el = document.createElement(tag);
  el.className = `li-piece ${cls}`;
  el.innerHTML = html;
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  screen.appendChild(el);
  return el;
}
const T = { "data-gl-transparent": "" }; // glyph-only: the raster tier must not back it with white
// (data-gl-grad hands the raster tier the same 135deg gradient the CSS paints)

const P = {
  shell: piece("button", "li-shell", "", { type: "button", "data-li": "island" }),
  bubble: piece("button", "li-bubble", "", { type: "button", "data-li": "swap" }),
  art: piece("span", "li-art", ICON.art, { "aria-hidden": "true", "data-gl-grad": "#f5f5f5, #737373, #262626" }),
  wave: piece("span", "li-wave", "<i></i><i></i><i></i><i></i>", { ...T, "aria-hidden": "true" }),
  title: piece("span", "li-title", "<strong>Glass Arcade</strong><span>Spring Damper</span>", { ...T, "aria-hidden": "true" }),
  bar: piece("span", "li-bar", "<i></i>", { "aria-hidden": "true" }),
  ctrls: piece("span", "li-ctrls", `
    <button type="button" data-li="seek" data-dir="-1" aria-label="Previous track">${ICON.prev}</button>
    <button type="button" data-li="playpause" class="li-big" aria-label="Pause">${ICON.pause}</button>
    <button type="button" data-li="seek" data-dir="1" aria-label="Next track">${ICON.next}</button>`, { ...T, role: "group", "aria-label": "Player" }),
  tIcon: piece("span", "li-ticon", ICON.timer, { "aria-hidden": "true" }),
  tText: piece("span", "li-ttext", "5:00", { ...T, "aria-hidden": "true" }),
  tCtrls: piece("span", "li-tctrls", `
    <button type="button" data-li="tpause" aria-label="Pause timer">${ICON.pause}</button>
    <button type="button" data-li="tcancel" class="li-dim" aria-label="Cancel timer">${ICON.x}</button>`, { ...T, role: "group", "aria-label": "Timer" }),
  avatar: piece("span", "li-avatar", "AL", { "aria-hidden": "true", "data-gl-grad": "#e5e5e5, #8a8a8a" }),
  cName: piece("span", "li-cname", "<span>mobile</span><strong>Ada Lovelace</strong>", { ...T, "aria-hidden": "true" }),
  cTime: piece("span", "li-ctime", "0:00", { ...T, "aria-hidden": "true" }),
  cDecline: piece("button", "li-decline", ICON.hang, { type: "button", "data-li": "decline", "aria-label": "Decline" }),
  cAccept: piece("button", "li-accept", ICON.phone, { type: "button", "data-li": "accept", "aria-label": "Accept" }),
};
const SHELLS = [P.shell, P.bubble];
const CONTENT = Object.values(P).filter((el) => !SHELLS.includes(el));
// The piece that stands for an activity when it shrinks to the pill's left or the bubble
const ICON_OF = { music: "art", timer: "tIcon", call: "avatar" };
const NAME = { music: "Glass Arcade", timer: "Timer", call: "Call with Ada" };

// --- State -------------------------------------------------------------------
let acts = [];          // live activities, most recent first; [0] owns the pill, [1] the bubble
let ringing = false;    // an incoming call takes the whole island until answered
let expanded = false;   // the pill's activity opened up
let playing = true;
let track = 0;
const TRACKS = [["Glass Arcade", "Spring Damper"], ["Overdamped", "Critical Mass"], ["Cloth Sim", "The Vertices"]];
let timerLeft = 300, timerRunning = false, callStart = 0;

// --- Layout: state -> one box per piece ---------------------------------------
const OFF = (s) => ({ x: s.x + s.w / 2 - 1, y: s.y + s.h / 2 - 1, w: 2, h: 2, r: 1, off: true });

function layout() {
  const S = screen.clientWidth;
  const cx = S / 2, y0 = 12;
  const W = Math.min(340, S - 28);
  const box = (w, h, r, x = cx - w / 2) => ({ x, y: y0, w, h, r });
  const [main, side] = acts;
  const big = expanded || ringing;

  let shell;
  if (ringing) shell = box(W, 80, 38);
  else if (!main) shell = box(118, 34, 17);
  else if (expanded) shell = box(W, main === "music" ? 180 : 84, main === "music" ? 42 : 38);
  else shell = box(200, 34, 17, side ? cx - 100 - 21 : cx - 100);
  const bubble = side && !big
    ? { x: shell.x + shell.w + 8, y: y0, w: 34, h: 34, r: 17 }
    : { ...OFF(shell), r: 17 };

  const out = { shell, bubble };
  for (const k of Object.keys(P)) if (!out[k]) out[k] = OFF(shell);
  const s = shell;
  const chipL = (r) => ({ x: s.x + 6, y: s.y + 6, w: 22, h: 22, r });
  const right = (w, h) => ({ x: s.x + s.w - 10 - w, y: s.y + (s.h - h) / 2, w, h, r: 0 });

  if (ringing) {
    out.avatar = { x: s.x + 16, y: s.y + 16, w: 48, h: 48, r: 24 };
    out.cName = { x: s.x + 74, y: s.y + 19, w: s.w - 74 - 112, h: 42, r: 0 };
    out.cDecline = { x: s.x + s.w - 16 - 40 - 10 - 40, y: s.y + 20, w: 40, h: 40, r: 20 };
    out.cAccept = { x: s.x + s.w - 16 - 40, y: s.y + 20, w: 40, h: 40, r: 20 };
  } else if (main === "music" && expanded) {
    out.art = { x: s.x + 20, y: s.y + 20, w: 64, h: 64, r: 16 };
    out.title = { x: s.x + 98, y: s.y + 29, w: s.w - 98 - 66, h: 44, r: 0 };
    out.wave = { x: s.x + s.w - 22 - 30, y: s.y + 38, w: 30, h: 22, r: 0 };
    out.bar = { x: s.x + 20, y: s.y + 104, w: s.w - 40, h: 6, r: 3 };
    out.ctrls = { x: cx - 78, y: s.y + 124, w: 156, h: 44, r: 0 };
  } else if (main === "music") {
    out.art = chipL(6);
    out.wave = right(24, 14);
  } else if (main === "timer" && expanded) {
    out.tIcon = { x: s.x + 18, y: s.y + 18, w: 48, h: 48, r: 24 };
    out.tText = { x: s.x + 78, y: s.y + 20, w: 120, h: 44, r: 0 };
    out.tCtrls = { x: s.x + s.w - 18 - 100, y: s.y + 20, w: 100, h: 44, r: 0 };
  } else if (main === "timer") {
    out.tIcon = chipL(11);
    out.tText = right(48, 20);
  } else if (main === "call" && expanded) {
    out.avatar = { x: s.x + 18, y: s.y + 18, w: 48, h: 48, r: 24 };
    out.cName = { x: s.x + 78, y: s.y + 21, w: s.w - 78 - 136, h: 42, r: 0 };
    out.cTime = { x: s.x + s.w - 18 - 44 - 12 - 52, y: s.y + 32, w: 52, h: 20, r: 0 };
    out.cDecline = { x: s.x + s.w - 18 - 44, y: s.y + 20, w: 44, h: 44, r: 22 };
  } else if (main === "call") {
    out.avatar = chipL(11);
    out.cTime = right(48, 20);
  }
  if (side && !big) {
    const b = bubble;
    out[ICON_OF[side]] = { x: b.x + 6, y: b.y + 6, w: 22, h: 22, r: 11 };
  }
  return out;
}

let applied = new Map(); // el -> the box it was last given
const same = (a, b) => a && b && a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h && a.r === b.r && !!a.off === !!b.off;

// Pieces still drawn on their way out, hidden once the glass layer lets go of them
const leaving = new Set();
// (or after LEAVE_MS: by then it has shrunk most of the way and a spring tail
// would leave a speck in the pill)
const LEAVE_MS = 200;
let leftAt = 0, sweeping = false;
function sweepLeaving() {
  sweeping = false;
  const late = performance.now() - leftAt > LEAVE_MS;
  for (const el of leaving) {
    if (flip.active.has(el) && !late) continue;
    leaving.delete(el);
    el.classList.remove("is-leaving");
  }
  if (leaving.size) { sweeping = true; requestAnimationFrame(sweepLeaving); }
}

function apply(boxes, animate = false) {
  for (const [k, el] of Object.entries(P)) {
    const b = boxes[k];
    el.style.left = `${b.x}px`;
    el.style.top = `${b.y}px`;
    el.style.width = `${b.w}px`;
    el.style.height = `${b.h}px`;
    el.style.borderRadius = `${b.r}px`;
    const was = applied.get(el);
    // Shown -> hidden while animating: stay drawn while it shrinks into the pill
    if (animate && b.off && was && !was.off) leaving.add(el);
    if (!b.off) leaving.delete(el);
    el.classList.toggle("is-leaving", leaving.has(el));
    el.classList.toggle("is-off", !!b.off);
    el.inert = !!b.off;
    applied.set(el, b);
  }
  // Initials scale with the avatar (inline, like its box, so a parked avatar keeps them)
  P.avatar.style.fontSize = `${Math.max(9, Math.round(boxes.avatar.h * 0.36))}px`;
  // Text that changes size with the state is the element's own class, never an ancestor's
  P.tText.classList.toggle("is-big", acts[0] === "timer" && expanded && !ringing);
  P.cName.firstElementChild.textContent = ringing ? "incoming call" : "on a call";
  const [main, side] = acts;
  P.shell.setAttribute("aria-label", ringing ? "Incoming call from Ada Lovelace" : main ? `${NAME[main]}, ${expanded ? "collapse" : "expand"}` : "Island, nothing live");
  P.shell.setAttribute("aria-expanded", String(!!main && expanded));
  P.shell.disabled = ringing || !main;
  P.bubble.setAttribute("aria-label", side ? `Switch to ${NAME[side]}` : "Switch");
  for (const b of panel.querySelectorAll("[data-li-act]")) {
    const a = b.dataset.liAct;
    b.setAttribute("aria-pressed", String(a === "call" ? ringing || acts.includes("call") : acts.includes(a)));
  }
}

// --- One commit per click ----------------------------------------------------
const SHELL_MOTION = { physics: "snappy", vertexEffect: "jelly", fragmentEffect: "none", zIndex: 1 };
const CONTENT_MOTION = { physics: "snappy", vertexEffect: "none", fragmentEffect: "none", contentChanged: true, zIndex: 2 };

function commit(mutate) {
  const hadFocus = document.activeElement;
  mutate();
  const next = layout();
  // Only pieces whose box changes take part; a resting piece is never redrawn on the glass
  // (a hidden piece that only follows the pill's centre just jumps there: nothing to see)
  const moving = Object.entries(P).filter(([k, el]) => {
    const was = applied.get(el);
    return !same(was, next[k]) && !(was?.off && next[k].off);
  }).map(([, el]) => el);
  const sShells = flip.capture(SHELLS.filter((el) => moving.includes(el)));
  const sContent = flip.capture(CONTENT.filter((el) => moving.includes(el)), { contentChanged: true });
  apply(next, true);
  flip.play(sShells, SHELL_MOTION);
  flip.play(sContent, CONTENT_MOTION);
  if (leaving.size) requestAnimationFrame(sweepLeaving);
  // A control that just folded away (inert) loses focus to the body: hand it to the island
  const lost = hadFocus && hadFocus !== document.body &&
    (hadFocus.closest?.("[inert]") || (hadFocus === P.shell && P.shell.disabled));
  if (lost) {
    (P.shell.disabled ? (ringing ? P.cAccept : panel.querySelector("[data-li-act]")) : P.shell).focus({ preventScroll: true });
  }
}

function say(text) {
  const b = document.createElement("b");
  b.textContent = text;
  const live = ringing ? "ringing" : acts.length ? acts.map((a) => NAME[a]).join(" + ") : "nothing live";
  status.replaceChildren(b, ` · ${live}`);
}

const fmt = (sec) => `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, "0")}`;

function start(a) {
  acts = [a, ...acts.filter((x) => x !== a)];
  expanded = false;
}
function stop(a) {
  const was = acts[0];
  acts = acts.filter((x) => x !== a);
  // The open view belonged to the activity that left: the next one arrives folded
  if (acts[0] !== was) expanded = false;
}

function toggleAct(a) {
  if (a === "call") {
    if (ringing || acts.includes("call")) { commit(() => { ringing = false; stop("call"); }); say("Call ended"); return; }
    commit(() => { ringing = true; expanded = false; });
    say("Ada Lovelace is calling");
    return;
  }
  const on = acts.includes(a);
  commit(() => {
    if (on) stop(a);
    else {
      start(a);
      if (a === "timer") { timerLeft = 300; timerRunning = true; syncTimer(); }
      if (a === "music") { playing = true; syncPlay(); }
    }
  });
  say(`${NAME[a]} ${on ? "stopped" : "started"}`);
}

// A DOM change on a piece in flight hands it back to the page early, under a
// shell still drawn on the glass, so live text waits for the next tick
const flying = (el) => flip.active.has(el);

function syncTimer() {
  if (!flying(P.tText)) P.tText.textContent = fmt(timerLeft);
  const btn = P.tCtrls.querySelector("[data-li=tpause]");
  btn.innerHTML = timerRunning ? ICON.pause : ICON.play;
  btn.setAttribute("aria-label", timerRunning ? "Pause timer" : "Resume timer");
}
function syncPlay() {
  const [t, a] = TRACKS[track];
  NAME.music = t;
  // Same rule as live text: never rewrite a piece mid-flight, try again next frame
  if (flying(P.title) || flying(P.ctrls)) { requestAnimationFrame(syncPlay); return; }
  const btn = P.ctrls.querySelector("[data-li=playpause]");
  btn.innerHTML = playing ? ICON.pause : ICON.play;
  btn.setAttribute("aria-label", playing ? "Pause" : "Play");
  P.wave.classList.toggle("is-paused", !playing);
  P.title.innerHTML = `<strong>${t}</strong><span>${a}</span>`;
}

// Delegated on the window: a piece may be parked in the glass canvas while it
// settles, and a parked element's clicks bubble canvas -> body, never through the screen
window.addEventListener("click", (e) => {
  const t = e.target instanceof Element && e.target.closest("[data-li], [data-li-act]");
  if (!t || t.disabled || t.closest("[inert]")) return;
  if (t.dataset.liAct) return toggleAct(t.dataset.liAct);
  switch (t.dataset.li) {
    case "island":
      if (ringing || !acts.length) return;
      commit(() => { expanded = !expanded; });
      say(expanded ? `${NAME[acts[0]]} opened` : "Folded");
      break;
    case "swap":
      if (acts.length < 2) return;
      commit(() => { acts = [acts[1], acts[0], ...acts.slice(2)]; expanded = false; });
      say(`${NAME[acts[0]]} took the island`);
      break;
    case "accept":
      P.cTime.textContent = "0:00";
      commit(() => { ringing = false; callStart = performance.now(); start("call"); });
      say("Call answered");
      break;
    case "decline": {
      const wasLive = acts.includes("call");
      commit(() => { ringing = false; stop("call"); expanded = false; });
      say(wasLive ? "Call ended" : "Call declined");
      break;
    }
    case "playpause": playing = !playing; syncPlay(); say(playing ? "Playing" : "Paused"); break;
    case "seek": track = (track + Number(t.dataset.dir) + TRACKS.length) % TRACKS.length; syncPlay(); say(NAME.music); break;
    case "tpause": timerRunning = !timerRunning; syncTimer(); say(timerRunning ? "Timer running" : "Timer paused"); break;
    case "tcancel": commit(() => stop("timer")); say("Timer cancelled"); break;
  }
});

window.addEventListener("keydown", (e) => {
  if (e.key !== "Escape" || !expanded) return;
  const t = e.target;
  if (!(t instanceof Element) || !(screen.contains(t) || t.closest(".li-piece"))) return;
  commit(() => { expanded = false; });
  P.shell.focus({ preventScroll: true });
  say("Folded");
});

// Live text ticks without a flight; a finished timer leaves the island
const tickClock = () => {
  const now = new Date();
  clock.textContent = `${now.getHours() % 12 || 12}:${String(now.getMinutes()).padStart(2, "0")}`;
};
setInterval(() => {
  tickClock();
  if (acts.includes("timer") && timerRunning) {
    timerLeft = Math.max(0, timerLeft - 1);
    syncTimer();
    if (timerLeft === 0) { timerRunning = false; commit(() => stop("timer")); say("Timer done"); }
  }
  if (acts.includes("call") && !flying(P.cTime)) P.cTime.textContent = fmt((performance.now() - callStart) / 1000);
  if (acts.includes("music") && playing && !flying(P.bar)) {
    const fill = P.bar.firstElementChild;
    fill.style.width = `${(parseFloat(fill.style.width) || 18) % 100 + 1}%`;
  }
}, 1000);

// A resize re-lays out in place, no flight
new ResizeObserver(() => apply(layout())).observe(screen);
tickClock();
syncPlay();
syncTimer();
apply(layout());
