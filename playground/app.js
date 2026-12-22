import { createGlFlip } from "../src/index.js";
import { attachDebugHUD } from "../src/debug.js";

// Leave the effects implicit until the toolbar changes them: cards can resize
// without warping their contents, while translations still use cloth and glass.
const flip = createGlFlip();
export { flip };

// --- Top Toolbar ---
const vertexSelect = document.getElementById("vertex-select");
const fragSelect = document.getElementById("frag-select");
const physicsSelect = document.getElementById("physics-select");
const btnHud = document.getElementById("btn-hud");
const btnReduced = document.getElementById("btn-reduced");

const gooSlider = document.getElementById("goo-slider");
const gooVal = document.getElementById("goo-val");
vertexSelect.addEventListener("change", () => {
  flip.setEffects({ vertexEffect: vertexSelect.value });
  document.getElementById("goo-controls").style.display = vertexSelect.value === "goo" ? "" : "none";
});
gooSlider.addEventListener("input", () => {
  gooVal.textContent = `${gooSlider.value}px`;
  flip.setEffects({ gooDistance: gooSlider.valueAsNumber });
});
fragSelect.addEventListener("change", () => flip.setEffects({ fragmentEffect: fragSelect.value }));
physicsSelect.addEventListener("change", () => flip.setPhysics(physicsSelect.value));

const blurSlider = document.getElementById("blur-slider");
const blurVal = document.getElementById("blur-val");
blurSlider.addEventListener("input", () => {
  const v = parseFloat(blurSlider.value);
  blurVal.textContent = v.toFixed(2);
  flip.setMotionBlur(v);
});

// --- Hamburger sidenav: the panel itself is carried by gl-flip between a
// parked (off-screen) and docked layout. ---
const menuBtn = document.getElementById("btn-menu");
const menuClose = document.getElementById("btn-menu-close");
const sidenav = document.getElementById("sidenav");
const scrim = document.getElementById("sidenav-scrim");
let menuOpen = false;
let flyTimer = 0;

function setMenu(open) {
  if (open === menuOpen) return;
  menuOpen = open;
  document.body.classList.add("menu-flying");
  clearTimeout(flyTimer);
  flyTimer = setTimeout(() => document.body.classList.remove("menu-flying"), 1800);
  flip.transition(sidenav, () => {
    sidenav.classList.toggle("open", open);
    sidenav.inert = !open;
    menuBtn.setAttribute("aria-expanded", String(open));
    document.querySelector("main").inert = open;
    document.body.classList.toggle("menu-open", open);
    if (open) {
      scrim.hidden = false;
      scrim.getBoundingClientRect(); // commit so the fade runs
    }
    scrim.classList.toggle("open", open);
  // An opaque panel: no glass/refraction tint, so it is solid white the whole way
  // (the spring and vertex warp still carry it). contentFit "stretch" keeps the
  // snapshot from fading in layers.
  }, { fragmentEffect: "none" });
  if (!open) setTimeout(() => { if (!menuOpen) scrim.hidden = true; }, 260);
  (open ? sidenav.querySelector("a") : menuBtn).focus({ preventScroll: true });
}

// Mark the demo currently in view.
const navLinks = [...sidenav.querySelectorAll(".sidenav-list a")];
const linkFor = new Map(navLinks.map((a) => [a.getAttribute("href").slice(1), a]));
const seen = new Set();
const spy = new IntersectionObserver((entries) => {
  for (const e of entries) (e.isIntersecting ? seen.add(e.target.id) : seen.delete(e.target.id));
  const cur = navLinks.find((a) => seen.has(a.getAttribute("href").slice(1)));
  for (const a of navLinks) a === cur ? a.setAttribute("aria-current", "true") : a.removeAttribute("aria-current");
}, { rootMargin: "-30% 0px -60% 0px" });
for (const id of linkFor.keys()) { const el = document.getElementById(id); if (el) spy.observe(el); }

menuBtn.addEventListener("click", () => setMenu(true));
menuClose.addEventListener("click", () => setMenu(false));
scrim.addEventListener("click", () => setMenu(false));
sidenav.addEventListener("click", (e) => {
  const link = e.target.closest('a[href^="#"]');
  if (!link) return;
  setMenu(false);
});
document.addEventListener("keydown", (e) => {
  if (!menuOpen) return;
  if (e.key === "Escape") { e.preventDefault(); setMenu(false); return; }
  if (e.key !== "Tab") return;
  // Keep focus inside the open panel.
  const f = [...sidenav.querySelectorAll("a[href], button")];
  const first = f[0], last = f[f.length - 1];
  if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
  else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
});

