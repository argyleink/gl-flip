// Demo 20: Tab Strip. A browser tab strip where every tab is ONE element that
// is added, closed, dragged and keyboard-moved in place, plus ONE ink bar that
// travels to whichever tab is active. Each tab carries a live favicon (an
// equalizer, a build spinner, a ticking clock, an unread badge) and each page
// keeps running while you rearrange the strip around it.
import { flip } from "./app.js";

const stage = document.getElementById("ts-stage");
const strip = document.getElementById("ts-strip");
const ink = document.getElementById("ts-ink");
const btnNew = document.getElementById("ts-new");
const view = document.getElementById("ts-view");
const status = document.getElementById("ts-status");
const root = document.documentElement;

const GAP = 4;
const PAD = 6;
const PLUS = 40;
const MAX_TABS = 6;
const MIN_W = 44;
const MAX_W = 196;

const pad2 = (n) => String(n).padStart(2, "0");
const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

// --- What a tab can be -------------------------------------------------------
const KINDS = {
  radio: {
    title: "Night Shift FM",
    icon: `<span class="ts-ico ts-ico-eq" aria-hidden="true"><i></i><i></i><i></i></span>`,
    page: () => `
      <p class="ts-kicker"><span class="ts-live">Live</span> 88.5 &middot; Night Shift FM</p>
      <h3 class="ts-h">Slow Burn with Mara Quist</h3>
      <div class="ts-eq" aria-hidden="true">${"<i></i>".repeat(28)}</div>
      <p class="ts-meta">On air <b data-live="elapsed">00:00</b> &middot; keeps playing while you drag its tab</p>`,
  },
  build: {
    title: "Build #418",
    icon: `<span class="ts-ico ts-ico-spin" aria-hidden="true"><i></i></span>`,
    page: () => `
      <p class="ts-kicker">CI &middot; main &middot; 4dd9a5a</p>
      <h3 class="ts-h">Build #418 <span data-live="state">running</span></h3>
      <div class="ts-bar"><i data-live="bar"></i></div>
      <ol class="ts-log" data-live="log"></ol>
      <button type="button" class="pill" data-ts="rerun">Run again</button>`,
  },
  notes: {
    title: "Notes",
    icon: `<span class="ts-ico ts-ico-doc" aria-hidden="true"><i></i><i></i><i></i></span>`,
    page: (id) => `
      <p class="ts-kicker">Scratchpad</p>
      <label class="ts-h" for="${id}-text">Notes</label>
      <textarea class="ts-text" id="${id}-text" rows="4">Drag this tab while the caret blinks: the page never reloads, it just moves.</textarea>`,
  },
  clock: {
    title: "World Clock",
    icon: `<span class="ts-ico ts-ico-clock" aria-hidden="true"><i></i><i></i></span>`,
    page: () => `
      <p class="ts-kicker">Three cities, one second hand</p>
      <ul class="ts-clocks">
        <li><b data-live="tz" data-tz="America/Los_Angeles">--:--</b><span>Seattle</span></li>
        <li><b data-live="tz" data-tz="Europe/London">--:--</b><span>London</span></li>
        <li><b data-live="tz" data-tz="Asia/Tokyo">--:--</b><span>Tokyo</span></li>
      </ul>`,
  },
  inbox: {
    title: "Inbox",
    icon: `<span class="ts-ico ts-ico-mail" aria-hidden="true"><i></i></span><span class="ts-badge" data-badge hidden></span>`,
    page: () => `
      <p class="ts-kicker">Mail arrives while this tab is in the background</p>
      <h3 class="ts-h">Inbox</h3>
      <ul class="ts-mail" data-live="mail"></ul>`,
  },
};
const NEXT = ["clock", "inbox", "radio", "build", "notes"];
const LOG = [
  "resolve dependencies", "compile shaders", "bundle playground", "pack textures",
  "run resize lab", "check raster tier", "check no-WebGL tier", "upload artifacts",
];
const MAIL = [
  ["Robbie", "ep 266 clips are up"], ["Netlify", "Deploy preview ready"], ["Sierra", "dinner at 6?"],
  ["GitHub", "1 review requested"], ["Ollie", "new game idea!!"], ["Mitch", "golf Saturday"],
];

