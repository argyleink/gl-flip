# GlFlip

**A zero-dependency WebGL2 FLIP & spring-physics UI transition engine.**

GlFlip bridges native DOM layout and GPU shaders. Instead of fighting CSS keyframes or losing momentum on interruption, GlFlip measures your real DOM elements, projects only the elements that are actively moving onto a single shared fixed full-screen WebGL2 glass layer, and drives them with damped harmonic oscillator springs and composable GLSL ES 3.00 shaders.

---

## What It's Good For

- **Interruptible Layout Transitions (FLIP):** Bento grids, filterable/sortable catalogs, modals, and shared-element morphs that can be retargeted mid-flight at any moment—preserving velocity and curving naturally into the new destination.
- **Tactile Physics Gestures:** Drag-and-flick Kanban cards, corner-snapping Picture-in-Picture docks, and magnetic hover states where release velocity predicts landing zones.
- **Shader-Driven UI Polish:** 3D cloth billowing, analytical SDF rounded-corner masking, GlinUI-inspired Liquid Glass optical refraction, directional velocity motion blur, ink dissolves, and page curls—without writing a line of GLSL.
- **Progressive Enhancement:** Automatically scales across browsers using a 3-tier pipeline:
  1. **Tier 1:** Chrome HTML-in-Canvas (`gl.texElementSubImage2D`) for native GPU DOM snapshots.
  2. **Tier 2:** Zero-allocation WebGL2 high-DPI Canvas2D DOM rasterizer with `Range`-measured typography (works in all WebGL2 browsers).
  3. **Tier 3:** Standard Web Animations API CSS Transform FLIP fallback.

---

## Quick Start

Serve the repository with any static HTTP server (required for native ES Modules):

```bash
python3 -m http.server 8080
# or: npx serve .
```

Open `http://localhost:8080/playground/` to explore all 6 interactive demos.

---

## Basic Usage

```js
import { createGlFlip } from "./src/index.js";

const flip = createGlFlip({
  vertexEffect: "cloth",        // "cloth" | "jelly" | "perspective3d" | "pageCurl" | "shatter" | "rubberBand" | "none"
  fragmentEffect: "liquidGlass",// "liquidGlass" | "glassSheen" | "dissolve" | "refraction" | "holo" | "ripple" | "glitch" | "none"
  physics: "fluid",             // "fluid" | "snappy" | "bouncy" | "swoop" | "heavy" | "whip" | "debugSlow"
  motionBlur: 0.65,             // 0.0 to 2.5 directional velocity blur
  debug: false,                 // Telemetry HUD (off by default)
  htmlInCanvas: true,           // Tier 1: draw your real elements via HTML-in-Canvas where supported
  parkIdleMs: 600,              // how long a settled element stays in the glass canvas before going home
});

// 1. Standard FLIP layout transition (always interruptible)
const cards = [...document.querySelectorAll(".card")];
flip.transition(cards, () => {
  card.classList.toggle("expanded");
});

// 2. Content-changing morph (enables cross-fade between old & new DOM snapshots)
flip.transition(modal, () => {
  modal.classList.toggle("open");
  modal.querySelector("h2").textContent = "Updated Content";
}, { contentChanged: true, vertexEffect: "perspective3d" });

// 3. Magnetic cursor pull
flip.attachMagnetic(card, { strength: 12 });

// 4. Drag & flick with release velocity handoff
flip.makeDraggable(card, {
  handle: ".drag-handle",       // optional: selector inside `card`, or an element
  onDrop(el, { x, y, vx, vy }) {
    // Move `el` to its new DOM container; GlFlip carries (vx, vy) into the landing spring
    targetColumn.appendChild(el);
  },
});
```

### Drag handles keep the rest of the element real HTML

