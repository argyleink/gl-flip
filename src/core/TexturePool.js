/**
 * TexturePool.js
 * High-performance LRU VRAM texture cache with:
 * - Persistent scratch <canvas> & reusable copy FBO
 * - Premultiplied alpha uploads + full-bleed background (analytical SDF handles border-radius in GLSL)
 * - Exact DOM Range text-node measurement so typography matches live DOM on settle
 * - Never loses inner elements when root is hidden via opacity: 0
 */

export class TexturePool {
  constructor(gl, canvas, { maxBytes = 128 * 1024 * 1024 } = {}) {
    this.gl = gl;
    this.canvas = canvas;
    this.maxBytes = maxBytes;
    this.totalBytes = 0;

    this._scratchCanvas = document.createElement("canvas");
    this._scratchCtx = this._scratchCanvas.getContext("2d");
    this._copyFbo = gl.createFramebuffer();
    this._textRange = document.createRange();

    // Ensure premultiplied alpha uploads match premultiplied WebGL blending
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);

    this.entries = new Map();
    this.supportsHtmlInCanvas =
      Boolean(gl && canvas && "texElementSubImage2D" in gl && "requestPaint" in canvas);

    this._resizeObserver = new ResizeObserver((items) => {
      for (const item of items) this.markDirty(item.target);
    });

// Per-element MutationObserver created in register() so unregister() leaks zero DOM refs

