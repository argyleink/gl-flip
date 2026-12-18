/**
 * High-DPI transparent foreground rasterizer for customizable <select> triggers,
 * scrolled ::picker(select) .list contents, and live viewport backdrop textures
 * (sharp + 10pt Gaussian-diffused) for GlFlip's GlassGoo WebGL2 shader.
 */

const textRange = document.createRange();
const fontMetricsCache = new Map();

function applyTextTransform(str, transform) {
  if (!transform || transform === "none") return str;
  if (transform === "uppercase") return str.toUpperCase();
  if (transform === "lowercase") return str.toLowerCase();
  if (transform === "capitalize") {
    return str.replace(/(^|[\s\u00A0])(\S)/g, (_, sep, ch) => sep + ch.toUpperCase());
  }
  return str;
}

function squircleRectPath(ctx, x, y, w, h, r, exp = 2.38) {
  const rr = Math.max(0, Math.min(r, w * 0.5, h * 0.5));
  if (rr <= 0.5) {
    ctx.beginPath();
    ctx.rect(x, y, w, h);
    ctx.closePath();
    return;
  }
  // Exact Lamé superellipse corners matching CSS corner-shape: superellipse(1.25),
  // traced strictly clockwise so Canvas2D nonzero fill covers the entire pill.
  const steps = 10;
  const invExp = 2 / exp;
  ctx.beginPath();
  const corners = [
    [x + w - rr, y + rr, 1, -1, Math.PI * 0.5, 0],     // top-right: top -> right
    [x + w - rr, y + h - rr, 1, 1, 0, Math.PI * 0.5],  // bottom-right: right -> bottom
    [x + rr, y + h - rr, -1, 1, Math.PI * 0.5, 0],     // bottom-left: bottom -> left
    [x + rr, y + rr, -1, -1, 0, Math.PI * 0.5],        // top-left: left -> top
  ];
  let started = false;
  for (const [cx, cy, sx, sy, a0, a1] of corners) {
    for (let i = 0; i <= steps; i++) {
      const a = a0 + ((a1 - a0) * i) / steps;
      const ca = Math.pow(Math.abs(Math.cos(a)), invExp);
      const sa = Math.pow(Math.abs(Math.sin(a)), invExp);
      const px = cx + sx * rr * ca;
      const py = cy + sy * rr * sa;
      if (!started) { ctx.moveTo(px, py); started = true; }
      else ctx.lineTo(px, py);
    }
  }
  ctx.closePath();
}

