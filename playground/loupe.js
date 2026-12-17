// Demo 11: contact sheet -> loupe. One element per frame flies between its slot
// on the sheet and a fixed lightbox (a shared element, no clone), cross-fading
// thumb -> print. In the loupe it is real HTML: rate it, write on it, then drag
// it down (or flick it) to put it back. The rating rides home onto the thumb.
import { flip } from "./app.js";

const FRAMES = [
  { id: "14A", title: "Moonrise, Low Tide", exp: "f/8 · 1/60 · ISO 400" },
  { id: "15A", title: "Dune Study", exp: "f/16 · 1/250 · ISO 100" },
  { id: "16A", title: "Breakwater", exp: "f/11 · 2s · ISO 50" },
  { id: "17A", title: "Stairwell", exp: "f/4 · 1/30 · ISO 1600" },
  { id: "18A", title: "Fog Grove", exp: "f/5.6 · 1/125 · ISO 200" },
  { id: "19A", title: "Night Freeway", exp: "f/22 · 30s · ISO 100" },
];

const sheet = document.getElementById("cs-sheet");
const loupe = document.getElementById("cs-loupe");
const backdrop = document.getElementById("cs-backdrop");
const status = document.getElementById("cs-status");

const frames = FRAMES.map((f, i) => {
  const slot = document.createElement("li");
  slot.className = "cs-slot";
  slot.dataset.id = f.id;
  // Keep the focus target on the sheet. Moving a focused button out of the
  // canvas can scroll its slot into view even after focus({ preventScroll: true }).
  slot.innerHTML = `
    <button type="button" class="cs-hit" aria-label="Open frame ${f.id}, ${f.title}"></button>`;
  const el = document.createElement("article");
  el.className = "cs-frame";
  el.dataset.index = String(i);
  el.dataset.glTransparent = "";
  el.setAttribute("aria-labelledby", `cs-title-${f.id}`);
  const stars = [1, 2, 3, 4, 5].map((n) =>
    `<label><input type="radio" name="cs-rate-${f.id}" value="${n}" /><span aria-hidden="true">★</span><span class="cs-sr">${n} of 5</span></label>`).join("");
  el.innerHTML = `
    <div class="cs-photo plate-${i}" aria-hidden="true"><span class="cs-num">${f.id}</span><span class="cs-scrawl"></span></div>
    <div class="cs-cap">
      <strong id="cs-title-${f.id}">${f.title}</strong>
      <span class="cs-thumb-rate" aria-hidden="true"></span>
    </div>
    <div class="cs-detail">
      <span class="cs-exp">${f.id} · ${f.exp}</span>
      <fieldset class="cs-rate"><legend class="cs-sr">Rate frame ${f.id}</legend>${stars}</fieldset>
      <label class="cs-note">Grease pencil
        <input type="text" maxlength="40" spellcheck="false" placeholder="Crop tighter, print 8x10" />
      </label>
      <div class="cs-actions">
        <button type="button" class="pill cs-step" data-step="-1" aria-label="Previous frame">&larr;</button>
        <span class="cs-hint">Drag down to put it back</span>
        <button type="button" class="pill cs-step" data-step="1" aria-label="Next frame">&rarr;</button>
        <button type="button" class="pill cs-close">Close</button>
      </div>
    </div>`;
  slot.appendChild(el);
  sheet.appendChild(slot);
  return el;
});
const slots = frames.map((el) => el.parentElement);

let open = null; // the frame in the loupe
const FX = { vertexEffect: "cloth", fragmentEffect: "glassSheen", contentChanged: true };

const say = (el, verb) => {
  const f = FRAMES[+el.dataset.index];
  const rated = el.querySelector(".cs-rate input:checked");
  const b = document.createElement("b");
  b.textContent = `${f.id} ${f.title}`;
  status.replaceChildren(`${verb} `, b, rated ? ` · ${rated.value}/5` : "");
};

function syncThumb(el) {
  const v = +(el.querySelector(".cs-rate input:checked")?.value || 0);
  const note = el.querySelector(".cs-note input").value.trim();
  el.querySelector(".cs-thumb-rate").textContent = v ? "★".repeat(v) : "";
  // The note is written on the print itself, so it rides back onto the thumb
  el.querySelector(".cs-scrawl").textContent = note;
}

function toLoupe(el) {
  el.classList.add("is-open");
  el.style.transform = "";
  loupe.appendChild(el);
  loupe.setAttribute("aria-labelledby", `cs-title-${FRAMES[+el.dataset.index].id}`);
}
function toSheet(el) {
  el.classList.remove("is-open");
  el.style.transform = "";
  slots[+el.dataset.index].appendChild(el);
  syncThumb(el);
}

const toolbar = document.querySelector(".toolbar");
function setBackdrop(on) {
  // The sticky toolbar stays on top: open the print below it
  if (on) loupe.style.setProperty("--cs-top", `${toolbar ? Math.max(0, Math.round(toolbar.getBoundingClientRect().bottom)) : 0}px`);
  sheet.inert = on;
  backdrop.classList.toggle("open", on);
  loupe.classList.toggle("open", on);
  backdrop.style.opacity = "";
}

function openFrame(el) {
  if (el === open) return;
  const prev = open;
  const moving = prev ? [prev, el] : [el];
  flip.transition(moving, () => {
    if (prev) toSheet(prev);
    toLoupe(el);
    setBackdrop(true);
  }, FX);
  open = el;
  el.querySelector(".cs-close").focus({ preventScroll: true });
  say(el, prev ? "Stepped to" : "Opened");
}