    this._intersectionObserver = new IntersectionObserver(
      (items) => {
        for (const item of items) {
          if (item.isIntersecting) this._schedulePrewarm(item.target);
        }
      },
      { rootMargin: "200px" }
    );
  }

  _createSlot() {
    const gl = this.gl;
    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texImage2D(
      gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE,
      new Uint8Array([0, 0, 0, 0])
    );
    return { texture, w: 1, h: 1, bytes: 4 };
  }

  register(el) {
    if (this.entries.has(el)) return this.entries.get(el);
    const mo = new MutationObserver(() => this.markDirty(el));
    mo.observe(el, {
      attributes: true,
      attributeFilter: ["class", "data-gl-grad", "data-state"],
      childList: true,
      subtree: true,
      characterData: true,
    });
    const entry = {
      texFrom: this._createSlot(),
      texTo: this._createSlot(),
      dirty: true,
      lastUsed: performance.now(),
      mo,
    };
    this.entries.set(el, entry);
    this.totalBytes += 8;
    this._resizeObserver.observe(el);
    this._intersectionObserver.observe(el);
    return entry;
  }

  unregister(el) {
    const entry = this.entries.get(el);
    if (!entry) return;
    this._resizeObserver.unobserve(el);
    this._intersectionObserver.unobserve(el);
    if (entry.mo) entry.mo.disconnect();
    this.gl.deleteTexture(entry.texFrom.texture);
    this.gl.deleteTexture(entry.texTo.texture);
    this.totalBytes -= entry.texFrom.bytes + entry.texTo.bytes;
    this.entries.delete(el);
  }

  markDirty(el) {
    const entry = this.entries.get(el);
    if (entry) entry.dirty = true;
  }

  /**
   * Copies current `texTo` into `texFrom` cleanly using the persistent GPU FBO
   * so `texFrom` ALWAYS holds a valid snapshot and never swaps in a stale/empty slot.
   */
  snapshotToFrom(el) {
    const entry = this.register(el);
    if (entry.texTo.w > 1) {
      this._copySlot(entry.texTo, entry.texFrom);
    }
    entry.lastUsed = performance.now();
  }

  _schedulePrewarm(el) {
    const run = () => {
      const entry = this.entries.get(el);
      if (entry && entry.dirty) this.upload(el);
    };
    if ("requestIdleCallback" in window) {
      requestIdleCallback(run, { timeout: 400 });
    } else {
      setTimeout(run, 16);
    }
  }

  upload(el, { force = false } = {}) {
    const entry = this.register(el);
    entry.lastUsed = performance.now();
    if (!entry.dirty && !force && entry.texTo.w > 1) return entry;

    const slot = entry.texTo;
    const gl = this.gl;

    // HTML-in-Canvas can only snapshot `drawable` descendants of this canvas
    // (WICG explainer: it throws for anything else). The fixed glass layer has no
    // children, so page elements always take the raster path; live interactive
    // content goes through DrawableSurface instead.
    if (this.supportsHtmlInCanvas && el.hasAttribute("drawable") && el.parentElement?.closest("canvas") === this.canvas) {
      const { width, height } = this.canvas.getElementImageDefaultSize(el);
      const w = Math.max(1, Math.ceil(width));
      const h = Math.max(1, Math.ceil(height));
      gl.bindTexture(gl.TEXTURE_2D, slot.texture);
      if (slot.w !== w || slot.h !== h) {
        this._updateSlotBytes(slot, w, h);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      }
      gl.texElementSubImage2D(gl.TEXTURE_2D, 0, 0, 0, el, { width: w, height: h });
      this._tier1Uploads = (this._tier1Uploads || 0) + 1;
    } else if (
      el instanceof HTMLImageElement ||
      el instanceof HTMLVideoElement ||
      el instanceof HTMLCanvasElement
    ) {
      const w = el.naturalWidth || el.videoWidth || el.width || 1;
      const h = el.naturalHeight || el.videoHeight || el.height || 1;
      this._updateSlotBytes(slot, w, h);
      gl.bindTexture(gl.TEXTURE_2D, slot.texture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, el);
    } else {
      const bitmap = this._rasterizeDomCard(el);
      gl.bindTexture(gl.TEXTURE_2D, slot.texture);
      if (slot.w === bitmap.width && slot.h === bitmap.height) {
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, bitmap);
      } else {
        this._updateSlotBytes(slot, bitmap.width, bitmap.height);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, bitmap);
      }
    }

    if (entry.texFrom.w === 1 && entry.texFrom.h === 1 && slot.w > 1) {
      this._copySlot(slot, entry.texFrom);
    }

    entry.dirty = false;
    this._enforceBudget(el);
    return entry;
  }

  _updateSlotBytes(slot, w, h) {
    const newBytes = w * h * 4;
    this.totalBytes += newBytes - slot.bytes;
    slot.w = w;
    slot.h = h;
    slot.bytes = newBytes;
  }

  _copySlot(src, dst) {
    const gl = this.gl;
    this._updateSlotBytes(dst, src.w, src.h);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this._copyFbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, src.texture, 0);
    gl.bindTexture(gl.TEXTURE_2D, dst.texture);
    gl.copyTexImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 0, 0, src.w, src.h, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  _enforceBudget(protectedEl) {
    if (this.totalBytes <= this.maxBytes) return;
    const sorted = [...this.entries.entries()]
      .filter(([el]) => el !== protectedEl)
      .sort((a, b) => a[1].lastUsed - b[1].lastUsed);

    for (const [el, entry] of sorted) {
      if (this.totalBytes <= this.maxBytes * 0.8) break;
      this.gl.deleteTexture(entry.texFrom.texture);
      this.gl.deleteTexture(entry.texTo.texture);
      this.totalBytes -= entry.texFrom.bytes + entry.texTo.bytes;
      entry.texFrom = this._createSlot();
      entry.texTo = this._createSlot();
      entry.dirty = true;
      this.totalBytes += 8;
    }
  }

  /**
   * High-precision DOM rasterizer:
   * - Draws full-bleed background (no 2D corner clipping, so GLSL analytical SDF clips cleanly with zero scrim)
   * - Measures every Text node with `document.createRange()` so typography matches browser layout to the pixel
   */
  _rasterizeDomCard(el) {
    const rect = el.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(1, Math.round(rect.width));
    const h = Math.max(1, Math.round(rect.height));
    const targetW = Math.max(1, Math.round(w * dpr));
    const targetH = Math.max(1, Math.round(h * dpr));

    const off = this._scratchCanvas;
    const ctx = this._scratchCtx;
    if (off.width !== targetW || off.height !== targetH) {
      off.width = targetW;
      off.height = targetH;
    } else {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, targetW, targetH);
    }

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const cs = getComputedStyle(el);

    // Full-bleed background fill (analytical SDF in fragment shader handles exact border-radius)
    const gradAttr = el.dataset.glGrad;
    if (gradAttr) {
      const stops = gradAttr.split(",").map((s) => s.trim());
      const g = ctx.createLinearGradient(0, 0, w, h);
      stops.forEach((c, idx) => g.addColorStop(idx / Math.max(1, stops.length - 1), c));
      ctx.fillStyle = g;
    } else {
      ctx.fillStyle = cs.backgroundColor && cs.backgroundColor !== "rgba(0, 0, 0, 0)"
        ? cs.backgroundColor
        : "#ffffff";
    }
    ctx.fillRect(0, 0, w, h);

    const roundRect = (x, y, rw, rh, r) => {
      const rr = Math.min(r, rw / 2, rh / 2);
      ctx.beginPath();
      ctx.moveTo(x + rr, y);
      ctx.arcTo(x + rw, y, x + rw, y + rh, rr);
      ctx.arcTo(x + rw, y + rh, x, y + rh, rr);
      ctx.arcTo(x, y + rh, x, y, rr);
      ctx.arcTo(x, y, x + rw, y, rr);
      ctx.closePath();
    };

    const range = this._textRange;

    const walk = (node) => {
      for (const child of node.childNodes) {
        if (child.nodeType === Node.TEXT_NODE) {
          const raw = child.textContent;
          if (!raw || !raw.trim()) continue;
          const parent = child.parentElement;
          const pStyle = getComputedStyle(parent);
          if (pStyle.display === "none") continue;

          ctx.fillStyle = pStyle.color || "#111111";
          ctx.font = `${pStyle.fontStyle} ${pStyle.fontWeight} ${pStyle.fontSize} ${pStyle.fontFamily}`;
          // "normal" is not a valid canvas value and would keep the previous node's spacing
          if ("letterSpacing" in ctx) ctx.letterSpacing = pStyle.letterSpacing && pStyle.letterSpacing !== "normal" ? pStyle.letterSpacing : "0px";
          ctx.textBaseline = "middle";
          ctx.textAlign = "left";

          // Measure exact browser-laid-out line rects via Range
          range.selectNodeContents(child);
          const rects = range.getClientRects();
          if (rects.length === 1) {
            const tr = rects[0];
            ctx.fillText(raw.trim(), tr.left - rect.left, tr.top - rect.top + tr.height * 0.52);
          } else if (rects.length > 1) {
            // Multi-line text node: render word-by-word at exact Range positions
            const regex = /\S+/g;
            let m;
            while ((m = regex.exec(raw)) !== null) {
              range.setStart(child, m.index);
              range.setEnd(child, m.index + m[0].length);
              const wr = range.getBoundingClientRect();
              if (wr.width > 0 && wr.height > 0) {
                ctx.fillText(m[0], wr.left - rect.left, wr.top - rect.top + wr.height * 0.52);
              }
            }
          }
          continue;
        }

        if (child.nodeType !== Node.ELEMENT_NODE) continue;

        if (child.tagName === "SVG" || child.tagName === "svg") {
          this._drawInlineSvgHint(ctx, child, rect);
          continue;
        }

        const cStyle = getComputedStyle(child);
        if (cStyle.display === "none") continue;
        const cRect = child.getBoundingClientRect();
        if (cRect.width === 0 || cRect.height === 0) continue;

        const cx = cRect.left - rect.left;
        const cy = cRect.top - rect.top;
        const cr = parseFloat(cStyle.borderRadius) || 0;

        if (cStyle.backgroundColor && cStyle.backgroundColor !== "rgba(0, 0, 0, 0)") {
          roundRect(cx, cy, cRect.width, cRect.height, cr);
          ctx.fillStyle = cStyle.backgroundColor;
          ctx.fill();
        }

        const blw = parseFloat(cStyle.borderLeftWidth) || 0;
        if (blw > 0 && cStyle.borderLeftStyle !== "none") {
          ctx.fillStyle = cStyle.borderLeftColor || "#111111";
          ctx.fillRect(cx, cy, blw, cRect.height);
        }

        const bw = parseFloat(cStyle.borderTopWidth) || 0;
        if (bw > 0 && cStyle.borderTopStyle !== "none" && blw === bw) {
          roundRect(cx + bw / 2, cy + bw / 2, cRect.width - bw, cRect.height - bw, cr);
          ctx.strokeStyle = cStyle.borderTopColor;
          ctx.lineWidth = bw;
          ctx.stroke();
        }

        walk(child);
      }
    };

    walk(el);
    return off;
  }

  _drawInlineSvgHint(ctx, svgEl, rootRect) {
    const r = svgEl.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) return;
    const ox = r.left - rootRect.left;
    const oy = r.top - rootRect.top;
    const vb = (svgEl.getAttribute("viewBox") || `0 0 ${r.width} ${r.height}`).split(/\s+/).map(Number);
    const sx = r.width / (vb[2] || r.width);
    const sy = r.height / (vb[3] || r.height);

    ctx.save();
    ctx.translate(ox, oy);
    ctx.scale(sx, sy);

    for (const shape of svgEl.querySelectorAll("path, circle, rect, line, ellipse")) {
      const fill = shape.getAttribute("fill") || getComputedStyle(shape).fill;
      const stroke = shape.getAttribute("stroke");
      const sw = parseFloat(shape.getAttribute("stroke-width") || "1");
      ctx.beginPath();

      if (shape.tagName === "circle") {
        ctx.arc(+shape.getAttribute("cx"), +shape.getAttribute("cy"), +shape.getAttribute("r"), 0, Math.PI * 2);
      } else if (shape.tagName === "ellipse") {
        ctx.ellipse(+shape.getAttribute("cx"), +shape.getAttribute("cy"), +shape.getAttribute("rx"), +shape.getAttribute("ry"), 0, 0, Math.PI * 2);
      } else if (shape.tagName === "rect") {
        const x = +shape.getAttribute("x") || 0;
        const y = +shape.getAttribute("y") || 0;
        const rw = +shape.getAttribute("width") || 0;
        const rh = +shape.getAttribute("height") || 0;
        const rx = +shape.getAttribute("rx") || 0;
        if (rx > 0 && ctx.roundRect) ctx.roundRect(x, y, rw, rh, rx);
        else ctx.rect(x, y, rw, rh);
      } else if (shape.tagName === "line") {
        ctx.moveTo(+shape.getAttribute("x1"), +shape.getAttribute("y1"));
        ctx.lineTo(+shape.getAttribute("x2"), +shape.getAttribute("y2"));
      } else if (shape.tagName === "path") {
        const p = new Path2D(shape.getAttribute("d") || "");
        if (fill && fill !== "none") { ctx.fillStyle = fill; ctx.fill(p); }
        if (stroke && stroke !== "none") { ctx.strokeStyle = stroke; ctx.lineWidth = sw; ctx.stroke(p); }
        continue;
      }

      if (fill && fill !== "none") { ctx.fillStyle = fill; ctx.fill(); }
      if (stroke && stroke !== "none") { ctx.strokeStyle = stroke; ctx.lineWidth = sw; ctx.stroke(); }
    }
    ctx.restore();
  }

  getStats() {
    return {
      cachedElements: this.entries.size,
      vramMB: (this.totalBytes / (1024 * 1024)).toFixed(2),
      budgetMB: (this.maxBytes / (1024 * 1024)).toFixed(0),
      // Only claim Tier 1 once an element really went through it
      tier: this._tier1Uploads ? "Tier 1 (HTML-in-Canvas)" : "Tier 2 (WebGL2 Raster)",
    };
  }

  dispose() {
    this._resizeObserver.disconnect();
    this._intersectionObserver.disconnect();
    for (const el of [...this.entries.keys()]) this.unregister(el);
    if (this._copyFbo) this.gl.deleteFramebuffer(this._copyFbo);
  }
}
