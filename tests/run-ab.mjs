// A/B runner for the glass layer: the working tree against real code from
// another git ref, in the same Chrome, one fresh document per sample.
//
//   node tests/run-ab.mjs                       parity + bench + playground vs merge-base
//   node tests/run-ab.mjs --suite=parity
//   node tests/run-ab.mjs --base=HEAD~1 --samples=7 --only=flat,rich
//   node tests/run-ab.mjs --extra=old=3b3713d   a third build beside base and wt
import fs from "node:fs";
import { execSync } from "node:child_process";
import { ROOT, extractRef, startServer, launchChrome, cleanup, compare, sleep } from "./lab-harness.mjs";

const args = Object.fromEntries(process.argv.slice(2).map((a) => a.replace(/^--/, "").split(/=(.*)/s).slice(0, 2)));
const baseRef = args.base || execSync("git merge-base origin/main HEAD", { cwd: ROOT }).toString().trim();
const suites = (args.suite || "parity,bench,playground").split(",");
const samples = Number(args.samples || 5);
const only = args.only ? args.only.split(",") : null;

const mounts = {};
const builds = ["base"];
const base = extractRef(baseRef);
mounts.base = base.dir;
for (const pair of (args.extra || "").split(",").filter(Boolean)) {
  const [name, ref] = pair.split("=");
  mounts[name] = extractRef(ref).dir;
  builds.push(name);
}
builds.push("wt");

const { server, origin } = await startServer(mounts);
const report = { base: base.sha, builds, parity: [], bench: [], playground: [] };
const fmt = (s, d = 0) => `${s.med.toFixed(d)} [${s.min.toFixed(d)}..${s.max.toFixed(d)}]`;

const WORKLOADS = [
  ["flat", 12], ["flat", 48], ["flat", 128], ["flat", 256],
  ["flatShadow", 128],
  ["rest", 128], ["restShadow", 128], ["interleaved", 128],
  ["richBare", 128],
  ["rich", 12], ["rich", 48], ["rich", 128], ["rich", 256],
  ["heavy", 128],
  ["preserve", 32],
  ["bigFlat", 24], ["bigRich", 24],
].filter(([name]) => !only || only.includes(name));

async function parity(cdp) {
  console.log(`\n== Pixel parity, ${base.sha} vs working tree ==`);
  for (const dpr of [1, 2]) {
    await cdp.load(`${origin}/tests/ab-lab.html`, { dpr });
    // Same build on both sides: anything but zero here is the harness, not the code
    const control = await cdp.eval(`abParity({ a: "base", b: "base" })`);
    // wt+copy: the working tree with a copy pass on attachGraph()
    for (const b of [...builds.slice(1), "wt+copy"]) {
      await cdp.load(`${origin}/tests/ab-lab.html`, { dpr });
      const r = await cdp.eval(`abParity({ a: "base", b: "${b}" })`);
      report.parity.push({ build: b, control: control.worst, ...r });
      console.log(`${b} @${dpr}x: ${r.cases} cases, ${r.exact} identical, worst diff ${r.worst}/255, ${r.failed.length} over 1/255` +
        ` (control base vs base: ${control.worst})${r.blank.length ? `, ${r.blank.length} drew nothing` : ""}`);
      for (const f of r.failed.slice(0, 12)) console.log(`   ${f.name}: max ${f.max}, ${f.off} px, at ${f.at.x},${f.at.y} ${f.at.a} vs ${f.at.b}`);
      if (r.failed.length > 12) console.log(`   ... ${r.failed.length - 12} more`);
    }
  }
}