let detachHud = null;
btnHud.addEventListener("click", () => {
  if (detachHud) {
    detachHud();
    detachHud = null;
  } else {
    detachHud = attachDebugHUD(flip);
  }
  btnHud.classList.toggle("active", Boolean(detachHud));
});

let reducedOn = false;
btnReduced.addEventListener("click", () => {
  reducedOn = !reducedOn;
  btnReduced.classList.toggle("active", reducedOn);
  flip.setReducedMotionOverride(reducedOn);
});

// Cards are real HTML: their text selects. A drag that selects text is not a
// click, so it must not also fire the card's action. A plain click still is,
// even with an old selection elsewhere on the page.
function onCardClick(el, fn) {
  let down = null;
  el.addEventListener("pointerdown", (e) => { down = { x: e.clientX, y: e.clientY }; });
  el.addEventListener("click", (e) => {
    const start = down;
    down = null;
    const sel = getSelection();
    const selectedHere = !sel.isCollapsed && sel.rangeCount > 0 && sel.getRangeAt(0).intersectsNode(el);
    if (selectedHere) {
      const dragged = start && Math.hypot(e.clientX - start.x, e.clientY - start.y) > 3;
      // detail > 1: double/triple click selecting a word or line
      if (dragged || e.detail > 1) return;
    }
    fn(e);
  });
}

// ============================================================================
// DEMO 1: Swiss Minimalist Bento Grid (Radiento-inspired)
// ============================================================================
const dayMatrix = document.getElementById("day-matrix");
for (let i = 0; i < 18; i++) {
  const d = document.createElement("span");
  d.className = "matrix-dot" + (i < 12 ? " filled" : "");
  dayMatrix.appendChild(d);
}

const yearMatrix = document.getElementById("year-matrix");
for (let i = 0; i < 40; i++) {
  const d = document.createElement("span");
  d.className = "matrix-dot" + (i < 13 ? " filled" : "");
  yearMatrix.appendChild(d);
}

const bentoGrid = document.getElementById("bento-grid");
const bentoCards = [...bentoGrid.querySelectorAll(".bento-card")];
let featuredBento = null;

bentoCards.forEach((card) => {
  onCardClick(card, () => {
    flip.transition(bentoCards, () => {
      if (featuredBento === card) {
        card.classList.remove("featured");
        featuredBento = null;
      } else {
        if (featuredBento) featuredBento.classList.remove("featured");
        card.classList.add("featured");
        featuredBento = card;
      }
    }, { stagger: 0.12 });
  });
});

function shuffleBento() {
  flip.transition(bentoCards, () => {
    for (let i = bentoCards.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [bentoCards[i], bentoCards[j]] = [bentoCards[j], bentoCards[i]];
    }
    bentoCards.forEach((c) => bentoGrid.appendChild(c));
  });
}

document.getElementById("btn-bento-shuffle").addEventListener("click", shuffleBento);
// Page-level shortcuts must never eat keys typed into a field (textareas included)
const isTypingTarget = (t) => t instanceof Element && Boolean(t.closest("input, textarea, select, button, [contenteditable]"));

window.addEventListener("keydown", (e) => {
  if (!e.defaultPrevented && e.code === "Space" && !isTypingTarget(e.target)) {
    e.preventDefault();
    shuffleBento();
  }
});

