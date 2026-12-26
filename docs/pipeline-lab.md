# Pipeline lab: glass layer programs, a render graph and Slug text

Three ideas, each built and measured against the code it would replace.

1. Give the glass layer smaller shaders. Three programs ship. Two broader versions of the idea were built, measured and dropped.
2. Split work into passes with a texture-node graph. It ships as the opt-in `gl-flip/graph`. `flip.attachGraph()` draws the glass layer through it.
3. Draw text from font outlines with [Slug](https://github.com/EricLengyel/Slug). It ships as the opt-in `gl-flip/slug`.

Every number below is from Chrome 159 (headless) on an Apple M4 Pro through ANGLE Metal, at 1440 × 900. Other GPUs will differ, and the results that did not hold here may hold there.

## Method

Timings on this machine move by 10% or more between identical runs. The lab is built around that.

- A/B against real code. [`tests/run-ab.mjs`](../tests/run-ab.mjs) checks the merge base out beside the working tree and loads `GlassLayer` from each into the same page. Nothing in the library emulates the old path.
- One fresh document per sample, with the build order rotated. A row reports the median and the full range, `median [min..max]`.
- A difference counts as clear only when the two ranges do not overlap. Anything else is reported as no clear change, whatever the medians say.
- Three clocks per sample:
  - js: time inside `renderItems()`.
  - flush: `renderItems()` followed by a one-pixel `readPixels()`, which cannot return until the GPU has executed every queued draw. This covers JS, the command buffer, the GPU process and the GPU.
  - gpu: `EXT_disjoint_timer_query_webgl2`. Its readings were the noisiest of the three.
- The browser's `TaskDuration` over 60 frames never separated two builds in any row. It is recorded and not used for a claim.
- The page is cross-origin isolated, which gives 5 µs timers.

Pixel parity is a readback compare of 458 cases at DPR 1 and 2: every stock vertex and fragment pair in eight states (flight, crossfade, rest, rest with shadow, settle dissolve and others), the preserve frame and child, goo, and one frame of twelve mixed cards. A control run of the base against itself reads 0.

## 1. Glass layer programs

### What ships

A preset program declares fifteen uniforms, and the driver keeps every one a snippet is handed, used or not. Three internal programs declare only what they read:

- `plain`: one snapshot under the rounded mask. It stands in for any stock pair at effect 0 with no shadow and no crossfade, which is what resting and idle parked cards draw, and for the flat pair while motion blur is off.
- `preserveFrame` and `preserveChild`: the two halves of the preserved-resize material, which was one program with a branch.

A run of cards on one preset pair also keeps its program without a lookup.

Against `main` (`e7d23ca`), 7 samples per build, µs per `renderItems()`:

| Workload | js | flush | gpu | Uniform calls | Clear in |
| --- | ---: | ---: | ---: | ---: | --- |
| 256 flat cards, no shadow, no blur | 61 → 45 | 557 → 501 | 209 → 167 | 337 → 257 | js, flush, gpu |
| 128 flat cards | 32 → 21 | 295 → 258 | 114 → 91 | 169 → 129 | flush |
| 128 resting cards on the default effects | 27 → 20 | 311 → 258 | 134 → 89 | 129 → 129 | gpu |
| 32 preserved cards (160 draws) | 53 → 36 | 491 → 482 | 259 → 237 | 577 → 322 | gpu |
| 128 flying cards, default effects and shadow | 34 → 24 | 460 → 477 | 284 → 282 | 169 → 169 | js |
| 128 cards, dissolve mid-crossfade | 35 → 30 | 450 → 482 | 274 → 286 | 170 → 170 | none |
| 24 large flying cards | 13 → 10 | 328 → 330 | 293 → 291 | 33 → 33 | none |
| 128 cards, resting and flying alternated | 37 → 28 | 479 → 464 | 266 → 242 | 385 → 383 | none |

Read it as: flat and resting cards draw 10 to 17% sooner end to end, and effect draws are unchanged apart from the lookup. The absolute saving is tens of microseconds per frame on this GPU.

Output is identical to `main` in all 458 cases at both DPRs, and in Firefox 161 and WebKit 26.5.

### What was built and dropped

**Programs specialized by runtime flags.** The first version compiled a variant of every pair for each combination of blur, crossfade and shadow. No effect workload got clearly faster. A scripted sweep of 25 playground steps shows what it cost:

| Build | Programs linked | Card draws on the fallback program |
| --- | ---: | ---: |
| `main` | 14 | 0 |
| Flag variants | 36 | 43 to 73, in 17 to 28 frames |
| What ships | 16 | 0 |

Each new variant links in the background on first use, and the fallback stands in meanwhile. That build had also made the fallback the lean flat shader, so those frames lost their shadow, crossfade and effect.

**Stripping unused GLSL chunks from preset programs.** Leaving out `hash`, `fbm` and `vNormal` where a preset does not use them made the sources 9% smaller. Linking twelve programs in a fresh browser process took 20.4 ms before and 20.3 ms after. The compiler already drops them.

**Drawing resting cards that have a shadow through the flat pair.** The pixels are identical and the timing is not measurably different. The shadow dominates.

**Switching to `plain` on every eligible draw.** With resting and flying cards alternated in z order, changing program per draw read up to 8% slower to pixels across two runs, though never clearly. A resting card that follows a flying one on the same pair now stays on that program, as it does on `main`, and that workload reads the same as `main`.

## 2. Render graph

`gl-flip/graph` is a small texture-node graph in the manner of [mini-gl](https://github.com/arthurcloche/mini-gl): a scene node, fullscreen shader nodes, a feedback node, and three effects built from them.

`flip.attachGraph(build)` draws the glass layer through one. The benches below call the layer's internal `renderItems()` as the scene instead, which measures a pass without the rest of a flight.

### On real flights

[`tests/run-graph.mjs`](../tests/run-graph.mjs) flies real elements through `attachGraph()` in Chrome, on both tiers at DPR 1 and 2. It reads the glass back after every render and counts frames.

- One copy pass attached: 0 difference in all 458 parity cases at both DPRs. `run-ab.mjs --suite=parity` runs them as `wt+copy`.
- A trail at decay 0.9 draws 36 to 38 more frames after the last card goes home. Then every pixel of the glass is 0, the targets are freed, and a second passes with no render and no animation frame.
- Bloom and goo hold no state and add no frames.
- Also covered: attaching and detaching in flight, detaching while a trail fades, interrupted flights, a resize in flight, a lost and restored context, reduced motion and no WebGL2.

The trail used to stop short of zero. Its target stores 8 bits, and at decay 0.84 a level of 3 rounds back to 3 (at 0.9, 4 stays 4), so a faint ghost stayed for good. It now rounds down.

How long a trail needs is not guessed from its decay. While nothing moves, an occlusion query counts the pixels that differ between the feedback node's last two frames. That works for any feedback shader and needs no readback. The extra pass only runs after the springs rest.

### What a pass costs

48 flying cards with the default effects. A copy pass reproduces its input unchanged, and the lab checks that four of them leave every pixel identical to drawing direct. 5 samples each, flush in µs:

| | DPR 1 | Targets | DPR 2 | Targets |
| --- | ---: | ---: | ---: | ---: |
| Direct to the canvas | 695 | 0 MB | 1,313 | 0 MB |
| 1 copy pass | 723 (+4%) | 4.9 MB | 1,374 (+5%) | 19.8 MB |
| 2 copy passes | 854 (+23%, clear) | 9.9 MB | 1,458 (+11%, clear) | 39.6 MB |
| 4 copy passes | 976 (+40%, clear) | 9.9 MB | 1,501 (+14%) | 39.6 MB |
| Trail (feedback) | 878 (+26%, clear) | 14.8 MB | 1,491 (+14%, clear) | 59.3 MB |
| Bloom (three half-size passes and a composite) | 871 (+25%, clear) | 7.4 MB | 1,458 (+11%) | 29.7 MB |

A pass costs tens of microseconds here (30 to 70 µs across these rows), and a full-size target at DPR 2 costs 19.8 MB. Splitting one card's shading across passes would pay that per pass for no new pixels. Passes earn their cost when they compute something a per-card shader cannot: a trail, a bloom, or goo across many cards at once.

An earlier version of this document reported +42% to +256% per chain. Those passes did extra shading, and the figures came from differences between noisy GPU timer readings.

### Goo across the whole layer

The built-in goo draws one bridge per close pair of cards. `createGlobalGooEffect()` blurs the layer's alpha at half size and thresholds it, in three passes whatever the card count.

| Cards | flush, pairwise → global | js, pairwise → global | Targets |
| ---: | ---: | ---: | ---: |
| 48 | 731 → 592 (-19%) | 88 → 40 (-54%) | 0 → 7.4 MB |
| 96 | 1,044 → 675 (-35%) | 154 → 55 (-64%) | 0 → 7.4 MB |

All four differences are clear. The two do not draw the same picture. The pairwise bridge is an exact smooth union with a set distance. The global one is a blur threshold.

### Bugs found and fixed while measuring

- **Feedback loop.** The graph left its render targets bound to texture units. The glass layer does not rebind unit 0 for a card that is not crossfading, so on the next frame it drew into a target one of its own samplers still pointed at. WebGL rejects such a draw. With one pass the cards vanished from the second frame on, and with a trail they stopped drawing and left only their fading ghost. Every node now unbinds what it bound.
- **Antialiased canvases.** A feedback node as the output used `blitFramebuffer()`, which is `INVALID_OPERATION` into a multisampled drawing buffer and drew nothing. It now draws a copy.
- **One target per node.** A four-pass chain held four full-size targets, 79.1 MB at DPR 2. A target is now returned to a pool once its last reader has drawn, so any chain holds two: 39.6 MB.

Two more ideas made no measurable difference and are not in the code: `invalidateFramebuffer()` before each fullscreen pass, and scissoring passes to the rows the cards occupy.

## 3. Slug text

`gl-flip/slug` draws cards and their text with no DOM: analytical rounded shells and glyphs evaluated per pixel from the font's quadratic curves. It needs WebGL2 and a TrueType file, not HTML-in-Canvas.

### Against the two DOM tiers

The same cards (a 124 × 52 shell, a 13px title and an 11px line) three ways. 5 samples each.

| 256 cards, DPR 1 | Tier 2 raster | Tier 1 HTML-in-Canvas | Slug |
| --- | ---: | ---: | ---: |
| Draw calls per frame | 256 | 256 | 1 |
| Texture and buffer memory | 6.30 MB | 6.30 MB | 0.22 MB |
| Memory at DPR 2 | 25.2 MB | 25.2 MB | 0.22 MB |
| First frame, from nothing | 93 ms | 134 ms | 13 ms |
| Frame to pixels (flush) | 690 µs | 739 µs | 1,012 µs |
| Frame to pixels at DPR 2 | 1,093 µs | 1,152 µs | 1,411 µs |
| js per frame | 81 µs | 178 µs | 49 µs |
| Change one card's text (48 cards) | 570 µs | 150 µs | 40 µs |

Slug is slower to pixels at every count measured: +47% at 256 cards, and about twice the time at 12 cards (412 against 200 µs). It solves curves per pixel where the tiers sample a texture. What it buys is memory that does not grow with the card count or the DPR, a first frame that does not rasterize every card, text edits that rewrite a few instances, and text that stays sharp at any scale.

The comparison is not like for like. The tiers draw real elements, with their layout, focus, selection and accessibility. Tier 1 also moves each card's native hit box every frame. A Slug card is pixels.

### Checked against the browser's own text

`verifySlugText()` in the lab compares the parser with the browser at weights 200, 400, 700 and 800.

- Line widths against `measureText()` at 100px, kerned strings included: equal to within 0.01 px in Chrome and WebKit, within 1 px in Firefox.
- Coverage against Canvas2D `fillText()` at 160px in Chrome: the two masks overlap 0.92 to 0.97 (thin weights lowest), and the difference is a hairline along the outlines, not a shape or a position.
- That hairline is ink. Slug's exact coverage is 3 to 9% less than Chrome lays down, so Slug text reads slightly lighter than DOM text of the same weight. `opticalWeight` moves it toward the browser's.
- A line with `fi`, `fj` and `ffl` comes out 2 to 4 px wide per 100px, because ligatures are not shaped.

### Changes measured in this lab

Against the first version of the renderer, on 256 cards (5,632 glyphs):

| Change | Result |
| --- | --- |
| One instance stream in paint order, drawn once | 2 draw calls → 1. A card now covers the text of cards under it, and a card's opacity fades its text. Both were wrong before. |
| One band per curve, up to 32 (was √curves, up to 16) | Frame to pixels -14 to -23% across 13px and 48px text at both DPRs, falling steadily through six rules tried. ASCII atlas 64 → 118 KB. |
| Per-glyph constants in a table, not in every instance | 64 → 24 bytes per glyph, 377 → 141 KB for the stream. |
| Upload only the atlas rows that changed | Cost of the 600th new glyph 215 → 15 µs. 600 glyphs 113 → 33 ms. |
| Kerning reads its variation deltas from `GDEF` | A kerned 100px line at weight 700 was 4.5 px narrow. Now equal to the browser's. |

Together, a frame goes 1,126 → 787 µs to pixels at DPR 1 and 1,117 → 974 µs at DPR 2. The restructured renderer draws the same pixels as the first version on non-overlapping opaque cards: 0 difference across 4.3 million lit pixels at DPR 2.

Not worth changing, by measurement: a frame of `SlugSurface` for 256 cards is 16 µs of JS, and `layoutText()` of a label is 0.4 µs.

### Limits

- It needs the font file. A page cannot read the bytes of a system font such as `-apple-system`.
- Kerning and variable weights are handled. Ligatures, right-to-left text, complex scripts and fallback fonts for emoji or CJK are not.
- TrueType outlines only. No CFF (`.otf`), no WOFF.
- Text is not clipped to its card.
- Nothing is in the DOM, the accessibility tree or the tab order. A surface needs its own accessible equivalent.

### Why another font parser

The renderer needs outlines, kerning and variation deltas that match the browser's, read lazily. [font-parsers](https://github.com/arthurcloche/font-parsers) at `2e36545` differs in three ways, measured in [font-parsers#2](https://github.com/arthurcloche/font-parsers/pull/2):

- It reads `gvar` offsets as 32-bit whatever the table's size flag says. This font stores them as 16-bit, so it took 1.4 to 1.6 s to parse and then threw. That pull request fixes it (1.7 ms).
- Away from a font's default instance its outlines differ from Chrome's on a quarter of Inter's glyphs at weight 100. The interpolation of untouched points picks the wrong neighbours.
- It applies no kerning to this font, which keeps its kerning in `GPOS` and has no `kern` table.

## Repeat it

```bash
node --test tests/*.test.js
node tests/run-ab.mjs                     # parity, bench and playground sweep against the merge base
node tests/run-ab.mjs --suite=parity
node tests/run-ab.mjs --only=flat,rest --samples=9
node tests/run-graph.mjs                  # attachGraph() on real flights
node tests/run-benchmarks.mjs             # checks, pictures, graph and text benches
```

Both runners need Chrome at the default macOS path, or `CHROME_BIN`. To run the checks in another browser, serve the repository root, open [`tests/pipeline-lab.html`](../tests/pipeline-lab.html) and call `await verifyAll()` in the console. For parity, serve a checkout of the base at `/base/`, open [`tests/ab-lab.html`](../tests/ab-lab.html) and call `await abParity()`.
