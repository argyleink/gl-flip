// Test-only, flat, equally sized snapshots. No production backend selection.
import { GlassLayer } from "../src/core/GlassLayer.js";
import { Parking } from "../src/core/Parking.js";
import { SpringRect } from "../src/core/Physics.js";

const w = 72;
const h = 40;
const frame = () => new Promise(requestAnimationFrame);
const now = () => performance.now();
const start = now();
const args = new URLSearchParams(location.search);
const form = document.querySelector("form");
const output = document.querySelector("output");
const button = document.querySelector("#run");
for (const select of form.querySelectorAll("select")) {
  if ([...select.options].some((option) => option.value === args.get(select.name)))
    select.value = args.get(select.name);
}
const mode = form.elements.mode.value;
const n = Number(form.elements.n.value);
const live = args.has("live");
form.elements.live.checked = live;
form.onchange = () => {
  button.disabled = true;
  output.textContent = "Load the new settings before running.";
};

const cssW = innerWidth;
const cssH = innerHeight;
const dpr = Math.min(devicePixelRatio, 2);
const tw = Math.ceil(w * dpr);
const th = Math.ceil(h * dpr);
const items = Array.from({ length: n }, (_, i) => {
  const el = document.createElement("button");
  el.className = "card";
  el.textContent = i + 1;
  const x = 10 + (i % 16) * 80,
    y = 6 + Math.floor(i / 16) * 50;
  el.style.left = x + "px";
  el.style.top = y + "px";
  el.style.background = "hsl(" + i * 137 + " 80% 32%)";
  document.body.append(el);
  return {
    el,
    x,
    y,
    parked: true,
    zIndex: 1,
    spring: new SpringRect({ x, y, w, h, radius: 8 }),
    vertexEffect: "none",
    fragmentEffect: "none",
  };
});
// Identical input for both batches: CSS rectangle, radius, image index and clip scale.
const data = new Float32Array(n * 8);
function fill() {
  for (let i = 0, j = 0; i < n; i++) {
    const r = items[i].spring.current;
    data[j++] = r.x;
    data[j++] = r.y;
    data[j++] = r.w;
    data[j++] = r.h;
    data[j++] = r.radius;
    data[j++] = i;
    data[j++] = 2 / cssW;
    data[j++] = 2 / cssH;
  }
}
async function gpu(canvas) {
  if (!navigator.gpu) throw Error("WebGPU unavailable. Use HTTPS or localhost in a supported browser.");
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: "high-performance" });
  if (!adapter || adapter.info?.isFallbackAdapter) throw Error("No hardware WebGPU");
  const device = await adapter.requestDevice();
  const { queue } = device;
  if (!queue.drawElementImageToTexture) throw Error("Missing drawElementImageToTexture");
  device.onuncapturederror = (e) => fail(e.error);
  device.lost.then((info) => fail(Error(info.message || "WebGPU device lost")));
  const context = canvas.getContext("webgpu");
  const format = navigator.gpu.getPreferredCanvasFormat();
  context.configure({ device, format, alphaMode: "premultiplied" });
  const module = device.createShaderModule({
    code: `
    struct Item { rect: vec4f, info: vec4f }
    struct Out {
      @builtin(position) pos: vec4f,
      @location(0) uv: vec2f,
      @location(1) @interpolate(flat) size: vec2f,
      @location(2) @interpolate(flat) info: vec2f,
    }

    @group(0) @binding(0) var<storage, read> items: array<Item>;
    @group(0) @binding(1) var samp: sampler;
    @group(0) @binding(2) var images: texture_2d_array<f32>;

    @vertex fn vs(@builtin(vertex_index) index: u32, @builtin(instance_index) i: u32) -> Out {
      let uv = vec2f(f32(index & 1u), f32(index >> 1u));
      let item = items[i];
      let xy = (item.rect.xy + uv * item.rect.zw) * item.info.zw - 1.;
      return Out(vec4f(xy.x, -xy.y, 0., 1.), uv, item.rect.zw, item.info.xy);
    }

    @fragment fn fs(i: Out) -> @location(0) vec4f {
      let radius = i.info.x;
      let q = abs((i.uv - 0.5) * i.size) - i.size * 0.5 + radius;
      let d = min(max(q.x, q.y), 0.) + length(max(q, vec2f(0.))) - radius;
      let aa = max(fwidth(d) * 0.65, 0.25);
      let c = textureSample(images, samp, i.uv, i32(i.info.y)) * (1. - smoothstep(-aa, aa, d));
      if (c.a <= 0.001) { discard; }
      return c;
    }
  `,
  });
  const blend = { srcFactor: "one", dstFactor: "one-minus-src-alpha" };
  const pipeline = await device.createRenderPipelineAsync({
    layout: "auto",
    vertex: { module },
    fragment: { module, targets: [{ format, blend: { color: blend, alpha: blend } }] },
    primitive: { topology: "triangle-strip" },
  });
  const texture = device.createTexture({
    size: [tw, th, n],
    format: "rgba8unorm",
    usage: GPUTextureUsage.COPY_DST | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT,
  });
  const buf = device.createBuffer({
    size: data.byteLength,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
  });
  const group = device.createBindGroup({
    layout: pipeline.getBindGroupLayout(0),
    entries: [
      { binding: 0, resource: { buffer: buf } },
      { binding: 1, resource: device.createSampler({ minFilter: "linear", magFilter: "linear" }) },
      { binding: 2, resource: texture.createView({ dimension: "2d-array" }) },
    ],
  });
  return {
    upload(el, i) {
      queue.drawElementImageToTexture(
        { source: el },
        { texture, origin: [0, 0, i], size: [tw, th], premultipliedAlpha: true },
      );
    },
    draw() {
      fill();
      queue.writeBuffer(buf, 0, data);
      const enc = device.createCommandEncoder();
      const pass = enc.beginRenderPass({
        colorAttachments: [{ view: context.getCurrentTexture().createView(), loadOp: "clear", storeOp: "store" }],
      });
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, group);
      pass.draw(4, n);
      pass.end();
      queue.submit([enc.finish()]);
    },
  };
}
// One cell per drawable, uploaded directly. Clamp linear filtering to the cell's texel centers.
function atlas(gl) {
  const cols = Math.ceil(Math.sqrt(n)),
    rows = Math.ceil(n / cols);
  const tex = gl.createTexture();
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, tw * cols, th * rows);
  for (const p of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, p, gl.LINEAR);
  const prog = gl.createProgram();
  for (const [type, code] of [
    [
      gl.VERTEX_SHADER,
      `
      layout(location=0) in vec4 rect;
      layout(location=1) in vec4 info;
      out vec2 uv;
      flat out vec4 meta;
      void main() {
        uv = vec2(gl_VertexID & 1, gl_VertexID >> 1);
        vec2 xy = (rect.xy + uv * rect.zw) * info.zw - 1.;
        gl_Position = vec4(xy.x, -xy.y, 0, 1);
        meta = vec4(rect.zw, info.xy);
      }`,
    ],
    [
      gl.FRAGMENT_SHADER,
      `
      precision highp float;
      in vec2 uv;
      flat in vec4 meta;
      uniform sampler2D images;
      out vec4 frag;
      void main() {
        vec2 q = abs((uv - 0.5) * meta.xy) - meta.xy * 0.5 + meta.z;
        float d = min(max(q.x, q.y), 0.) + length(max(q, 0.)) - meta.z;
        float aa = max(fwidth(d) * 0.65, 0.25);
        vec2 inset = vec2(0.5) / vec2(${tw}., ${th}.);
        vec2 cell = vec2(mod(meta.w, ${cols}.), floor(meta.w / ${cols}.));
        vec2 coord = (cell + clamp(uv, inset, 1. - inset)) / vec2(${cols}., ${rows}.);
        frag = texture(images, coord) * (1. - smoothstep(-aa, aa, d));
        if (frag.a <= 0.001) discard;
      }`,
    ],
  ]) {
    const s = gl.createShader(type);
    gl.shaderSource(s, "#version 300 es\n" + code);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(s));
    gl.attachShader(prog, s);
  }
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(prog));
  const vao = gl.createVertexArray(),
    buf = gl.createBuffer();
  gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, data.byteLength, gl.STREAM_DRAW);
  for (let i = 0; i < 2; i++) {
    gl.enableVertexAttribArray(i);
    gl.vertexAttribPointer(i, 4, gl.FLOAT, false, 32, i * 16);
    gl.vertexAttribDivisor(i, 1);
  }
  return {
    upload(el, i) {
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texElementSubImage2D(gl.TEXTURE_2D, 0, (i % cols) * tw, Math.floor(i / cols) * th, el, {
        width: tw,
        height: th,
      });
    },
    draw() {
      fill();
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.useProgram(prog);
      gl.bindVertexArray(vao);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, data);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, n);
    },
  };
}
async function boot() {
  if (!("requestPaint" in HTMLCanvasElement.prototype)) throw Error("Requires HTML-in-Canvas.");
  // Include the 115px flight and spring overshoot. Clipped cards skew GPU timings.
  const bottom = document.querySelector("footer").getBoundingClientRect().top;
  if (items.some(({ x, y }) => x + w + 125 > cssW || y + h > bottom)) {
    throw Error("Use a 1440 × 900 viewport or load fewer cards.");
  }
  // Reuse GlFlip's hit policy without creating a second GPU context.
  let glass;
  if (mode === "gpu") {
    const canvas = document.createElement("canvas");
    document.body.append(canvas);
    canvas.width = Math.round(cssW * dpr);
    canvas.height = Math.round(cssH * dpr);
    const { _syncHit, _syncGeometryXYWH } = GlassLayer.prototype;
    glass = { canvas, _cssRect: { left: 0, top: 0 }, _syncHit, _syncGeometryXYWH };
  } else {
    glass = new GlassLayer();
    if (!glass.gl?.texElementSubImage2D) throw Error("Requires WebGL2 with HTML-in-Canvas.");
  }
  const { canvas, gl } = glass;
  const backend =
    mode === "gpu"
      ? await gpu(canvas)
      : mode === "atlas"
        ? atlas(gl)
        : {
            upload(el, i) {
              if (!glass.pool.uploadParked(el)) throw Error("GlFlip could not upload the card");
              items[i].texEntry = glass.pool.entries.get(el);
            },
            draw() {
              glass.renderItems(items, 0, 0);
            },
          };
  const setup = now() - start;
  glass.parking = new Parking(canvas);
  const rejected = glass.parking.parkMany(items.map((t) => t.el));
  if (rejected.size) throw Error("Parking rejected " + rejected.size + " cards");
  await new Promise((resolve) => {
    canvas.onpaint = () => {
      canvas.onpaint = null;
      resolve();
    };
    canvas.requestPaint();
  });
  const uploadStart = now();
  items.forEach(({ el }, i) => backend.upload(el, i));
  const upload = now() - uploadStart;
  function draw() {
    backend.draw();
    if (mode === "stock") return;
    for (const item of items) {
      const r = item.spring.current;
      glass._syncHit(item, r.x, r.y, r.w, r.h);
    }
  }
  const check = () => {
    if (gl && gl.getError()) throw Error("WebGL error");
    if (window.fail) throw Error(window.fail);
  };
  draw();
  await frame();
  await frame();
  check();
  window.hits = () =>
    items.filter(({ el, spring }) => {
      const r = spring.current;
      return document.elementFromPoint(r.x + w / 2, r.y + h / 2) === el;
    }).length;
  // Measure rAF intervals and CPU submission separately. Do not wait for the
  // GPU inside the frame loop. Browser task time needs an external CDP sample.
  window.run = async (frames = 60) => {
    const times = [];
    let submit = 0,
      step = 0,
      refresh = 0;
    for (let j = 0; j <= frames; j++) {
      times.push(await frame());
      if (j === frames) break;
      const t = now();
      if (!(j % 16)) for (const item of items) item.spring.x.retarget(item.x + (j % 32 === 0 ? 115 : 0));
      for (const item of items) item.spring.step(1 / 60);
      const s = now();
      if (live) backend.upload(items[j % n].el, j % n);
      const u = now();
      draw();
      step += s - t;
      refresh += u - s;
      submit += now() - u;
    }
    const intervals = times
      .slice(1)
      .map((t, i) => t - times[i])
      .sort((a, b) => a - b);
    return {
      setup,
      upload,
      submit,
      step,
      refresh,
      p95: intervals[Math.ceil(frames * 0.95) - 1],
      late: intervals.filter((i) => i > 25).length,
    };
  };
  window.check = check;
  if (window.hits() !== n) throw Error("Hit check failed. Use a 1440 × 900 viewport.");
  button.onclick = async () => {
    try {
      button.disabled = true;
      output.textContent = "Warming up…";
      await window.run(16);
      output.textContent = "Measuring…";
      const result = await window.run(60);
      check();
      const draws = mode === "stock" ? n : 1;
      output.textContent = [
        mode,
        `${n} ${n === 1 ? "card" : "cards"}`,
        `${draws} ${draws === 1 ? "draw" : "draws"}/frame`,
        `${result.submit.toFixed(2)} ms total CPU submission with hit updates`,
        `${result.p95.toFixed(2)} ms p95 interval`,
        `${result.late} over 25 ms`,
      ].join(" · ");
      console.table(result);
      button.disabled = false;
    } catch (error) {
      fail(error);
    }
  };
  output.textContent = `Ready: ${n} hit targets checked. Keep the viewport fixed during the run.`;
  window.ready = true;
  button.disabled = false;
}
function fail(error) {
  window.fail = error.message;
  output.textContent = error.message;
  button.disabled = true;
}
boot().catch(fail);