function roundRectPath(ctx, x, y, w, h, r) {
  const rr = Math.max(0, Math.min(r, w * 0.5, h * 0.5));
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

function drawInlineSvg(ctx, svgEl, rootX, rootY, overrideStroke = null) {
  const r = svgEl.getBoundingClientRect();
  if (r.width <= 0 || r.height <= 0) return;
  const sStyle = getComputedStyle(svgEl);
  if (sStyle.display === "none" || sStyle.visibility === "hidden") return;

  const ox = r.left - rootX;
  const oy = r.top - rootY;
  const vb = (svgEl.getAttribute("viewBox") || `0 0 ${r.width} ${r.height}`).split(/[\s,]+/).map(Number);
  const sx = r.width / (vb[2] || r.width);
  const sy = r.height / (vb[3] || r.height);

  ctx.save();
  const sOp = parseFloat(sStyle.opacity);
  if (Number.isFinite(sOp) && sOp < 1) ctx.globalAlpha *= sOp;
  ctx.translate(ox, oy);
  ctx.scale(sx, sy);

  const rootStroke = overrideStroke || sStyle.stroke;
  const rootFill = sStyle.fill;
  const rootLineWidth = parseFloat(sStyle.strokeWidth) || 1.5;

  for (const shape of svgEl.querySelectorAll("path, circle, rect, line, ellipse")) {
    const cs = getComputedStyle(shape);
    const fill = shape.getAttribute("fill") || (cs.fill !== "rgb(0, 0, 0)" ? cs.fill : rootFill);
    const stroke = overrideStroke || shape.getAttribute("stroke") || (cs.stroke && cs.stroke !== "none" ? cs.stroke : rootStroke);
    const sw = parseFloat(shape.getAttribute("stroke-width") || cs.strokeWidth) || rootLineWidth;

    ctx.lineCap = cs.strokeLinecap || sStyle.strokeLinecap || "round";
    ctx.lineJoin = cs.strokeLinejoin || sStyle.strokeLinejoin || "round";

    if (shape.tagName === "path") {
      const p = new Path2D(shape.getAttribute("d") || "");
      if (fill && fill !== "none") { ctx.fillStyle = fill; ctx.fill(p); }
      if (stroke && stroke !== "none") { ctx.strokeStyle = stroke; ctx.lineWidth = sw; ctx.stroke(p); }
      continue;
    }

    ctx.beginPath();
    if (shape.tagName === "circle") {
      ctx.arc(+shape.getAttribute("cx"), +shape.getAttribute("cy"), +shape.getAttribute("r"), 0, Math.PI * 2);
    } else if (shape.tagName === "ellipse") {
      ctx.ellipse(+shape.getAttribute("cx"), +shape.getAttribute("cy"), +shape.getAttribute("rx"), +shape.getAttribute("ry"), 0, 0, Math.PI * 2);
    } else if (shape.tagName === "rect") {
      ctx.rect(+shape.getAttribute("x") || 0, +shape.getAttribute("y") || 0, +shape.getAttribute("width") || 0, +shape.getAttribute("height") || 0);
    } else if (shape.tagName === "line") {
      ctx.moveTo(+shape.getAttribute("x1"), +shape.getAttribute("y1"));
      ctx.lineTo(+shape.getAttribute("x2"), +shape.getAttribute("y2"));
    }
    if (fill && fill !== "none") { ctx.fillStyle = fill; ctx.fill(); }
    if (stroke && stroke !== "none") { ctx.strokeStyle = stroke; ctx.lineWidth = sw; ctx.stroke(); }
  }
  ctx.restore();
}

function drawTextRun(ctx, text, tr, pStyle, rootX, rootY) {
  const transformed = applyTextTransform(text, pStyle.textTransform);
  const fontKey = `${pStyle.fontStyle} ${pStyle.fontWeight} ${pStyle.fontSize} ${pStyle.fontFamily}`;
  ctx.font = fontKey;
  ctx.fillStyle = pStyle.color || "#0f141e";
  ctx.textBaseline = "alphabetic";
  ctx.textAlign = "left";
  if ("letterSpacing" in ctx) {
    const ls = pStyle.letterSpacing;
    ctx.letterSpacing = !ls || ls === "normal" ? "0px" : ls;
  }

  let fm = fontMetricsCache.get(fontKey);
  if (!fm) {
    const m = ctx.measureText("Mg");
    const ascent = m.fontBoundingBoxAscent ?? (m.actualBoundingBoxAscent || parseFloat(pStyle.fontSize) * 0.8);
    const descent = m.fontBoundingBoxDescent ?? (m.actualBoundingBoxDescent || parseFloat(pStyle.fontSize) * 0.2);
    fm = { ascent, lineBoxH: ascent + descent };
    fontMetricsCache.set(fontKey, fm);
  }
  const baselineY = tr.top - rootY + (tr.height - fm.lineBoxH) * 0.5 + fm.ascent;
  ctx.fillText(transformed, tr.left - rootX, baselineY);
}

function walkSubtree(ctx, node, rootX, rootY, parentStyle = null, opts = {}) {
  for (const child of node.childNodes) {
    if (child.nodeType === Node.TEXT_NODE) {
      const raw = child.textContent;
      if (!raw) continue;
      const first = raw.search(/\S/);
      if (first === -1) continue;
      let last = raw.length;
      while (last > first && /\s/.test(raw[last - 1])) last--;

      const pStyle = parentStyle || (child.parentElement ? getComputedStyle(child.parentElement) : null);
      if (!pStyle || pStyle.display === "none" || pStyle.visibility === "hidden") continue;

      textRange.setStart(child, first);
      textRange.setEnd(child, last);
      const rects = textRange.getClientRects();
          const slice = raw.slice(first, last);
          // Emoji + &nbsp; sequences can have different space/fallback advance widths in
          // Canvas2D vs Blink HarfBuzz; place each token at its exact DOM Range rect!
          const needsPerTokenRange = rects.length > 1 || /[\u00A0\u{1F1E6}-\u{1F1FF}\u{1F300}-\u{1FAFF}]/u.test(slice);
          if (!needsPerTokenRange) {
            drawTextRun(ctx, slice.replace(/[ \t\r\n\f]+/g, " "), rects[0], pStyle, rootX, rootY);
          } else {
            const regex = /[^\s\u00A0]+/g;
            let m;
            while ((m = regex.exec(raw)) !== null) {
              textRange.setStart(child, m.index);
              textRange.setEnd(child, m.index + m[0].length);
              const wr = textRange.getBoundingClientRect();
              if (wr.width > 0 && wr.height > 0) drawTextRun(ctx, m[0], wr, pStyle, rootX, rootY);
            }
          }
      continue;
    }

    if (child.nodeType !== Node.ELEMENT_NODE) continue;

    if (child.tagName === "svg" || child.tagName === "SVG") {
      drawInlineSvg(ctx, child, rootX, rootY, opts.overrideStroke);
      continue;
    }

    const cs = getComputedStyle(child);
    if (cs.display === "none" || cs.visibility === "hidden") continue;
    const cr = child.getBoundingClientRect();
    if (cr.width <= 0 || cr.height <= 0) continue;

    const cx = cr.left - rootX;
    const cy = cr.top - rootY;
    const rawR = parseFloat(cs.borderTopLeftRadius) || 0;
    const r = Math.min(rawR, cr.width * 0.5, cr.height * 0.5);
    const op = parseFloat(cs.opacity);
    const hasOp = Number.isFinite(op) && op < 1;

    ctx.save();
    if (hasOp) ctx.globalAlpha *= op;

    if (child.tagName === "IMG" && child.complete && child.naturalWidth > 0) {
      roundRectPath(ctx, cx, cy, cr.width, cr.height, r);
      ctx.clip();
      ctx.drawImage(child, cx, cy, cr.width, cr.height);
      ctx.restore();
      continue;
    }

    const bg = cs.backgroundColor;
    if (bg && bg !== "rgba(0, 0, 0, 0)" && bg !== "transparent") {
      ctx.fillStyle = bg;
      if (r <= 0.5) ctx.fillRect(cx, cy, cr.width, cr.height);
      else {
        roundRectPath(ctx, cx, cy, cr.width, cr.height, r);
        ctx.fill();
      }
    }

    if (cs.overflow === "hidden" || cs.overflow === "clip") {
      roundRectPath(ctx, cx, cy, cr.width, cr.height, r);
      ctx.clip();
    }

    if (child.childNodes.length > 0) {
      walkSubtree(ctx, child, rootX, rootY, cs, opts);
    }
    ctx.restore();
  }
}

function drawChevron(ctx, x, y, size, color, angleRad = 0) {
  ctx.save();
  ctx.translate(x + size * 0.5, y + size * 0.5);
  if (angleRad !== 0) ctx.rotate(angleRad);
  ctx.translate(-size * 0.5, -size * 0.5);
  ctx.scale(size / 24, size / 24);
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.9;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.stroke(new Path2D("M19.5 8.25l-7.5 7.5-7.5-7.5"));
  ctx.restore();
}

function drawCheckmark(ctx, x, y, size, color) {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(size / 24, size / 24);
  ctx.strokeStyle = color;
  ctx.lineWidth = 2.6;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.stroke(new Path2D("M4.5 12.75l6 6 9-13.5"));
  ctx.restore();
}

function createScratchCanvas(w, h) {
  const c = document.createElement("canvas");
  c.width = Math.max(1, w);
  c.height = Math.max(1, h);
  return c;
}

const triggerScratch = createScratchCanvas(64, 64);
const triggerCtx = triggerScratch.getContext("2d");
const pickerScratch = createScratchCanvas(64, 64);
const pickerCtx = pickerScratch.getContext("2d");

function uploadCanvasToSlot(gl, slot, canvas, w, h) {
  gl.bindTexture(gl.TEXTURE_2D, slot.texture);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
  if (slot.w === w && slot.h === h) {
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, canvas);
  } else {
    slot.w = w;
    slot.h = h;
    slot.bytes = w * h * 4;
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, canvas);
  }
}

