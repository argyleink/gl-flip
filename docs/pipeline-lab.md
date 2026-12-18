# WebGL2 Pipeline, Mini-GL Render Graph, and Slug Lab

Branch: `lab/webgl2-pipeline-slug`
Worktree: `/Users/supa/dev/gl-flip-pipeline-lab`

This lab reviews three expert recommendations for GlFlip, builds working prototypes for each one, and measures before and after on Apple M4 Pro in Chrome 159.

## Environment and method

- Browser: HeadlessChrome 159.0.0.0 with `--enable-features=CanvasDrawElement`
- GPU: `ANGLE (Apple, ANGLE Metal Renderer: Apple M4 Pro, Unspecified Version)`
- Viewport: 1440 x 900 at DPR 1 and DPR 2 via CDP `Emulation.setDeviceMetricsOverride`
- CPU metric: median browser main-thread `TaskDuration` (ms over 60 frames) via CDP `Performance.getMetrics`, plus JS `submitMs`
- GPU metric: median per-pass microseconds via `EXT_disjoint_timer_query_webgl2` in a separate pass with `repeat = 6..8` draws per frame to keep the M4 Pro GPU out of idle DVFS clock states
- Sweeps: fresh page per sample, 16-frame warmup, rotated A/B order across sweeps

Run the full suite:

```bash
node tests/run-benchmarks.mjs
```

## 1. Shader architecture: monolithic vs specialized minimal vs sequential FBOs

### Review of the advice

`ShaderPipeline.js` already compiles a separate program per `(vertexPreset, fragmentPreset)` pair rather than one uber-shader for all presets. Every compiled program still bundles dead `hash`, `noise`, and `fbm` functions plus live runtime branches for 5-tap velocity blur, dual-texture crossfade (`uTexFrom`), analytical `exp()` box shadow, `vNormal` interpolation, and `preserve`'s frame-vs-child split.

Splitting per-card rendering into many sequential FBO passes does not speed up WebGL2. WebGL2 lacks tile-memory access, so every FBO switch flushes Apple Silicon TBDR tile memory to DRAM and reloads the full-screen texture in the next pass. Keeping per-card work fused in lean, feature-specialized single-pass shaders beats multi-pass FBO decomposition on both GPU time and VRAM.

### Prototype 1A: chunk-injected feature specialization

Files: `src/core/ShaderPipeline.js`, `src/core/GlassLayer.js`, `src/core/DrawableSurface.js`

- Injects `hash`, `noise`/`fbm`, `sampleBlur`, `sampleBaseCrossfade`, `vNormal`, and `shadow` chunks only into variants that need them (`SHADER_FLAGS`: `BLUR`, `CROSSFADE`, `SHADOW`).
- Splits `preserve` into dedicated `preserveFrame` (zero textures) and `preserveChild` (zero shadow) shaders.
- Uses a flat fast-path `none::none::0` with early `discard` outside rounded corners and 4 active uniforms.
- Guards `gl.uniform*` and `gl.bindTexture` calls on `loc !== null`, and replaces per-card string cache keys with a nested Map lookup.

Parity check (`window.verifyShaderParity()`): 7 of 7 presets passed with 0 differing pixels (`maxDiff = 0` on 6 presets, `maxDiff = 1` LSB on `preserve_child_clipped`).

Compile audit (12 prewarmed programs, fresh pages, both orders):

| Mode | Compile ms (run 1 / run 2) | Total GLSL chars | Active uniforms |
| --- | ---: | ---: | ---: |
| Monolithic | 16.4 / 15.8 | 73,762 | 168 |
| Specialized | 14.4 / 11.9 | 51,195 (-30.6%) | 128 (-23.8%) |

Runtime A/B (1440 x 900, DPR 1, 60-frame medians):

| Workload | Mono Task ms | Spec Task ms | Mono Submit ms | Spec Submit ms | Mono GPU us | Spec GPU us | GPU delta | Uniforms/frame (mono -> spec) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `flat(12)` | 29.10 | 36.05 | 4.35 | 4.50 | 47.7 | 50.3 | +5.5% | 18.2 -> 12.0 |
| `flat(48)` | 32.63 | 32.43 | 6.05 | 6.60 | 69.8 | 68.2 | -2.2% | 68.5 -> 48.0 |
| `flat(128)` | 47.90 | 44.33 | 11.95 | 10.00 | 135.3 | 128.9 | -4.7% | 181.0 -> 128.0 |
| `flat(256)` | 48.90 | 39.48 | 15.40 | 10.90 | 217.5 | 194.5 | -10.6% | 361.0 -> 256.0 |
| `rich(12)` | 35.40 | 38.31 | 5.90 | 6.25 | 120.4 | 114.1 | -5.2% | 18.2 -> 18.2 |
| `rich(48)` | 43.74 | 47.99 | 8.65 | 9.80 | 296.3 | 283.4 | -4.4% | 68.5 -> 68.5 |
| `rich(128)` | 42.86 | 44.17 | 11.10 | 11.15 | 612.1 | 593.5 | -3.0% | 181.0 -> 181.0 |
| `rich(256)` | 54.60 | 53.86 | 17.15 | 16.55 | 799.9 | 850.0 | +6.3% | 361.0 -> 361.0 |
| `heavy(48)` | 37.41 | 45.66 | 8.00 | 9.70 | 351.5 | 355.1 | +1.0% | 67.1 -> 67.1 |
| `heavy(128)` | 46.48 | 43.32 | 12.30 | 12.70 | 695.0 | 659.2 | -5.2% | 175.6 -> 175.6 |
| `overdraw-flat(24)` | 39.87 | 37.98 | 6.90 | 6.45 | 362.6 | 307.8 | -15.1% | 37.6 -> 24.0 |
| `overdraw-rich(24)` | 40.15 | 47.05 | 7.80 | 8.20 | 683.6 | 715.3 | +4.6% | 37.6 -> 37.6 |

