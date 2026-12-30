// Endpoint reads only. Never infer paint order or text layout from a flattened
// texture. If the composition can't be separated, keep the existing single draw.
const MAX_LAYERS = 32;
const MAX_NODES = 96;
const SOLID = /^rgb\((\d+), (\d+), (\d+)\)$/;
const CONTROL = "input,button";
const mix = (a, b, t) => a + (b - a) * t;
const clamp = (x) => Math.max(0, Math.min(1, x));

export function uniformRadius(cs) {
  const r = cs.borderTopLeftRadius;
  return /^[\d.]+px$/.test(r) && cs.borderTopRightRadius === r &&
    cs.borderBottomRightRadius === r && cs.borderBottomLeftRadius === r;
}

function unsupported(el, cs) {
  return cs.transform !== "none" || cs.translate !== "none" || cs.scale !== "none" ||
    cs.rotate !== "none" || cs.filter !== "none" || cs.backdropFilter !== "none" ||
    cs.clipPath !== "none" || cs.maskImage !== "none" || cs.mixBlendMode !== "normal" ||
    getComputedStyle(el, "::before").content !== "none" ||
    getComputedStyle(el, "::after").content !== "none";
}

function relative(r, box) {
  return { x: r.left - box.x, y: r.top - box.y, w: r.width, h: r.height };
}

// One for all cards. A Range is live: until it is garbage collected, every DOM
// change on the page has to update it, so one per card slows the page's own work.
let range = null;

function textRun(el, box) {
  let text;
  for (const node of el.childNodes) {
    if (node.nodeType !== 3 || !node.data.trim()) continue;
    if (text) return null;
    range ??= document.createRange();
    range.selectNodeContents(node);
    const lines = range.getClientRects();
    if (lines.length !== 1) return null;
    text = relative(lines[0], box);
  }
  return text;
}

// capture() doesn't know which siblings will resize. Reject cheap cases first
// and defer per-child style checks until play() confirms an actual resize.
export function measureContent(el, box, cs) {
  // Child rects are viewport bounds: they say nothing useful inside a turned box
  if (box.angle) return null;
  if (el.shadowRoot || el.childElementCount > MAX_LAYERS || !uniformRadius(cs)) return null;
  if (!el.childElementCount && !el.matches("div,article,section,aside,span")) return null;
  const fill = SOLID.exec(cs.backgroundColor);
  if (!fill || cs.backgroundImage !== "none" || cs.backgroundClip !== "border-box" ||
      cs.borderImageSource !== "none" || cs.boxShadow.includes("inset") ||
      cs.borderTop !== cs.borderBottom || cs.borderTop !== cs.borderRight ||
      cs.borderTop !== cs.borderLeft || unsupported(el, cs)) return null;
  const border = parseFloat(cs.borderTopWidth);
  const stroke = border ? SOLID.exec(cs.borderTopColor) : fill;
  if (!stroke || (border && cs.borderTopStyle !== "solid")) return null;
  const clip = cs.overflow === "hidden" || cs.overflow === "clip";
  if (!clip && cs.overflow !== "visible") return null;
  for (const node of el.childNodes) {
    if (node.nodeType === 3 && node.data.trim()) return null;
  }

  const parts = new Map();
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_ELEMENT);
  let count = 0;
  for (let child = walker.nextNode(); child; child = walker.nextNode()) {
    if (++count > MAX_NODES || child.hasAttribute("drawable")) return null;
    if (!(child instanceof HTMLElement)) continue;
    const rect = relative(child.getBoundingClientRect(), box);
    parts.set(child, { rect, parent: child.parentElement, text: textRun(child, box) });
  }
  const rgb = (match) => match.slice(1).map((component) => Number(component) / 255);
  return { w: box.w, h: box.h, color: fill.input, fill: rgb(fill), stroke: rgb(stroke), border, clip, parts };
}

// Last measurement of each card, for the next capture() that finds it offscreen
const measured = new WeakMap();

/** measureContent(), kept for reuseContent(). */
export function readContent(el, box, cs) {
  const content = measureContent(el, box, cs);
  if (content) measured.set(el, { content, name: el.getAttribute("class"), text: el.textContent });
  else measured.delete(el);
  return content;
}

/**
 * readContent() for a card nobody can see. Most of capture() goes to reading
 * styles and text boxes that only a card resizing into view ever needs. So a
 * card with the same size, class, color, text and child boxes as last time
 * gets its last measurement back.
 */
export function reuseContent(el, box, cs) {
  const old = measured.get(el);
  return old && !box.angle && unchanged(el, box, cs, old) ? old.content : readContent(el, box, cs);
}

const same = (a, b) => Math.abs(a - b) < 0.1; // equal grid columns differ by 1/64px

function unchanged(el, box, cs, { content, name, text }) {
  const { w, h, color, parts } = content;
  if (!same(box.w, w) || !same(box.h, h) || el.getAttribute("class") !== name ||
      cs.backgroundColor !== color || el.textContent !== text) return false;
  let count = 0;
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_ELEMENT);
  for (let child = walker.nextNode(); child; child = walker.nextNode()) {
    if (!(child instanceof HTMLElement)) continue;
    const old = parts.get(child);
    if (old?.parent !== child.parentElement) return false;
    const r = child.getBoundingClientRect();
    if (!same(r.width, old.rect.w) || !same(r.height, old.rect.h)) return false;
    // A display: none child has no box: its rect is all zeros wherever the card is
    if ((r.width || r.height) &&
        (!same(r.left - box.x, old.rect.x) || !same(r.top - box.y, old.rect.y))) return false;
    count++;
  }
  return count === parts.size;
}

