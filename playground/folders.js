// Demo 15: Home Screen Folders. Every app icon is ONE element that lives on
// the home grid, as a mini inside a folder tile, or full size in the open
// folder. A folder's glass plate is one element too: it sits in the tile and
// stretches into the open sheet. Opening, closing, grouping and spilling all
// move those same elements, so a click mid-flight turns them around.
import { flip } from "./app.js";

const ICON = {
  clock: `<circle cx="12" cy="12" r="8"/><path d="M12 7v5l3 2"/>`,
  notes: `<path d="M7 4h10v16H7z"/><path d="M10 9h4M10 13h4"/>`,
  lens: `<path d="M4 8h4l2-3h4l2 3h4v11H4z"/><circle cx="12" cy="13" r="3.5"/>`,
  inbox: `<path d="M4 6h16v12H4z"/><path d="M4 7l8 6 8-6"/>`,
  sketch: `<path d="M5 19l3-1 10-10-2-2L6 16z"/><path d="M14 6l2 2"/>`,
  type: `<path d="M6 6h12M12 6v13M9 19h6"/>`,
  palette: `<path d="M12 4a8 8 0 1 0 0 16c1.5 0 2-1 1.4-2.2-.7-1.3.2-2.8 1.8-2.8H18a3 3 0 0 0 3-3c0-4.4-4-8-9-8z"/><circle cx="8" cy="11" r="1"/><circle cx="12" cy="8" r="1"/>`,
  grid: `<path d="M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z"/>`,
  vector: `<path d="M5 18C9 6 15 6 19 18"/><path d="M3 16h4v4H3zM17 16h4v4h-4zM10 4h4v4h-4z"/>`,
  shader: `<path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z"/><path d="M12 12l8-4.5M12 12v9M12 12L4 7.5"/>`,
  bricks: `<path d="M3 6h8v4H3zM13 6h8v4h-8zM7 12h10v4H7z"/><circle cx="12" cy="20" r="1.4"/>`,
  orbit: `<circle cx="12" cy="12" r="2.5"/><ellipse cx="12" cy="12" rx="9" ry="4"/><circle cx="20" cy="10" r="1"/>`,
  maze: `<path d="M4 4h16v16H4z"/><path d="M8 4v8h4M16 8v12M8 16h4"/>`,
  dice: `<path d="M5 5h14v14H5z"/><circle cx="9" cy="9" r="1"/><circle cx="15" cy="15" r="1"/><circle cx="12" cy="12" r="1"/>`,
  tiles: `<path d="M4 9h5v5H4zM9.5 9h5v5h-5zM15 9h5v5h-5zM9.5 14.5h5v5h-5z"/>`,
};

const APPS = [
  { id: "clock", name: "Clock", tone: 0 },
  { id: "notes", name: "Notes", tone: 2 },
  { id: "lens", name: "Lens", tone: 1 },
  { id: "inbox", name: "Inbox", tone: 3 },
  { id: "sketch", name: "Sketch", tone: 1, folder: "studio" },
  { id: "type", name: "Type", tone: 3, folder: "studio" },
  { id: "palette", name: "Palette", tone: 0, folder: "studio" },
  { id: "grid", name: "Grid", tone: 2, folder: "studio" },
  { id: "vector", name: "Vector", tone: 1, folder: "studio" },
  { id: "shader", name: "Shader", tone: 0, folder: "studio" },
  { id: "bricks", name: "Bricks", tone: 0, folder: "arcade" },
  { id: "orbit", name: "Orbit", tone: 2, folder: "arcade" },
  { id: "maze", name: "Maze", tone: 3, folder: "arcade" },
  { id: "dice", name: "Dice", tone: 1, folder: "arcade" },
  { id: "tiles", name: "Tiles", tone: 2, folder: "arcade" },
];
const FOLDERS = [
  { id: "studio", name: "Studio" },
  { id: "arcade", name: "Arcade" },
];

const stage = document.getElementById("hf-stage");
const grid = document.getElementById("hf-grid");
const screen = stage.querySelector(".hf-screen");
const sheet = document.getElementById("hf-sheet");
const sheetGrid = document.getElementById("hf-open-grid");
const nameInput = document.getElementById("hf-name");
const btnGroup = document.getElementById("hf-group");
const status = document.getElementById("hf-status");