// --- State -------------------------------------------------------------------
let uid = 0;
let tabs = []; // in strip order, closing tabs excluded
let active = null;
let spawned = 0;
const byEl = new Map();

function makeTab(kind) {
  const k = KINDS[kind];
  const id = `ts-${++uid}`;
  const el = document.createElement("div");
  el.className = "ts-tab";
  el.id = `${id}-tab`;
  el.setAttribute("role", "tab");
  el.setAttribute("aria-controls", `${id}-page`);
  el.innerHTML = `${k.icon}<span class="ts-title">${esc(k.title)}</span>` +
    `<button type="button" class="ts-close" tabindex="-1" aria-label="Close ${esc(k.title)}">` +
    `<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M3 3l6 6M9 3l-6 6" stroke="#111111" stroke-width="1.6" stroke-linecap="round" fill="none"/></svg></button>`;
  const page = document.createElement("section");
  page.className = `ts-page ts-page-${kind}`;
  page.id = `${id}-page`;
  page.setAttribute("role", "tabpanel");
  page.setAttribute("aria-labelledby", el.id);
  page.hidden = true;
  page.innerHTML = k.page(id);
  const t = { id, kind, title: k.title, el, page, born: performance.now(), progress: 0, unread: 0, mail: [] };
  byEl.set(el, t);
  strip.appendChild(el); // CSS order places it; the ink or + may be parked mid-flight
  view.appendChild(page);
  return t;
}

// --- Layout is pure math: every tab is the same width, so a slot's x never
// needs a DOM read (a tab parked in the glass canvas can't be measured). The
// width lives on :root so a parked tab still resolves it.
let tabW = MAX_W;
function measure() {
  const avail = strip.clientWidth - PAD * 2 - PLUS;
  const n = Math.max(tabs.length, 1);
  tabW = Math.max(MIN_W, Math.min(MAX_W, Math.floor((avail - GAP * n) / n)));
  root.style.setProperty("--ts-tab-w", `${tabW}px`);
}
const slotX = (i) => PAD + i * (tabW + GAP);

function placeInk() {
  const i = tabs.indexOf(active);
  if (i < 0) return;
  const inset = tabW < 90 ? 8 : 14;
  ink.style.left = `${slotX(i) + inset}px`;
  ink.style.width = `${tabW - inset * 2}px`;
}

// Put every element where the state says, with no animation of its own. Tabs
// are never DOM-moved (a held tab would lose its pointer, a focused one its
// focus): CSS order carries the strip order.
function render() {
  measure();
  tabs.forEach((t, i) => {
    t.el.style.order = String(i);
    const on = t === active;
    t.el.classList.toggle("is-active", on);
    t.el.classList.toggle("is-compact", tabW < 90);
    t.el.setAttribute("aria-selected", String(on));
    t.el.tabIndex = on ? 0 : -1;
    t.el.setAttribute("aria-posinset", String(i + 1));
    t.el.setAttribute("aria-setsize", String(tabs.length));
    t.page.hidden = !on;
    if (on && t.unread) { t.unread = 0; syncBadge(t); }
  });
  btnNew.style.order = "998";
  btnNew.disabled = tabs.length >= MAX_TABS;
  btnNew.setAttribute("aria-label", tabs.length >= MAX_TABS ? `New tab (limit of ${MAX_TABS} reached)` : "New tab");
  for (const t of tabs) t.el.querySelector(".ts-close").disabled = tabs.length === 1;
  placeInk();
}

const REFLOW = { physics: "snappy", vertexEffect: "none", fragmentEffect: "none" };

