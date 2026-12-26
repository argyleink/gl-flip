// Drives tests/graph-hook.js: attachGraph() on real flights in Chrome, both tiers.
//
//   node tests/run-graph.mjs
//   node tests/run-graph.mjs --only=trail --verbose
import { startServer, launchChrome, cleanup, sleep } from "./lab-harness.mjs";

const args = Object.fromEntries(process.argv.slice(2).map((a) => a.replace(/^--/, "").split("=")));
const { server, origin } = await startServer();
let failed = 0;
const report = (tier, name, r) => {
  if (!r.ok) failed++;
  console.log(`${r.ok ? "ok  " : "FAIL"} ${tier} ${name}${!r.ok || "verbose" in args ? ` ${JSON.stringify(r)}` : r.frames ? ` (${r.frames} frames to fade)` : ""}`);
};
try {
  for (const hic of [true, false]) {
    const { cdp, close } = await launchChrome({ port: 9263, htmlInCanvas: hic });
    try {
      for (const dpr of [1, 2]) {
        await cdp.load(`${origin}/tests/graph-hook.html?hic=${hic ? 1 : 0}`, { dpr });
        const { tier, results } = await cdp.eval(`verifyHook(${JSON.stringify(args.only)})`);
        const label = `${tier.slice(0, 6)} @${dpr}x`;
        for (const [name, r] of Object.entries(results)) report(label, name, r);
        if (args.only && !"resize".includes(args.only)) continue;
        await cdp.eval("hookLog.probe = true, resizeStart()");
        for (const width of [1100, 700, 390]) {
          await sleep(90);
          await cdp.send("Emulation.setDeviceMetricsOverride", { width, height: 844, deviceScaleFactor: dpr, mobile: false });
        }
        await sleep(60);
        report(label, "resize in flight", await cdp.eval("resizeEnd()"));
        // Pixels cannot be read back between frames, so compare the page with and without the glass
        for (const [name, run] of [["dispose in flight", "disposeInFlight()"], ["dispose on landing", "disposeOnLanding()"]]) {
          const home = await cdp.eval(run);
          await sleep(200);
          const shot = async () => (await cdp.send("Page.captureScreenshot", { format: "png" })).data;
          const after = await shot();
          await cdp.eval("void (flip.glass.canvas.style.visibility = 'hidden')");
          const clear = after === await shot();
          await cdp.eval("void (flip.glass.canvas.style.visibility = '')");
          report(label, name, { home, clear, ok: home && clear });
        }
        report(label, "lost context with two GlFlips", await cdp.eval("loseWithTwo()"));
        for (const e of cdp.errors) report(label, "page error", { ok: false, e });
      }
      // No WebGL: the page still gets a function back, and its build never runs
      await cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: "HTMLCanvasElement.prototype.getContext = () => null;" });
      await cdp.load(`${origin}/tests/ab-lab.html`);
      report("Tier 3", "nothing is built", await cdp.eval(`(async () => {
        const { createGlFlip } = await import("/src/index.js");
        let built = false;
        const detach = createGlFlip().attachGraph(() => { built = true; });
        detach();
        return { ok: !built };
      })()`));
    } finally {
      await close();
    }
  }
} finally {
  server.close();
  cleanup();
}
console.log(failed ? `${failed} failed` : "All checks pass");
process.exitCode = failed ? 1 : 0;
