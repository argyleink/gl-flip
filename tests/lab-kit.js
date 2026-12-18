// Shared by the lab pages: synthetic snapshots and one way of timing a draw.
export const frame = () => new Promise(requestAnimationFrame);
export const now = () => performance.now();

export function median(values) {
  const s = [...values].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length & 1 ? s[m] : (s[m - 1] + s[m]) / 2;
}

export const SHADOW = { r: 0, g: 0, b: 0, a: 0.14, ox: 0, oy: 6, blur: 14, spread: 0, pad: 29 };

/** A body that holds still: what renderItems() reads from a spring, with nothing to step. */
export const fixed = (rect, o = {}) => ({
  current: rect,
  velocity: { vx: o.vx || 0, vy: o.vy || 0 },
  mix: { value: o.mix ?? 1 },
  effect: o.effect ?? 1,
});

/** `count` texEntry objects, each with a distinct from and to snapshot. */
export function makeTextures(gl, count, tw, th) {
  const c = document.createElement("canvas");
  c.width = tw;
  c.height = th;
  const ctx = c.getContext("2d");
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
  const slot = (i, hue) => {
    ctx.clearRect(0, 0, tw, th);
    ctx.fillStyle = `hsl(${(i * 47 + hue) % 360} 70% 88%)`;
    ctx.fillRect(0, 0, tw, th);
    ctx.fillStyle = "#111";
    ctx.font = `600 ${Math.round(th / 4)}px sans-serif`;
    ctx.fillText(`Card ${i + 1}`, tw / 12, th / 2.4);
    ctx.fillStyle = "#555";
    ctx.fillRect(tw / 12, th * 0.62, tw * 0.6, Math.max(2, th / 14));
    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    for (const p of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, p, gl.LINEAR);
    for (const p of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, p, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, c);
    return { texture, w: tw, h: th, bytes: tw * th * 4 };
  };
  return Array.from({ length: count }, (_, i) => ({ texFrom: slot(i, 140), texTo: slot(i, 0) }));
}

/**
 * Three ways to time `render()`, each returning a median over `frames`
 * animation frames with `repeat` renders inside each timed window.
 * `advance()` moves the scene on one frame and is never timed.
 */
export function meter(gl, render, advance) {
  const pixel = new Uint8Array(4);
  const sync = () => {
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
  };
  const timer = gl.getExtension("EXT_disjoint_timer_query_webgl2");
  return {
    /** One render per frame. The runner reads the browser's TaskDuration around this. */
    async idle(frames) {
      for (let i = 0; i < frames; i++) { await frame(); advance(); render(); }
    },

    /** JS time inside render(), in µs per call. */
    async cpu(frames, repeat) {
      const per = [];
      for (let i = 0; i < frames; i++) {
        await frame();
        advance();
        const t = now();
        for (let r = 0; r < repeat; r++) render();
        per.push((now() - t) * 1000 / repeat);
      }
      return median(per);
    },

    /**
     * Wall time from render() to finished pixels, in µs per call. readPixels()
     * cannot return until the GPU has executed every queued draw, so this
     * covers JS, the command buffer, the GPU process and the GPU.
     */
    async flush(frames, repeat) {
      const per = [];
      for (let i = 0; i < frames; i++) {
        await frame();
        advance();
        sync();
        const t = now();
        for (let r = 0; r < repeat; r++) render();
        sync();
        per.push((now() - t) * 1000 / repeat);
      }
      return median(per);
    },

    /** GPU time from EXT_disjoint_timer_query_webgl2, in µs per call, or null without it. */
    async gpu(frames, repeat) {
      if (!timer) return null;
      const queries = [];
      for (let i = 0; i < frames; i++) {
        await frame();
        advance();
        const q = gl.createQuery();
        gl.beginQuery(timer.TIME_ELAPSED_EXT, q);
        for (let r = 0; r < repeat; r++) render();
        gl.endQuery(timer.TIME_ELAPSED_EXT);
        queries.push(q);
      }
      for (let i = 0; i < 240 && !gl.getQueryParameter(queries.at(-1), gl.QUERY_RESULT_AVAILABLE); i++) await frame();
      const per = [];
      for (const q of queries) {
        if (gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE)) per.push(gl.getQueryParameter(q, gl.QUERY_RESULT) / 1000 / repeat);
        gl.deleteQuery(q);
      }
      return per.length ? median(per) : null;
    },
  };
}