// One state change, one capture of everything that can move, one DOM write.
// Tabs that slide or resize reflow on snappy; the ink swoops (motion blur and
// all) so it reads as one object travelling, not a fade between underlines.
// Anything still in flight is captured where it is drawn right now, so it
// turns around with its velocity instead of restarting.
function commit(mutate, { born = null, closing = [], reflow = true } = {}) {
  const focused = document.activeElement;
  const sTabs = flip.capture(reflow ? [...tabs.map((t) => t.el), ...closing.map((t) => t.el), btnNew] : []);
  const sInk = flip.capture(ink);
  const sFrom = born ? flip.capture(btnNew).get(btnNew) : null;
  mutate();
  render();
  flip.play(sTabs, REFLOW);
  flip.play(sInk, { physics: "swoop", zIndex: 20 });
  if (born && sFrom) {
    flip.play(new Map([[born.el, { ...sFrom, interrupted: false, fromReady: false }]]),
      { ...REFLOW, physics: "fluid", zIndex: 10 });
  }
  if (focused && focused !== document.activeElement && byEl.has(focused)) focused.focus({ preventScroll: true });
}

function say(text, tail = "") {
  const b = document.createElement("b");
  b.textContent = text;
  status.replaceChildren(b, tail);
}

function activate(t, { focus = false } = {}) {
  if (!t) return;
  if (t !== active) {
    // Only the ink travels: no tab changes size or place, so none is captured
    // (a captured tab would be parked in the glass, and a drag needs the real one)
    commit(() => { active = t; }, { reflow: false });
  }
  if (focus) t.el.focus({ preventScroll: true });
}

function addTab() {
  if (tabs.length >= MAX_TABS) { say("Six tabs is the limit", " · close one first"); return; }
  const kind = NEXT[spawned++ % NEXT.length];
  // Built before the capture so it exists, but placed only by render()
  // Built hidden so it takes no room until the capture is done
  const t = makeTab(kind);
  t.el.hidden = true;
  commit(() => {
    t.el.hidden = false;
    const i = tabs.indexOf(active) + 1;
    tabs = [...tabs.slice(0, i), t, ...tabs.slice(i)];
    active = t;
  }, { born: t });
  t.el.focus({ preventScroll: true });
  say(`Opened ${t.title}`, ` · ${tabs.length} of ${MAX_TABS}`);
}

function closeTab(t) {
  if (!tabs.includes(t) || tabs.length === 1) return;
  const i = tabs.indexOf(t);
  const hadFocus = t.el.contains(document.activeElement);
  commit(() => {
    // Inside the mutation: a zero-width box can't be captured, so it collapses
    // only after its full-size rect is in the snapshot
    t.el.classList.add("is-closing");
    t.el.setAttribute("aria-hidden", "true");
    t.el.inert = true;
    tabs = tabs.filter((x) => x !== t);
    if (active === t) active = tabs[Math.min(i, tabs.length - 1)];
  }, { closing: [t] });
  t.page.remove();
  // It shrinks to nothing in its own slot, then leaves for good
  setTimeout(() => { flip.forget(t.el); t.el.remove(); byEl.delete(t.el); }, 600);
  if (hadFocus) active.el.focus({ preventScroll: true });
  say(`Closed ${t.title}`, ` · ${tabs.length} left`);
}

function moveTab(t, to) {
  const from = tabs.indexOf(t);
  to = Math.max(0, Math.min(tabs.length - 1, to));
  if (from === to || from < 0) return false;
  const next = tabs.filter((x) => x !== t);
  next.splice(to, 0, t);
  // The held tab itself is not part of this capture: only its neighbours slide
  const sTabs = flip.capture(tabs.filter((x) => x !== t || !drag).map((x) => x.el));
  const sInk = drag ? null : flip.capture(ink);
  tabs = next;
  render();
  flip.play(sTabs, REFLOW);
  if (sInk) flip.play(sInk, { physics: "swoop", zIndex: 20 });
  // Parking the focused tab can blur it; the next Shift+arrow needs it focused
  if (!drag && document.activeElement !== t.el) t.el.focus({ preventScroll: true });
  return true;
}

// --- Drag to reorder -----------------------------------------------------------
// Listeners live on the window: a tab still settling sits in the glass canvas
// and its pointer events bubble canvas -> body, never through the strip.
let drag = null;
window.addEventListener("pointerdown", (e) => {
  if (e.button !== 0 || !(e.target instanceof Element)) return;
  const el = e.target.closest(".ts-tab");
  const t = el && byEl.get(el);
  if (!t || !tabs.includes(t) || e.target.closest(".ts-close")) return;
  activate(t);
  flip.release(t.el); // a drag moves the real element, not a picture of it
  drag = { t, id: e.pointerId, x0: e.clientX, slot0: slotX(tabs.indexOf(t)), live: false };
}, true);

