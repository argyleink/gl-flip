// Demo 21: Quick Reply. Tap a suggested reply and that chip IS the message:
// the same element flies from the reply row into the thread and turns into a
// bubble, while the bubble above it tightens the corner they now share. Every
// change is a class/DOM change inside flip.transition(), so a second tap
// mid-flight retargets the springs. Bubbles carry four different corner radii,
// which the glass mask follows corner by corner instead of using the top-left.
import { flip } from "./app.js";

const SEED = [
  ["them", "Practice moved to 5:30"],
  ["them", "Field 4 again"],
  ["me", "Got it"],
];
const REPLIES = [
  "Sounds good", "5 min late", "Grab the kids?", "Orange slices?",
  "Which field?", "See you there", "Need cones?", "On my way",
];
const ANSWERS = [
  "Perfect", "No rush, warmups start late", "Yep, I'll take both kids", "Legend",
  "Field 4, by the parking lot", "👍", "Got them, thanks", "Drive safe",
];
const MAX = 7; // past this, the oldest message leaves the top

const thread = document.getElementById("qr-thread");
const row = document.getElementById("qr-replies");
const status = document.getElementById("qr-status");
const btnReset = document.getElementById("qr-reset");

let msgs = []; // { li, bub, from }
let next = 0;
let typing = null; // { li, bub, timer }

const MOVE = { physics: "snappy", vertexEffect: "none", fragmentEffect: "none" };
const SEND = { ...MOVE, physics: "fluid", contentChanged: true };

const bubbles = () => [...msgs.map((m) => m.bub), ...(typing ? [typing.bub] : []), ...chips().map((c) => c.firstChild)];
const chips = () => [...row.children];

function bubble(from, text) {
  const bub = document.createElement("span");
  bub.className = `qr-bub ${from}`;
  bub.textContent = text;
  return bub;
}

function rowFor(from, bub) {
  const li = document.createElement("li");
  li.className = `qr-row ${from}`;
  li.append(bub);
  return li;
}

function chip() {
  const i = next++ % REPLIES.length;
  const b = document.createElement("button");
  b.type = "button";
  b.className = "qr-chip";
  b.dataset.i = i;
  // Its text leaves for the canvas mid-flight; the button keeps its name
  b.setAttribute("aria-label", REPLIES[i]);
  const bub = bubble("chip", REPLIES[i]);
  b.append(bub);
  b.addEventListener("click", () => send(b, bub));
  // Mid-flight the bubble is parked in the glass canvas and a tap on it never
  // bubbles through the button, so it listens on its own as well
  bub.addEventListener("click", (e) => {
    e.stopPropagation();
    send(b, bub);
  });
  return b;
}

// Group slots by sender run: first / mid / last / solo, plus a gap above a new run
function regroup() {
  const all = [...msgs, ...(typing ? [typing] : [])];
  all.forEach((m, i) => {
    const prev = all[i - 1]?.from === m.from;
    const nxt = all[i + 1]?.from === m.from;
    m.bub.dataset.g = prev && nxt ? "mid" : prev ? "last" : nxt ? "first" : "solo";
    m.li.classList.toggle("gap", i > 0 && !prev);
  });
}

function trim() {
  while (msgs.length + (typing ? 1 : 0) > MAX) {
    const old = msgs.shift();
    flip.forget(old.bub);
    old.li.remove();
  }
}

function send(button, bub) {
  // The bubble, not button.firstChild: mid-flight that is its parked slot
  if (!bub.classList.contains("chip")) return;
  const i = Number(button.dataset.i);
  const refocus = document.activeElement === button;
  flip.transition(bubbles(), () => {
    bub.className = "qr-bub me";
    const li = rowFor("me", bub);
    if (typing) thread.insertBefore(li, typing.li);
    else thread.append(li);
    msgs.push({ li, bub, from: "me" });
    button.remove();
    row.append(chip());
    trim();
    regroup();
  }, SEND);
  if (refocus) row.lastElementChild?.focus();
  status.textContent = `Sent: ${REPLIES[i]}`;
  reply(i);
}

// The other side types, then the typing bubble becomes the answer
function reply(i) {
  if (typing) clearTimeout(typing.timer);
  else {
    flip.transition(bubbles(), () => {
      const bub = bubble("them", "");
      bub.classList.add("typing");
      bub.setAttribute("aria-label", "Typing");
      bub.innerHTML = "<i></i><i></i><i></i>";
      typing = { li: rowFor("them", bub), bub, from: "them" };
      thread.append(typing.li);
      trim();
      regroup();
    }, MOVE);
  }
  typing.timer = setTimeout(() => {
    const t = typing;
    flip.transition(bubbles(), () => {
      t.bub.classList.remove("typing");
      t.bub.removeAttribute("aria-label");
      t.bub.textContent = ANSWERS[i];
      msgs.push(t);
      typing = null;
      regroup();
    }, { ...MOVE, contentChanged: true });
    status.textContent = `Reply: ${ANSWERS[i]}`;
  }, 1100);
}

function reset() {
  if (typing) clearTimeout(typing.timer);
  for (const el of bubbles()) flip.forget(el);
  thread.replaceChildren();
  row.replaceChildren();
  typing = null;
  next = 0;
  msgs = SEED.map(([from, text]) => {
    const bub = bubble(from, text);
    return { li: rowFor(from, bub), bub, from };
  });
  thread.append(...msgs.map((m) => m.li));
  regroup();
  row.append(chip(), chip(), chip());
  status.textContent = "";
}

btnReset.addEventListener("click", reset);
reset();