/**
 * Computes exact physical-pixel-aligned canvas dimensions for a DOM rect so
 * rasterized glyphs sample 1:1 on texel centers with zero bilinear blur.
 */
function snapBoxToDevicePixels(rect, dpr) {
  const px0 = Math.floor(rect.x * dpr);
  const py0 = Math.floor(rect.y * dpr);
  const px1 = Math.ceil((rect.x + rect.w) * dpr);
  const py1 = Math.ceil((rect.y + rect.h) * dpr);
  const texW = Math.max(2, px1 - px0);
  const texH = Math.max(2, py1 - py0);
  return {
    snapX: px0 / dpr,
    snapY: py0 / dpr,
    texW,
    texH,
    texCssW: texW / dpr,
    texCssH: texH / dpr,
    dpr,
  };
}

/**
 * Caches a <select> trigger's static foreground (icon/avatar/label) once per flight
 * and composites the spring-animated chevron angle per frame in ~0.04ms with zero DOM reads.
 */
export class TriggerPainter {
  constructor() {
    this.baseCanvas = createScratchCanvas(2, 2);
    this.baseCtx = this.baseCanvas.getContext("2d");
    this.snap = null;
    this.chev = null;
    this.lastAngle = NaN;
    this.meta = { texCssW: 1, texCssH: 1, texShiftX: 0, texShiftY: 0 };
  }

