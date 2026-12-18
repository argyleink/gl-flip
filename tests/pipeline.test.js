import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { parseTtf } from "../src/core/TtfParser.js";
import { parseColor, packRGBA8 } from "../src/core/SlugRenderer.js";
import { resolveChunks } from "../src/core/RenderGraph.js";
import {
  ShaderPipeline,
  SHADER_FLAGS,
  VERTEX_PRESETS,
  FRAGMENT_PRESETS,
} from "../src/core/ShaderPipeline.js";

const FONT_PATH = path.resolve(import.meta.dirname, "assets/PlusJakartaSans.ttf");

function loadFontBuffer() {
  const buf = fs.readFileSync(FONT_PATH);
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
}

test("TtfParser parses variable TTF with 16-bit gvar offsets, GPOS kerning, and HVAR advances", () => {
  const ab = loadFontBuffer();
  const f200 = parseTtf(ab, { axes: { wght: 200 } });
  const f400 = f200.withAxes({ wght: 400 });
  const f700 = f200.withAxes({ wght: 700 });

  assert.equal(f400.unitsPerEm, 1000);
  assert.equal(f400.hasGposKerning, true);
  assert.ok(f400.capHeight > 0.7 && f400.capHeight < 0.8);

  const gA = f400.glyphIdForCodePoint("A".codePointAt(0));
  const gV = f400.glyphIdForCodePoint("V".codePointAt(0));
  assert.ok(f400.kerning(gA, gV) < 0, "GPOS AV kerning should be negative");

  const stemWidth = (font) => {
    const gO = font.getGlyph(font.glyphIdForCodePoint("O".codePointAt(0)));
    assert.equal(gO.contours.length, 2);
    const outerMin = Math.min(...gO.contours[0].map((q) => q.p1x));
    const innerMin = Math.min(...gO.contours[1].map((q) => q.p1x));
    return innerMin - outerMin;
  };
  const s200 = stemWidth(f200);
  const s400 = stemWidth(f400);
  const s700 = stemWidth(f700);
  assert.ok(s200 < s400 && s400 < s700, `Expected stem thickness 200<400<700, got ${s200}, ${s400}, ${s700}`);

  assert.ok(
    f700.measureLine("Order #1042", 16) > f200.measureLine("Order #1042", 16),
    "HVAR should widen heavier weight advances"
  );
});

test("TtfParser layoutText wraps words and honors alignment", () => {
  const font = parseTtf(loadFontBuffer());
  const wrapped = font.layoutText("Slug evaluates quadratic Bezier curves on the GPU", 16, { maxWidth: 160 });
  assert.ok(wrapped.lines >= 3);
  assert.ok(wrapped.glyphs.length > 30);

  const centered = font.layoutText("Hello", 20, { align: "center" });
  assert.ok(centered.glyphs[0].x < 0, "centered first glyph should start left of 0");
});

test("ShaderPipeline strips unused chunks and keeps custom uParams presets working", () => {
  // Exercise _buildSources directly without needing a browser WebGL context
  const fakePipe = Object.create(ShaderPipeline.prototype);
  fakePipe.specialize = true;
  fakePipe.singleTexture = false;

  const flat = fakePipe._buildSources("none", "none", SHADER_FLAGS.NONE);
  assert.doesNotMatch(flat.fsSource, /\bhash\b|\bfbm\b|uTexFrom|uShadowGeom|uMotionBlur|uParams|vNormal/);
  assert.doesNotMatch(flat.vsSource, /uShadowPad|vNormal|uParams/);

  const glass = fakePipe._buildSources("cloth", "liquidGlass", SHADER_FLAGS.BLUR | SHADER_FLAGS.SHADOW);
  assert.match(glass.fsSource, /uMotionBlur/);
  assert.match(glass.fsSource, /uShadowGeom/);
  assert.match(glass.fsSource, /vNormal/);
  assert.doesNotMatch(glass.fsSource, /\bhash\b|\bfbm\b|uTexFrom|uParams/);

  const dissolve = fakePipe._buildSources("cloth", "dissolve", SHADER_FLAGS.NONE);
  assert.match(dissolve.fsSource, /\bfbm\b/);
  assert.match(dissolve.fsSource, /uTexFrom/);

  const frame = fakePipe._buildSources("none", "preserveFrame", SHADER_FLAGS.NONE);
  assert.doesNotMatch(frame.fsSource, /sampler2D/);
  assert.match(frame.fsSource, /uParams/);

  const child = fakePipe._buildSources("none", "preserveChild", SHADER_FLAGS.NONE);
  assert.doesNotMatch(child.fsSource, /uShadowGeom|uTexFrom/);
  assert.match(child.fsSource, /uParams/);

  // Custom user preset (like playground/carousel.js c3d)
  VERTEX_PRESETS._testCustom = `
    vec3 applyVertexEffect(vec2 aPos, vec2 local, vec2 size, vec2 vel, float mixVal, float time, float effect, out vec3 normal) {
      normal = vec3(0.0, 0.0, 1.0);
      return vec3(local + uParams[0].xy, 0.0);
    }
  `;
  FRAGMENT_PRESETS._testCustom = `
    vec4 applyFragmentEffect(sampler2D tFrom, sampler2D tTo, vec2 uv, vec3 normal, vec2 vel, float mixVal, float time, float sdf, float effect) {
      float j = hash(uv) * uParams[1].x;
      return sampleBase(tFrom, tTo, uv, vel, mixVal) + vec4(j);
    }
  `;
  try {
    const custom = fakePipe._buildSources("_testCustom", "_testCustom", SHADER_FLAGS.ALL);
    assert.match(custom.vsSource, /uniform vec4 uParams\[2\]/);
    assert.match(custom.fsSource, /uniform vec4 uParams\[2\]/);
    assert.match(custom.fsSource, /float hash\(/);
    assert.doesNotMatch(custom.fsSource, /float fbm\(/);
  } finally {
    delete VERTEX_PRESETS._testCustom;
    delete FRAGMENT_PRESETS._testCustom;
  }
});

test("RenderGraph resolveChunks injects once and rejects unknown tags", () => {
  const plain = "void main() {}";
  assert.equal(resolveChunks(plain), plain);

  const resolved = resolveChunks("<#noise.hash>\n<#noise.hash>\n<#blur.gauss5>");
  assert.equal(resolved.match(/float hash\(/g)?.length, 1);
  assert.equal(resolved.match(/vec4 blur5\(/g)?.length, 1);

  assert.throws(() => resolveChunks("<#nope.missing>"), /Unknown GLSL chunk/);
});

test("parseColor and packRGBA8 handle CSS strings and arrays", () => {
  assert.deepEqual(parseColor("#fff"), [1, 1, 1, 1]);
  assert.deepEqual(parseColor("#112233"), [0x11 / 255, 0x22 / 255, 0x33 / 255, 1]);
  assert.deepEqual(parseColor("rgba(255, 0, 128, 0.5)"), [1, 0, 128 / 255, 0.5]);
  assert.deepEqual(parseColor("transparent"), [0, 0, 0, 0]);
  assert.equal(packRGBA8(1, 0, 0, 1), 0xff0000ff);
});
