// Counts how often the glass layer renders for each frame the browser paints, and
// looks right before the paint whether every hidden element is on the glass.
//
//   node tests/run-paints.mjs              working tree against the merge base, both tiers
//   node tests/run-paints.mjs --only=wt --dpr=2
//
// Exits 1 when the working tree renders a frame twice, leaves an element out of
// one, loses a change, or sets off ResizeObserver errors.
import { execSync } from "node:child_process";
import { ROOT, extractRef, startServer, launchChrome, cleanup, sleep } from "./lab-harness.mjs";

// Counts renders of every WebGL2 canvas for each painted frame. GlFlip clears its
// canvas once per render, whatever it draws after that.
const HOOK = `(() => {
  const all = globalThis.__renders = [];
  const P = WebGL2RenderingContext.prototype;
  const { clear } = P;
  P.clear = function (...a) {
    let s = all.find((x) => x.gl === this);
    if (!s) all.push(s = { gl: this, renders: 0, frames: [] });
    s.renders++;
    return clear.apply(this, a);
  };
  const end = (s) => { if (s.renders) s.frames.push(s.renders); s.renders = 0; };
  // The first task after a frame's callbacks comes after its paint. On a busy
  // page the next frame can come before that task does.
  let open = false;
  const paint = () => { if (open) all.forEach(end); open = false; };
  const loop = () => { paint(); open = true; scheduler.postTask(paint, { priority: "user-blocking" }); requestAnimationFrame(loop); };
  requestAnimationFrame(loop);
})()`;

