# GlFlip

**A zero-dependency WebGL2 FLIP & spring-physics UI transition engine.**

GlFlip bridges native DOM layout and GPU shaders. Instead of fighting CSS keyframes or losing momentum on interruption, GlFlip measures your real DOM elements, projects only the elements that are actively moving onto a single shared fixed full-screen WebGL2 glass layer, and drives them with damped harmonic oscillator springs and composable GLSL ES 3.00 shaders. Where the browser supports HTML-in-Canvas, it draws your real elements, moved into the canvas on demand and moved back when they settle; elsewhere it draws a rasterized copy.

Plain ES modules with no runtime dependencies. The source runs in the browser as is, and `npm run build` makes a minified bundle. LLMs and coding agents: see [`llms.txt`](./llms.txt).

---

## What It's Good For

- **Interruptible Layout Transitions (FLIP):** Bento grids, filterable/sortable catalogs, modals, and shared-element morphs that can be retargeted mid-flight at any moment—preserving velocity and curving naturally into the new destination.
- **Tactile Physics Gestures:** Drag-and-flick Kanban cards, corner-snapping Picture-in-Picture docks, and magnetic hover states where release velocity predicts landing zones.
- **Live, Interactive Surfaces:** Forms you can keep typing into while they fly and wobble (`DrawableSurface`), and custom-driven scenes such as a 3D carousel (`drive()`).
- **Shader-Driven UI Polish:** 3D cloth billowing, analytical SDF rounded-corner masking, GlinUI-inspired Liquid Glass optical refraction, directional velocity motion blur, ink dissolves, and page curls—without writing a line of GLSL.
- **Progressive Enhancement:** Automatically scales across browsers using a 3-tier pipeline:
  1. **Tier 1:** Chrome HTML-in-Canvas (`gl.texElementSubImage2D`) for native GPU DOM snapshots.
  2. **Tier 2:** High-DPI Canvas2D DOM rasterizer feeding WebGL2, with `Range`-measured typography (works in all WebGL2 browsers).
  3. **Tier 3:** Standard Web Animations API CSS Transform FLIP fallback.

---

## Quick Start

The playground imports `src/` directly, so it needs no install or build. The deployed copy loads `dist/` instead ([`netlify.toml`](./netlify.toml)). Serve the repository over HTTP:

```bash
python3 -m http.server 8080
# or: npx serve .
```