// ============================================================================
// DEMO 2: Industrial Catalog Gallery (Isotope Filter + Sort + Hero Focus)
// ============================================================================
const catalogItems = [
  {
    lot: 2346, name: "Monolith Vessel", cat: "matte", tag: "IN BLACK ONLY",
    svg: `<svg width="90" height="120" viewBox="0 0 90 120"><rect x="26" y="14" width="38" height="92" rx="18" fill="#171717"/><circle cx="45" cy="40" r="5" fill="#404040"/><rect x="38" y="4" width="14" height="14" rx="6" fill="#171717"/></svg>`,
  },
  {
    lot: 2341, name: "Alloy Canister", cat: "steel", tag: "BRUSHED 316L",
    svg: `<svg width="90" height="120" viewBox="0 0 90 120"><rect x="24" y="20" width="42" height="82" rx="8" fill="#a3a3a3"/><rect x="28" y="14" width="34" height="8" rx="3" fill="#737373"/></svg>`,
  },
  {
    lot: 2338, name: "Hex Stylus Set", cat: "matte", tag: "ANODIZED SET",
    svg: `<svg width="110" height="90" viewBox="0 0 110 90"><rect x="14" y="20" width="80" height="8" rx="3" fill="#262626"/><rect x="14" y="36" width="80" height="8" rx="3" fill="#737373"/><rect x="14" y="52" width="80" height="8" rx="3" fill="#a3a3a3"/><rect x="14" y="68" width="80" height="8" rx="3" fill="#171717"/></svg>`,
  },
  {
    lot: 2335, name: "Lens Sphere 04", cat: "glass", tag: "OPTIC CRYSTAL",
    svg: `<svg width="100" height="100" viewBox="0 0 100 100"><circle cx="50" cy="50" r="36" fill="#e5e5e5" stroke="#171717" stroke-width="2"/><circle cx="38" cy="36" r="10" fill="#ffffff"/></svg>`,
  },
  {
    lot: 2329, name: "Machined Dial", cat: "steel", tag: "CNC ALUMINUM",
    svg: `<svg width="100" height="100" viewBox="0 0 100 100"><circle cx="50" cy="50" r="34" fill="#d4d4d4" stroke="#404040" stroke-width="3"/><circle cx="50" cy="50" r="14" fill="#171717"/></svg>`,
  },
  {
    lot: 2322, name: "Fluted Flacon", cat: "glass", tag: "BOROSILICATE",
    svg: `<svg width="90" height="120" viewBox="0 0 90 120"><rect x="28" y="14" width="34" height="24" rx="2" fill="#171717"/><rect x="24" y="40" width="42" height="62" rx="10" fill="#f5f5f5" stroke="#171717" stroke-width="2"/></svg>`,
  },
];

const catalogStage = document.getElementById("catalog-stage");
const prodEls = catalogItems.map((item, idx) => {
  const el = document.createElement("article");
  el.className = "prod-card" + (idx === 0 ? " hero-focus" : "");
  el.dataset.cat = item.cat;
  el.dataset.lot = item.lot;
  el.innerHTML = `
    <div class="prod-meta"><span>lot ${item.lot}</span><span>${item.tag}</span></div>
    <div class="prod-visual">${item.svg}</div>
    <div class="prod-foot"><strong>${item.name}</strong><span>${item.cat}</span></div>
  `;
  catalogStage.appendChild(el);
  flip.attachMagnetic(el, { strength: 10, vertexEffect: "cloth", fragmentEffect: "glassSheen" });
  return el;
});

let focusedProd = prodEls[0];
prodEls.forEach((el) => {
  onCardClick(el, () => {
    const visible = prodEls.filter((p) => !p.classList.contains("hidden-item"));
    flip.transition(visible, () => {
      if (focusedProd === el) {
        el.classList.remove("hero-focus");
        focusedProd = null;
      } else {
        if (focusedProd) focusedProd.classList.remove("hero-focus");
        el.classList.add("hero-focus");
        focusedProd = el;
      }
    });
  });
});

let currentFilter = "all";
let sortDesc = true;

document.querySelectorAll("#catalog-filters [data-filter]").forEach((btn) => {
  btn.addEventListener("click", () => {
    currentFilter = btn.dataset.filter;

    // Leaving cards are not display:none (a zero box is never animated): they
    // collapse to a faint dot at their own centre, then drop out once landed.
    // Read every rect first and pin inside the mutate callback: a left/top write on a
    // still position:relative card shifts it before capture() (it would fly from the
    // wrong spot) and forces a fresh layout on the next card's read.
    const stageBox = catalogStage.getBoundingClientRect();
    const leaving = [];
    const dots = [];
    prodEls.forEach((el) => {
      const show = currentFilter === "all" || el.dataset.cat === currentFilter;
      const wasShown = !el.classList.contains("hidden-item");
      if (!show && wasShown) {
        const r = el.getBoundingClientRect();
        dots.push([el, `${r.left - stageBox.left + r.width / 2}px`, `${r.top - stageBox.top + r.height / 2}px`]);
        leaving.push(el);
      }
    });
    document.querySelectorAll("#catalog-filters [data-filter]").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    flip.transition(prodEls, () => {
      for (const [el, left, top] of dots) {
        el.style.left = left;
        el.style.top = top;
      }
      prodEls.forEach((el) => {
        const show = currentFilter === "all" || el.dataset.cat === currentFilter;
        el.classList.remove("gone");
        // A card that left was pinned with left/top; relative positioning would offset it on return
        if (show) { el.style.left = ""; el.style.top = ""; }
        el.classList.toggle("hidden-item", !show);
      });
    }, { contentFit: "stretch" });
    leaving.forEach((el) => settleThenHide(el));
  });
});