// Starts flights from every kind of place a page can, with nothing else going on
// and with another flight in the air. Each frame has to be rendered once, and show
// every element that is hidden in it. Then changes that nothing else moves for:
// each has to reach the glass.
const STARTS = (root, htmlInCanvas) => `(async () => {
  const { createGlFlip } = await import("${root}/src/index.js");
  for (const el of [...document.body.children]) if (el.id !== "glflip-glass-layer" && el.tagName !== "SCRIPT") el.remove();
  document.body.style.cssText = "margin:0;height:100vh;overflow:hidden";
  const flip = createGlFlip({ htmlInCanvas: ${htmlInCanvas} });
  const make = (x, y, w, h, color, parent = document.body) => {
    const el = document.createElement("div");
    el.textContent = color;
    el.style.cssText = "position:absolute;left:" + x + "px;top:" + y + "px;width:" + w + "px;height:" + h + "px;border-radius:12px;background:" + color;
    return parent.appendChild(el);
  };
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const task = () => new Promise((resolve) => { const c = new MessageChannel(); c.port1.onmessage = resolve; c.port2.postMessage(0); });
  const { glass } = flip;
  let shown = new Map(); // what the glass shows, and where
  const { renderItems, clear } = glass;
  glass.renderItems = function (items, ...rest) { shown = new Map(items.map((t) => [t.el, Math.round(t.spring.current.x)])); return renderItems.call(this, items, ...rest); };
  glass.clear = function () { shown = new Map(); return clear.call(this); };
  let loopErrors = 0;
  addEventListener("error", (e) => { if (/ResizeObserver/.test(e.message)) loopErrors++; });

  const [card, other] = [make(40, 40, 200, 120, "#fc8"), make(40, 300, 200, 120, "#8cf")];
  const move = (el) => { const there = el.style.left !== "40px"; flip.transition(el, () => { el.style.left = there ? "40px" : "500px"; }); };
  const fly = () => move(card);
  await wait(100);
  fly();
  await wait(1300);
  const log = globalThis.__renders.find((s) => s.gl === glass.gl);
  // Looks at the glass right before each paint, five rounds of resize callbacks
  // after the page's own and below any other element
  let last = document.documentElement;
  for (let i = 0; i < 300; i++) last = last.appendChild(document.createElement("div"));
  const rounds = Array.from({ length: 5 }, () => { last = last.appendChild(document.createElement("div")); last.style.cssText = "position:fixed;width:1px;height:1px;visibility:hidden"; return last; });
  let look = null;
  const looking = new ResizeObserver(([{ target }]) => {
    looking.unobserve(target);
    const next = rounds[rounds.indexOf(target) + 1];
    if (next) looking.observe(next); else look?.();
  });
  (function arm() { if (look) looking.observe(rounds[0]); requestAnimationFrame(arm); })();
  const watch = async (run, ms) => {
    log.frames = [];
    loopErrors = 0;
    let missing = 0;
    look = () => { for (const t of flip.active.values()) if (t.hidden && t.visible !== false && !shown.has(t.el)) { missing++; break; } };
    await run();
    await wait(ms);
    look = null;
    return { max: Math.max(0, ...log.frames), total: log.frames.reduce((a, b) => a + b, 0), frames: log.frames.length, missing, loopErrors };
  };

  // The page's own observers, one on an element far down the tree
  const observers = [make(0, 0, 9, 9, "#ccc")];
  let deep = document.body;
  for (let i = 0; i < 80; i++) deep = deep.appendChild(document.createElement("div"));
  observers.push(make(20, 0, 9, 9, "#ccc", deep));
  let armed = null;
  const resized = new ResizeObserver(() => { const start = armed; armed = null; start?.(); });
  for (const el of observers) resized.observe(el);
  const resize = (k, start) => { armed = start; observers[k].style.width = parseFloat(observers[k].style.width) + 1 + "px"; };
  await wait(50);

  const starts = {
    timer: () => setTimeout(fly, 5),
    rAF: () => requestAnimationFrame(fly),
    "nested rAF": () => requestAnimationFrame(() => requestAnimationFrame(fly)),
    promise: () => Promise.resolve().then(fly),
    "rAF, then a promise": () => requestAnimationFrame(async () => { await null; fly(); }),
    message: () => task().then(fly),
    ResizeObserver: () => resize(0, fly),
    "deep ResizeObserver": () => resize(1, fly),
    "two timers": () => { setTimeout(fly, 3); setTimeout(() => move(other), 5); },
    "two rAFs": () => { requestAnimationFrame(fly); requestAnimationFrame(() => move(other)); },
    "timer and rAF": () => { setTimeout(fly, 3); requestAnimationFrame(() => move(other)); },
    "removed in rAF": () => { const gone = make(40, 500, 90, 60, "#5c5"); move(gone); setTimeout(() => requestAnimationFrame(() => gone.remove()), 120); },
  };
  const out = {};
  for (const [name, start] of Object.entries(starts)) {
    const total = { max: 0, total: 0, frames: 0, missing: 0, loopErrors: 0 };
    for (const busy of [false, true]) for (let k = 0; k < 2; k++) {
      const r = await watch(async () => { if (busy) { move(other); await wait(90 + k * 6); } start(); }, 1300);
      total.max = Math.max(total.max, r.max);
      for (const key of ["total", "frames", "missing", "loopErrors"]) total[key] += r[key];
    }
    out[name] = total;
  }

  const body = (x, step = () => {}) => ({ current: { x, y: 600, w: 60, h: 60, radius: 0 }, velocity: { vx: 0, vy: 0 }, mix: { value: 1 }, effect: 1, isResting: () => true, step });
  const dot = make(600, 600, 60, 60, "#5af");
  // A driven body may release itself, or wake the loop, from its own step()
  out["body that lets go"] = await watch(() => {
    let age = 0;
    flip.drive(dot, Object.assign(body(600, (dt) => { age += dt; flip.wake(); if (age > 0.12) flip.release(dot); }), { isResting: () => false }));
    setTimeout(fly, 60);
  }, 1300);

  // What pages do: a grid reordered behind a rAF throttle, and laid out again as its box resizes
  const grid = make(700, 20, 700, 500, "#eee");
  const cards = Array.from({ length: 12 }, (_, i) => make(0, 0, 100, 70, "hsl(" + i * 30 + " 70% 80%)", grid));
  const place = () => { const n = Math.max(1, Math.floor(grid.clientWidth / 110)); cards.forEach((c, k) => { c.style.left = (k % n) * 110 + "px"; c.style.top = Math.floor(k / n) * 80 + "px"; }); };
  place();
  await wait(100);
  out["reorder behind rAF"] = await watch(async () => {
    let queued = false;
    for (let k = 0; k < 150; k++) {
      if (!queued) { queued = true; requestAnimationFrame(() => { queued = false; if (k % 3 === 0) flip.transition(cards, () => { cards.push(cards.shift()); place(); }); }); }
      await wait(8);
    }
  }, 1300);
  let columns = 0;
  const relayout = new ResizeObserver(() => { const n = Math.floor(grid.clientWidth / 110); if (n !== columns) { columns = n; flip.transition(cards, place); } });
  relayout.observe(grid);
  await wait(100);
  out["layout from a ResizeObserver"] = await watch(async () => {
    for (let k = 0; k < 150; k++) { grid.style.width = 440 + 260 * Math.sin(k / 12) + "px"; await wait(8); }
  }, 1300);
  relayout.disconnect();
  // Masonry: one observer sizes the cards, another places them again for their new heights
  const tall = cards.map((c, i) => { c.style.height = "auto"; c.textContent = "words that wrap ".repeat(2 + i % 3); return c; });
  let heights = "";
  const sized = new ResizeObserver(() => { for (const c of tall) c.style.width = grid.clientWidth / 5 - 10 + "px"; });
  const stacked = new ResizeObserver(() => {
    const now = tall.map((c) => c.offsetHeight).join();
    if (now === heights) return;
    heights = now;
    flip.transition(tall, () => { const y = Array(5).fill(0); tall.forEach((c, i) => { c.style.left = (i % 5) * (grid.clientWidth / 5) + "px"; c.style.top = y[i % 5] + "px"; y[i % 5] += c.offsetHeight + 10; }); });
  });
  sized.observe(grid);
  for (const c of tall) stacked.observe(c);
  await wait(900);
  out.masonry = await watch(async () => {
    for (let k = 0; k < 150; k++) { grid.style.width = 440 + 260 * Math.sin(k / 12) + "px"; await wait(8); }
  }, 1300);
  sized.disconnect();
  stacked.disconnect();

  // Something that asks for a draw and moves nothing, then a change right after it
  const still = make(300, 600, 60, 60, "#8cf");
  const quiet = async (change) => { await wait(20); await new Promise(requestAnimationFrame); await wait(1); flip.play(flip.capture([still])); await task(); change(); await wait(400); };
  const held = body(600);
  const changes = {
    "drive() after a quiet play()": [() => {}, () => flip.drive(dot, held), () => shown.get(dot) === 600],
    "wake() after a quiet play()": [() => {}, () => { held.current.x = 900; flip.wake(); }, () => shown.get(dot) === 900],
    "hidden after a quiet play()": [() => {}, () => { flip.active.get(dot).visible = false; flip.wake(); }, () => !shown.has(dot)],
    "release() after a quiet play()": [() => { flip.active.get(dot).visible = true; flip.wake(); }, () => flip.release(dot), () => !shown.has(dot) && dot.style.opacity !== "0"],
  };
  for (const [name, [before, change, arrived]] of Object.entries(changes)) {
    before();
    await wait(200);
    out[name] = { ...(await watch(() => quiet(change), 100)), lost: !arrived() };
  }
  return out;
})()`;