const apps = APPS.map((a) => {
  const el = document.createElement("button");
  el.type = "button";
  el.className = "hf-app at-home";
  el.dataset.hf = "app";
  el.dataset.id = a.id;
  el.innerHTML = `
    <span class="hf-icon tone-${a.tone}" aria-hidden="true"><svg viewBox="0 0 24 24">${ICON[a.id]}</svg></span>
    <span class="hf-label">${a.name}</span>`;
  // CSS strokes the glyph in the DOM; the same paint as presentation
  // attributes lets the Canvas2D raster tier draw it mid-flight too (CSS wins
  // over attributes, so the DOM look is unchanged)
  const ink = a.tone >= 2 ? "#fafafa" : "#111111";
  for (const shape of el.querySelectorAll("svg *")) {
    shape.setAttribute("fill", "none");
    shape.setAttribute("stroke", ink);
    shape.setAttribute("stroke-width", "1.8");
  }
  return { ...a, el };
});

const folders = FOLDERS.map((f) => {
  const tile = document.createElement("div");
  tile.className = "hf-folder";
  tile.dataset.id = f.id;
  tile.innerHTML = `
    <button type="button" class="hf-hit" data-hf="folder" data-id="${f.id}" aria-haspopup="dialog" aria-expanded="false"></button>
    <span class="hf-well" aria-hidden="true"></span>
    <span class="hf-minis" aria-hidden="true"></span>
    <span class="hf-label hf-fname"></span>`;
  const plate = document.createElement("span");
  plate.className = "hf-plate at-tile";
  plate.setAttribute("aria-hidden", "true");
  tile.querySelector(".hf-well").appendChild(plate);
  return {
    ...f, tile, plate,
    well: tile.querySelector(".hf-well"),
    minis: tile.querySelector(".hf-minis"),
    hit: tile.querySelector(".hf-hit"),
    label: tile.querySelector(".hf-fname"),
  };
});
const appById = new Map(apps.map((a) => [a.id, a]));
const folderById = new Map(folders.map((f) => [f.id, f]));
const members = (f) => apps.filter((a) => a.folder === f.id);
const MINI_MAX = 9; // a tile shows a 3x3 grid of minis

let grouped = true;
let openF = null; // the open folder, or null

// Where an app lives in the current state: "home", "mini:<folder>" or "open"
function placeOf(a) {
  if (!grouped || !a.folder) return "home";
  return openF && openF.id === a.folder ? "open" : `mini:${a.folder}`;
}

// The home grid's order as the state says it, to tell when cells shift
function homeKey() {
  return apps.filter((a) => placeOf(a) === "home").map((a) => a.id).join() + (grouped ? "|folders" : "");
}

