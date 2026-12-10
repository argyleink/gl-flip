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
  onDrop(el, { x, y, vx, vy }) {
    // Move `el` to its new DOM container; GlFlip carries (vx, vy) into the landing spring
    targetColumn.appendChild(el);
  },
});
```

---

## Architecture (`src/`)

| File | Responsibility |
| :--- | :--- |
| `src/index.js` | Public `GlFlip` controller (`capture`, `play`, `transition`, `attachMagnetic`, `makeDraggable`), offscreen/stationary culling, scroll-delta sync, and `prefers-reduced-motion` handling. |
| `src/core/GlassLayer.js` | Strict singleton fixed full-screen WebGL2 `<canvas>` (`z-index: 900`), premultiplied alpha blending, shared 28×28 subdivided mesh, z-index draw sorting, and `webglcontextlost` recovery. |
| `src/core/TexturePool.js` | LRU VRAM cache (128 MB budget), persistent scratch `<canvas>`, reusable copy FBO, `texSubImage2D` storage reuse, `Range`-accurate text layout, and per-element observer cleanup. |
| `src/core/ShaderPipeline.js` | Composable GLSL ES 3.00 shader builder with analytical SDF rounded-box masking, 9-tap directional motion blur, `KHR_parallel_shader_compile` async linking, and idle pre-warming. |
| `src/core/Physics.js` | Sub-stepped damped harmonic oscillator springs (`<= 8ms` integration steps), independent X/Y swoop configs, `0.1x` slow-motion debug preset, and `VelocityTracker`. |
| `src/core/DebugHUD.js` | Optional floating telemetry pill (FPS, sleep state, active springs, shader compilation mode, VRAM usage). |

---

## Performance & Accessibility Guarantees

- **0% GPU at Rest:** The `requestAnimationFrame` loop automatically sleeps when all springs settle and wakes only on interaction or scroll.
- **Offscreen & Stationary Culling:** Elements outside the viewport do nothing, and unmoved siblings never enter WebGL textures.
- **Reduced Motion:** Respects `prefers-reduced-motion: reduce` automatically, disabling vertex/fragment shaders and switching to a crisp, damped spring.
