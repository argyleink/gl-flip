import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { parseTtf } from "../src/core/TtfParser.js";
import { parseColor, packRGBA8 } from "../src/core/SlugRenderer.js";
import { resolveChunks } from "../src/core/RenderGraph.js";
import { cornerRadii, ShaderPipeline, VERTEX_PRESETS, FRAGMENT_PRESETS } from "../src/core/ShaderPipeline.js";

const buf = fs.readFileSync(path.resolve(import.meta.dirname, "assets/PlusJakartaSans.ttf"));
const fontBuffer = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);

// Enough of WebGL2 to link a program and ask which uniforms its source declares.
function fakeGl() {
  return {
    VERTEX_SHADER: 1, FRAGMENT_SHADER: 2, LINK_STATUS: 3,
    getExtension: () => null,
    createShader: () => ({}),
    shaderSource(shader, source) { shader.source = source; },
    compileShader() {},
    createProgram: () => ({ shaders: [] }),
    attachShader(program, shader) { program.shaders.push(shader); },
    linkProgram() {},
    getProgramParameter: () => true,
    getProgramInfoLog: () => "",
    deleteShader() {},
    getAttribLocation: () => 0,
    getUniformLocation: (program, name) =>
      program.shaders.some((s) => new RegExp(`uniform\\s+\\w+\\s+${name}\\b`).test(s.source)) ? { name } : null,
    useProgram() {},
    uniform1i() {},
  };
}

const declared = (entry) => Object.keys(entry.loc).filter((k) => k !== "aPos" && entry.loc[k] !== null).sort();

test("internal programs declare only the uniforms they read", () => {
  const pipeline = new ShaderPipeline(fakeGl());

  assert.deepEqual(declared(pipeline.getInternal("plain")), ["uCorners", "uOpacity", "uRect", "uResolution", "uTexTo", "uTurn"]);
  assert.deepEqual(declared(pipeline.getInternal("preserveFrame")),
    ["uCorners", "uOpacity", "uParams", "uRect", "uResolution", "uShadowColor", "uShadowGeom", "uShadowPad", "uTurn"]);
  assert.deepEqual(declared(pipeline.getInternal("preserveChild")), ["uCorners", "uOpacity", "uParams", "uRect", "uResolution", "uTexTo", "uTurn"]);

  // A preset program keeps the full interface, so custom snippets can read any of it
  const preset = declared(pipeline.getProgram("cloth", "liquidGlass"));
  for (const name of ["uRadius", "uCorners", "uVel", "uMix", "uTime", "uEffect", "uMotionBlur", "uParams", "uTexFrom", "uTexTo", "uShadowPad", "uShadowGeom", "uShadowColor", "uTurn"]) {
    assert.ok(preset.includes(name), `${name} is declared for presets`);
  }

  assert.equal(pipeline.getInternal("plain"), pipeline.getInternal("plain"));
  assert.equal(pipeline.getStats().cachedPrograms, 5);
});

test("starting up never waits for a shader to link", () => {
  const gl = fakeGl();
  const DONE = 4;
  let linked = false;
  const waits = [];
  gl.getExtension = () => ({ COMPLETION_STATUS_KHR: DONE });
  gl.getProgramParameter = (program, name) => {
    if (name === DONE) return linked;
    waits.push(program); // LINK_STATUS blocks until the driver is done
    return true;
  };
  const pipeline = new ShaderPipeline(gl);
  assert.equal(waits.length, 0);

  // A draw that comes first waits for the stand-in only, once
  const standIn = pipeline.getProgram("cloth", "liquidGlass");
  assert.ok(standIn.ready);
  assert.equal(standIn, pipeline.getProgram("none", "none"));
  assert.equal(standIn, pipeline.getInternal("plain"));
  assert.deepEqual(waits, [standIn.program]);

  linked = true;
  assert.notEqual(pipeline.getProgram("cloth", "liquidGlass"), standIn);
});

test("a shader error throws, a lost context does not", () => {
  const gl = fakeGl();
  gl.getProgramParameter = () => false;
  gl.isContextLost = () => false;
  assert.throws(() => new ShaderPipeline(gl).getProgram("none", "none"), /Shader Link Error/);
  gl.isContextLost = () => true;
  assert.doesNotThrow(() => new ShaderPipeline(gl).getProgram("none", "none"));
});