// Once the glass layer lets go of a filtered-out card (or 1.2s passes), park it display:none
function settleThenHide(el) {
  const t0 = performance.now();
  const tick = () => {
    if (!el.classList.contains("hidden-item")) return; // shown again meanwhile
    const age = performance.now() - t0;
    if ((age > 400 && !flip.active.has(el)) || age > 1200) el.classList.add("gone");
    else requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

const sortBtn = document.getElementById("btn-sort-lot");
sortBtn.addEventListener("click", () => {
  sortDesc = !sortDesc;
  sortBtn.textContent = sortDesc ? "Sort: Latest" : "Sort: Earliest";
  const visible = prodEls.filter((p) => !p.classList.contains("hidden-item"));
  flip.transition(visible, () => {
    prodEls.sort((a, b) => (sortDesc ? b.dataset.lot - a.dataset.lot : a.dataset.lot - b.dataset.lot));
    prodEls.forEach((el) => catalogStage.appendChild(el));
  });
});

window.addEventListener("keydown", (e) => {
  if (e.defaultPrevented || !focusedProd || isTypingTarget(e.target)) return;
  const visible = prodEls.filter((p) => !p.classList.contains("hidden-item"));
  const idx = visible.indexOf(focusedProd);
  if (idx === -1) return;
  if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
    const next = visible[(idx + (e.key === "ArrowRight" ? 1 : -1) + visible.length) % visible.length];
    next.click();
  }
});

// ============================================================================
// DEMO 3: AIR COMPANY Split-Screen Editorial Showcase
// ============================================================================
function setupAirPane({ listEl, cardEl, progEl, nextBtn, items }) {
  let activeIdx = 0;

  const btns = items.map((item, i) => {
    const b = document.createElement("button");
    b.className = "air-item-btn" + (i === 0 ? " active" : "");
    b.innerHTML = `<span class="indicator"></span>${item.title}`;
    b.addEventListener("click", () => select(i));
    listEl.appendChild(b);
    return b;
  });

  const segs = items.map((_, i) => {
    const s = document.createElement("div");
    s.className = "air-seg" + (i === 0 ? " active" : "");
    progEl.appendChild(s);
    return s;
  });

  function renderCard(i) {
    cardEl.innerHTML = `${items[i].svg}<small>${items[i].caption}</small>`;
  }
  renderCard(0);

  function select(nextIdx) {
    if (nextIdx === activeIdx) return;
    flip.transition(
      cardEl,
      () => {
        btns[activeIdx].classList.remove("active");
        segs[activeIdx].classList.remove("active");
        activeIdx = nextIdx;
        btns[activeIdx].classList.add("active");
        segs[activeIdx].classList.add("active");
        renderCard(activeIdx);
      },
      { contentChanged: true, fragmentEffect: "refraction", vertexEffect: "perspective3d" }
    );
  }

  nextBtn.addEventListener("click", () => select((activeIdx + 1) % items.length));
  onCardClick(cardEl, () => select((activeIdx + 1) % items.length));
}

setupAirPane({
  listEl: document.getElementById("air-left-list"),
  cardEl: document.getElementById("air-left-card"),
  progEl: document.getElementById("air-left-prog"),
  nextBtn: document.getElementById("air-left-next"),
  items: [
    {
      title: "AIR Eau de Parfum", caption: "CARBON NEGATIVE SCENT",
      svg: `<svg width="90" height="110" viewBox="0 0 90 110"><rect x="24" y="10" width="42" height="28" rx="2" fill="#111111"/><rect x="20" y="42" width="50" height="58" rx="10" fill="#f3f3f3" stroke="#111111" stroke-width="2"/></svg>`,
    },
    {
      title: "AIR Vodka", caption: "DISTILLED FROM CO2",
      svg: `<svg width="90" height="110" viewBox="0 0 90 110"><rect x="37" y="8" width="16" height="26" rx="3" fill="#111111"/><rect x="26" y="34" width="38" height="68" rx="12" fill="#ececec" stroke="#111111" stroke-width="2"/></svg>`,
    },
    {
      title: "AIR Hand Sanitizer", caption: "PURE ETHANOL MIST",
      svg: `<svg width="90" height="110" viewBox="0 0 90 110"><rect x="30" y="16" width="30" height="18" rx="6" fill="#262626"/><rect x="24" y="36" width="42" height="64" rx="16" fill="#ffffff" stroke="#111111" stroke-width="2"/></svg>`,
    },
  ],
});

setupAirPane({
  listEl: document.getElementById("air-right-list"),
  cardEl: document.getElementById("air-right-card"),
  progEl: document.getElementById("air-right-prog"),
  nextBtn: document.getElementById("air-right-next"),
  items: [
    {
      title: "SAF", caption: "SUSTAINABLE AVIATION FUEL",
      svg: `<svg width="110" height="110" viewBox="0 0 110 110"><circle cx="55" cy="55" r="42" fill="#f5f5f5" stroke="#111111" stroke-width="3"/><circle cx="42" cy="40" r="14" fill="#ffffff"/></svg>`,
    },
    {
      title: "Ethanol", caption: "HIGH-PURITY CARBON CAPTURE",
      svg: `<svg width="110" height="110" viewBox="0 0 110 110"><circle cx="42" cy="55" r="24" fill="#111111"/><circle cx="70" cy="55" r="24" fill="#e5e5e5" stroke="#111111" stroke-width="2"/></svg>`,
    },
    {
      title: "Methanol", caption: "INDUSTRIAL FEEDSTOCK",
      svg: `<svg width="110" height="110" viewBox="0 0 110 110"><rect x="24" y="24" width="62" height="62" rx="18" fill="#171717"/><circle cx="55" cy="55" r="18" fill="#ffffff"/></svg>`,
    },
  ],
});

// ============================================================================
// DEMO 4: Swoop Arena & 3D Perspective Button-to-Dialog Morph
// ============================================================================
const swoopArena = document.getElementById("swoop-arena");
const swoopPuck = document.getElementById("swoop-puck");

onCardClick(swoopArena, (e) => {
  const r = swoopArena.getBoundingClientRect();
  const targetX = Math.max(8, Math.min(r.width - 80, e.clientX - r.left - 36));
  const targetY = Math.max(8, Math.min(r.height - 80, e.clientY - r.top - 36));

  flip.transition(
    swoopPuck,
    () => {
      swoopPuck.style.left = `${targetX}px`;
      swoopPuck.style.top = `${targetY}px`;
    },
    { physics: "swoop", vertexEffect: "rubberBand", fragmentEffect: "liquidGlass" }
  );
});

const morphDialog = document.getElementById("morph-dialog");
const morphTitle = document.getElementById("morph-dialog-title");
const backdrop = document.getElementById("modal-backdrop");
let dialogOpen = false;

function toggleDialog(forceState) {
  const next = forceState !== undefined ? forceState : !dialogOpen;
  if (next === dialogOpen) return;
  flip.transition(
    morphDialog,
    () => {
      dialogOpen = next;
      morphDialog.classList.toggle("is-dialog", dialogOpen);
      morphTitle.textContent = dialogOpen ? "3D Perspective Dialog" : "Open 3D Dialog";
      backdrop.classList.toggle("open", dialogOpen);
    },
    { vertexEffect: "perspective3d", fragmentEffect: "glassSheen", contentChanged: true, zIndex: 850 }
  );
}

onCardClick(morphDialog, () => toggleDialog());
backdrop.addEventListener("click", () => toggleDialog(false));
window.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && dialogOpen) toggleDialog(false);
});

