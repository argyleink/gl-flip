// Checks and benches for the two opt-in modules, gl-flip/graph and gl-flip/slug.
//
//   node tests/run-benchmarks.mjs                  checks, pictures, both benches
//   node tests/run-benchmarks.mjs --suite=verify
//   node tests/run-benchmarks.mjs --suite=graph --samples=7
//
// The glass layer's own A/B against another git ref is tests/run-ab.mjs.
import fs from "node:fs";
import { startServer, launchChrome, cleanup, summarize, compare, sleep } from "./lab-harness.mjs";

const args = Object.fromEntries(process.argv.slice(2).map((a) => a.replace(/^--/, "").split(/=(.*)/s).slice(0, 2)));
const suites = (args.suite || "verify,pictures,graph,text").split(",");
const samples = Number(args.samples || 5);
const shots = args.shots || "/tmp";

const { server, origin } = await startServer();
const page = `${origin}/tests/pipeline-lab.html`;
const report = { verify: null, graph: [], text: [] };
const fmt = (s, d = 0) => `${s.med.toFixed(d)} [${s.min.toFixed(d)}..${s.max.toFixed(d)}]`;
let failed = false;

async function verify(cdp) {
  console.log("\n== Checks ==");
  for (const dpr of [1, 2]) {
    await cdp.load(page, { dpr });
    const r = await cdp.eval("verifyAll()");
    report.verify = r;
    if (!r.pass || cdp.errors.length) failed = true;
    console.log(`@${dpr}x ${r.pass ? "pass" : "FAIL"}${cdp.errors.length ? ` (page errors: ${cdp.errors.join(" | ")})` : ""}`);
    console.log(`  graph   drew every frame: ${Object.entries(r.graph.drew).map(([k, v]) => `${k} ${v ? "yes" : "NO"}`).join(", ")}`);
    console.log(`          4 copy passes: ${r.graph.fourPassTargets} targets, max diff from direct ${r.graph.copyChainMaxDiff}/255`);
    const s = r.surface;
    console.log(`  surface patched in place ${s.patchedInPlace}, hit test ${s.hitScaled && s.hitMiss}, z order ${s.zOrder}, opacity ${s.opacity}, ${s.drawsPerFrame} draw per frame, ${s.vramKB} KB`);
    for (const t of r.text.rows) {
      console.log(`  text    wght ${t.wght}: width vs measureText() plain ${t.plainPx} px, kerned ${t.kernedPx} px, ligatures ${t.ligaturePx >= 0 ? "+" : ""}${t.ligaturePx} px per 100px line` +
        ` | coverage vs fillText() IoU ${t.iou}, ink ${t.inkRatio}`);
    }
  }
}

async function pictures(cdp) {
  console.log("\n== Pictures ==");
  await cdp.load(page, { dpr: 2 });
  const zoom = await cdp.eval("renderZoomComparison()");
  await sleep(100);
  await cdp.screenshot(`${shots}/glflip-lab-slug-zoom.png`);
  console.log(`${shots}/glflip-lab-slug-zoom.png (atlas ${zoom.atlasKB} KB, ${zoom.glyphs} glyphs)`);
  await cdp.load(page, { dpr: 2 });
  await cdp.eval("verifySlugSurface()");
  await cdp.screenshot(`${shots}/glflip-lab-slug-surface.png`);
  console.log(`${shots}/glflip-lab-slug-surface.png`);
  for (const effect of ["trail", "bloom", "globalGoo", "pairwiseGoo"]) {
    await cdp.load(page);
    await cdp.eval(`graphSetup({ effect: "${effect}", n: 36 })`);
    await cdp.eval(`labRun("idle", 22)`);
    await cdp.screenshot(`${shots}/glflip-lab-${effect}.png`);
    console.log(`${shots}/glflip-lab-${effect}.png`);
  }
}

// One sample: a fresh document, a warm-up, then each meter.
async function sample(cdp, setup, dpr, { update = false } = {}) {
  await cdp.load(page, { dpr });
  const info = await cdp.eval(setup);
  if (info.glError) throw new Error(`GL error ${info.glError} in ${setup}`);
  await cdp.eval(`labRun("idle", 20)`);
  const cpu = await cdp.eval(`labRun("cpu", 30, 6)`);
  const flush = await cdp.eval(`labRun("flush", 30, 6)`);
  const upd = update ? await cdp.eval(`labRun("update", 40)`) : null;
  return { info, cpu, flush, update: upd };
}

async function collect(cdp, cases, dpr, opts) {
  const got = cases.map(() => ({ cpu: [], flush: [], update: [], info: null }));
  for (let s = 0; s < samples; s++) {
    for (let k = 0; k < cases.length; k++) {
      const i = (k + s) % cases.length;
      const r = await sample(cdp, cases[i].setup, dpr, opts);
      got[i].info = r.info;
      got[i].cpu.push(r.cpu);
      got[i].flush.push(r.flush);
      if (r.update !== null) got[i].update.push(r.update);
    }
  }
  return got;
}