function valid(r) {
  return r && r.w > 0 && r.h > 0;
}

export function planContent(root, first, last, options, pool) {
  if (!last || first.clip !== last.clip || first.parts.size !== last.parts.size) return null;
  const { children = true } = options;
  const layers = [];
  let selected = 0;

  function visit(el, match) {
    const a = first.parts.get(el);
    const b = last.parts.get(el);
    if (!a || !b || a.parent !== b.parent || !valid(a.rect) || !valid(b.rect) ||
        layers.length >= MAX_LAYERS || pool.entries.has(el)) return false;
    const cs = getComputedStyle(el);
    if (cs.visibility !== "visible") return false;
    const control = el.matches(CONTROL);
    if (unsupported(el, cs) || cs.boxShadow !== "none" || cs.textShadow !== "none" ||
        cs.opacity !== "1" || cs.display === "inline" || cs.position === "fixed" ||
        (!control && (el.scrollWidth > b.rect.w + 1 || el.scrollHeight > b.rect.h + 1))) return false;

    const flex = /flex|grid/.test(getComputedStyle(el.parentElement).display);
    const z = flex || cs.position !== "static" ? Number(cs.zIndex) || 0 : 0;
    const order = flex ? Number(cs.order) : 0;
    const distorted = match && Math.abs(a.rect.w * b.rect.h / (a.rect.h * b.rect.w) - 1) > 0.01;
    const resize = distorted && control;
    if (resize && (el.parentElement !== root || cs.boxSizing !== "border-box")) return false;

    function add(from, to, text = false) {
      layers.push({ el, from, to, text, surface: b.rect, z, order, resize, match,
        rank: match ? selected++ : 0, rect: { ...from } });
    }

    if (!distorted || resize || (!el.childElementCount && b.text === undefined)) {
      add(a.rect, b.rect);
      return true;
    }
    // A stretching transparent row isn't a visual unit. A raw text run stays
    // on the row's own drawable, anchored to its Range instead of its empty space.
    if (z || order || cs.overflow !== "visible" || cs.backgroundColor !== "rgba(0, 0, 0, 0)" ||
        cs.backgroundImage !== "none" || cs.borderWidth !== "0px") return false;
    if (b.text !== undefined || a.text !== undefined) {
      if (!valid(a.text) || !valid(b.text)) return false;
      add(a.text, b.text, true);
    }
    for (const child of el.children) if (!visit(child, true)) return false;
    return true;
  }

  for (const child of root.children) {
    if (!visit(child, children === true || (typeof children === "string" && child.matches(children)))) return null;
  }
  if (!selected && (root.childElementCount || children !== true)) return null;
  // Each updateElementGeometry call also raises that target in native hit order.
  // Keep one stable order for draw and hit testing, independent of timing rank.
  layers.sort((a, b) => a.z - b.z || a.order - b.order);
  const bounded = (n, low) => Number.isFinite(n) ? Math.max(low, Math.min(0.6, n)) : 0;
  return { first, last, layers, selected, lead: bounded(options.axisLead, -0.6),
    stagger: selected > 1 ? bounded(options.stagger, 0) : 0 };
}

// Allow intentional overflow. Otherwise keep a trailing-aligned child inside
// the actual spring bounds even if its axis leads or its siblings stagger.
function place(start, end, spaceA, spaceB, room, phase) {
  if (spaceA <= 0 || spaceB <= 0 || start < 0 || end < 0 || start > spaceA || end > spaceB) {
    return mix(start, end, phase);
  }
  const anchor = mix(start / spaceA, end / spaceB, phase);
  const delta = room - mix(spaceA, spaceB, phase);
  return Math.max(0, Math.min(room, mix(start, end, phase) + delta * anchor));
}

export function layoutContent(plan, box, params) {
  const { first, last, layers, lead, stagger, selected } = plan;
  const dw = last.w - first.w, dh = last.h - first.h;
  const t = dw || dh ? clamp(Math.abs(dw) >= Math.abs(dh) ? (box.w - first.w) / dw : (box.h - first.h) / dh) : 1;
  for (let i = 0; i < 3; i++) {
    params[i] = mix(first.fill[i], last.fill[i], t);
    params[4 + i] = mix(first.stroke[i], last.stroke[i], t);
  }
  params[3] = mix(first.border, last.border, t);
  for (const { from, to, match, rank, rect } of layers) {
    if (!match) {
      rect.x = to.x * box.w / last.w;
      rect.y = to.y * box.h / last.h;
      rect.w = to.w * box.w / last.w;
      rect.h = to.h * box.h / last.h;
      continue;
    }
    const delay = stagger * rank / Math.max(1, selected - 1);
    const phase = (t - delay) / (1 - stagger);
    const tx = clamp((phase - Math.max(0, -lead)) / (1 - Math.abs(lead)));
    const ty = clamp((phase - Math.max(0, lead)) / (1 - Math.abs(lead)));
    rect.w = mix(from.w, to.w, t);
    rect.h = mix(from.h, to.h, t);
    rect.x = place(from.x, to.x, first.w - from.w, last.w - to.w, box.w - rect.w, tx);
    rect.y = place(from.y, to.y, first.h - from.h, last.h - to.h, box.h - rect.h, ty);
  }
}