// Put every element where the state says, with no animation of its own
function render() {
  const home = [];
  for (const a of apps) if (!a.folder) home.push(a.el);
  if (!grouped) apps.forEach((a) => a.folder && home.push(a.el));
  // Folder tiles always go last: hidden while spilled, they never hold a cell ahead of an icon
  folders.forEach((f) => home.push(f.tile));
  // Final order = state order, but only move what is out of place: re-inserting a
  // node restarts its style, and a folder tile's @starting-style entry (opacity 0,
  // scale .6) would replay on every render and shrink the tile the flight lands on
  home.forEach((el, i) => { if (grid.children[i] !== el) grid.insertBefore(el, grid.children[i] ?? null); });

  for (const f of folders) {
    f.tile.classList.toggle("is-gone", !grouped);
    f.tile.classList.toggle("is-open", openF === f);
    f.label.textContent = f.name;
    f.hit.setAttribute("aria-label", `${f.name} folder, ${members(f).length} apps`);
    f.hit.setAttribute("aria-expanded", String(openF === f));
    f.hit.tabIndex = grouped ? 0 : -1;
    if (openF === f) {
      if (f.plate.parentNode !== sheet) sheet.prepend(f.plate);
      f.plate.className = "hf-plate at-sheet";
    } else {
      if (f.plate.parentNode !== f.well) f.well.appendChild(f.plate);
      f.plate.className = "hf-plate at-tile";
    }
  }

  for (const a of apps) {
    const place = placeOf(a);
    if (place === "open") sheetGrid.appendChild(a.el);
    else if (place.startsWith("mini:")) folderById.get(a.folder).minis.appendChild(a.el);
    a.el.className = `hf-app at-${place === "home" ? "home" : place === "open" ? "open" : "mini"}`;
    // A mini is a picture inside the folder button, not something to tab to
    a.el.tabIndex = place.startsWith("mini:") ? -1 : 0;
    if (place.startsWith("mini:")) a.el.setAttribute("aria-hidden", "true");
    else a.el.removeAttribute("aria-hidden");
  }

  stage.dataset.open = String(!!openF);
  // Name + Done fade in only once the plate has landed and left the glass layer
  // (it covers the DOM while parked), so they never pop in underneath it.
  stage.dataset.ready = "false";
  const token = (stage._rdy = (stage._rdy || 0) + 1);
  if (openF) {
    const t0 = performance.now();
    const wait = () => {
      if (stage._rdy !== token) return;
      const busy = [...flip.active].some(([e, t]) => e.classList.contains("hf-plate") && !t.idle);
      if (busy && performance.now() - t0 < 4000) return void setTimeout(wait, 60);
      setTimeout(() => { if (stage._rdy === token) stage.dataset.ready = "true"; }, 700);
    };
    setTimeout(wait, 120);
  }
  sheet.hidden = false;
  sheet.inert = !openF;
  // While a folder is open the home screen behind the scrim is out of reach
  screen.inert = !!openF;
  sheet.setAttribute("aria-hidden", String(!openF));
  if (openF && document.activeElement !== nameInput) nameInput.value = openF.name;
  btnGroup.textContent = grouped ? "Spill all" : "Group by kind";
  btnGroup.setAttribute("aria-pressed", String(!grouped));
}

const CHROME = { physics: "snappy", vertexEffect: "none", fragmentEffect: "none" };
// Open, close and file: slightly overdamped, so a plate and its icons shrink
// into a tile together and neither undershoots the tile on the way in
const SETTLE = { stiffness: 210, damping: 30, mass: 1.0, timeScale: 1.0 };

// One mutation, three motion groups, all captured before the single DOM write
// so anything already in flight is picked up from where it is drawn now:
// travelling icons ride the toolbar's effects; the glass plate and the home
// grid reflow stay clean on snappy. Only elements whose spot changes are
// captured, so an icon resting under the open sheet is never redrawn on the
// glass layer above it.
function commit(mutate, { held = null } = {}) {
  const before = new Map(apps.map((a) => [a, placeOf(a)]));
  const homeBefore = homeKey();
  const wasOpen = openF;
  const wasGrouped = grouped;
  mutate();
  const regroup = wasGrouped !== grouped;
  const movers = apps.filter((a) => a !== held && before.get(a) !== placeOf(a));
  const plates = folders.filter((f) => f === wasOpen || f === openF).map((f) => f.plate);
  // Filing or moving one icon shifts the cells after it: the loose icons and
  // folder tiles that stay on the grid slide over instead of jumping
  const reflow = !regroup && homeBefore !== homeKey()
    ? [...apps.filter((a) => a !== held && !movers.includes(a) && placeOf(a) === "home").map((a) => a.el),
       ...(grouped ? folders.map((f) => f.tile) : [])]
    : [];
  // The DOM still shows the old state here: render() below is the one write
  const sIcons = flip.capture(movers.map((a) => a.el), { contentChanged: true });
  const sPlates = flip.capture(plates, { contentChanged: true });
  const sReflow = flip.capture(reflow, { contentChanged: true });
  render();
  // zIndex: the glass layer sorts by it, so the icons ride above the plate they land on
  flip.play(sReflow, { ...CHROME, contentChanged: true });
  flip.play(sPlates, { ...CHROME, physics: SETTLE, contentChanged: true, zIndex: 5 });
  flip.play(sIcons, { physics: regroup ? "swoop" : SETTLE, vertexEffect: "none", contentChanged: true, zIndex: 10 });
}