async function graph(cdp) {
  console.log(`\n== Render graph over 48 cards with the default effects, ${samples} samples each ==`);
  const chain = (passes) => ({ name: passes ? `${passes} copy pass${passes > 1 ? "es" : ""}` : "direct", setup: `graphSetup({ effect: "chain", passes: ${passes} })` });
  const fx = (effect, n = 48) => ({ name: `${effect}${n === 48 ? "" : ` (${n})`}`, setup: `graphSetup({ effect: "${effect}", n: ${n} })` });
  for (const dpr of [1, 2]) {
    const cases = [chain(0), chain(1), chain(2), chain(4), fx("trail"), fx("bloom")];
    const got = await collect(cdp, cases, dpr);
    cases.forEach((c, i) => {
      const flush = compare(got[0].flush, got[i].flush);
      const row = { dpr, name: c.name, px: got[i].info.px, targetMB: got[i].info.targetMB, flush: flush.b, vsDirectPct: i ? flush.deltaPct : 0, clear: i ? flush.clear : false, cpu: summarize(got[i].cpu) };
      report.graph.push(row);
      console.log(`@${dpr}x ${c.name.padEnd(14)} ${row.px.padEnd(9)} targets ${String(row.targetMB).padStart(6)} MB | flush ${fmt(row.flush)} µs` +
        `${i ? ` ${row.vsDirectPct >= 0 ? "+" : ""}${row.vsDirectPct.toFixed(1)}% vs direct${row.clear ? " *" : ""}` : ""} | js ${fmt(row.cpu)} µs`);
    });
  }
  for (const n of [48, 96]) {
    const cases = [fx("pairwiseGoo", n), fx("globalGoo", n)];
    const got = await collect(cdp, cases, 1);
    const flush = compare(got[0].flush, got[1].flush);
    const cpu = compare(got[0].cpu, got[1].cpu);
    report.graph.push({ dpr: 1, name: `goo ${n}`, flush, cpu, targetMB: got[1].info.targetMB });
    console.log(`@1x goo, ${n} cards: pairwise -> global | flush ${fmt(flush.a)} -> ${fmt(flush.b)} µs ${flush.deltaPct >= 0 ? "+" : ""}${flush.deltaPct.toFixed(1)}%${flush.clear ? " *" : ""}` +
      ` | js ${fmt(cpu.a)} -> ${fmt(cpu.b)} µs ${cpu.deltaPct >= 0 ? "+" : ""}${cpu.deltaPct.toFixed(1)}%${cpu.clear ? " *" : ""} | targets 0 -> ${got[1].info.targetMB} MB`);
  }
  console.log("flush: µs from render() to finished pixels. * = sample ranges do not overlap.");
}

async function text(cdp) {
  console.log(`\n== Text cards three ways, ${samples} samples each ==`);
  for (const dpr of [1, 2]) {
    for (const n of dpr === 1 ? [12, 48, 128, 256] : [256]) {
      const cases = ["raster", "hic", "slug"].map((backend) => ({ name: backend, setup: `textSetup({ backend: "${backend}", n: ${n} })` }));
      const got = await collect(cdp, cases, dpr, { update: n === 48 });
      cases.forEach((c, i) => {
        const row = { dpr, n, backend: c.name, draws: got[i].info.draws, vramMB: got[i].info.vramMB, coldMs: got[i].info.coldMs, flush: summarize(got[i].flush), cpu: summarize(got[i].cpu),
          update: got[i].update.length ? summarize(got[i].update) : null };
        report.text.push(row);
        console.log(`@${dpr}x ${String(n).padStart(3)} cards ${c.name.padEnd(6)} draws ${String(row.draws).padStart(3)} | vram ${row.vramMB.toFixed(3)} MB | cold ${String(row.coldMs).padStart(5)} ms` +
          ` | flush ${fmt(row.flush)} µs | js ${fmt(row.cpu)} µs${row.update ? ` | text change ${fmt(row.update)} µs` : ""}`);
      });
    }
  }
  console.log("hic also moves each card's native hit box per frame. slug has no DOM to keep in step.");
}

try {
  const { cdp, close } = await launchChrome();
  try {
    if (suites.includes("verify")) await verify(cdp);
    if (suites.includes("pictures")) await pictures(cdp);
    if (suites.includes("graph")) await graph(cdp);
    if (suites.includes("text")) await text(cdp);
  } finally {
    await close();
  }
  const file = args.out || "/tmp/glflip-lab-report.json";
  fs.writeFileSync(file, JSON.stringify(report, null, 2));
  console.log(`\nReport: ${file}`);
} finally {
  server.close();
  cleanup();
}
if (failed) process.exit(1);