Without `handle`, a pointerdown anywhere on the element starts a drag (and is `preventDefault`ed, so its text can't be selected). With `handle`, only a pointerdown on the handle (or inside it) prevents default, captures the pointer and drags; everywhere else the element selects text, clicks and scrolls like normal HTML, parked in the glass canvas or not.

Protect touch gestures with `touch-action` on the handle alone, not `user-select: none` on the card:

```css
.drag-handle { touch-action: none; cursor: grab; }
```

On touch, the handle drags and the card body scrolls the page. For clickable cards, ignore a `click` that ends a text-selecting drag (the playground's `onCardClick()` checks for a non-collapsed selection inside the card plus pointer travel).

---

## Rendering tiers (progressive enhancement)

GlFlip picks the best tier per element, at the moment it starts moving. You add no markup.

1. **HTML-in-Canvas (Tier 1).** Where `texElementSubImage2D` exists (Chrome with `CanvasDrawElement`), a moving element is *parked*. It is moved with `moveBefore()` into the glass canvas, marked `drawable`, and drawn from the browser's own paint record, so text, fonts, filters and form controls match exactly. A `<glflip-slot>` placeholder holds its place in layout. Hit testing follows it via `updateElementGeometry()`.
2. **Canvas2D rasterizer (Tier 2).** Used when Tier 1 is unavailable, or when an element fails the fidelity check (below). The element is hidden in place and drawn from a rasterized texture.
3. **CSS FLIP.** Used when there is no WebGL2.

### Parking policy: do the hard work on demand, keep what's done

- **Nothing is eager.** The canvas, GL context, shaders and mesh are created on first use. An element is parked only when a `transition`, `attachMagnetic` or `makeDraggable` actually moves it.
- **Reused, not redone:** the GL context, shaders, mesh, textures, placeholder and measured geometry. The fidelity verdict is cached per element and class name. A texture is re-uploaded only when the snapshot changed (the canvas `paint` event lists changed elements, plus a MutationObserver/ResizeObserver mark). A warm re-upload of 12 cards costs about 0.5 ms in total.
- **The element goes home only for a measured reason:**
  - It has been settled for `parkIdleMs`.
  - The page scrolls or resizes. A parked element is fixed in the canvas, so it would need a redraw every scroll frame.
  - The author mutates it, or the pointer or focus lands on page content it covers.
  - The WebGL context is lost.
  - A new `capture()` needs its real layout.

  While parked and asleep it costs nothing. Going home costs about 0.04 ms per element.
- **Fidelity check.** Parking moves an element out of its parent, so ancestor selectors, `:nth-child`, inherited custom properties, container queries and grid/flex sizing can change. Inherited text properties are copied, and the size is pinned. The first time an element parks, a single read compares key computed styles (background, color, font, `grid-template-columns`, offsets) against home. On any mismatch it falls back to Tier 2, and the verdict is cached.

### Measured (Chrome 158, 1440×900, 12 cards, real visible Chrome)

| | HTML-in-Canvas | Rasterizer |
| :--- | :--- | :--- |
| First transition, sync cost of `transition()` | 7.9 ms (park + check + 12 ghosts) | 13.2 ms (24 rasterizations) |
| Warm transition, sync cost | 2–4 ms | 1–2 ms (textures cached) |
| Warm transition, total main-thread task time over the 1.4 s flight | 35–57 ms | 23–38 ms |
| Library work inside a warm HIC flight | park 1.7 ms, home 0.5 ms, uploads 0.5 ms, geometry 4.3 ms (636 calls) | — |

HIC costs a little more per warm flight, but it draws the real element: live text, caret, focus ring, video frames and hover state, with no rasterizer approximations.

| At rest, after a transition | Main-thread task time |
| :--- | :--- |
| Homed, idle for 3 s | 0.4–0.7 ms |
| Parked and asleep, idle for 3 s | 0.4 ms |
| Parked and kept correct (render loop on), idle for 3 s | 61–75 ms |
| Scrolling for 1 s, homed | 25 ms |
| Scrolling for 1 s, kept parked | 53 ms |

So staying parked is free only while nothing moves. Scroll, resize, and author code that queries the DOM are why elements go home.

### Why not leave it in the canvas with `display: none`?

Tested: `display: none` on a parked element drops its paint record, so there is nothing to draw. It also blurs focus and restarts CSS animations. `visibility: hidden` also drops the record. GlFlip keeps the element rendered and moves it home when it would otherwise mislead layout or author code.

### Handoffs (no blank or doubled frame)

WebGL drawing done inside the canvas `paint` event is presented a frame late. In the frame where elements move into the canvas, it is not presented at all. GlFlip therefore draws in `requestAnimationFrame`, uploading the snapshot recorded in the previous frame. The single move-in frame is covered by the first of these that applies:

1. The element's cached texture, if it is still valid (any warm transition).
2. A one-frame *ghost*: an inert, `aria-hidden`, id-less clone in the element's own parent, positioned where the GL frame would draw it.
3. A one-off raster, for subtrees a clone would disturb (media, iframes, canvases, custom elements).

Going home redraws the glass layer in the same task, so the DOM and the canvas swap atomically.

### What moving preserves, and what it doesn't

Preserved (via `moveBefore`, verified):
- focus, caret and selection; typing into a parked input works
- scroll position of inner scrollers
- running CSS animations
- media and iframe state
- pointer capture during a drag
- ResizeObserver: no notifications, because the size is pinned

Not faithful while parked:
- `element.parentElement`, `querySelectorAll` on the old parent, and `:has()`/descendant selectors from former ancestors. For example, a parent's `:focus-within` outline turns off while parked.
- Author MutationObservers on the parent see the `childList` move and the move home.
- Ghosts are siblings for one frame (inert and unfocusable, but visible to `childList` observers).
- `display: contents` and table-part elements are not parked; they use Tier 2.

Drag drops call `onDrop` with the element already home, so DOM moves in `onDrop` work as before.

---

## Architecture (`src/`)

| File | Responsibility |
| :--- | :--- |
| `src/index.js` | Public `GlFlip` controller (`capture`, `play`, `transition`, `attachMagnetic`, `makeDraggable`), offscreen/stationary culling, scroll-delta sync, and `prefers-reduced-motion` handling. |
| `src/core/GlassLayer.js` | Strict singleton fixed full-screen WebGL2 `<canvas>` (`z-index: 900`), premultiplied alpha blending, shared 28×28 subdivided mesh, z-index draw sorting, and `webglcontextlost` recovery. |
| `src/core/TexturePool.js` | LRU VRAM cache (128 MB budget), persistent scratch `<canvas>`, reusable copy FBO, `texSubImage2D` storage reuse, `Range`-accurate text layout, and per-element observer cleanup. |
| `src/core/ShaderPipeline.js` | Composable GLSL ES 3.00 shader builder with analytical SDF rounded-box masking, 9-tap directional motion blur, `KHR_parallel_shader_compile` async linking, and idle pre-warming. |
| `src/core/Physics.js` | Sub-stepped damped harmonic oscillator springs (`<= 8ms` integration steps), independent X/Y swoop configs, `0.1x` slow-motion debug preset, and `VelocityTracker`. |
| `src/core/Parking.js` | Tier 1 parking: `<glflip-slot>` placeholders, batched `moveBefore` in/out of the glass canvas, cached fidelity verdicts, one-frame ghosts, orphan sweep. |
| `src/core/DebugHUD.js` | Optional floating telemetry pill (FPS, sleep state, active springs, shader compilation mode, VRAM usage). |

---

## Performance & Accessibility Guarantees

- **0% GPU at Rest:** The `requestAnimationFrame` loop automatically sleeps when all springs settle and wakes only on interaction or scroll.
- **Offscreen & Stationary Culling:** Elements outside the viewport do nothing, and unmoved siblings never enter WebGL textures.
- **Reduced Motion:** Respects `prefers-reduced-motion: reduce` automatically, disabling vertex/fragment shaders and switching to a crisp, damped spring.
