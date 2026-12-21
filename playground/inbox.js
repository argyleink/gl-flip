// Demo 19: Inbox Triage. Eighteen messages in a short scrolling list, one
// element per message wherever it lives: in the list, pinned at its top, or
// shrunk to a chip in the Archived tray below. Pin a message and it rises to
// the top while the list scrolls up to meet it; Sort reorders every row,
// including the ones scrolled out of view; Archive files a row into the tray
// and a tap on the chip brings it back. Rows that move within the list stay
// inside it (clipped to its edges and riding its scroll), like the DOM would;
// rows that leave for the tray fly free.
import { flip } from "./app.js";

const PEOPLE = [
  ["Mira Okafor", "rgb(231, 94, 72)"], ["Theo Lindqvist", "rgb(52, 120, 246)"], ["Ana Ruiz", "rgb(32, 160, 110)"],
  ["Jules Bernard", "rgb(150, 92, 220)"], ["Sam Park", "rgb(230, 150, 20)"], ["Noor Haddad", "rgb(20, 150, 170)"],
];
const SUBJECTS = [
  "Sprint notes from Tuesday", "Can you review the spring curve?", "Lunch Thursday?", "Invoice #2291",
  "New icons for the toolbar", "Re: parking fallback numbers", "Flight details for the offsite", "Your build is green",
  "Draft: launch post", "Question about texture budgets", "Photos from the meetup", "Design crit moved to 3pm",
  "Re: reduced motion preset", "Quarterly planning doc", "The kanban board is fixed", "Coffee chat next week",
  "Release checklist", "Thanks for the demo!",
];

const PIN = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 17v5" stroke="currentColor"/><path d="M9 3h6l-1 6 4 4v2H6v-2l4-4z" stroke="currentColor"/></svg>';
const BOX = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="5" rx="1" stroke="currentColor"/><path d="M5 9v10h14V9M10 13h4" stroke="currentColor"/></svg>';

const list = document.getElementById("ib-list");
const tray = document.getElementById("ib-tray");
const countEl = document.getElementById("ib-count");
const trayN = document.getElementById("ib-tray-n");
const status = document.getElementById("ib-status");
const sortBtns = [...document.querySelectorAll("[data-ib-sort]")];
const reduce = matchMedia("(prefers-reduced-motion: reduce)");

