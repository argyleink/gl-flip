// Director’s Cut. One video per camera, even when it trades places with
// the program or becomes the inset. A cut never touches playback.
import { DrawableSurface } from "../src/index.js";

const desk = document.getElementById("directors-cut");
const stage = document.getElementById("dc-stage");
const cuts = desk.querySelector(".dc-cuts");
const picker = document.getElementById("dc-inset");
const play = document.getElementById("dc-play");
const status = document.getElementById("dc-status");
const reduced = document.getElementById("btn-reduced");
const motion = matchMedia("(prefers-reduced-motion: reduce)");
const pad = (n) => String(n).padStart(2, "0");

let surface;
let feeds;
let program = 0;
let inset = null;
let right = true;
let bottom = true;
let visible = false;
let paused = motion.matches;

// Count the decoded frames across the five-second loops, independent of
// the spring clock. The label rides inside the same texture as the video.
function timecode(video, label) {
  let last = 0, loops = 0;
  function update(seconds) {
    if (seconds < last - 1) loops++;
    last = seconds;
    const frame = Math.round((loops * (video.duration || 0) + seconds) * 24);
    label.textContent = `${pad(Math.floor(frame / 1440))}:${pad(Math.floor(frame / 24) % 60)}:${pad(frame % 24)}`;
  }
  if (video.requestVideoFrameCallback) {
    const tick = (_, frame) => {
      update(frame.mediaTime);
      video.requestVideoFrameCallback(tick);
    };
    video.requestVideoFrameCallback(tick);
  } else {
    video.addEventListener("timeupdate", () => update(video.currentTime));
  }
}

function makeFeed(name, i) {
  const button = document.createElement("button");
  button.type = "button";
  button.setAttribute("aria-label", `${i + 1} ${name}`);
  const key = document.createElement("b");
  key.textContent = i + 1;
  const title = document.createElement("span");
  title.textContent = name;
  button.append(key, title);
  cuts.append(button);
  const el = document.createElement("button");
  el.type = "button";
  el.className = "dc-feed";
  el.setAttribute("aria-label", `Take camera ${i + 1}, ${name}, live`);
  const video = document.createElement("video");
  video.muted = video.loop = video.playsInline = true;
  video.disablePictureInPicture = true;
  video.src = `./director/${name.toLowerCase()}.mp4`;
  const id = document.createElement("span");
  id.className = "dc-id";
  id.textContent = pad(i + 1);
  const clock = document.createElement("span");
  clock.className = "dc-time";
  clock.textContent = "00:00:00";
  timecode(video, clock);
  el.append(video, id, clock);
  stage.append(el);
  picker.add(new Option(name, i));
  button.addEventListener("click", () => take(i));
  bindDrag(el, i);
  return { el, name, video, button };
}

// Surface draws in item order. Match that order with z-index in CSS mode.
function lift(el, level) {
  const item = surface.items.get(el);
  surface.items.delete(el);
  surface.items.set(el, item);
  el.style.zIndex = level;
}

function layout() {
  const { w, h } = surface.size;
  const main = feeds[program].el;
  const width = main.offsetWidth, height = main.offsetHeight;
  const stacked = width === w;
  const gap = stacked ? 8 : 9;
  const span = ((stacked ? w : h) - 2 * gap) / 3;
  const scale = span / (stacked ? width : height);
  let pos = inset === null ? 0 : (span + gap) / 2;
  surface.moveTo(main, { x: 0, y: 0 });
  if (inset !== null) {
    surface.moveTo(feeds[inset].el, {
      x: right ? width * 0.66 : width * 0.02,
      y: bottom ? height * 0.645 : height * 0.035,
      scale: 0.32,
    });
  }
  // moveTo reads the frame's unscaled size. Finish those reads before
  // changing labels and stacking order.
  feeds.forEach(({ el }, i) => {
    if (i === program || i === inset) return;
    surface.moveTo(el, {
      x: stacked ? pos : w - width * scale,
      y: stacked ? h - height * scale : pos,
      scale,
    });
    pos += span + gap;
  });
  stage.classList.toggle("inset-left", inset !== null && !right);
  feeds.forEach(({ el, button }, i) => {
    const live = i === program;
    button.setAttribute("aria-pressed", live);
    picker.options[i + 1].disabled = live;
    el.setAttribute("aria-pressed", live);
    el.dataset.role = live ? "program" : i === inset ? "inset" : "standby";
    el.style.zIndex = 0;
  });
  lift(main, 1);
  if (inset !== null) lift(feeds[inset].el, 2);
  picker.value = inset ?? "";
  const mode = surface.mode === "css" ? "CSS" : "HTML-in-Canvas";
  status.textContent = `${mode} · On air: ${feeds[program].name}` + (inset === null ? "" : ` · Inset: ${feeds[inset].name}`);
}