Open `http://localhost:8080/playground/` to explore the demos. The toolbar switches vertex effect, fragment effect, physics and motion blur, and toggles the telemetry HUD and reduced motion. Choose Goo under Vertex to adjust the connection distance, [drag two circles apart](./playground/goo.html) to compare it with the gap, or jump to [iOS 27 Liquid Glass Select](./playground/#select-demo) to see Goo morph a customizable `<select>` (`appearance: base-select`).

| # | Demo | Shows |
| :-- | :--- | :--- |
| 01 | Interruptible Widget Bento | `transition()` retargeted mid-flight, magnetic hover |
| 02 | Industrial Object Archive | filtering and sorting a catalog |
| 03 | Dual-Pane Studio Showcase | elements flying between panes |
| 04 | Swoop Trajectories & 3D Dialog Morph | `swoop` physics, content-changing morph |
| 05 | Momentum Kanban & Corner-Snap PiP | `makeDraggable()` with grip handles |
| 06 | Form Studies in Real 3D | 3D carousel on a native scroll container, custom shaders through `drive()` |
| 07 | Form in Flight | `DrawableSurface`: a working form while it moves |
| 08 | Keystroke Jelly | `DrawableSurface.kick()` on every keypress |
| 09 | Setlist Shuffle | live drag-to-reorder (neighbours retargeted mid-flight), shared-element sort underline |
| 10 | Notification Stack | collapsed deck to list and back mid-flight, new cards pushed in, swipe or fling to dismiss (released with your velocity), tap to expand, snooze to the bottom |
| 11 | Contact Sheet | shared-element lightbox: a thumb flies into a live, editable print; drag or flick down to drop it back, arrows swap prints mid-flight |
| 12 | Pick & Pack | fly-to-bag: one element per product travels shelf ⇄ bag (no clones), the bag morphs from a packed chip stack to a list, every click retargets what is in the air; per-place classes keep parked elements looking right |
| 13 | The Opera Game | Morphy's 1858 game, one element per piece: step, jump to any move (each piece takes one flight), captures fly to the captor's tray and back out when you scrub back, turning the board sends all 32 across at once; `data-gl-transparent` keeps glyph pieces unbacked in the raster tier |
| 14 | Zoom Calendar | semantic zoom month ⇄ week ⇄ day with one element per plan and per weekday label (bars, time blocks, dots, rows are places, not copies), a shared tab underline, drag a week block to another day/time (quarter-hour snap, live time while held, overlaps slide into lanes); every tab/day/plan click retargets what is in the air |
| 15 | [Director’s Cut](./playground/#directors-cut) | Switch four looping videos mid-flight with `DrawableSurface`. Drag a feed onto the program for picture in picture or select it from the menu. Each video keeps its own timecode. |
| 16 | Word Rack | type to spell: one element per letter tile travels rack ⇄ word row, every keystroke (letters, Backspace, Shuffle) retargets tiles still in the air; a found word is filed as a chip that grows out of the word row's rect; keyboard first, works in both tiers |
| 17 | [iOS 27 Liquid Glass Select](./playground/#select-demo) | customizable `<select>` (`appearance: base-select`, Nice Select foundation) with unified WebGL2 Liquid Glass Goo morphing, calibrated iOS 27 open/close springs, aligned and pull-down placement, light/dark toggle, concentric sticky optgroup legends, and RTL support |
| 18 | [Home Screen](./playground/#demo-home-screen) | one element per app icon across three places (home grid, a folder’s 3×3 preview, the open folder): drag to reorder with live neighbours, drop on an icon to make a folder or on a folder to file it, the folder’s backdrop and name morph tile ⇄ panel, drag an app out to put it back (a one-app folder dissolves); every tap, drop or Reset retargets what is in the air; keyboard: arrows, G to group, Delete to take out |

To try Tier 1, run Chrome with `--enable-features=CanvasDrawElement`. Every demo also works without it.

---

## Basic Usage

For native browser imports without a build, use `./src/index.js` as shown below.

If your app resolves package imports, run `npm install` in your gl-flip clone, which also builds `dist/`. Then run `npm install /path/to/gl-flip` in your app and use `import { createGlFlip } from "gl-flip"`. The package includes TypeScript declarations and points to the [production build](#production-build), so run `npm run build` in the clone after you change `src/`. It is not published on npm.

```js
import { createGlFlip } from "./src/index.js";

const flip = createGlFlip({
  // Leave effects unset for automatic resize preservation. Other moves
  // still use the default cloth vertex and liquidGlass fragment effects.
  physics: "fluid",             // "fluid" | "snappy" | "bouncy" | "swoop" | "heavy" | "whip" | "debugSlow"
  motionBlur: 0.65,             // 0.0 to 2.5 directional velocity blur
  gooDistance: 24,              // edge gap in CSS px for vertexEffect: "goo"
  htmlInCanvas: true,           // Tier 1: draw your real elements via HTML-in-Canvas where supported
  parkIdleMs: 600,              // how long a settled element stays in the glass canvas before going home
});

// 1. Standard FLIP layout transition (always interruptible)
const cards = [...document.querySelectorAll(".card")];
flip.transition(cards, () => {
  cards[0].classList.toggle("expanded");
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

## API

`createGlFlip(options)` (or `new GlFlip(options)`) returns a controller. Create one per page and share it. The glass canvas is a page-wide singleton, so `segments` (default 28) and `maxVramMB` (default 128) only apply to the first instance.

| Method | What it does |
| :--- | :--- |
| `transition(els, mutate, opts)` | `capture()`, run `mutate()`, `play()`. `els` is one element or an array. |
| `capture(els, opts)` / `play(snapshot, opts)` | The two halves, for when the mutation can't be a synchronous callback. |
| `attachMagnetic(el, { strength, vertexEffect, fragmentEffect, gooDistance })` | Cursor pull on hover (not for touch). Returns an unbind function. |
| `makeDraggable(el, { handle, onDrop, vertexEffect, fragmentEffect, gooDistance })` | Drag and flick. Returns an unbind function. |
| `drive(el, body, { vertexEffect, fragmentEffect, gooDistance, zIndex, params, cull, keepAlive })` | Hand an element to your own physics body (see below). Returns the track, or `null` without WebGL2. |
| `release(el)` | Return an element to plain DOM rendering and keep its cached textures for reuse. |
| `forget(el)` | Call before `el.remove()` to release the element and drop its cached textures and observers, even after the animation ends. |
| `wake()` | Restart the loop after changing a driven body. |
| `setEffects({ vertexEffect, fragmentEffect, gooDistance })`, `setPhysics(preset)`, `setMotionBlur(n)` | Change defaults at runtime. |
| `attachGraph(build)` | Draw the whole glass layer through a [render graph](#rendergraph-gl-flipgraph): trails, bloom, goo across many cards. Returns a function that detaches it. |
| `setReducedMotionOverride(bool)` | Force reduced motion. |
| `dispose()` | Homes every element and removes listeners. |

Per-call `opts` for `transition()` / `play()`: `contentChanged`, `forceUpload`, `vertexEffect`, `fragmentEffect`, `gooDistance`, `physics`, `zIndex`, `vx`, `vy` (impulse velocity in px/s), `keepAlive`, `scrollClip` and the resize options below. Elements that start and land in the same scroll container are clipped to it in flight and ride its scroll; `scrollClip: false` lets them fly over its edges. If you call `capture()` and `play()` separately, pass the same options to both so `capture()` measures the right starting layout. They can be frames apart: an element that was already flying keeps its old size and picture until `play()`, for up to a second.

An element's own opacity flies with its move: change it in `mutate()` (class or inline) and it fades from what was on screen to the new value, also when interrupted. Don't put a CSS `transition` on `opacity` for the same element, or the flight reads the transition's start value as its end. An element that ends below full opacity is drawn by the raster tier.

If the mutation shortens the page and the browser clamps the window scroll, first positions move with the page. A scroll you make yourself in `mutate()` is left alone: elements fly from where they were on screen.

For vertex effects choose `cloth`, `jelly`, `goo`, `perspective3d`, `pageCurl`, `shatter`, `rubberBand` or `none`. For fragment effects choose `liquidGlass`, `glassSheen`, `dissolve`, `refraction`, `holo`, `ripple`, `glitch` or `none`.

`attachMagnetic` and `makeDraggable` default to `cloth` + `liquidGlass`, not the instance's effects, and do nothing without WebGL2 (a draggable element does not drag there).

`physics` takes a preset name or a config: `{ stiffness, damping, mass, timeScale }`, optionally with per-axis `x`, `y`, `w`, `h` objects.

Named exports: `createGlFlip`, `GlFlip`, `DrawableSurface`, `supportsHtmlInCanvas`, `Parking`, `PHYSICS_PRESETS`, `VERTEX_PRESETS`, `FRAGMENT_PRESETS`, `VelocityTracker`.

The rasterizer reads an optional `data-gl-grad="#111, #333"` attribute and paints that gradient as the element's background. An element with no background of its own is backed with white in the raster tier unless it carries `data-gl-transparent` (for glyphs or labels that sit on a patterned surface).

### Resizing a card

When a card widens, its text and icons can keep their proportions. On supported HTML-in-Canvas resizes, GlFlip draws the frame and children separately. The children stay inside the card while it parks in the shared canvas.

```js
const flip = createGlFlip();
flip.transition(card, () => card.classList.toggle("expanded"), {
  axisLead: 0.25, // move horizontally first
  stagger: 0.1,   // spread child starts over 10% of the motion
});
```

`createGlFlip()`, `transition()`, `capture()` and `play()` accept these resize options:

- `contentFit: "preserve"` (default) tries separate layers for plain, solid cards with a uniform circular radius in CSS px. `"stretch"` scales the whole snapshot.
- `radiusMode: "auto"` (default) keeps the authored uniform pixel radius and clamps it to half the current short side at draw time. `"endpoints"` interpolates the two already-clamped radii.

`transition()`, `capture()` and `play()` also accept:

- `children: true` (default) selects automatically. Pass a CSS selector like `".icon, .label"` to match direct children, or `false` to skip preservation.
- `axisLead` ranges from `-0.6` (y first) to `0.6` (x first). Default `0` moves both axes together.
- `stagger` spreads child start times over a fraction of the motion, from `0` (default) to `0.6`.

Leave `vertexEffect` and `fragmentEffect` unset or set them to `"none"` for preservation. Explicitly requesting either effect, even a default like `"cloth"`, applies it to the whole card as one layer. `contentChanged`, `forceUpload`, `keepAlive`, unsupported layouts and the rasterizer also use one layer. A flat snapshot can still contain prepainted corners. The separate frame avoids that second mask on eligible cards.

GlFlip inspects up to 96 descendant elements and promotes at most 32 layers per card. Transparent layout rows can split into smaller layers. A native field that changes aspect ratio needs new pixels while it resizes. A control crossing a rounded clip can also trigger an upload. Promoted cards return home at rest without waiting for `parkIdleMs`.

[Why nested layers, and what to test](./docs/content-fit.md). Serve the repo root and open [the nine resize tests](./tests/resize.html) in a browser with nested HTML-in-Canvas support. Use `?stretch` to test the opt-out.

### Goo

```js
flip.setEffects({ vertexEffect: "goo", fragmentEffect: "none", gooDistance: 24 });
flip.transition(cards, () => grid.classList.toggle("compact"));
```

Two active goo tracks form a smooth bridge when their rounded edges come within `gooDistance` CSS pixels. Increase it to connect sooner. Set it to `0` to turn the bridge off. A per-call distance overrides the default. If the two distances differ, the smaller one wins.

The bridge blends the snapshots' edge colors behind the elements. Use opaque fills and `fragmentEffect: "none"` for a continuous surface. Each element keeps its own content and hit box. The effect ramps in and out with the spring. Stationary DOM siblings don't participate. Use [`drive()`](./playground/goo.html) to keep a pair connected at rest. Reduced motion and CSS fallback skip the bridge.

### Custom shaders

Add a GLSL snippet to `VERTEX_PRESETS` or `FRAGMENT_PRESETS` under a new name before first use, then pass that name as an effect.

```js
VERTEX_PRESETS.lift = `
  vec3 applyVertexEffect(vec2 aPos, vec2 local, vec2 size, vec2 vel, float mixVal, float time, float effect, out vec3 normal) {
    normal = vec3(0.0, 0.0, 1.0);
    return vec3(local, sin(aPos.x * 3.14159265) * 40.0 * effect);
  }
`;
FRAGMENT_PRESETS.dim = `
  vec4 applyFragmentEffect(sampler2D tFrom, sampler2D tTo, vec2 uv, vec3 normal, vec2 vel, float mixVal, float time, float sdf, float effect) {
    vec4 c = sampleBase(tFrom, tTo, uv, vel, mixVal);
    return vec4(c.rgb * (1.0 - 0.3 * effect), c.a);
  }
`;
```

`effect` ramps from 0 to 1 and back, so a shader that scales by it starts and ends flat. Colors are premultiplied alpha. `uniform vec4 uParams[2]` carries per-track data from `drive()`.

### Driven tracks

`drive()` replaces the built-in spring with your `body`, which must provide `step(dt)`, `isResting()`, `current` (`{x, y, w, h, radius}` in viewport px, plus optional `corners`: `[tl, tr, br, bl]` radii, and `angle` in degrees), `velocity` (`{vx, vy}`), `mix` (`{value}`), `shiftPosition(dx, dy)` and `setConfig()`. Driven tracks always use the rasterizer (Tier 2), and reduced motion is yours to handle. [`playground/carousel.js`](./playground/carousel.js) is the worked example.

### DrawableSurface

For HTML that stays live and interactive while a shader warps it. The stage's element children become items.

```js
import { DrawableSurface } from "./src/index.js";

const surface = new DrawableSurface(stage, { vertexEffect: "jelly", physics: "bouncy" });
surface.moveTo(card, { x: 40, y: 20, scale: 1 }); // stage CSS px, interruptible
surface.kick(card, 0, 300);                        // nudge without moving the rest position
```

Also: `add(el)`, `rectOf(el)`, `size`, `resting`, `mode`, `setEffects()`, `setPhysics()`, `setReducedMotionOverride()`, `dispose()`. Options: `vertexEffect`, `fragmentEffect`, `gooDistance`, `physics`, `motionBlur`, `forceFallback`.

Unlike parking, items move into the canvas once, at construction. Without HTML-in-Canvas the same springs drive a CSS transform, with no shader. You supply the layout CSS:

```css
.stage { position: relative; height: 400px; }
.gl-surface-canvas { position: absolute; inset: 0; width: 100%; height: 100%; display: block; }
.gl-surface-item { position: absolute; top: 0; left: 0; transform-origin: 0 0; }
.gl-surface-canvas > .gl-surface-item { position: static; }
```

### SlugSurface (`gl-flip/slug`)

Opt-in cards and text drawn with no DOM: analytical rounded shells and glyphs evaluated per pixel from the font's curves, using Eric Lengyel's [Slug](https://github.com/EricLengyel/Slug) algorithm. It needs WebGL2 and a TrueType file, not HTML-in-Canvas. A surface is one instanced draw in z order, and its text stays sharp at any scale.

```js
import { SlugSurface, loadTtf } from "./src/slug.js"; // or "gl-flip/slug"

const font = await loadTtf("/fonts/PlusJakartaSans.ttf", { axes: { wght: 400 } });
const surface = new SlugSurface(stage, font, { physics: "bouncy" }); // stage: a positioned element
const card = surface.add({
  x: 24, y: 24, w: 180, h: 72, radius: 14,
  fill: "#ffffff", stroke: "rgba(17,17,17,0.16)", strokeWidth: 1,
  lines: [
    { text: "Order #1042", size: 14, color: "#111111", x: 12, y: 10, reserve: 20 },
    { text: "Shipped · AV To", size: 11, color: "#555555", x: 12, y: 32 },
  ],
});

surface.moveTo(card, { x: 240, y: 80, scale: 2.5 }); // interruptible
surface.setText(card, 0, "Order #1043");            // rewrites those glyphs in place
```

Also: `remove(card)`, `kick(card, vx, vy)`, `setStyle(card, { fill, stroke, strokeWidth, radius, opacity, zIndex })`, `rectOf(card)`, `hitTest(stageX, stageY)`, `setPhysics()`, `setOpticalWeight(0..1)`, `setReducedMotionOverride()`, `renderNow()`, `dispose()`. Colors are `#hex`, `rgb()`, `rgba()` or `[r, g, b, a]` in 0 to 1. `reserve` keeps spare glyph slots so longer text still fits in place.

The parser (`parseTtf`, `loadTtf`) reads `cmap` formats 4 and 12, `hmtx`, `kern` format 0, `GPOS` pair kerning and the variable-font tables `fvar`, `avar`, `gvar`, `HVAR` and `GDEF`. Its line widths match Chrome's `measureText()` to 0.01 px at weights 200 to 800.

What it costs and what it leaves out:

- A frame is slower to pixels than textured quads: 1,012 against 690 µs for 256 cards. In return its memory does not grow with the card count or the DPR (0.22 against 6.3 MB, or 25 MB at DPR 2), and a text change costs 40 µs against 570.
- It needs the font file. A page cannot read a system font such as `-apple-system`. TrueType outlines only.
- No ligatures, right-to-left text, complex scripts or fallback fonts. Text is not clipped to its card.
- Slug's exact coverage is 3 to 9% less ink than Chrome's text rendering. `opticalWeight` compensates.
- Nothing is in the DOM, the accessibility tree or the tab order. Give the surface an accessible equivalent.

### RenderGraph (`gl-flip/graph`)

An opt-in texture-node graph for a WebGL2 context: a scene node, fullscreen shader nodes, a feedback node and three effects built from them (`createTrailEffect`, `createBloomEffect`, `createGlobalGooEffect`). A scene connected straight to `output()` draws to the canvas with no target.

**On GlFlip.** `flip.attachGraph(build)` draws everything on the glass layer through a graph: transitions, drags, magnetic and driven elements. `build(gl, cards)` returns the graph, and `graph.scene(cards)` is the layer.

```js
import { createGlFlip } from "./src/index.js";
import { RenderGraph, createTrailEffect } from "./src/graph.js"; // or "gl-flip/graph"

const flip = createGlFlip();
const detach = flip.attachGraph((gl, cards) => {
  const graph = new RenderGraph(gl);
  return graph.output(createTrailEffect(graph, { decay: 0.9 }).connect("scene", graph.scene(cards)));
});

detach(); // back to drawing direct, also in the middle of a flight
```

- `build` runs once when you attach and once more after a lost WebGL context. To change a uniform later, keep the node from the latest run, call `setUniform()` on it, then `flip.wake()`.
- One graph at a time. Attaching a second one replaces the first. To combine effects, connect them inside one graph.
- A trail keeps drawing after the last spring rests until it has faded, then the loop sleeps. A feedback shader of your own works the same way: the GPU reports when its picture stops changing. Round what it keeps down (`floor(prev * 255.0 * decay) / 255.0`), or the last faint levels never reach zero. While only the graph is drawing, the `time` it gets stands still.
- Decay is per frame, so a trail is shorter on a 120 Hz screen.
- An effect covers what is on the glass. A card that has landed and gone home to the DOM no longer glows.
- Reduced motion draws direct, and without WebGL2 `build` never runs.
- Targets do not count toward `maxVramMB`, which limits snapshots. `graph.vramBytes` reports them and the HUD shows them. They are freed once nothing is on the glass and nothing is left to fade.

**On a canvas of your own:**

```js
import { RenderGraph, createBloomEffect } from "./src/graph.js"; // or "gl-flip/graph"

const gl = canvas.getContext("webgl2", { premultipliedAlpha: true });
const graph = new RenderGraph(gl);
const scene = graph.scene((time) => drawScene(gl, time)); // your draw calls, premultiplied alpha
graph.output(createBloomEffect(graph, { threshold: 0.6 }).connectScene(scene));

requestAnimationFrame(function tick(now) {
  graph.render(now / 1000);
  requestAnimationFrame(tick);
});
```

A pass costs tens of microseconds on an M4 Pro and a full-size target at DPR 2 costs 19.8 MB. Targets are pooled, so a chain of any length holds two. A trail holds three. `graph.settled()` says whether another `render()` would change the picture, for a loop that wants to stop, and `graph.release()` frees the targets until the next `render()`. Passes leave blending on as `ONE, ONE_MINUS_SRC_ALPHA`.

---

## Rendering tiers (progressive enhancement)

For `transition`, `attachMagnetic` and `makeDraggable`, GlFlip picks the best tier per element, at the moment it starts moving. You add no markup.

1. **HTML-in-Canvas (Tier 1).** Where `texElementSubImage2D` exists (Chrome with `CanvasDrawElement`), a moving element is *parked*. It is moved with `moveBefore()` into the glass canvas, marked `drawable`, and drawn from the browser's own paint record, so text, fonts, filters and form controls match exactly. A `<glflip-slot>` placeholder holds its place in layout. Hit testing follows it via `updateElementGeometry()`.
2. **Canvas2D rasterizer (Tier 2).** Used when Tier 1 is unavailable, or when an element fails the fidelity check (below). The element is hidden in place and drawn from a rasterized texture.
3. **CSS FLIP.** Used when there is no WebGL2.

### Parking policy: do the hard work on demand, keep what's done

- **Nothing is eager.** The canvas, GL context, shaders and mesh are created on first use. An element is parked only when a `transition`, `attachMagnetic` or `makeDraggable` actually moves it.
- **Reused, not redone:** the GL context, shaders, mesh, textures, placeholder and measured geometry. The fidelity verdict is cached per element and class name. A texture is re-uploaded only when the snapshot changed (the canvas `paint` event lists changed elements, plus a MutationObserver/ResizeObserver mark). A warm re-upload of 12 cards costs about 0.5 ms in total.
- **The element goes home only for a measured reason:**
  - A promoted resize settled, or a flat snapshot stayed settled for `parkIdleMs`.
  - The page or a scroll container around it scrolls, or the page resizes. A parked element is fixed in the canvas, so it would need a redraw every scroll frame.
  - The author mutates it, or the pointer or focus lands on page content it covers.
  - The WebGL context is lost.
  - A new `capture()` needs its real layout.

  While parked and asleep it costs nothing. Going home costs about 0.04 ms per element.
- **Fidelity check.** Parking moves an element out of its parent, so ancestor selectors, `:nth-child`, inherited custom properties, container queries and grid/flex sizing can change. Inherited text properties are copied, and the size is pinned. The first time an element parks, a single read compares key computed styles (background, color, font, `grid-template-columns`, offsets) against home. On any mismatch it falls back to Tier 2, and the verdict is cached.

The [GPU submission experiment](./docs/gpu.md) compares the current renderer with a WebGL2 atlas and WebGPU instancing. The prototypes run only on the [benchmark page](./tests/gpu.html). The [pipeline lab](./docs/pipeline-lab.md) measures the glass layer's internal programs against `main`, what a render pass costs, and Slug cards against Tier 1 and Tier 2, with the ideas that were tried and dropped.

### Measured with flat snapshots (Chrome 158, 1440×900, 12 cards, real visible Chrome)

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

WebGL drawing done inside the canvas `paint` event is presented a frame late. In the frame where elements move into the canvas, it is not presented at all. GlFlip therefore draws in `requestAnimationFrame`, uploading the snapshot recorded in the previous frame. The single move-in frame is covered by the first of these that applies (a card that starts off screen needs no cover, so it gets neither 2 nor 3):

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
- ResizeObserver: no size change for the pinned root

Not faithful while parked:
- `element.parentElement`, `querySelectorAll` on the old parent, and `:has()`/descendant selectors from former ancestors. For example, a parent's `:focus-within` outline turns off while parked.
- Author MutationObservers on the parent see the `childList` move and the move home.
- A field that resizes inside a preserved card can trigger its own ResizeObserver.
- Ghosts are siblings for one frame (inert and unfocusable, but visible to `childList` observers).
- `display: contents` and table-part elements are not parked; they use Tier 2.

Drag drops call `onDrop` with the element already home, so DOM moves in `onDrop` work as before.

---

## Production Build

`npm run build` runs [`scripts/build.mjs`](./scripts/build.mjs) (esbuild, the only dev dependency) and writes minified ES modules with source maps to `dist/`. `npm install` in the repository runs it too. `dist/` is not committed.

| Import | File |
| :--- | :--- |
| `gl-flip` | `dist/index.js` |
| `gl-flip/slug` | `dist/slug.js` |
| `gl-flip/graph` | `dist/graph.js` |
| `gl-flip/debug` | `dist/debug.js` |

Code that entries share is in `dist/chunks/`, so copy the whole folder if you host the files yourself.

### Telemetry HUD (`gl-flip/debug`)

The HUD shows FPS, sleep state, active springs, draw calls, shader status and VRAM use. It is a separate import, so `gl-flip` does not include it.

```js
import { attachDebugHUD } from "./src/debug.js"; // or "gl-flip/debug"

const detach = attachDebugHUD(flip); // shows the HUD
detach();                            // removes it, as does flip.dispose()
```

---

## Architecture (`src/`)

| File | Responsibility |
| :--- | :--- |
| `src/index.js` | Public `GlFlip` controller (`capture`, `play`, `transition`, `attachMagnetic`, `makeDraggable`, `drive`), offscreen/stationary culling, scroll-delta sync, and `prefers-reduced-motion` handling. |
| `src/core/GlassLayer.js` | Strict singleton fixed full-screen WebGL2 `<canvas>` (`z-index: 900`), premultiplied alpha blending, shared 28×28 subdivided mesh, z-index draw sorting, and `webglcontextlost` recovery. |
| `src/core/BeforePaint.js` | Runs the one render of a frame at its very end, after every callback of the page and before the paint. |
| `src/core/Rotation.js` | Measure turned elements: the box before rotation, plus its angle. |
| `src/core/ContentFit.js` | Match child geometry across layouts, choose layers and resolve axis timing. |
| `src/core/Promotion.js` | Manage nested drawables, texture updates, clipping, hit testing and restoration. |
| `src/core/TexturePool.js` | LRU VRAM cache (128 MB budget), persistent scratch `<canvas>`, reusable copy FBO, `texSubImage2D` storage reuse, `Range`-accurate text layout, and per-element observer cleanup. |
| `src/core/Goo.js` | Rounded edge distance checks and WebGL bridges between goo tracks. |
| `src/core/ShaderPipeline.js` | Composable GLSL ES 3.00 shader builder with analytical SDF rounded-box masking, 5-tap directional motion blur, three internal programs that declare only the uniforms they read (`plain`, `preserveFrame`, `preserveChild`), `KHR_parallel_shader_compile` async linking, and idle pre-warming. |
| `src/slug.js` | Opt-in `"gl-flip/slug"` entry point: `SlugSurface`, `SlugCardRenderer`, `SlugFontAtlas`, `parseTtf`, `loadTtf`, `packRGBA8`, `parseColor`. |
| `src/core/TtfParser.js` | Lazy TrueType parser: `cmap` 4/12, `GPOS` pair kerning with its `GDEF` variation deltas, `fvar`/`avar`/`gvar`/`HVAR`, word-wrap layout. |
| `src/core/SlugRenderer.js` | Slug glyphs and SDF card shells as one instanced draw in paint order, from curve, band and glyph tables that upload only the rows that changed. |
| `src/core/SlugSurface.js` | Spring-driven card and text surface on the renderer: in-place text edits, hit testing, reduced motion. |
| `src/graph.js` | Opt-in `"gl-flip/graph"` entry point: `RenderGraph`, its node classes, `resolveChunks`, and the trail, bloom and global goo effects. |
| `src/core/LayerGraph.js` | `attachGraph()`: draws the glass layer as the scene of a page's graph, keeps a fading trail drawing and rebuilds after a lost context. Does not import the graph. |
| `src/core/RenderGraph.js` | Texture-node graph with pooled targets, a feedback node, `<#category.name>` chunk injection and reusable sub-graphs. |
| `src/core/Physics.js` | Closed-form damped harmonic oscillator springs (framerate independent), independent X/Y swoop configs, `0.1x` slow-motion debug preset, and `VelocityTracker`. |
| `src/core/Parking.js` | Tier 1 parking: `<glflip-slot>` placeholders, batched `moveBefore` in/out of the glass canvas, cached fidelity verdicts, one-frame ghosts, orphan sweep. |
| `src/core/DrawableSurface.js` | Standalone live-HTML surface (its own canvas), and `supportsHtmlInCanvas()`. |
| `src/debug.js` | Opt-in `"gl-flip/debug"` entry point: `attachDebugHUD`. |
| `src/core/DebugHUD.js` | Optional floating telemetry pill (FPS, sleep state, active springs, shader compilation mode, VRAM usage). |

---

## Performance & Accessibility Guarantees

- **0% GPU at Rest:** The `requestAnimationFrame` loop automatically sleeps when all springs settle and wakes only on interaction or scroll.
- **Offscreen & Stationary Culling:** Elements outside the viewport do nothing, and unmoved siblings never enter WebGL textures.
- **Reduced Motion:** Respects `prefers-reduced-motion: reduce` automatically, disabling vertex/fragment shaders and switching to a crisp, damped spring.

---

## License

[MIT](./LICENSE) © Adam Argyle