function say(text) {
  const b = document.createElement("b");
  b.textContent = text;
  const tail = grouped ? ` · ${folders.length} folders, ${apps.filter((a) => !a.folder).length} loose apps` : ` · ${apps.length} apps on the grid`;
  status.replaceChildren(b, tail);
}

function openFolder(f) {
  if (!grouped || openF === f) return;
  commit(() => { openF = f; });
  // Focus the first app once the sheet is live; preventScroll keeps the page still
  requestAnimationFrame(() => { if (openF === f) (members(f)[0]?.el ?? nameInput).focus({ preventScroll: true }); });
  say(`${f.name} open`);
}

function closeFolder({ refocus = true } = {}) {
  if (!openF) return;
  const f = openF;
  commit(() => { openF = null; });
  if (refocus) f.hit.focus({ preventScroll: true });
  say(`${f.name} closed`);
}

function toggleGroup() {
  const was = openF;
  commit(() => { grouped = !grouped; openF = null; });
  if (was && sheet.contains(document.activeElement)) btnGroup.focus({ preventScroll: true });
  say(grouped ? "Grouped into folders" : "Spilled onto the grid");
}

// --- Drag to file --------------------------------------------------------
// makeDraggable lifts an icon onto the glass and follows the pointer. Drop it
// on a folder tile to file it there, or drag it out of the open folder to put
// it back on the home grid. The engine flies the held icon from the drop point
// to wherever onDrop's DOM write put it; commit() moves everything else.
let press = null; // { el, x, y, moved }
let quietClicksUntil = 0;

function tileUnder(x, y) {
  if (!grouped || openF) return null;
  return folders.find((f) => {
    const r = f.well.getBoundingClientRect();
    return x > r.left - 12 && x < r.right + 12 && y > r.top - 12 && y < r.bottom + 12;
  }) ?? null;
}
function outsideSheet(x, y) {
  const r = sheet.getBoundingClientRect();
  return x < r.left || x > r.right || y < r.top || y > r.bottom;
}
function markTarget(f) {
  for (const g of folders) g.tile.classList.toggle("is-target", g === f);
}

function fileInto(a, f, { held = null } = {}) {
  if (members(f).length >= MINI_MAX) { say(`${f.name} is full`); return false; }
  commit(() => {
    a.folder = f.id;
    apps.push(...apps.splice(apps.indexOf(a), 1)); // newest member goes last
  }, { held });
  say(`${a.name} filed in ${f.name}`);
  return true;
}

function moveOut(a, { held = null, refocus = false } = {}) {
  const f = folderById.get(a.folder);
  if (!f) return;
  commit(() => {
    a.folder = undefined;
    apps.push(...apps.splice(apps.indexOf(a), 1));
    openF = null; // dragging an icon out closes the folder, as on a phone
  }, { held });
  if (refocus) a.el.focus({ preventScroll: true });
  say(`${a.name} moved out of ${f.name}`);
}

function onDrop(a, { x, y }) {
  markTarget(null);
  const moved = press?.el === a.el && press.moved;
  press = null;
  if (!moved) {
    // A tap: the icon may be parked on the glass, so its click never reaches it
    queueMicrotask(() => say(`${a.name} launched`));
    quietClicksUntil = performance.now() + 400;
    return;
  }
  quietClicksUntil = performance.now() + 400;
  const place = placeOf(a);
  const f = place === "home" ? tileUnder(x, y) : null;
  if (f) { fileInto(a, f, { held: a.el }); return; }
  if (place === "open" && outsideSheet(x, y)) { moveOut(a, { held: a.el }); return; }
  // Anywhere else: no DOM write, so the engine springs it back to its spot
}

for (const a of apps) {
  flip.makeDraggable(a.el, { vertexEffect: "cloth", fragmentEffect: "liquidGlass", onDrop: (_, info) => onDrop(a, info) });
}