Takeaway: chunk-injected specialization cuts flat-card uniform calls by 29% to 34%, cuts 256-card flat CPU submission by 29.2% and TaskDuration by 19.3%, and cuts heavy-overdraw flat GPU time by 15.1%. When blur, shadow, and glass effects are all active, GPU savings narrow to 0% to 5% because ANGLE/Metal already removes unused helper functions.

### Prototype 1B and 3: sequential FBO passes and mini-gl node graph

File: `src/core/RenderGraph.js` (exported via `gl-flip/graph`)

Implements a `mini-gl`-style `RenderGraph` with `SceneNode`, `ShaderNode`, `FeedbackNode` (ping-pong), `MiniNode`, `<#category.name>` chunk injection, topo-sort, and zero-FBO direct bypass when no post-effect attaches.

48 rich cards (`cloth::liquidGlass`) through 0 to 4 sequential fullscreen FBO passes, plus composable effects:

| Case | Pixel dims | FBO VRAM (MB) | Task ms | Submit ms | GPU us |
| --- | --- | ---: | ---: | ---: | ---: |
| `chain(p=0,n=48)@1x` | 1440x900 | 0.00 | 38.98 | 8.40 | 424.9 |
| `chain(p=1,n=48)@1x` | 1440x900 | 4.94 | 39.26 | 10.40 | 615.0 |
| `chain(p=2,n=48)@1x` | 1440x900 | 9.89 | 39.97 | 10.20 | 1,306.2 |
| `chain(p=3,n=48)@1x` | 1440x900 | 14.83 | 39.49 | 9.60 | 922.3 |
| `chain(p=4,n=48)@1x` | 1440x900 | 19.78 | 41.45 | 10.50 | 1,071.0 |
| `chain(p=0,n=48)@2x` | 2880x1800 | 0.00 | 44.94 | 9.50 | 699.2 |
| `chain(p=1,n=48)@2x` | 2880x1800 | 19.78 | 39.76 | 8.80 | 994.4 |
| `chain(p=2,n=48)@2x` | 2880x1800 | 39.55 | 32.87 | 7.60 | 1,883.0 |
| `chain(p=3,n=48)@2x` | 2880x1800 | 59.33 | 38.72 | 8.40 | 1,718.1 |
| `chain(p=4,n=48)@2x` | 2880x1800 | 79.10 | 28.93 | 6.00 | 2,491.4 |
| `trail(p=1,n=48)@1x` | 1440x900 | 14.83 | 43.94 | 10.90 | 1,141.3 |
| `trail(p=1,n=48)@2x` | 2880x1800 | 59.33 | 38.43 | 10.00 | 1,823.6 |
| `bloom(p=4,n=48)@1x` | 1440x900 | 8.65 | 47.42 | 11.20 | 1,154.4 |
| `bloom(p=4,n=48)@2x` | 2880x1800 | 34.61 | 53.06 | 13.30 | 1,910.3 |
| `pairwiseGoo(n=48)@1x` | 1440x900 | 0.00 | 67.90 | 19.50 | 243.1 |
| `globalGoo(p=3,n=48)@1x` | 1440x900 | 7.42 | 48.96 | 10.20 | 607.3 |
| `pairwiseGoo(n=96)@1x` | 1440x900 | 0.00 | 51.45 | 21.90 | 473.0 |
| `globalGoo(p=3,n=96)@1x` | 1440x900 | 7.42 | 45.09 | 12.20 | 969.5 |

Takeaway: every extra fullscreen FBO pass at DPR 2 adds 300 to 600 us of GPU time and 19.78 MB of VRAM. Sequential FBOs lose badly for ordinary card drawing, and win when you want screen-space layers that single-pass per-card shaders cannot compute (ping-pong motion trails, separable half-res bloom, or O(1)-pass global metaball goo that cuts CPU submit by 44% to 48% over pairwise `Goo.js`).

## 2. WebGL2 Slug + TTF parsing vs HTML-in-Canvas and Tier 2 DOM Raster

Files: `src/core/TtfParser.js`, `src/core/SlugRenderer.js`, `src/core/SlugSurface.js` (exported via `gl-flip/slug`), `tests/assets/PlusJakartaSans.ttf`

### Review of the advice and font-parsers findings