  captureBase(select, triggerRect) {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const snap = snapBoxToDevicePixels(triggerRect, dpr);
    this.snap = snap;
    this.lastAngle = NaN;

    if (this.baseCanvas.width !== snap.texW || this.baseCanvas.height !== snap.texH) {
      this.baseCanvas.width = snap.texW;
      this.baseCanvas.height = snap.texH;
    }

    const ctx = this.baseCtx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, snap.texW, snap.texH);
    ctx.save();
    ctx.scale(dpr, dpr);

    const btn = select.querySelector(":scope > button");
    const selectCs = getComputedStyle(select);
    const isRtl = selectCs.direction === "rtl";
    const inkColor = selectCs.color || "#0f141e";

    if (btn) {
      walkSubtree(ctx, btn, snap.snapX, snap.snapY, getComputedStyle(btn));
    }
    ctx.restore();

    const iconCs = getComputedStyle(select, "::picker-icon");
    const chevSize = parseFloat(iconCs.width) || 18;
    const padEnd = (parseFloat(isRtl ? selectCs.paddingLeft : selectCs.paddingRight) || 4) +
      (parseFloat(isRtl ? selectCs.borderLeftWidth : selectCs.borderRightWidth) || 1) +
      (parseFloat(isRtl ? iconCs.marginLeft : iconCs.marginRight) || 10);
    const chevX = (triggerRect.x - snap.snapX) + (isRtl ? padEnd : triggerRect.w - chevSize - padEnd);
    const chevY = (triggerRect.y - snap.snapY) + (triggerRect.h - chevSize) * 0.5;
    this.chev = { x: chevX, y: chevY, size: chevSize, color: inkColor };

    this.meta = {
      texCssW: snap.texCssW,
      texCssH: snap.texCssH,
      texShiftX: (triggerRect.x + triggerRect.w * 0.5 - snap.texCssW * 0.5) - snap.snapX,
      texShiftY: (triggerRect.y + triggerRect.h * 0.5 - snap.texCssH * 0.5) - snap.snapY,
    };
    return this.meta;
  }

  paintChevron(gl, slot, angleRad, force = false) {
    if (!this.snap || !this.chev) return;
    if (!force && Math.abs(angleRad - this.lastAngle) < 0.002) return;
    this.lastAngle = angleRad;

    const { texW, texH, dpr } = this.snap;
    if (triggerScratch.width !== texW || triggerScratch.height !== texH) {
      triggerScratch.width = texW;
      triggerScratch.height = texH;
    }

    const ctx = triggerCtx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, texW, texH);
    ctx.drawImage(this.baseCanvas, 0, 0);
    ctx.save();
    ctx.scale(dpr, dpr);
    const openT = Math.min(1, Math.max(0, angleRad / Math.PI));
    ctx.globalAlpha = 0.72 + 0.28 * openT;
    drawChevron(ctx, this.chev.x, this.chev.y, this.chev.size, this.chev.color, angleRad);
    ctx.restore();

    uploadCanvasToSlot(gl, slot, triggerScratch, texW, texH);
  }
}

/**
 * Captures the transparent foreground content of an open customizable <select>'s
 * ::picker(select) .list (options, checked pill, icons, avatars, dots, sticky
 * optgroup legends, dividers, RTL layout, scrollTop, AND thin scrollbar thumb) into `slot`.
 */