test("preset sources are unchanged by sharing GLSL with the internal programs", () => {
  const { vsSource, fsSource } = ShaderPipeline.prototype._buildSources("cloth", "dissolve");
  assert.doesNotMatch(vsSource + fsSource, /\$\{/);
  assert.equal(fsSource.match(/float sdRoundedBox\(/g).length, 1);
  assert.match(fsSource, /float fbm\(/);
  // Each call is inlined with its blur taps, so an extra one costs compile time
  const base = fsSource.match(/vec4 sampleBase\([\s\S]*?\n      \}/)[0];
  assert.deepEqual(base.match(/sampleTex\(\w+/g).sort(), ["sampleTex(tFrom", "sampleTex(tTo"]);
  assert.match(fsSource, /float mask = 1\.0 - smoothstep\(-aa, aa, sdf\);/);
  assert.match(fsSource, /sdRoundedBox\(localPx - uShadowGeom\.xy, shadowHalf, shadowR\)/);
});

test("drawsPlain only stands in where the pixels are the same", () => {
  const plain = (v, f, effect, blur = 0.65) => ShaderPipeline.prototype.drawsPlain(v, f, effect, blur);

  // Any stock pair at rest
  for (const v of Object.keys(VERTEX_PRESETS)) for (const f of Object.keys(FRAGMENT_PRESETS)) assert.ok(plain(v, f, 0), `${v}/${f} at effect 0`);
  // In flight only the flat pair, and only below the blur cutoff
  assert.ok(plain("none", "none", 1, 0));
  assert.ok(plain("goo", "none", 0.4, 0));
  assert.ok(plain("none", "none", 0.01, 0.65));
  assert.ok(!plain("none", "none", 1, 0.65));
  assert.ok(!plain("cloth", "none", 0.2, 0));
  assert.ok(!plain("none", "liquidGlass", 0.2, 0));
  // Names main falls back on are not treated as known
  assert.ok(!plain("nope", "none", 0));
  assert.ok(!plain("none", "preserve", 0));

  // A page's own preset may ignore `effect`, and so may a stock name it replaced
  const none = FRAGMENT_PRESETS.none;
  VERTEX_PRESETS.testWobble = VERTEX_PRESETS.jelly;
  FRAGMENT_PRESETS.testTint = none.replace("return", "return vec4(1.0) *");
  try {
    assert.ok(!plain("none", "testTint", 0));
    assert.ok(!plain("testWobble", "none", 0));
    FRAGMENT_PRESETS.none = FRAGMENT_PRESETS.testTint;
    assert.ok(!plain("none", "none", 0));
    assert.ok(!plain("cloth", "none", 0));
  } finally {
    FRAGMENT_PRESETS.none = none;
    delete VERTEX_PRESETS.testWobble;
    delete FRAGMENT_PRESETS.testTint;
  }
  assert.ok(plain("none", "none", 0));
});

test("TtfParser matches Chrome's widths at every weight, kerning included", () => {
  // measureText() widths at 100px from Chrome 159 for this font file
  const reference = {
    200: { "AVATAR To Yo We Ty": 904.5, "Order #1042": 600.3 },
    400: { "AVATAR To Yo We Ty": 906.3, "Order #1042": 612.9 },
    700: { "AVATAR To Yo We Ty": 958.575, "Order #1042": 636.3 },
    800: { "AVATAR To Yo We Ty": 976, "Order #1042": 644.1 },
  };
  const base = parseTtf(fontBuffer);
  assert.equal(base.unitsPerEm, 1000);
  assert.equal(base.hasGposKerning, true);
  for (const [wght, lines] of Object.entries(reference)) {
    const font = base.withAxes({ wght: Number(wght) });
    for (const [text, width] of Object.entries(lines)) {
      assert.ok(Math.abs(font.measureLine(text, 100) - width) < 0.01, `${text} at ${wght}: ${font.measureLine(text, 100)} vs ${width}`);
    }
  }
  // The kerning itself varies with weight, not only the advances
  const pair = (font) => font.kerning(font.glyphIdForCodePoint(65), font.glyphIdForCodePoint(86));
  assert.ok(pair(base) < 0);
  assert.notEqual(pair(base.withAxes({ wght: 800 })), pair(base));
});

test("TtfParser applies gvar deltas to outlines", () => {
  const stem = (font) => {
    const o = font.getGlyph(font.glyphIdForCodePoint(79));
    assert.equal(o.contours.length, 2);
    return Math.min(...o.contours[1].map((q) => q.p1x)) - Math.min(...o.contours[0].map((q) => q.p1x));
  };
  const base = parseTtf(fontBuffer);
  const [thin, regular, bold] = [200, 400, 700].map((wght) => stem(base.withAxes({ wght })));
  assert.ok(thin < regular && regular < bold, `${thin} < ${regular} < ${bold}`);
});

test("TtfParser layoutText wraps words and honors alignment", () => {
  const font = parseTtf(fontBuffer);
  const wrapped = font.layoutText("Slug evaluates quadratic Bezier curves on the GPU", 16, { maxWidth: 160 });
  assert.ok(wrapped.lines >= 3);
  assert.ok(wrapped.width <= 160);
  assert.ok(font.layoutText("Hello", 20, { align: "center" }).glyphs[0].x < 0);
});

test("RenderGraph resolveChunks injects once and rejects unknown tags", () => {
  assert.equal(resolveChunks("void main() {}"), "void main() {}");
  const resolved = resolveChunks("<#noise.hash>\n<#noise.hash>\n<#blur.gauss5>");
  assert.equal(resolved.match(/float hash\(/g).length, 1);
  assert.equal(resolved.match(/vec4 blur5\(/g).length, 1);
  assert.throws(() => resolveChunks("<#nope.missing>"), /Unknown GLSL chunk/);
});

test("parseColor and packRGBA8 handle CSS strings and arrays", () => {
  assert.deepEqual(parseColor("#fff"), [1, 1, 1, 1]);
  assert.deepEqual(parseColor("#112233"), [0x11 / 255, 0x22 / 255, 0x33 / 255, 1]);
  assert.deepEqual(parseColor("rgba(255, 0, 128, 0.5)"), [1, 0, 128 / 255, 0.5]);
  assert.deepEqual(parseColor("transparent"), [0, 0, 0, 0]);
  assert.equal(packRGBA8(1, 0, 0, 1), 0xff0000ff);
});

test("unequal corner radii resolve the way CSS resolves them", () => {
  const css = (tl, tr, br, bl) => ({
    borderTopLeftRadius: tl, borderTopRightRadius: tr, borderBottomRightRadius: br, borderBottomLeftRadius: bl,
  });
  assert.equal(cornerRadii(css("8px", "8px", "8px", "8px"), 100, 40), null);
  assert.deepEqual(cornerRadii(css("18px", "18px", "5px", "18px"), 100, 40), [18, 18, 5, 18]);
  // Overlapping radii shrink together, not one by one
  assert.deepEqual(cornerRadii(css("30px", "10px", "10px", "30px"), 100, 36), [18, 6, 6, 18]);
  assert.deepEqual(cornerRadii(css("12px", "12px", "0px", "0px"), 100, 40), [12, 12, 0, 0]);
});