// ============================================================================
// DEMO 5: Drag & Flick Kanban + Corner-Snap PiP
// ============================================================================
const columns = [...document.querySelectorAll(".drop-col")];
const dragCards = [...document.querySelectorAll(".drag-card")];

// Drags start on the handle only; the card body selects text and, on touch,
// scrolls the page.
dragCards.forEach((card) => {
  const handle = card.querySelector(".drag-handle");
  let startX, startY;
  handle.addEventListener("pointerdown", (e) => {
    startX = e.clientX;
    startY = e.clientY;
  });
  flip.makeDraggable(card, {
    handle,
    vertexEffect: "cloth",
    fragmentEffect: "glassSheen",
    onDrop(el, { x, y, vx, vy }) {
      if (Math.hypot(x - startX, y - startY) < 5) return; // a tap on the grip
      const px = x + vx * 0.14;
      const py = y + vy * 0.14;
      let targetCol = columns[0];
      let bestDist = Infinity;
      for (const col of columns) {
        const r = col.getBoundingClientRect();
        const d = Math.hypot(px - (r.left + r.width / 2), py - (r.top + r.height / 2));
        if (d < bestDist) { bestDist = d; targetCol = col; }
      }
      const siblings = dragCards.filter((c) => c !== el);
      const options = { physics: "snappy", vertexEffect: "jelly", fragmentEffect: "none" };
      const snap = flip.capture(siblings, options);
      targetCol.appendChild(el);
      flip.play(snap, options);
    },
  });
});

