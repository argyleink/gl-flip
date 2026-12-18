/**
 * run-benchmarks.mjs
 * Automated Chrome DevTools Protocol (CDP) benchmark & verification suite.
 * Methodology matches docs/gpu.md: fresh documents, 16-frame warmup,
 * rotated order across sweeps, CDP Performance TaskDuration + GPU timer queries.
 */

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";

const ROOT = path.resolve(import.meta.dirname, "..");
const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const PORT_CDP = 9244;

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".ttf": "font/ttf",
  ".json": "application/json",
};

function startServer() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const cleanUrl = (req.url || "/").split("?")[0];
      const filePath = path.join(ROOT, cleanUrl === "/" ? "tests/pipeline-lab.html" : cleanUrl);
      if (!filePath.startsWith(ROOT) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        res.writeHead(404);
        res.end("Not found");
        return;
      }
      const ext = path.extname(filePath);
      res.writeHead(200, { "Content-Type": MIME[ext] || "application/octet-stream" });
      fs.createReadStream(filePath).pipe(res);
    });
    server.listen(0, "127.0.0.1", () => {
      resolve({ server, port: server.address().port });
    });
  });
}

class CdpClient {
  constructor(ws) {
    this.ws = ws;
    this.id = 1;
    this.pending = new Map();
    ws.addEventListener("message", (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { res, rej } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) rej(new Error(msg.error.message));
        else res(msg.result);
      }
    });
  }

  send(method, params = {}) {
    return new Promise((res, rej) => {
      const id = this.id++;
      this.pending.set(id, { res, rej });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async eval(expression) {
    const r = await this.send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (r.exceptionDetails) {
      throw new Error("Page exception: " + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
    }
    return r.result?.value;
  }

  async taskDurationMs() {
    const { metrics } = await this.send("Performance.getMetrics");
    const td = metrics.find((m) => m.name === "TaskDuration");
    return td ? td.value * 1000 : 0;
  }

  async loadPage(url, dpr = 1) {
    await this.send("Emulation.setDeviceMetricsOverride", {
      width: 1440,
      height: 900,
      deviceScaleFactor: dpr,
      mobile: false,
    });
    await this.send("Page.navigate", { url });
    for (let i = 0; i < 100; i++) {
      const ready = await this.eval("Boolean(window.labReady)");
      if (ready) return;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error("Page did not become ready");
  }

  async screenshot(outPath) {
    const { data } = await this.send("Page.captureScreenshot", { format: "png" });
    fs.writeFileSync(outPath, Buffer.from(data, "base64"));
  }

  close() {
    this.ws.close();
  }
}

async function launchChrome() {
  const userDir = "/tmp/glflip-pipeline-lab-cdp";
  fs.rmSync(userDir, { recursive: true, force: true });
  const proc = spawn(CHROME, [
    "--headless=new",
    `--remote-debugging-port=${PORT_CDP}`,
    `--user-data-dir=${userDir}`,
    "--window-size=1440,900",
    "--enable-features=CanvasDrawElement",
    "--enable-blink-features=CanvasDrawElement",
    "--disable-gpu-sandbox",
    "--no-first-run",
    "--no-default-browser-check",
    "about:blank",
  ], { stdio: "ignore" });

  let wsUrl = null;
  for (let i = 0; i < 80; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT_CDP}/json/list`)).json();
      const page = list.find((x) => x.type === "page");
      if (page) { wsUrl = page.webSocketDebuggerUrl; break; }
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  if (!wsUrl) { proc.kill("SIGTERM"); throw new Error("CDP port timeout"); }
  const ws = new WebSocket(wsUrl);
  await new Promise((r) => ws.addEventListener("open", r));
  const cdp = new CdpClient(ws);
  await cdp.send("Page.enable");
  await cdp.send("Performance.enable");
  return { proc, cdp };
}

function median(arr) {
  const s = [...arr].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length & 1 ? s[m] : (s[m - 1] + s[m]) * 0.5;
}

const { server, port } = await startServer();
const baseUrl = `http://127.0.0.1:${port}/tests/pipeline-lab.html`;
const { proc, cdp } = await launchChrome();

const report = {
  meta: {},
  parity: null,
  compile: null,
  shaderBench: [],
  multipassBench: [],
  textBench: [],
};

try {
  await cdp.loadPage(baseUrl, 1);
  report.meta = await cdp.eval(`(() => {
    const gl = document.createElement("canvas").getContext("webgl2");
    const dbg = gl.getExtension("WEBGL_debug_renderer_info");
    return {
      ua: navigator.userAgent,
      renderer: dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : "n/a",
      hic: "requestPaint" in HTMLCanvasElement.prototype && "texElementSubImage2D" in WebGL2RenderingContext.prototype,
      timerQuery: Boolean(gl.getExtension("EXT_disjoint_timer_query_webgl2")),
    };
  })()`);
  console.log("META:", JSON.stringify(report.meta));

  // ── Step 1: Parity & Compile Audit ──
  console.log("\n=== 1. Shader Visual Parity Check ===");
  report.parity = await cdp.eval("window.verifyShaderParity()");
  console.table(report.parity);
  const failed = report.parity.filter((r) => !r.pass);
  if (failed.length) throw new Error("Shader parity failed: " + JSON.stringify(failed));

  console.log("\n=== 2. Compile & Uniform Audit (fresh isolated page each, both orders) ===");
  await cdp.loadPage(baseUrl, 1);
  const monoFirst = await cdp.eval("window.benchCompileOne(false)");
  await cdp.loadPage(baseUrl, 1);
  const specSecond = await cdp.eval("window.benchCompileOne(true)");
  await cdp.loadPage(baseUrl, 1);
  const specThird = await cdp.eval("window.benchCompileOne(true)");
  await cdp.loadPage(baseUrl, 1);
  const monoFourth = await cdp.eval("window.benchCompileOne(false)");
  report.compile = { monoFirst, specSecond, specThird, monoFourth };
  console.log("Monolithic (1st / 4th):", {
    ms1: +monoFirst.elapsedMs.toFixed(2),
    ms2: +monoFourth.elapsedMs.toFixed(2),
    chars: monoFirst.totalChars,
    activeUniforms: monoFirst.totalActiveUniforms,
  });
  console.log("Specialized (2nd / 3rd):", {
    ms1: +specSecond.elapsedMs.toFixed(2),
    ms2: +specThird.elapsedMs.toFixed(2),
    chars: specSecond.totalChars,
    activeUniforms: specSecond.totalActiveUniforms,
  });

  // ── Step 2: Capture Visual Proof Screenshots ──
  console.log("\n=== 3. Visual Verification Screenshots ===");
  await cdp.loadPage(baseUrl, 2);
  const zoomInfo = await cdp.eval("window.renderZoomComparison()");
  await new Promise((r) => setTimeout(r, 100));
  await cdp.screenshot("/tmp/glflip-lab-slug-zoom.png");
  console.log("Saved /tmp/glflip-lab-slug-zoom.png", zoomInfo);

  // Capture Trail & Global Goo visual screenshots
  for (const eff of ["trail", "bloom", "globalGoo"]) {
    await cdp.loadPage(baseUrl, 1);
    await cdp.eval(`window.setupMultipassBench({ effect: "${eff}", n: 36 })`);
    await cdp.eval(`window._runMultipassFrames({ frames: 18, timer: false })`);
    await cdp.screenshot(`/tmp/glflip-lab-${eff}.png`);
    console.log(`Saved /tmp/glflip-lab-${eff}.png`);
  }

  // ── Step 3: Suite 1A — Monolithic vs Specialized Shaders ──
  console.log("\n=== 4. Suite 1A: Monolithic vs Specialized Shaders (2 sweeps, rotated) ===");
  const shaderCases = [
    { variant: "flat", n: 12 },
    { variant: "flat", n: 48 },
    { variant: "flat", n: 128 },
    { variant: "flat", n: 256 },
    { variant: "rich", n: 12 },
    { variant: "rich", n: 48 },
    { variant: "rich", n: 128 },
    { variant: "rich", n: 256 },
    { variant: "heavy", n: 48 },
    { variant: "heavy", n: 128 },
    { variant: "overdraw-flat", n: 24 },
    { variant: "overdraw-rich", n: 24 },
  ];

  for (const sc of shaderCases) {
    const samples = { mono: { task: [], submit: [], gpu: [] }, spec: { task: [], submit: [], gpu: [] } };
    let monoCalls = null, specCalls = null;

    // 2 sweeps in opposite order (4 samples each for tight medians)
    const orders = [[false, true], [true, false], [false, true], [true, false]];
    for (let si = 0; si < orders.length; si++) {
      for (const spec of orders[si]) {
        await cdp.loadPage(baseUrl, 1);
        await cdp.eval(`window.setupShaderBench(${JSON.stringify({ specialize: spec, variant: sc.variant, n: sc.n })})`);
        await cdp.eval("window._runShaderFrames({ frames: 16, timer: false })");

        // CPU TaskDuration pass (no timer queries)
        const td0 = await cdp.taskDurationMs();
        const rCpu = await cdp.eval("window._runShaderFrames({ frames: 60, timer: false })");
        const td1 = await cdp.taskDurationMs();

        // Separate DVFS-locked GPU timer query pass (repeat=8 keeps M4 Pro out of idle P-states)
        await cdp.eval("window._runShaderFrames({ frames: 8, timer: false, repeat: 8 })");
        const rGpu = await cdp.eval("window._runShaderFrames({ frames: 40, timer: true, repeat: 8 })");

        const bucket = spec ? samples.spec : samples.mono;
        bucket.task.push(td1 - td0);
        bucket.submit.push(rCpu.submitMs);
        bucket.gpu.push(rGpu.gpu.medianUs);

        // Count GL calls once per mode
        if (si === 0) {
          const rCalls = await cdp.eval("window._runShaderFrames({ frames: 10, timer: false, countCalls: true })");
          if (spec) specCalls = rCalls.callsPerFrame;
          else monoCalls = rCalls.callsPerFrame;
        }
      }
    }

    const row = {
      case: `${sc.variant}(${sc.n})`,
      monoTaskMs: +median(samples.mono.task).toFixed(2),
      specTaskMs: +median(samples.spec.task).toFixed(2),
      monoSubmitMs: +median(samples.mono.submit).toFixed(2),
      specSubmitMs: +median(samples.spec.submit).toFixed(2),
      monoGpuUs: +median(samples.mono.gpu).toFixed(1),
      specGpuUs: +median(samples.spec.gpu).toFixed(1),
      gpuDeltaPct: +(((median(samples.spec.gpu) - median(samples.mono.gpu)) / median(samples.mono.gpu)) * 100).toFixed(1),
      monoUniforms: monoCalls?.uniforms,
      specUniforms: specCalls?.uniforms,
      monoTexBinds: monoCalls?.bindTexture,
      specTexBinds: specCalls?.bindTexture,
    };
    report.shaderBench.push(row);
    console.log(JSON.stringify(row));
  }

  // ── Step 4: Suite 1B & 3 — Sequential Multi-Pass FBOs / mini-gl Graph ──
  console.log("\n=== 5. Suite 1B & 3: Multi-Pass Sequential FBOs & mini-gl Effects ===");
  const mpCases = [
    { dpr: 1, effect: "chain", passes: 0, n: 48 },
    { dpr: 1, effect: "chain", passes: 1, n: 48 },
    { dpr: 1, effect: "chain", passes: 2, n: 48 },
    { dpr: 1, effect: "chain", passes: 3, n: 48 },
    { dpr: 1, effect: "chain", passes: 4, n: 48 },
    { dpr: 2, effect: "chain", passes: 0, n: 48 },
    { dpr: 2, effect: "chain", passes: 1, n: 48 },
    { dpr: 2, effect: "chain", passes: 2, n: 48 },
    { dpr: 2, effect: "chain", passes: 3, n: 48 },
    { dpr: 2, effect: "chain", passes: 4, n: 48 },
    { dpr: 1, effect: "trail", passes: 1, n: 48 },
    { dpr: 2, effect: "trail", passes: 1, n: 48 },
    { dpr: 1, effect: "bloom", passes: 4, n: 48 },
    { dpr: 2, effect: "bloom", passes: 4, n: 48 },
    { dpr: 1, effect: "pairwiseGoo", passes: 0, n: 48 },
    { dpr: 1, effect: "globalGoo", passes: 3, n: 48 },
    { dpr: 1, effect: "pairwiseGoo", passes: 0, n: 96 },
    { dpr: 1, effect: "globalGoo", passes: 3, n: 96 },
  ];

  for (const mc of mpCases) {
    const taskArr = [], submitArr = [], gpuArr = [];
    let vramMB = 0, dims = "";
    for (let s = 0; s < 3; s++) {
      await cdp.loadPage(baseUrl, mc.dpr);
      await cdp.eval(`window.setupMultipassBench(${JSON.stringify({ effect: mc.effect, passes: mc.passes, n: mc.n })})`);
      await cdp.eval("window._runMultipassFrames({ frames: 16, timer: false })");
      const td0 = await cdp.taskDurationMs();
      const rCpu = await cdp.eval("window._runMultipassFrames({ frames: 60, timer: false })");
      const td1 = await cdp.taskDurationMs();
      // DVFS-locked GPU timer pass (repeat=6 keeps M4 Pro at active clock)
      await cdp.eval("window._runMultipassFrames({ frames: 8, timer: false, repeat: 6 })");
      const rGpu = await cdp.eval("window._runMultipassFrames({ frames: 40, timer: true, repeat: 6 })");
      taskArr.push(td1 - td0);
      submitArr.push(rCpu.submitMs);
      gpuArr.push(rGpu.gpu.medianUs);
      vramMB = rCpu.fboVramMB;
      dims = `${rCpu.pxW}x${rCpu.pxH}`;
    }
    const row = {
      case: `${mc.effect}(p=${mc.passes},n=${mc.n})@${mc.dpr}x`,
      dims,
      fboVramMB: vramMB,
      taskMs: +median(taskArr).toFixed(2),
      submitMs: +median(submitArr).toFixed(2),
      gpuUs: +median(gpuArr).toFixed(1),
    };
    report.multipassBench.push(row);
    console.log(JSON.stringify(row));
  }

  // ── Step 5: Suite 2 — Slug + TtfParser vs Tier 2 DOM Raster vs Tier 1 HIC ──
  console.log("\n=== 6. Suite 2: Slug Vector Cards vs Tier 2 DOM Raster vs Tier 1 HTML-in-Canvas ===");
  const textCases = [
    { n: 12, dynamicText: false },
    { n: 48, dynamicText: false },
    { n: 128, dynamicText: false },
    { n: 256, dynamicText: false },
    { n: 48, dynamicText: true },
  ];
  const backends = ["tier2-raster", "tier1-hic", "slug"];

  for (const tc of textCases) {
    for (const backend of backends) {
      const coldArr = [], taskArr = [], submitArr = [], updateArr = [], gpuArr = [];
      let vramMB = 0, drawsPerFrame = 0, extra = {};
      for (let s = 0; s < 3; s++) {
        await cdp.loadPage(baseUrl, 1);
        const setupRes = await cdp.eval(`window.setupTextCardBench(${JSON.stringify({ backend, n: tc.n, dynamicText: tc.dynamicText })})`);
        await cdp.eval("window._runTextFrames({ frames: 16, timer: false })");
        const td0 = await cdp.taskDurationMs();
        const rCpu = await cdp.eval("window._runTextFrames({ frames: 60, timer: false })");
        const td1 = await cdp.taskDurationMs();
        await cdp.eval("window._runTextFrames({ frames: 8, timer: false, repeat: 8 })");
        const rGpu = await cdp.eval("window._runTextFrames({ frames: 40, timer: true, repeat: 8 })");
        coldArr.push(setupRes.coldUploadMs);
        taskArr.push(td1 - td0);
        submitArr.push(rCpu.submitMs);
        updateArr.push(rCpu.updateMs);
        gpuArr.push(rGpu.gpu.medianUs);
        vramMB = rCpu.vramMB;
        drawsPerFrame = rCpu.drawsPerFrame;
        if (backend === "slug") extra = { glyphs: rCpu.glyphCount, atlasVramKB: rCpu.atlasVramKB, fontParseMs: rCpu.fontParseMs, atlasPackMs: rCpu.atlasPackMs };
      }
      const row = {
        case: `${backend}(n=${tc.n}${tc.dynamicText ? ",dyn" : ""})`,
        draws: drawsPerFrame,
        coldUploadMs: +median(coldArr).toFixed(2),
        vramMB,
        updateMs: +median(updateArr).toFixed(2),
        submitMs: +median(submitArr).toFixed(2),
        taskMs: +median(taskArr).toFixed(2),
        gpuUs: +median(gpuArr).toFixed(1),
        ...extra,
      };
      report.textBench.push(row);
      console.log(JSON.stringify(row));
    }
  }

  fs.writeFileSync("/tmp/glflip-lab-report.json", JSON.stringify(report, null, 2));
  console.log("\nFull report saved to /tmp/glflip-lab-report.json");
} finally {
  cdp.close();
  proc.kill("SIGTERM");
  server.close();
}