// HTML-in-Canvas: controls inside cards that change while the cards resize
const LIVE = (root) => `(async () => {
  const { createGlFlip } = await import("${root}/src/index.js");
  for (const el of [...document.body.children]) if (el.id !== "glflip-glass-layer" && el.tagName !== "SCRIPT") el.remove();
  const flip = createGlFlip();
  const grid = document.createElement("div");
  grid.style.cssText = "display:flex;gap:16px;padding:16px;position:relative";
  grid.innerHTML = '<div style="width:260px;height:160px;border-radius:16px;background:#fff;border:1px solid #ccc;padding:14px;box-sizing:border-box"><div>Title</div><div class="n">0</div><input style="width:100%;box-sizing:border-box" value="text"><button>ok</button></div>'.repeat(3);
  document.body.prepend(grid);
  const cards = [...grid.children];
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  await wait(900);
  const log = globalThis.__renders.find((s) => s.gl === flip.glass.gl);
  let loopErrors = 0;
  addEventListener("error", (e) => { if (/ResizeObserver/.test(e.message)) loopErrors++; });
  const out = {};
  for (const live of [false, true]) {
    log.frames = [];
    loopErrors = 0;
    let preserved = 0;
    for (let k = 0; k < 4; k++) {
      let n = 0;
      const ticking = live && setInterval(() => { for (const c of cards) { c.querySelector(".n").firstChild.data = ++n; c.querySelector("button").style.background = n % 2 ? "#fd8" : "#8df"; } }, 60);
      flip.transition(cards, () => cards.forEach((c, i) => { c.style.width = 200 + (i * 60 + k * 90) % 200 + "px"; c.style.height = 140 + (i * 40 + k * 50) % 120 + "px"; }));
      await wait(100);
      preserved = Math.max(preserved, [...flip.active.values()].filter((t) => t.preserve).length);
      await wait(1200);
      clearInterval(ticking);
      await wait(400);
    }
    out[live ? "form cards, text changing" : "form cards resizing"] = { max: Math.max(0, ...log.frames), frames: log.frames.length, total: log.frames.reduce((a, b) => a + b, 0), preserved, loopErrors };
  }
  return out;
})()`;

