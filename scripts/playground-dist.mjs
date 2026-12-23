/**
 * Netlify only: point the playground's library imports at dist/, in place.
 * The checked-in files import src/ so local dev needs no build.
 */
import { readdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const dir = fileURLToPath(new URL("../playground/", import.meta.url));
const entry = /(["'])\.\.\/src\/(index|debug)\.js\1/g;
let count = 0;

for (const name of await readdir(dir, { recursive: true })) {
  if (!/\.(js|html)$/.test(name)) continue;
  const source = await readFile(dir + name, "utf8");
  const next = source.replace(entry, (_, quote, file) => {
    count++;
    return `${quote}../dist/${file}.js${quote}`;
  });
  if (next !== source) await writeFile(dir + name, next);
}

if (!count) throw new Error("playground-dist: no library imports found");
console.log(`playground-dist: ${count} imports now load dist/`);