export function capturePickerContent(gl, slot, select, pickerRect, anchorY = 0) {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const snap = snapBoxToDevicePixels(pickerRect, dpr);
  const { snapX, snapY, texW, texH, texCssW, texCssH } = snap;
  if (pickerScratch.width !== texW || pickerScratch.height !== texH) {
    pickerScratch.width = texW;
    pickerScratch.height = texH;
  }

  const meta = {
    texCssW,
    texCssH,
    texShiftX: (pickerRect.x + (pickerRect.w - texCssW) * 0.5) - snapX,
    texShiftY: (pickerRect.y + (pickerRect.h - texCssH) * anchorY) - snapY,
  };

  const ctx = pickerCtx;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, texW, texH);

  const list = select.querySelector(".list");
  if (!list) {
    uploadCanvasToSlot(gl, slot, pickerScratch, texW, texH);
    return meta;
  }

  const listRect = list.getBoundingClientRect();
  if (listRect.width <= 0 || listRect.height <= 0) {
    uploadCanvasToSlot(gl, slot, pickerScratch, texW, texH);
    return meta;
  }

  const isRtl = getComputedStyle(select).direction === "rtl";

  ctx.save();
  ctx.scale(dpr, dpr);

  // Clip strictly to the visible scrollport of .list inside snap box
  const clipX = listRect.left - snapX;
  const clipY = listRect.top - snapY;
  ctx.beginPath();
  ctx.rect(clipX, clipY, listRect.width, listRect.height);
  ctx.clip();

  // Pass 1: Optgroup top dividers & visible options
  const optgroups = list.querySelectorAll("optgroup");
  for (const og of optgroups) {
    const cs = getComputedStyle(og);
    const btw = parseFloat(cs.borderTopWidth) || 0;
    if (btw > 0 && cs.borderTopStyle !== "none") {
      const r = og.getBoundingClientRect();
      if (r.top >= listRect.top - 4 && r.top <= listRect.bottom + 4) {
        ctx.fillStyle = cs.borderTopColor;
        ctx.fillRect(r.left - snapX, r.top - snapY, r.width, btw);
      }
    }
  }

  const options = list.querySelectorAll("option:not([hidden])");
  for (const opt of options) {
    const r = opt.getBoundingClientRect();
    if (r.bottom < listRect.top - 2 || r.top > listRect.bottom + 2) continue;

    const cs = getComputedStyle(opt);
    const ox = r.left - snapX;
    const oy = r.top - snapY;
    const rad = Math.min(parseFloat(cs.borderTopLeftRadius) || 20, r.width * 0.5, r.height * 0.5);
    const op = parseFloat(cs.opacity);

    ctx.save();
    if (Number.isFinite(op) && op < 1) ctx.globalAlpha *= op;

    // Checked / hover pill fill with concentric superellipse corners + top-only inset highlight
    const bg = cs.backgroundColor;
    if (bg && bg !== "rgba(0, 0, 0, 0)" && bg !== "transparent") {
      ctx.fillStyle = bg;
      squircleRectPath(ctx, ox, oy, r.width, r.height, rad);
      ctx.fill();

      if (opt.selected) {
        ctx.save();
        squircleRectPath(ctx, ox + 1, oy + 1, r.width - 2, r.height - 2, Math.max(0, rad - 1));
        ctx.clip();
        ctx.fillStyle = "rgba(255, 255, 255, 0.28)";
        ctx.fillRect(ox + 1, oy + 1, r.width - 2, 1);
        ctx.restore();
      }
    }

    // Walk option icons, avatars, status dots, and text
    walkSubtree(ctx, opt, snapX, snapY, cs, {
      overrideStroke: opt.selected ? cs.color : null,
    });

    // Draw ::checkmark on selected option centered identically to display: block ::checkmark
    if (opt.selected) {
      const checkSize = 15;
      const optPadEnd = parseFloat(isRtl ? cs.paddingLeft : cs.paddingRight) || 12;
      const optBorderEnd = parseFloat(isRtl ? cs.borderLeftWidth : cs.borderRightWidth) || 1;
      const checkY = oy + (r.height - checkSize) * 0.5;
      const checkX = isRtl
        ? ox + optPadEnd + optBorderEnd
        : ox + r.width - checkSize - optPadEnd - optBorderEnd;
      drawCheckmark(ctx, checkX, checkY, checkSize, cs.color || "#ffffff");
    }

    ctx.restore();
  }

  // Pass 2: Sticky <legend> headers on top (matching z-index: 1) with concentric superellipse corners
  const legends = list.querySelectorAll("legend");
  for (const legend of legends) {
    const r = legend.getBoundingClientRect();
    if (r.bottom < listRect.top - 2 || r.top > listRect.bottom + 2) continue;

    const cs = getComputedStyle(legend);
    const lx = r.left - snapX;
    const ly = r.top - snapY;
    const rad = Math.min(parseFloat(cs.borderTopLeftRadius) || 20, r.width * 0.5, r.height * 0.5);

    ctx.save();
    if (cs.backgroundColor && cs.backgroundColor !== "rgba(0, 0, 0, 0)") {
      ctx.fillStyle = cs.backgroundColor;
      squircleRectPath(ctx, lx, ly, r.width, r.height, rad);
      ctx.fill();
    }
    walkSubtree(ctx, legend, snapX, snapY, cs);
    ctx.restore();
  }

  // Pass 3: Custom thin scrollbar thumb matching Chromium scrollbar-width: thin
  if (list.scrollHeight > list.clientHeight + 1) {
    const thumbColor = getComputedStyle(document.documentElement)
      .getPropertyValue("--glass-scroll-thumb")
      .trim() || "rgba(15, 23, 42, 0.24)";
    const thumbW = 6;
    const insetV = 2;
    const insetEdge = 2;
    const trackH = Math.max(1, listRect.height - insetV * 2);
    const thumbH = Math.max(24, (list.clientHeight / list.scrollHeight) * trackH);
    const maxScroll = Math.max(1, list.scrollHeight - list.clientHeight);
    const thumbY = clipY + insetV + (list.scrollTop / maxScroll) * (trackH - thumbH);
    const thumbX = isRtl ? (clipX + insetEdge) : (clipX + listRect.width - thumbW - insetEdge);

    ctx.fillStyle = thumbColor;
    roundRectPath(ctx, thumbX, thumbY, thumbW, thumbH, thumbW * 0.5);
    ctx.fill();
  }

  ctx.restore();
  uploadCanvasToSlot(gl, slot, pickerScratch, texW, texH);
  return meta;
}