async function bench(cdp) {
  console.log(`\n== Bench, ${samples} samples per build, fresh document each, order rotated ==`);
  for (const [workload, n] of WORKLOADS) {
    const got = Object.fromEntries(builds.map((b) => [b, { task: [], cpu: [], flush: [], gpu: [] }]));
    const calls = {};
    let items = 0;
    for (let s = 0; s < samples; s++) {
      const order = builds.map((_, i) => builds[(i + s) % builds.length]);
      for (const impl of order) {
        await cdp.load(`${origin}/tests/ab-lab.html`);
        const info = await cdp.eval(`abSetup(${JSON.stringify({ impl, workload, n })})`);
        items = info.items;
        // Aim each timed window at a few ms whatever the workload
        const repeat = Math.max(4, Math.min(40, Math.round(3000 / items)));
        await cdp.eval(`abRun("idle", 20)`);
        const t0 = await cdp.taskMs();
        await cdp.eval(`abRun("idle", 60)`);
        got[impl].task.push(await cdp.taskMs() - t0);
        got[impl].cpu.push(await cdp.eval(`abRun("cpu", 30, ${repeat})`));
        got[impl].flush.push(await cdp.eval(`abRun("flush", 30, ${repeat})`));
        const gpu = await cdp.eval(`abRun("gpu", 30, ${repeat})`);
        if (gpu !== null) got[impl].gpu.push(gpu);
        calls[impl] ??= { ...await cdp.eval(`abRun("calls")`), programs: (await cdp.eval(`abRun("info")`)).programs };
      }
    }
    for (const b of builds.slice(1)) {
      const row = { workload, n, items, build: b, calls: { base: calls.base, [b]: calls[b] } };
      const line = [`${workload}(${items})`.padEnd(16), b.padEnd(4)];
      for (const [metric, digits] of [["cpu", 0], ["flush", 0], ["gpu", 0], ["task", 1]]) {
        if (!got.base[metric].length) continue;
        const c = compare(got.base[metric], got[b][metric]);
        row[metric] = c;
        line.push(`${metric} ${fmt(c.a, digits)} -> ${fmt(c.b, digits)} ${c.deltaPct >= 0 ? "+" : ""}${c.deltaPct.toFixed(1)}%${c.clear ? " *" : ""}`);
      }
      line.push(`uniforms ${calls.base.uniform}->${calls[b].uniform}, programs ${calls.base.programs}->${calls[b].programs}`);
      report.bench.push(row);
      console.log(line.join(" | "));
    }
  }
  console.log("cpu, flush, gpu: µs per renderItems(). task: ms of main thread per 60 frames. * = sample ranges do not overlap.");
}

// Drives the real playground and counts what the pipeline was asked for.
const SWEEP = `(async () => {
  const { flip } = await import(new URL("app.js", document.baseURI).href);
  const glass = flip.glass;
  const pipe = glass.pipeline;
  const stats = { frames: 0, draws: 0, fallbackDraws: 0, fallbackFrames: 0, linkMs: 0, wanted: {} };
  // True while the bound program is the flat fallback standing in for a
  // preset pair that has not linked. Counted per draw, so a build that looks
  // a program up once per run is measured like one that asks per card.
  let inRender = false, missed = false, standIn = false;
  const getProgram = pipe.getProgram.bind(pipe);
  pipe.getProgram = (v, f, flags) => {
    const entry = getProgram(v, f, flags);
    standIn = entry === pipe._fallbackEntry && !(v === "none" && f === "none" && !flags);
    if (standIn && inRender) {
      const key = v + "::" + f + (flags === undefined ? "" : "::" + flags);
      stats.wanted[key] = (stats.wanted[key] || 0) + 1;
    }
    return entry;
  };
  if (pipe.getInternal) {
    const getInternal = pipe.getInternal.bind(pipe);
    pipe.getInternal = (name) => { standIn = false; return getInternal(name); };
  }
  const gl = glass.gl;
  const drawElements = gl.drawElements.bind(gl);
  gl.drawElements = (...a) => {
    if (inRender) { stats.draws++; if (standIn) { stats.fallbackDraws++; missed = true; } }
    return drawElements(...a);
  };
  const finalize = pipe._finalizeEntry.bind(pipe);
  pipe._finalizeEntry = (...a) => { const t = performance.now(); try { return finalize(...a); } finally { stats.linkMs += performance.now() - t; } };
  const renderItems = glass.renderItems.bind(glass);
  glass.renderItems = (...a) => {
    inRender = true; missed = false; standIn = false;
    try { return renderItems(...a); } finally { inRender = false; stats.frames++; if (missed) stats.fallbackFrames++; }
  };

  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const steps = STEPS;
  for (const [kind, selector, value] of steps) {
    const el = document.querySelector(selector);
    if (!el) { stats.missing = (stats.missing || []).concat(selector); continue; }
    el.scrollIntoView({ block: "center", behavior: "instant" });
    await wait(120);
    if (kind === "select") { el.value = value; el.dispatchEvent(new Event("change", { bubbles: true })); await wait(60); }
    else { el.click(); await wait(650); }
  }
  await wait(400);
  let ready = 0;
  for (const e of pipe.cache.values()) if (e.ready) ready++;
  return { ...stats, linkMs: +stats.linkMs.toFixed(1), programs: pipe.cache.size, ready, keys: [...pipe.cache.keys()], tier: glass.pool.getStats().tier, glError: glass.gl.getError() };
})()`;