function take(i) {
  if (i === program) return;
  if (i === inset) inset = program;
  program = i;
  layout();
}

// Drag a standby over the program to pin it. Pull the inset out to release it.
function bindDrag(el, i) {
  let drag;
  let moved = false;
  el.addEventListener("pointerdown", (e) => {
    if (!e.isPrimary || e.button !== 0 || i === program) return;
    el.setPointerCapture(e.pointerId);
    moved = false;
    drag = { id: e.pointerId, x: e.clientX, y: e.clientY, rect: surface.rectOf(el) };
  });
  el.addEventListener("pointermove", (e) => {
    if (drag?.id !== e.pointerId || i === program) return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (!moved && Math.hypot(dx, dy) < 5) return;
    if (!moved) lift(el, 3);
    moved = true;
    const { x, y, w } = drag.rect;
    surface.moveTo(el, { x: x + dx, y: y + dy, scale: w / el.offsetWidth });
  });
  function drop(e) {
    if (drag?.id !== e.pointerId) return;
    drag = null;
    if (!moved) return;
    if (e.type === "pointerup" && i !== program) {
      const rect = stage.getBoundingClientRect();
      const x = (e.clientX - rect.left) / el.offsetWidth;
      const y = (e.clientY - rect.top) / el.offsetHeight;
      if (x >= 0 && x <= 1 && y >= 0 && y <= 1) {
        right = x > 0.5;
        bottom = y > 0.5;
        inset = i;
      } else if (i === inset) inset = null;
    }
    layout();
  }
  el.addEventListener("pointerup", drop);
  el.addEventListener("lostpointercapture", drop);
  el.addEventListener("click", (e) => { if (!e.detail || !moved) take(i); });
}

function syncPlayback() {
  play.textContent = paused ? "Play feeds" : "Pause feeds";
  for (const { video } of feeds) {
    if (paused || !visible || document.hidden) video.pause();
    else video.play().catch((error) => {
      if (error.name === "NotAllowedError") { paused = true; syncPlayback(); }
    });
  }
}

function syncMotion() {
  surface.setReducedMotionOverride(reduced.classList.contains("active"));
  if (surface.reducedMotion) paused = true;
  syncPlayback();
}

function init() {
  near.disconnect();
  desk.removeEventListener("focusin", init);
  feeds = ["Channel", "Aerial", "Rigging", "Sunset"].map(makeFeed);
  surface = new DrawableSurface(stage, {
    vertexEffect: "cloth", fragmentEffect: "none", physics: "snappy", motionBlur: 0,
    forceFallback: new URLSearchParams(location.search).has("nohic"),
  });
  surface.setReducedMotionOverride(true);
  layout();
  syncMotion();
  new ResizeObserver(layout).observe(stage);
  motion.addEventListener("change", syncMotion);
  reduced.addEventListener("click", syncMotion);
  document.addEventListener("visibilitychange", syncPlayback);
  play.addEventListener("click", () => { paused = !paused; syncPlayback(); });
  picker.addEventListener("change", () => { inset = picker.value === "" ? null : Number(picker.value); layout(); });
  desk.addEventListener("keydown", (e) => {
    if (e.altKey || e.ctrlKey || e.metaKey || e.target === picker) return;
    if (/^[1-4]$/.test(e.key)) take(Number(e.key) - 1);
    else if (e.key === "Escape") { inset = null; layout(); }
  });
  new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    syncPlayback();
  }).observe(stage);
}

// Don't allocate a WebGL context or fetch the clips on initial page load.
const near = new IntersectionObserver(([entry]) => {
  if (entry.isIntersecting && !surface) init();
}, { rootMargin: "600px 0px" });
near.observe(stage);
desk.addEventListener("focusin", init);