window.addEventListener("pointermove", (e) => {
  if (!drag || e.pointerId !== drag.id) return;
  const dx = e.clientX - drag.x0;
  if (!drag.live) {
    if (Math.abs(dx) < 5) return;
    drag.live = true;
    flip.release(drag.t.el);
    flip.release(ink);
    drag.t.el.classList.add("is-held");
    getSelection()?.removeAllRanges();
  }
  const i = tabs.indexOf(drag.t);
  // Clamp to the strip so the tab can't be dragged off either end
  const lo = slotX(0) - drag.slot0;
  const hi = slotX(tabs.length - 1) - drag.slot0;
  const pos = Math.max(lo, Math.min(hi, dx));
  const want = Math.round((drag.slot0 + pos - PAD) / (tabW + GAP));
  if (want !== i) moveTab(drag.t, want);
  const shift = drag.slot0 + pos - slotX(tabs.indexOf(drag.t));
  drag.t.el.style.translate = `${shift}px 0`;
  ink.style.translate = `${shift}px 0`;
});

function endDrag(e) {
  if (!drag || (e && e.pointerId !== drag.id)) return;
  const { t, live } = drag;
  drag = null;
  if (!live) return;
  if (resizedMidDrag) { resizedMidDrag = false; render(); }
  // Drop: measure where it is drawn, clear the offset, spring into the slot
  const s = flip.capture([t.el, ink]);
  t.el.style.translate = "";
  ink.style.translate = "";
  t.el.classList.remove("is-held");
  flip.play(s, { physics: "snappy", zIndex: 15 });
  t.el.focus({ preventScroll: true });
  say(`${t.title} is tab ${tabs.indexOf(t) + 1} of ${tabs.length}`);
}
window.addEventListener("pointerup", endDrag);
window.addEventListener("pointercancel", endDrag);
// A real drag ends without the click a tap would fire on the tab
window.addEventListener("click", (e) => {
  if (!(e.target instanceof Element)) return;
  const close = e.target.closest(".ts-close");
  if (close) { const t = byEl.get(close.closest(".ts-tab")); if (t) closeTab(t); return; }
  const btn = e.target.closest("[data-ts]");
  // No stage.contains check: the + may be parked in the glass while it slides
  if (!btn || btn.disabled) return;
  if (btn.dataset.ts === "new") addTab();
  else if (btn.dataset.ts === "rerun") { const t = tabs.find((x) => x.page.contains(btn)); if (t) rerun(t); }
});
// Middle click closes, like a browser
window.addEventListener("auxclick", (e) => {
  if (e.button !== 1 || !(e.target instanceof Element)) return;
  const t = byEl.get(e.target.closest(".ts-tab"));
  if (t) { e.preventDefault(); closeTab(t); }
});

// --- Keyboard: a roving-tabindex tablist ------------------------------------------
// Capture phase, so the playground's page shortcuts (Space shuffles the bento)
// never act behind the strip while a tab has focus.
window.addEventListener("keydown", (e) => {
  const tgt = e.target;
  if (!(tgt instanceof Element) || e.ctrlKey || e.metaKey || e.altKey) return;
  const t = byEl.get(tgt.closest?.(".ts-tab"));
  if (!t || !tabs.includes(t)) {
    if (tgt === btnNew && (e.key === "Enter" || e.key === " ")) e.stopImmediatePropagation();
    return;
  }
  const i = tabs.indexOf(t);
  const k = e.key;
  let handled = true;
  if (k === "ArrowRight" || k === "ArrowLeft") {
    const d = k === "ArrowRight" ? 1 : -1;
    if (e.shiftKey) {
      if (moveTab(t, i + d)) say(`${t.title} moved to ${tabs.indexOf(t) + 1} of ${tabs.length}`);
    } else activate(tabs[(i + d + tabs.length) % tabs.length], { focus: true });
  } else if (k === "Home") activate(tabs[0], { focus: true });
  else if (k === "End") activate(tabs[tabs.length - 1], { focus: true });
  else if (k === "Delete" || k === "Backspace") closeTab(t);
  else if (k === "n" || k === "N" || k === "+") addTab();
  else if (k === "Enter" || k === " ") activate(t);
  else handled = false;
  if (handled) { e.preventDefault(); e.stopImmediatePropagation(); }
}, true);