const STEPS = [
  ["click", "#btn-bento-shuffle"], ["click", "#btn-bento-shuffle"], ["click", "#btn-sort-lot"],
  ["click", "#air-left-next"], ["click", "#air-right-next"],
  ["click", "#nst-toggle"], ["click", "#nst-ping"], ["click", "#nst-toggle"],
  ["click", "#pk-all"], ["click", "#pk-toggle"], ["click", "#pk-empty"],
  ["click", "#op-flip"],
  ["click", ".wr-tile.at-rack"], ["click", ".wr-tile.at-rack"], ["click", "#wr-clear"],
  ["select", "#frag-select", "dissolve"], ["click", "#btn-bento-shuffle"],
  ["select", "#vertex-select", "jelly"], ["select", "#frag-select", "none"], ["click", "#btn-bento-shuffle"],
  ["select", "#vertex-select", "none"], ["click", "#btn-bento-shuffle"],
  ["select", "#vertex-select", "cloth"], ["select", "#frag-select", "liquidGlass"], ["click", "#btn-bento-shuffle"],
];

async function playground(htmlInCanvas) {
  const { cdp, close } = await launchChrome({ port: 9251, htmlInCanvas });
  let warm = false;
  try {
    // The first document in a fresh browser runs ~60% more frames whatever
    // the build (cold caches), so one sweep is thrown away before any counts.
    for (const b of [builds[0], ...builds]) {
      const url = b === "wt" ? `${origin}/playground/index.html` : `${origin}/${b}/playground/index.html`;
      await cdp.load(url, { ready: `Boolean(document.getElementById("glflip-glass-layer"))` });
      await sleep(600);
      const r = await cdp.eval(SWEEP.replace("STEPS", JSON.stringify(STEPS)));
      if (!warm) { warm = true; continue; }
      report.playground.push({ build: b, htmlInCanvas, ...r, errors: [...cdp.errors] });
      console.log(`${b.padEnd(4)} ${r.tier.padEnd(26)} programs ${String(r.programs).padStart(2)} (${r.ready} linked) | ` +
        `${r.fallbackDraws} of ${r.draws} draws on the fallback program, in ${r.fallbackFrames} of ${r.frames} frames | ` +
        `link ${r.linkMs} ms | GL error ${r.glError} | page errors ${cdp.errors.length}${r.missing ? ` | missing ${r.missing}` : ""}`);
      const wanted = Object.entries(r.wanted).sort((x, y) => y[1] - x[1]).map(([k, c]) => `${k} x${c}`).join(", ");
      if (wanted) console.log(`     fallback stood in for: ${wanted}`);
    }
  } finally {
    await close();
  }
}

try {
  if (suites.includes("parity") || suites.includes("bench")) {
    const { cdp, close } = await launchChrome();
    try {
      await cdp.load(`${origin}/tests/ab-lab.html`);
      const meta = await cdp.eval(`(() => {
        const gl = document.createElement("canvas").getContext("webgl2");
        const dbg = gl.getExtension("WEBGL_debug_renderer_info");
        return { ua: navigator.userAgent.match(/Chrome\\/[\\d.]+/)[0], gpu: gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL), isolated: crossOriginIsolated };
      })()`);
      report.meta = meta;
      console.log(`${meta.ua}, ${meta.gpu}, crossOriginIsolated ${meta.isolated}, base ${base.sha}`);
      if (suites.includes("parity")) await parity(cdp);
      if (suites.includes("bench")) await bench(cdp);
    } finally {
      await close();
    }
  }
  if (suites.includes("playground")) {
    console.log(`\n== Playground sweep, ${STEPS.length} steps ==`);
    await playground(true);
    await playground(false);
  }
  const file = args.out || "/tmp/glflip-ab-report.json";
  fs.writeFileSync(file, JSON.stringify(report, null, 2));
  console.log(`\nReport: ${file}`);
} finally {
  server.close();
  cleanup();
}