const args = Object.fromEntries(process.argv.slice(2).map((a) => a.replace(/^--/, "").split(/=(.*)/s).slice(0, 2)));
const dpr = Number(args.dpr || 1);
const builds = args.only ? args.only.split(",") : ["base", "wt"];
const base = extractRef(args.base || execSync("git merge-base origin/main HEAD", { cwd: ROOT }).toString().trim());
const { server, origin } = await startServer({ base: base.dir });
let failed = false;
try {
  for (const htmlInCanvas of [false, true]) {
    const rows = {};
    for (const build of builds) {
      const { cdp, close } = await launchChrome({ port: 9281, htmlInCanvas });
      try {
        await cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: HOOK });
        const root = build === "wt" ? origin : `${origin}/base`;
        for (const script of [STARTS(root, htmlInCanvas), htmlInCanvas && LIVE(root)]) {
          if (!script) continue;
          await cdp.load(`${root}/playground/goo.html`, { dpr, ready: `Boolean(document.getElementById("glflip-glass-layer"))` });
          await sleep(400);
          for (const [name, r] of Object.entries(await cdp.eval(script))) (rows[name] ??= {})[build] = r;
        }
        if (build === "wt" && cdp.errors.length) {
          failed = true;
          console.log("page errors", cdp.errors.slice(0, 3));
        }
      } finally {
        await close();
      }
    }
    console.log(`\n== ${htmlInCanvas ? "HTML-in-Canvas" : "Raster tier"} @${dpr}x: renders for one painted frame, most and total ==`);
    const cell = (r) => (r ? `${r.max} at most, ${r.total} for ${r.frames} frames${r.missing ? `, ${r.missing} BLANK` : ""}${r.lost ? ", CHANGE LOST" : ""}${r.loopErrors ? `, ${r.loopErrors} ResizeObserver errors` : ""}` : "-");
    for (const [name, row] of Object.entries(rows)) {
      const r = row.wt;
      // The masonry sets some off by itself, on any build
      const bad = r && (r.max > 1 || r.missing || r.lost || (name !== "masonry" && r.loopErrors) || !r.frames);
      if (bad) failed = true;
      console.log(`${bad ? "BAD " : "    "}${name.padEnd(31)}${builds.map((b) => `${b} ${cell(row[b])}`.padEnd(46)).join(" | ")}`);
    }
  }
} finally {
  server.close();
  cleanup();
}
if (failed) {
  console.log("\nFAIL");
  process.exitCode = 1;
}