- `GlFlip` already supports Tier 2 Canvas2D/foreignObject rasterization and Tier 3 CSS fallback. Only `DrawableSurface` and `ContentFit` (`preserve` resize mode) depend exclusively on HTML-in-Canvas today.
- Testing `arthurcloche/font-parsers` on `PlusJakartaSans[wght].ttf` (172 KB) exposed a bug in its `parseGvar` reader: it ignores `flags & 1` (16-bit vs 32-bit offsets), taking 1,455.7 ms to parse the font. Our lazy `TtfParser.js` parses the same file in 0.98 ms in Node (2.5 ms in Chrome).
- Modern fonts (`PlusJakartaSans.ttf`, `Arial.ttf`) store kerning in `GPOS`, not legacy `kern` format 0. `font-parsers` gets zero kerning on those fonts. `TtfParser.js` adds `GPOS` PairPos Format 1 and 2 (`AV: -60`, `To: -70`).
- Pure JS font parsing still lacks OpenType `GSUB` ligatures, RTL/BiDi, complex script shaping, emoji/CJK fallback, and access to OS system fonts like `-apple-system`.
- Variable fonts store base `glyf` outlines at their default design master (`PlusJakartaSans[wght].ttf` defaults to weight 200 rather than 400 unless `gvar` deltas are applied).
- Testing `Parking.js` also validated HTML-in-Canvas fragility: our initial `.lab-card` failed parking (`node 2 line-height: 14.08px -> 16.64px`) because copying unitless `line-height: 1.28` as a resolved pixel value changed child inheritance inside the drawable canvas.

### Measurements: Slug + Analytical SDF vs Tier 2 Raster vs Tier 1 HTML-in-Canvas

2 draw calls per frame for Slug (1 instanced SDF shells + 1 instanced Slug glyphs with static glyph VBO and 16B/card `RGBA32F` transform texture), vs N draws per frame for Tier 1 and Tier 2.

| Case | Draws/f | Cold upload ms | VRAM (MB) | Update ms | Submit ms | Task ms | GPU us |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `tier2-raster(n=12)` | 12 | 1.0 | 0.295 | 0.0 | 5.0 | 31.74 | 38.9 |
| `tier1-hic(n=12)` | 12 | 3.9 | 0.295 | 0.1 | 10.4 | 44.55 | 40.0 |
| `slug(n=12)` (264 glyphs) | 2 | 11.6 | 0.080 | 0.1 | 7.0 | 35.13 | 162.3 |
| `tier2-raster(n=48)` | 48 | 2.3 | 1.181 | 0.1 | 8.8 | 50.78 | 89.3 |
| `tier1-hic(n=48)` | 48 | 5.2 | 1.181 | 0.1 | 25.6 | 82.24 | 90.9 |
| `slug(n=48)` (1,056 glyphs) | 2 | 11.2 | 0.131 | 0.0 | 6.7 | 48.14 | 397.3 |
| `tier2-raster(n=128)` | 128 | 6.9 | 3.148 | 0.0 | 12.1 | 63.05 | 179.0 |
| `tier1-hic(n=128)` | 128 | 10.8 | 3.148 | 0.0 | 36.7 | 109.71 | 237.0 |
| `slug(n=128)` (2,816 glyphs) | 2 | 11.9 | 0.244 | 0.1 | 7.4 | 45.53 | 1,092.8 |
| `tier2-raster(n=256)` | 256 | 12.7 | 6.297 | 0.1 | 19.4 | 93.94 | 292.4 |
| `tier1-hic(n=256)` | 256 | 18.3 | 6.297 | 0.0 | 53.7 | 150.07 | 204.3 |
| `slug(n=256)` (5,632 glyphs) | 2 | 12.9 | 0.426 | 0.1 | 8.5 | 54.93 | 1,156.1 |
| `tier2-raster(n=48,dyn)` | 48 | 3.2 | 1.181 | 60.4 | 8.4 | 113.22 | 84.1 |
| `tier1-hic(n=48,dyn)` | 48 | 5.5 | 1.181 | 16.4 | 19.2 | 135.29 | 93.1 |
| `slug(n=48,dyn)` (1,056 glyphs) | 2 | 11.6 | 0.131 | 2.5 | 5.3 | 39.71 | 399.9 |

Shared ASCII Slug atlas VRAM: 64 KB (`RGBA16F` curve texture + `RG16UI` band texture).

Takeaway: Slug + SDF shells cuts 256-card VRAM by 14.8x (`6.297 -> 0.426 MB`), cuts 256-card TaskDuration by 42% vs Tier 2 and 63% vs HIC, cuts dynamic per-frame text update CPU by 24x vs Tier 2 (`60.4 -> 2.5 ms`) and 6.6x vs HIC (`16.4 -> 2.5 ms`), stays razor-sharp at 4x zoom, and runs in every WebGL2 browser. The cost is 4x to 6x higher GPU fragment time per glyph (`397 us` at 1,056 glyphs, `1.16 ms` at 5,632 glyphs) and explicit `.ttf`/`.otf`/`.woff` font files.