function closeFrame({ velocity = null } = {}) {
  const el = open;
  if (!el) return;
  open = null;
  // Dropped by a drag: makeDraggable re-measures and flies it home with the flick
  if (velocity) {
    // makeDraggable reads the print's z-index before calling onDrop.
    flip.active.get(el).zIndex = 1;
    toSheet(el);
    setBackdrop(false);
  } else flip.transition(el, () => { toSheet(el); setBackdrop(false); }, FX);
  // Focus lands on the frame you just put back (after stepping, not the first one)
  slots[+el.dataset.index].querySelector(".cs-hit").focus({ preventScroll: true });
  say(el, "Back on the sheet:");
}

function step(dir) {
  if (!open) return;
  const i = (+open.dataset.index + dir + frames.length) % frames.length;
  openFrame(frames[i]);
}

// Keep print controls on the frame so they still work inside the glass canvas.
frames.forEach((el, i) => {
  slots[i].querySelector(".cs-hit").addEventListener("click", () => openFrame(el));
  el.querySelector(".cs-close").addEventListener("click", () => closeFrame());
  el.querySelectorAll(".cs-step").forEach((b) => b.addEventListener("click", () => step(+b.dataset.step)));
  el.querySelector(".cs-rate").addEventListener("change", () => { syncThumb(el); say(el, "Rated"); });
  // Typing writes on the print live, even while it is parked in the glass canvas
  el.querySelector(".cs-note input").addEventListener("input", () => syncThumb(el));

  // Drag to dismiss, only from the print itself and only while it is open
  flip.makeDraggable(el, {
    handle: ".cs-photo",
    vertexEffect: "cloth",
    fragmentEffect: "glassSheen",
    onDrop(dropped, { y, vy }) {
      const start = drag;
      drag = null;
      if (!start || dropped !== open) return;
      const dy = y - start.y;
      if (dy > 120 || vy > 700) closeFrame({ velocity: true });
      else backdrop.style.opacity = "";
    },
  });
});

// Capture phase on the window: runs before makeDraggable's pointerdown, so a
// thumb on the sheet never lifts (it is a button there), and we know where the
// drag began to fade the backdrop as the print is pulled away.
let drag = null; // { y, pointerId }
window.addEventListener("pointerdown", (e) => {
  const photo = e.target instanceof Element && e.target.closest(".cs-photo");
  if (!photo) return;
  const el = photo.closest(".cs-frame");
  if (el !== open || drag) { e.stopPropagation(); return; }
  if (e.pointerType === "mouse" && e.button !== 0) return;
  drag = { y: e.clientY, t: e.timeStamp, pointerId: e.pointerId, css: !flip.glass?.isWebGL2 };
  // No WebGL: makeDraggable is off, so the print follows the finger in CSS
  if (drag.css) { e.preventDefault(); el.style.transition = "none"; }
}, { capture: true });
window.addEventListener("pointermove", (e) => {
  if (!drag || e.pointerId !== drag.pointerId) return;
  const pull = Math.max(0, e.clientY - drag.y);
  backdrop.style.opacity = String(Math.max(0.25, 1 - pull / 360));
  if (drag.css && open) {
    drag.vy = (e.clientY - (drag.lastY ?? drag.y)) / Math.max(1, e.timeStamp - (drag.lastT ?? drag.t)) * 1000;
    drag.lastY = e.clientY;
    drag.lastT = e.timeStamp;
    open.style.transform = `translateY(${pull}px)`;
  }
});
const endDrag = (e) => {
  if (!drag || e.pointerId !== drag.pointerId) return;
  if (drag.css) {
    const { y, vy = 0 } = drag;
    drag = null;
    const el = open;
    if (!el) return;
    el.style.transition = "";
    if (e.type === "pointerup" && (e.clientY - y > 120 || vy > 700)) closeFrame();
    else { el.style.transform = ""; backdrop.style.opacity = ""; }
    return;
  }
  // Backstop for a pointer that never reached the frame's drop handler
  queueMicrotask(() => { if (drag?.pointerId === e.pointerId) { drag = null; backdrop.style.opacity = ""; } });
};
window.addEventListener("pointerup", endDrag);
window.addEventListener("pointercancel", endDrag);

backdrop.addEventListener("click", () => closeFrame());

// Capture phase: while the loupe is open it owns the keyboard, so the other
// demos' window shortcuts (Space shuffles the bento, arrows walk the catalog)
// never act on the page behind the modal.
window.addEventListener("keydown", (e) => {
  if (!open) return;
  if (!open.contains(e.target) || ["Escape", "ArrowLeft", "ArrowRight"].includes(e.key)) e.stopImmediatePropagation();
  if (e.key === "Escape") { e.preventDefault(); closeFrame(); return; }
  // Arrows belong to the note field and the star radios when they have focus
  const ownsArrows = e.target instanceof HTMLInputElement;
  if (!ownsArrows && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
    e.preventDefault();
    step(e.key === "ArrowLeft" ? -1 : 1);
    return;
  }
  // Keep Tab inside the open print (it is a modal)
  if (e.key === "Tab") {
    // A radio group is one Tab stop: its checked star, else the first
    const checked = open.querySelector(".cs-rate input:checked");
    const items = [...open.querySelectorAll(".cs-detail input, .cs-detail button")]
      .filter((n) => n.type !== "radio" || n === (checked || open.querySelector(".cs-rate input")));
    const first = items[0], last = items[items.length - 1];
    if (!open.contains(document.activeElement)) { e.preventDefault(); first.focus(); }
    else if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  }
}, { capture: true });
