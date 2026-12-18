// Shared plumbing for the benchmark runners: a static server that can mount
// other git refs next to the working tree, and a minimal CDP client.
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, execSync } from "node:child_process";

export const ROOT = path.resolve(import.meta.dirname, "..");
const CHROME = process.env.CHROME_BIN || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".ttf": "font/ttf",
  ".json": "application/json",
  ".mp4": "video/mp4",
  ".webp": "image/webp",
};

const temps = [];

/** Checks a git ref out into a temp dir so a page can load it beside the working tree. */
export function extractRef(ref) {
  const sha = execSync(`git rev-parse --short ${ref}`, { cwd: ROOT }).toString().trim();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `glflip-${sha}-`));
  execSync(`git archive ${ref} src playground tests | tar -x -C "${dir}"`, { cwd: ROOT });
  temps.push(dir);
  return { dir, sha };
}

/**
 * Serves the working tree at / and each mount at /<name>/.
 * Responses are cross-origin isolated, which gives the page 5 µs timers
 * instead of Chrome's default 100 µs.
 */
export function startServer(mounts = {}) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const clean = decodeURIComponent((req.url || "/").split("?")[0]);
      const [, first, ...rest] = clean.split("/");
      const root = mounts[first] || ROOT;
      const rel = mounts[first] ? rest.join("/") : clean.slice(1);
      const file = path.join(root, rel);
      if (!file.startsWith(root) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
        res.writeHead(404);
        res.end("Not found");
        return;
      }
      res.writeHead(200, {
        "Content-Type": MIME[path.extname(file)] || "application/octet-stream",
        "Cross-Origin-Opener-Policy": "same-origin",
        "Cross-Origin-Embedder-Policy": "require-corp",
        "Cross-Origin-Resource-Policy": "same-origin",
        "Cache-Control": "no-store",
      });
      fs.createReadStream(file).pipe(res);
    });
    server.listen(0, "127.0.0.1", () => resolve({ server, origin: `http://127.0.0.1:${server.address().port}` }));
  });
}

export class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.id = 1;
    this.pending = new Map();
    this.errors = [];
    ws.addEventListener("message", (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { res, rej } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) rej(new Error(msg.error.message));
        else res(msg.result);
      } else if (msg.method === "Runtime.exceptionThrown") {
        const d = msg.params.exceptionDetails;
        this.errors.push(d.exception?.description || d.text);
      } else if (msg.method === "Runtime.consoleAPICalled" && msg.params.type === "error") {
        this.errors.push(msg.params.args.map((a) => a.value ?? a.description).join(" "));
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
    const r = await this.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) {
      throw new Error("Page exception: " + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
    }
    return r.result?.value;
  }

  async taskMs() {
    const { metrics } = await this.send("Performance.getMetrics");
    return metrics.find((m) => m.name === "TaskDuration").value * 1000;
  }

  async load(url, { dpr = 1, ready = "Boolean(window.labReady)", timeoutMs = 15000 } = {}) {
    await this.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: dpr, mobile: false });
    this.errors.length = 0;
    await this.send("Page.navigate", { url });
    const t0 = Date.now();
    while (Date.now() - t0 < timeoutMs) {
      try {
        if (await this.eval(ready)) return;
      } catch { /* document is still swapping */ }
      await sleep(40);
    }
    throw new Error(`Page did not become ready: ${url}\n${this.errors.join("\n")}`);
  }

  async screenshot(file) {
    const { data } = await this.send("Page.captureScreenshot", { format: "png" });
    fs.writeFileSync(file, Buffer.from(data, "base64"));
  }
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function launchChrome({ port = 9244, htmlInCanvas = true } = {}) {
  const userDir = fs.mkdtempSync(path.join(os.tmpdir(), "glflip-chrome-"));
  temps.push(userDir);
  const proc = spawn(CHROME, [
    "--headless=new",
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${userDir}`,
    "--window-size=1440,900",
    ...(htmlInCanvas
      ? ["--enable-features=CanvasDrawElement", "--enable-blink-features=CanvasDrawElement"]
      : ["--disable-features=CanvasDrawElement", "--disable-blink-features=CanvasDrawElement"]),
    "--disable-gpu-sandbox",
    "--no-first-run",
    "--no-default-browser-check",
    "about:blank",
  ], { stdio: "ignore" });

  let wsUrl = null;
  for (let i = 0; i < 100 && !wsUrl; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      wsUrl = list.find((x) => x.type === "page")?.webSocketDebuggerUrl;
    } catch { /* not listening yet */ }
    if (!wsUrl) await sleep(100);
  }
  if (!wsUrl) {
    proc.kill("SIGTERM");
    throw new Error("Chrome did not open a debugging port");
  }
  const ws = new WebSocket(wsUrl);
  await new Promise((r) => ws.addEventListener("open", r));
  const cdp = new Cdp(ws);
  await cdp.send("Page.enable");
  await cdp.send("Runtime.enable");
  await cdp.send("Performance.enable");
  const close = async () => {
    ws.close();
    proc.kill("SIGTERM");
    await new Promise((r) => proc.once("exit", r));
  };
  return { cdp, close };
}

export function cleanup() {
  for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}

export function median(values) {
  const s = [...values].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length & 1 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** Median with the full spread, so a reader can see whether two builds overlap. */
export function summarize(values) {
  return { med: median(values), min: Math.min(...values), max: Math.max(...values), n: values.length };
}

/**
 * Compares two sample sets. `clear` is true only when the ranges do not
 * overlap at all, which is the bar for calling a difference real here.
 */
export function compare(a, b) {
  const A = summarize(a);
  const B = summarize(b);
  return { a: A, b: B, deltaPct: (B.med - A.med) / A.med * 100, clear: B.max < A.min || B.min > A.max };
}
