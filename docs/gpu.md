# GPU submission experiments

Keep WebGL2 as the default. WebGPU reduced the number of draw calls, but the timing advantage changed sign between runs. Device support alone is a poor selector.

## What changes the number of bindings?

[WebGPU](https://gpuweb.github.io/gpuweb/) exposes buffers, textures, bind groups and command encoders. [WGSL](https://gpuweb.github.io/gpuweb/wgsl/) is its shader language. Neither automatically batches DOM snapshots.

The [test renderer](../tests/gpu.js) writes one 32-byte record per card into a reusable typed array. A single `queue.writeBuffer` updates a storage buffer. One bind group holds that buffer, a sampler and a texture array. A vertex shader uses the instance index to find the rectangle and image layer. One draw renders the batch in order.

The WebGL2 control does the same work with instanced attributes and a texture atlas. Each element paints directly into its own cell. This differs from cropping a flattened parent snapshot, which loses occluded pixels. Both approaches still need an upload per changed image and native geometry updates for hit testing.

A general backend needs more than this batch. Variable sizes waste space in a texture array. A packed atlas needs allocation, eviction and filtering boundaries. Different shaders, crossfades and overlapping layers limit which draws can share a batch without changing paint order. Existing custom GLSL presets cannot run as WGSL. A canvas with a WebGL2 context cannot switch to a WebGPU context in place.

## Measurements

Chrome 159.0.8154.107, Apple M4 Pro, 1440 × 900, DPR 1. Flat 72 × 40 buttons, distinct HTML-in-Canvas snapshots, rounded corners, GlFlip springs and native hit geometry. No blur, shadow or content replacement. The two prototypes deliberately omit the general renderer's effects and cache management.

Median browser main-thread task time in ms over 60 frames. The baseline used `4dd9a5a`. Two sweeps in opposite workload order, three samples per renderer per sweep. Each sample used a fresh document and 16 warmup frames. The renderer order rotated within each sweep.

| Cards | GlFlip WebGL2 | WebGL2 atlas | WebGPU array |
| ---: | ---: | ---: | ---: |
| 1 | 29.53 | 27.12 | 30.07 |
| 12 | 38.46 | 34.11 | 36.66 |
| 48 | 48.53 | 40.53 | 52.92 |
| 128 | 69.74 | 61.06 | 57.12 |
| 256 | 97.06 | 81.54 | 98.14 |
| 12, refresh one snapshot each frame | 39.12 | 37.34 | 42.80 |

At 128 cards, WebGPU took 57.83 vs 71.64 ms in the first sweep and 56.41 vs 45.39 ms in the second. No measured frame interval exceeded 25 ms. At 256 cards the prototype reached its first ready check sooner, 70 vs 158 ms from navigation. That includes different initialization work and does not isolate GPU execution.

A separate GPU timing pass used `EXT_disjoint_timer_query_webgl2` around WebGL draws and `timestampWrites` on the WebGPU render pass. Median GPU times over 180 frames per cell:

| Cards | GlFlip WebGL2 | WebGL2 atlas | WebGPU array |
| ---: | ---: | ---: | ---: |
| 12 | 201 µs | 177 µs | 131 µs |
| 128 | 215 µs | 186 µs | 131 µs |
| 256 | 262 µs | 197 µs | 131 µs |

WebGPU timestamps advanced in roughly 66 µs increments. The scopes differ: WebGL includes commands around the draw and WebGPU excludes the preceding buffer write. These are approximate rendering costs, not end-to-end latency.

In a separate playground run, 18 of 20 interactions averaged at most 10 draws per drawing frame. The two larger cases were Opera and Zoom. Neither matches the uniform flat batch.

## Changes to GlFlip

Keep the active texture unit local to one glass pass. Uploads and Goo can change it between passes. Each shader program also remembers its last shadow. On a live surface, both samplers point to the current texture. Goo still binds two textures for a bridge.

One instrumented sweep of 20 playground interactions counted 8,836 → 5,103 `activeTexture` calls and 25,414 → 21,364 float uniform calls. These are fewer state changes, not fewer images. Total texture binds changed from 9,439 to 9,497 across slightly different draw counts. Both runs uploaded 288 HTML snapshots and 47 raster images.

An eight-item live surface using dissolve or refraction went from 16 texture binds to 8 per paint. Its texture unit selections went from 24 to 1. Readbacks matched the old renderer for all 60 tested glass and live surface frames across DPR 1 and 2.

Separate timings without call counters were mixed. Median task time for the first second of Bento went from 88.3 to 83.3 ms, Notifications from 100.8 to 96.3 ms, Opera from 75.7 to 79.7 ms and Word Rack from 72.3 to 79.2 ms. Each comparison used eight samples per build across two sweeps. These results do not establish a general frame rate improvement.

## What about Rust?

On the web, Rust's [wgpu](https://github.com/gfx-rs/wgpu) targets browser WebGPU or WebGL. It does not reduce bindings by itself. A separate Rust/Wasm experiment packed the same records with one call per batch. At 128 cards, direct JavaScript took 1.78 microseconds per batch. Copying five fields per spring into Wasm memory and packing there took 1.89 microseconds. Packing data already resident in Wasm took 0.13 microseconds. These are CPU packing times, not rendering times or a benchmark of the wgpu crate.

GlFlip keeps spring values in JavaScript for layout, interruption and hit testing. Moving the values across that boundary for packing alone adds a build step for no observed benefit.

## Repeat the comparison

1. Serve the repository root with `python3 -m http.server 8080`. Use a 1440 × 900 viewport in Chrome with [HTML-in-Canvas](https://github.com/WICG/html-in-canvas) support.
2. Open [WebGL2](http://localhost:8080/tests/gpu.html?mode=stock&n=128), [atlas](http://localhost:8080/tests/gpu.html?mode=atlas&n=128) or [WebGPU](http://localhost:8080/tests/gpu.html?mode=gpu&n=128). WebGPU also needs `GPUQueue.drawElementImageToTexture` and a secure context. The test reports missing support rather than silently measuring another renderer.
3. Click Run 60 frames. The page reports CPU submission time including hit updates. The console separates spring work, upload calls and frame intervals. The refresh option forces a repeat upload of one unchanged snapshot per frame.
4. For the table's metric, enable Chrome DevTools Protocol `Performance`, wait for `window.ready`, then call `await window.run(16)`. Subtract the `TaskDuration` values from `Performance.getMetrics` immediately before and after `await window.run(60)`. Multiply the difference by 1,000. Call `window.check()` afterward, outside the timed window.

Neither the submission timer nor `TaskDuration` measures GPU completion. Before changing the default, require repeatable wins on representative transitions across devices, including setup, memory, visual parity, native input and device loss.