const dockCorners = [...document.querySelectorAll(".dock-corner")];
const pipPlayer = document.getElementById("pip-player");

flip.makeDraggable(pipPlayer, {
  handle: ".drag-handle",
  vertexEffect: "rubberBand",
  fragmentEffect: "liquidGlass",
  onDrop(el, { x, y, vx, vy }) {
    const px = x + vx * 0.18;
    const py = y + vy * 0.18;
    let bestCorner = dockCorners[0];
    let bestDist = Infinity;
    for (const c of dockCorners) {
      const r = c.getBoundingClientRect();
      const d = Math.hypot(px - (r.left + r.width / 2), py - (r.top + r.height / 2));
      if (d < bestDist) { bestDist = d; bestCorner = c; }
    }
    bestCorner.appendChild(el);
  },
});

// Keyboard moves from the focused handle: arrows pick a column / corner.
dragCards.forEach((card) => {
  const handle = card.querySelector(".drag-handle");
  handle.addEventListener("keydown", (e) => {
    const col = columns.indexOf(card.parentElement);
    const inCol = [...card.parentElement.querySelectorAll(".drag-card")];
    const i = inCol.indexOf(card);
    let move = null;
    if (e.key === "ArrowLeft" && col > 0) move = () => columns[col - 1].appendChild(card);
    else if (e.key === "ArrowRight" && col < columns.length - 1) move = () => columns[col + 1].appendChild(card);
    else if (e.key === "ArrowUp" && i > 0) move = () => inCol[i - 1].before(card);
    else if (e.key === "ArrowDown" && i < inCol.length - 1) move = () => inCol[i + 1].after(card);
    if (!move) return;
    e.preventDefault();
    flip.transition(dragCards, move, { physics: "snappy" });
    handle.focus({ preventScroll: true });
  });
});

const pipHandle = pipPlayer.querySelector(".drag-handle");
pipHandle.addEventListener("keydown", (e) => {
  const i = dockCorners.indexOf(pipPlayer.parentElement); // 0 TL, 1 TR, 2 BL, 3 BR
  const next = { ArrowLeft: i & 2, ArrowRight: (i & 2) | 1, ArrowUp: i & 1, ArrowDown: 2 | (i & 1) }[e.key];
  if (next === undefined) return;
  e.preventDefault();
  if (next === i) return;
  flip.transition(pipPlayer, () => dockCorners[next].appendChild(pipPlayer), { physics: "snappy" });
  pipHandle.focus({ preventScroll: true });
});

// Demos 06–08: load ahead of scrolling or on a direct jump by link or keyboard.
function loadNearViewport(selector, load) {
  const sections = document.querySelectorAll(selector);
  // Buttons have no value to read back if pressed before their handlers load.
  const buttons = document.querySelectorAll(`${selector} button:enabled`);
  for (const button of buttons) button.disabled = true;
  async function start() {
    observer.disconnect();
    for (const section of sections) section.removeEventListener("focusin", start);
    await load();
    for (const button of buttons) button.disabled = false;
  }
  const observer = new IntersectionObserver((entries) => {
    if (entries.some((entry) => entry.isIntersecting)) start();
  }, { rootMargin: "900px 0px" });
  if (document.getElementById(location.hash.slice(1))?.closest(selector)) return start();
  for (const section of sections) {
    observer.observe(section);
    section.addEventListener("focusin", start);
  }
}

loadNearViewport(".c3d", () => import("./carousel.js"));
loadNearViewport(".surface-section", () => import("./inputs.js"));