const msgs = SUBJECTS.map((subject, i) => {
  const [from, color] = PEOPLE[(i * 5) % PEOPLE.length];
  const minutes = i * 37 + 4;
  const el = document.createElement("li");
  el.className = "ib-row at-list";
  el.innerHTML = `<span class="ib-av" style="background:${color}">${from[0]}</span>
    <span class="ib-text"><span class="ib-from"><span class="ib-name"></span><time>${minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h`}</time></span><span class="ib-subj"></span></span>
    <span class="ib-btns"><button type="button" class="ib-pin">${PIN}</button><button type="button" class="ib-arch">${BOX}</button></span>`;
  el.querySelector(".ib-name").textContent = from;
  el.querySelector(".ib-subj").textContent = subject;
  const m = { id: i, from, subject, minutes, el, pinned: false, archived: false, archivedAt: 0 };
  // Bound per element: a parked row is not inside the list, so a delegated
  // listener on the list would miss clicks on it
  el.querySelector(".ib-pin").addEventListener("click", (e) => { e.stopPropagation(); togglePin(m); });
  el.querySelector(".ib-arch").addEventListener("click", (e) => { e.stopPropagation(); archive(m); });
  el.addEventListener("click", () => { if (m.archived) restore(m); });
  el.addEventListener("keydown", (e) => {
    if (m.archived && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); restore(m); }
  });
  return m;
});

let sortBy = "newest";
let archiveSeq = 0;

const order = () => msgs.filter((m) => !m.archived).sort((a, b) =>
  (b.pinned - a.pinned) ||
  (sortBy === "sender" ? a.from.localeCompare(b.from) || a.minutes - b.minutes : a.minutes - b.minutes));

// Put every element where the state says. Only moves what is out of place:
// re-appending a focused button blurs it.
function render() {
  const live = order();
  live.forEach((m, i) => { if (list.children[i] !== m.el) list.insertBefore(m.el, list.children[i] || null); });
  const filed = msgs.filter((m) => m.archived).sort((a, b) => a.archivedAt - b.archivedAt);
  filed.forEach((m, i) => { if (tray.children[i] !== m.el) tray.insertBefore(m.el, tray.children[i] || null); });
  for (const m of msgs) {
    m.el.className = `ib-row ${m.archived ? "at-tray" : "at-list"}${m.pinned && !m.archived ? " is-pinned" : ""}`;
    if (m.archived) {
      m.el.tabIndex = 0;
      m.el.setAttribute("role", "button");
      m.el.setAttribute("aria-label", `Restore ${m.subject} from ${m.from}`);
      m.el.querySelectorAll("button").forEach((b) => { b.tabIndex = -1; });
    } else {
      m.el.removeAttribute("tabindex");
      m.el.removeAttribute("role");
      m.el.removeAttribute("aria-label");
      const [pin, arch] = m.el.querySelectorAll("button");
      pin.tabIndex = 0;
      arch.tabIndex = 0;
      pin.setAttribute("aria-label", `${m.pinned ? "Unpin" : "Pin"} ${m.subject}`);
      pin.setAttribute("aria-pressed", String(m.pinned));
      arch.setAttribute("aria-label", `Archive ${m.subject}`);
    }
  }
  countEl.textContent = `${live.length}`;
  trayN.textContent = String(filed.length);
  sortBtns.forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.ibSort === sortBy)));
}

const ROW = { physics: "snappy", vertexEffect: "none", fragmentEffect: "none" };

// One state change, one capture of every row, one DOM write. A row already
// in flight is captured where it is drawn, so it turns around mid-air.
function commit(mutate, { travel = [], scrollTo = null } = {}) {
  const travelEls = travel.map((m) => m.el);
  const others = msgs.filter((m) => !travel.includes(m)).map((m) => m.el);
  const focused = document.activeElement;
  const sTravel = flip.capture(travelEls);
  const sOthers = flip.capture(others);
  mutate();
  render();
  flip.play(sTravel, { physics: "swoop", vertexEffect: "none", fragmentEffect: "none", zIndex: 10 });
  flip.play(sOthers, ROW);
  if (focused && focused !== document.activeElement && document.contains(focused)) focused.focus({ preventScroll: true });
  // Scroll while rows are still flying: in-list flights ride the scroll
  if (scrollTo !== null) list.scrollTo({ top: scrollTo, behavior: reduce.matches ? "auto" : "smooth" });
}

function say(text) { status.textContent = text; }

function togglePin(m) {
  if (m.archived) return;
  commit(() => { m.pinned = !m.pinned; }, { travel: [m], scrollTo: m.pinned ? null : 0 });
  say(m.pinned ? `Pinned "${m.subject}"` : `Unpinned "${m.subject}"`);
}

function archive(m) {
  if (m.archived) return;
  const live = order();
  const at = live.indexOf(m);
  const next = live[at + 1] ?? live[at - 1];
  commit(() => { m.archived = true; m.pinned = false; m.archivedAt = ++archiveSeq; }, { travel: [m] });
  // Keep keyboard focus in the list: hand it to a neighbor's archive button,
  // or to the chip when that was the last message
  if (document.activeElement === document.body) (next ? next.el.querySelector(".ib-arch") : m.el).focus({ preventScroll: true });
  say(`Archived "${m.subject}"`);
}

function restore(m) {
  if (!m.archived) return;
  const focused = document.activeElement === m.el;
  commit(() => { m.archived = false; }, { travel: [m] });
  // The row itself is not focusable in the list: hand focus to its pin button
  if (focused) m.el.querySelector(".ib-pin").focus({ preventScroll: true });
  say(`Restored "${m.subject}"`);
}

function sort(by) {
  if (by === sortBy) return;
  commit(() => { sortBy = by; });
  say(`Sorted by ${by}`);
}

function reset() {
  commit(() => {
    for (const m of msgs) { m.pinned = false; m.archived = false; }
    sortBy = "newest";
  }, { scrollTo: 0 });
  say("Inbox reset");
}

sortBtns.forEach((b) => b.addEventListener("click", () => sort(b.dataset.ibSort)));
document.getElementById("ib-reset").addEventListener("click", reset);

render();
// Start part-way down so the first pin has somewhere to rise from
requestAnimationFrame(() => { list.scrollTop = Math.round(list.clientHeight * 0.9); });

export { msgs, list };
