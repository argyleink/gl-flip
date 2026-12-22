/**
 * Minified ES modules with source maps in dist/, one per package entry.
 * Modules that two entries share become one chunk, so state such as
 * PHYSICS_PRESETS stays a single object. Run with `npm run build`.
 */
import { rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = fileURLToPath(new URL("../", import.meta.url));

await rm(`${root}dist`, { recursive: true, force: true });
await build({
  absWorkingDir: root,
  entryPoints: ["index", "slug", "graph", "debug"].map((name) => `src/${name}.js`),
  outdir: "dist",
  bundle: true,
  splitting: true,
  format: "esm",
  target: "es2022",
  minify: true,
  sourcemap: true,
  chunkNames: "chunks/[hash]",
  logLevel: "info",
});