// Capture phase on the window: a held icon may be parked in the glass canvas,
// whose events bubble canvas -> body and never pass through the stage.
window.addEventListener("pointerdown", (e) => {
  const el = e.target instanceof Element && e.target.closest(".hf-app.at-home, .hf-app.at-open");
  press = el ? { el, x: e.clientX, y: e.clientY, moved: false } : null;
}, { capture: true });
window.addEventListener("pointermove", (e) => {
  if (!press) return;
  if (!press.moved && Math.hypot(e.clientX - press.x, e.clientY - press.y) > 6) press.moved = true;
  if (press.moved) markTarget(tileUnder(e.clientX, e.clientY));
}, { capture: true });
window.addEventListener("pointercancel", () => { press = null; markTarget(null); }, { capture: true });

// Delegated on the window: an icon or plate may be parked in the glass canvas
// while it settles, and a parked element's clicks bubble canvas -> body,
// never through the stage.
window.addEventListener("click", (e) => {
  const t = e.target instanceof Element ? e.target : null;
  if (!t) return;
  // The click that ends a drag (or a tap onDrop already handled) lands on
  // whatever is under the pointer: the scrim, a folder. It is not a click.
  if (e.detail > 0 && performance.now() < quietClicksUntil) return;
  if (t.closest("#hf-group")) { toggleGroup(); return; }
  const hit = t.closest("[data-hf]");
  if (hit?.dataset.hf === "folder") { openFolder(folderById.get(hit.dataset.id)); return; }
  if (hit?.dataset.hf === "app") {
    const a = appById.get(hit.dataset.id);
    if (placeOf(a).startsWith("mini:")) { openFolder(folderById.get(a.folder)); return; }
    say(`${a.name} launched`);
    return;
  }
  if (hit?.dataset.hf === "done") { closeFolder(); return; }
  // A click on the scrim (or the open sheet's empty space) closes it
  if (openF && (t === stage || t.closest("#hf-scrim") || t === sheet)) closeFolder();
});

// Renaming: the title is a real <input>, and the tile's label follows each keystroke
nameInput.addEventListener("input", () => {
  if (!openF) return;
  openF.name = nameInput.value.trim() || FOLDERS.find((f) => f.id === openF.id).name;
  openF.label.textContent = openF.name;
  openF.hit.setAttribute("aria-label", `${openF.name} folder, ${members(openF).length} apps`);
});

// Capture phase: while a folder is open it owns Escape, arrows and Tab, so the
// playground's global shortcuts (Space shuffles the bento, arrows step the
// catalog) never act behind it.
window.addEventListener("keydown", (e) => {
  if (!openF) return;
  const t = e.target instanceof Element ? e.target : null;
  // body: a click on the open plate's empty glass drops focus there
  const inside = t && (sheet.contains(t) || t.closest(".hf-app") || t === document.body);
  if (!inside) return;
  e.stopImmediatePropagation();
  if (e.key === "Escape") {
    e.preventDefault();
    if (t === nameInput) nameInput.blur();
    closeFolder();
    return;
  }
  if (e.key === "Enter" && t === nameInput) { e.preventDefault(); members(openF)[0]?.el.focus({ preventScroll: true }); return; }
  const icons = members(openF).map((a) => a.el);
  // Delete / Backspace on an icon: the keyboard way to drag it out of the folder
  if ((e.key === "Delete" || e.key === "Backspace") && t.closest(".hf-app")) {
    e.preventDefault();
    moveOut(appById.get(t.closest(".hf-app").dataset.id), { refocus: true });
    return;
  }
  const i = icons.indexOf(t.closest(".hf-app"));
  const cols = parseInt(getComputedStyle(sheetGrid).getPropertyValue("--hf-cols"), 10) || 3;
  const step = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: cols, ArrowUp: -cols }[e.key];
  if (i !== -1 && step) {
    e.preventDefault();
    const next = icons[Math.min(icons.length - 1, Math.max(0, i + step))];
    next.focus({ preventScroll: true });
    return;
  }
  // Keep Tab inside the open folder: title, icons, Done
  if (e.key === "Tab") {
    const ring = [nameInput, ...icons, sheet.querySelector(".hf-done")];
    const k = ring.indexOf(t.closest(".hf-app") || t);
    if (k === -1) return;
    e.preventDefault();
    ring[(k + (e.shiftKey ? -1 : 1) + ring.length) % ring.length].focus({ preventScroll: true });
  }
}, true);

render();
say("Tap a folder");
