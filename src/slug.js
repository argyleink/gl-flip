/**
 * gl-flip/slug
 * Opt-in pure WebGL2 vector cards and resolution-independent Slug text.
 */

export { parseTtf, loadTtf } from "./core/TtfParser.js";
export { SlugFontAtlas, SlugCardRenderer, packRGBA8, parseColor } from "./core/SlugRenderer.js";
export { SlugSurface } from "./core/SlugSurface.js";