// --- Live content ------------------------------------------------------------------
function syncBadge(t) {
  const badge = t.el.querySelector("[data-badge]");
  if (!badge) return;
  // A DOM change on a tab in flight hands it back to the page early: wait it out
  if (flip.active.has(t.el)) return;
  const want = t.unread ? String(t.unread) : "";
  if (badge.textContent !== want) badge.textContent = want;
  if (badge.hidden !== !t.unread) badge.hidden = !t.unread;
  t.el.setAttribute("aria-label", t.unread ? `${t.title}, ${t.unread} unread` : t.title);
}

function rerun(t) {
  t.progress = 0;
  t.logged = -1;
  t.el.classList.remove("is-done");
  say(`${t.title} restarted`);
}

const clockFmt = new Map();
function tick() {
  const now = Date.now();
  for (const t of tabs) {
    const p = t.page;
    if (t.kind === "radio") {
      const s = Math.floor((performance.now() - t.born) / 1000);
      p.querySelector('[data-live="elapsed"]').textContent = `${pad2(Math.floor(s / 60))}:${pad2(s % 60)}`;
    } else if (t.kind === "build" && t.progress < 100) {
      t.progress = Math.min(100, t.progress + 2.5);
      p.querySelector('[data-live="bar"]').style.width = `${t.progress}%`;
      const done = Math.min(LOG.length, Math.floor(t.progress / (100 / LOG.length)));
      if (t.logged !== done) {
        t.logged = done;
        p.querySelector('[data-live="log"]').replaceChildren(...LOG.slice(Math.max(0, done - 4), done).map((line) => {
          const li = document.createElement("li");
          li.textContent = `✓ ${line}`;
          return li;
        }));
      }
      p.querySelector('[data-live="state"]').textContent = t.progress >= 100 ? "passed" : "running";
      if (t.progress >= 100 && !flip.active.has(t.el)) t.el.classList.add("is-done");
    } else if (t.kind === "build" && t.progress >= 100 && !t.el.classList.contains("is-done") && !flip.active.has(t.el)) {
      t.el.classList.add("is-done");
    } else if (t.kind === "clock") {
      for (const b of p.querySelectorAll('[data-live="tz"]')) {
        const tz = b.dataset.tz;
        if (!clockFmt.has(tz)) clockFmt.set(tz, new Intl.DateTimeFormat([], { timeZone: tz, hour: "numeric", minute: "2-digit", second: "2-digit" }));
        b.textContent = clockFmt.get(tz).format(now);
      }
    } else if (t.kind === "inbox") {
      const due = t.mail.length < MAIL.length && (performance.now() - (t.lastMail ?? t.born - 5000)) > 6000;
      if (due) {
        t.lastMail = performance.now();
        const [from, subj] = MAIL[t.mail.length];
        t.mail.push(from);
        const li = document.createElement("li");
        li.innerHTML = `<b>${esc(from)}</b><span>${esc(subj)}</span>`;
        p.querySelector('[data-live="mail"]').prepend(li);
        if (t !== active) t.unread++;
      }
      syncBadge(t);
    }
  }
}

// Only tick while the demo is on screen
let timer = 0;
new IntersectionObserver((entries) => {
  clearInterval(timer);
  if (entries[entries.length - 1].isIntersecting) timer = setInterval(tick, 250);
}).observe(stage);

// A drag owns the layout until it drops; a resize meanwhile is applied then
let resizedMidDrag = false;
new ResizeObserver(() => { if (drag) resizedMidDrag = true; else render(); }).observe(strip);

// --- Start -------------------------------------------------------------------------
for (const kind of ["radio", "build", "notes"]) tabs.push(makeTab(kind));
active = tabs[0];
render();
tick();
say("Drag a tab", " · or use the arrow keys, Shift+arrows to move it");