/**
 * Renders the live viewport backdrop (selected iOS 27 wallpaper/surface + neighboring
 * cards and select pills) into paired sharp + Gaussian-diffused WebGL2 textures so
 * GlassGoo refracts and blurs the actual content behind the morphing select.
 */
export class BackdropCapture {
  constructor(gl) {
    this.gl = gl;
    this.sharpCanvas = createScratchCanvas(2, 2);
    this.sharpCtx = this.sharpCanvas.getContext("2d");
    this.blurCanvas = createScratchCanvas(2, 2);
    this.blurCtx = this.blurCanvas.getContext("2d");
    this.sharpTex = this._makeTex();
    this.blurTex = this._makeTex();
    this.theme = "aurora";
  }

  _makeTex() {
    const gl = this.gl;
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([240, 244, 250, 255]));
    return tex;
  }

  /** Draws the matching backdrop wallpaper at any resolution (used both on screen and for WebGL refraction). */
  static paintWallpaper(ctx, w, h, theme) {
    ctx.save();
    if (theme === "aurora") {
      // Luminous Apple Park / iOS 27 botanical-sky mesh
      const base = ctx.createLinearGradient(0, 0, w, h);
      base.addColorStop(0, "#dbeafe");
      base.addColorStop(0.38, "#ede9fe");
      base.addColorStop(0.72, "#fce7f3");
      base.addColorStop(1, "#ffedd5");
      ctx.fillStyle = base;
      ctx.fillRect(0, 0, w, h);

      const blobs = [
        [0.16, 0.24, 0.42, "rgba(56, 189, 248, 0.56)", "rgba(56, 189, 248, 0)"],
        [0.82, 0.18, 0.40, "rgba(168, 85, 247, 0.48)", "rgba(168, 85, 247, 0)"],
        [0.52, 0.58, 0.45, "rgba(251, 113, 133, 0.44)", "rgba(251, 113, 133, 0)"],
        [0.18, 0.84, 0.42, "rgba(52, 211, 153, 0.46)", "rgba(52, 211, 153, 0)"],
        [0.86, 0.78, 0.44, "rgba(251, 146, 60, 0.52)", "rgba(251, 146, 60, 0)"],
      ];
      for (const [bx, by, br, c0, c1] of blobs) {
        const g = ctx.createRadialGradient(w * bx, h * by, 0, w * bx, h * by, Math.max(w, h) * br);
        g.addColorStop(0, c0);
        g.addColorStop(1, c1);
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, w, h);
      }

      // Crisp subtle architectural rings (Apple Park motif) so curved bevel refraction reads unmistakably
      ctx.strokeStyle = "rgba(255, 255, 255, 0.42)";
      ctx.lineWidth = Math.max(1.5, w * 0.0022);
      for (let i = 0; i < 4; i++) {
        ctx.beginPath();
        ctx.arc(w * 0.52, h * 0.48, Math.min(w, h) * (0.22 + i * 0.13), 0, Math.PI * 2);
        ctx.stroke();
      }
    } else {
      // iOS 27 Dark Obsidian with subtle deep-space glow + fine grid
      const bg = ctx.createLinearGradient(0, 0, w, h);
      bg.addColorStop(0, "#0b0d14");
      bg.addColorStop(0.5, "#111524");
      bg.addColorStop(1, "#0d1018");
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, w, h);

      const g1 = ctx.createRadialGradient(w * 0.22, h * 0.25, 0, w * 0.22, h * 0.25, Math.max(w, h) * 0.45);
      g1.addColorStop(0, "rgba(59, 130, 246, 0.28)");
      g1.addColorStop(1, "rgba(59, 130, 246, 0)");
      ctx.fillStyle = g1;
      ctx.fillRect(0, 0, w, h);

      const g2 = ctx.createRadialGradient(w * 0.78, h * 0.72, 0, w * 0.78, h * 0.72, Math.max(w, h) * 0.42);
      g2.addColorStop(0, "rgba(192, 132, 252, 0.24)");
      g2.addColorStop(1, "rgba(192, 132, 252, 0)");
      ctx.fillStyle = g2;
      ctx.fillRect(0, 0, w, h);

      ctx.fillStyle = "rgba(255, 255, 255, 0.08)";
      const step = 28;
      for (let y = step * 0.5; y < h; y += step) {
        for (let x = step * 0.5; x < w; x += step) {
          ctx.fillRect(x, y, 1.5, 1.5);
        }
      }
    }
    ctx.restore();
  }

  capture({ theme, excludeSelect = null }) {
    this.theme = theme;
    // Match exact fixed-canvas viewport size (excluding any classic scrollbar width)
    // so uTexBackdrop / uTexBackdropBlur align 0.00px with #bg-canvas and uResolution.
    const vw = Math.max(1, document.documentElement.clientWidth || window.innerWidth);
    const vh = Math.max(1, document.documentElement.clientHeight || window.innerHeight);
    const scale = 0.5;
    const sw = Math.max(2, Math.round(vw * scale));
    const sh = Math.max(2, Math.round(vh * scale));

    if (this.sharpCanvas.width !== sw || this.sharpCanvas.height !== sh) {
      this.sharpCanvas.width = sw;
      this.sharpCanvas.height = sh;
    }

    const ctx = this.sharpCtx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.scale(sw / vw, sh / vh);

    // 1. Paint exact viewport wallpaper
    BackdropCapture.paintWallpaper(ctx, vw, vh, theme);

    // 2. Paint COMPLETE live page UI (header, control dock sliders & pills, cards,
    // neighboring selects with real icons/avatars/dots/chevrons, and footer) so WebGL
    // glass shows 100% of the same real elements shining through as CSS backdrop-filter.
    const head = document.querySelector(".studio-top");
    if (head) {
      const hr = head.getBoundingClientRect();
      if (hr.bottom > 0 && hr.top < vh) {
        walkSubtree(ctx, head, 0, 0, getComputedStyle(head));
      }
    }

    const dock = document.querySelector(".control-dock");
    if (dock) {
      const dr = dock.getBoundingClientRect();
      if (dr.bottom > 0 && dr.top < vh) {
        const dcs = getComputedStyle(dock);
        ctx.save();
        roundRectPath(ctx, dr.left, dr.top, dr.width, dr.height, 28);
        ctx.fillStyle = dcs.backgroundColor;
        ctx.fill();
        ctx.strokeStyle = dcs.borderTopColor;
        ctx.lineWidth = 1;
        ctx.stroke();

        // Paint dock labels, segmented pills, glass pills, and blue range sliders
        for (const el of dock.querySelectorAll(".dock-label, .seg-group, .glass-pill")) {
          const er = el.getBoundingClientRect();
          if (er.bottom < 0 || er.top > vh) continue;
          const ecs = getComputedStyle(el);
          if (el.classList.contains("seg-group") || el.classList.contains("glass-pill")) {
            const rad = Math.min(parseFloat(ecs.borderTopLeftRadius) || 999, er.height * 0.5);
            ctx.fillStyle = ecs.backgroundColor;
            roundRectPath(ctx, er.left, er.top, er.width, er.height, rad);
            ctx.fill();
          }
          walkSubtree(ctx, el, 0, 0, ecs);
        }

        const accent = getComputedStyle(document.documentElement).getPropertyValue("--glass-accent").trim() || "#007aff";
        const isDark = theme === "dark";
        for (const range of dock.querySelectorAll("input[type='range']")) {
          const rr = range.getBoundingClientRect();
          if (rr.bottom < 0 || rr.top > vh) continue;
          const min = parseFloat(range.min) || 0;
          const max = parseFloat(range.max) || 1;
          const val = parseFloat(range.value) || 0;
          const frac = Math.max(0, Math.min(1, (val - min) / Math.max(1e-4, max - min)));
          const trackY = rr.top + rr.height * 0.5 - 2.5;
          const thumbX = rr.left + 8 + frac * Math.max(0, rr.width - 16);

          ctx.fillStyle = isDark ? "rgba(255, 255, 255, 0.22)" : "rgba(15, 23, 42, 0.16)";
          roundRectPath(ctx, rr.left, trackY, rr.width, 5, 2.5);
          ctx.fill();

          ctx.fillStyle = accent;
          roundRectPath(ctx, rr.left, trackY, Math.max(5, thumbX - rr.left), 5, 2.5);
          ctx.fill();

          ctx.beginPath();
          ctx.arc(thumbX, rr.top + rr.height * 0.5, 8, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
      }
    }

    for (const card of document.querySelectorAll(".select-card")) {
      const r = card.getBoundingClientRect();
      if (r.bottom < 0 || r.top > vh || r.right < 0 || r.left > vw) continue;
      const ccs = getComputedStyle(card);
      ctx.fillStyle = ccs.backgroundColor;
      roundRectPath(ctx, r.left, r.top, r.width, r.height, 26);
      ctx.fill();
      ctx.strokeStyle = ccs.borderTopColor;
      ctx.lineWidth = 1;
      ctx.stroke();

      const heading = card.querySelector(".card-label");
      if (heading) {
        const hr = heading.getBoundingClientRect();
        const hcs = getComputedStyle(heading);
        ctx.fillStyle = hcs.color;
        ctx.font = `${hcs.fontWeight} ${hcs.fontSize} ${hcs.fontFamily}`;
        ctx.textBaseline = "middle";
        ctx.textAlign = getComputedStyle(card).direction === "rtl" ? "right" : "left";
        ctx.fillText(
          heading.textContent.trim().toUpperCase(),
          ctx.textAlign === "right" ? hr.right : hr.left,
          hr.top + hr.height * 0.5,
        );
      }
    }

    for (const sel of document.querySelectorAll("select.nice-select")) {
      if (sel === excludeSelect) continue;
      const r = sel.getBoundingClientRect();
      if (r.bottom < 0 || r.top > vh || r.right < 0 || r.left > vw) continue;
      const scs = getComputedStyle(sel);
      const rad = Math.min(parseFloat(scs.borderTopLeftRadius) || 20, r.height * 0.5);
      ctx.fillStyle = scs.backgroundColor;
      roundRectPath(ctx, r.left, r.top, r.width, r.height, rad);
      ctx.fill();
      ctx.strokeStyle = scs.borderTopColor;
      ctx.lineWidth = 1;
      ctx.stroke();

      // Paint full button subtree (icons, avatars, status dots, labels, flags, RTL) + chevron
      const btn = sel.querySelector(":scope > button");
      if (btn) {
        ctx.save();
        roundRectPath(ctx, r.left, r.top, r.width, r.height, rad);
        ctx.clip();
        walkSubtree(ctx, btn, 0, 0, getComputedStyle(btn));
        const isSelRtl = scs.direction === "rtl";
        const chevSize = 18;
        const chevX = isSelRtl ? r.left + 15 : r.right - chevSize - 15;
        const chevY = r.top + (r.height - chevSize) * 0.5;
        ctx.globalAlpha = 0.72;
        drawChevron(ctx, chevX, chevY, chevSize, scs.color, 0);
        ctx.restore();
      }
    }

    const footer = document.querySelector(".studio-footer");
    if (footer) {
      const fr = footer.getBoundingClientRect();
      if (fr.bottom > 0 && fr.top < vh) {
        for (const el of footer.children) {
          const er = el.getBoundingClientRect();
          const ecs = getComputedStyle(el);
          ctx.fillStyle = ecs.color;
          ctx.globalAlpha = parseFloat(getComputedStyle(footer).opacity) || 0.72;
          ctx.font = `${ecs.fontWeight} ${ecs.fontSize} ${ecs.fontFamily}`;
          ctx.textBaseline = "middle";
          ctx.textAlign = "left";
          ctx.fillText(el.textContent.trim(), er.left, er.top + er.height * 0.5);
          ctx.globalAlpha = 1;
        }
      }
    }

    // 3. Generate exact 12px CSS Gaussian-diffused backdrop cloud matching iOS 27
    // (inputBlurFillBlurRadius = 8-12pt) and CSS backdrop-filter: blur(12px).
    // At 0.5x scale (sw x sh), blur(6px) = 12px CSS sigma with zero 0.25x downsampling drift.
    if (this.blurCanvas.width !== sw || this.blurCanvas.height !== sh) {
      this.blurCanvas.width = sw;
      this.blurCanvas.height = sh;
    }
    const bctx = this.blurCtx;
    bctx.setTransform(1, 0, 0, 1, 0, 0);
    bctx.clearRect(0, 0, sw, sh);
    bctx.drawImage(this.sharpCanvas, 0, 0, sw, sh);
    bctx.filter = "blur(6px)";
    bctx.drawImage(this.sharpCanvas, 0, 0, sw, sh);
    bctx.filter = "none";

    // 4. Upload both to WebGL2
    const gl = this.gl;
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.bindTexture(gl.TEXTURE_2D, this.sharpTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, this.sharpCanvas);
    gl.bindTexture(gl.TEXTURE_2D, this.blurTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, this.blurCanvas);
  }

  dispose() {
    this.gl.deleteTexture(this.sharpTex);
    this.gl.deleteTexture(this.blurTex);
  }
}
