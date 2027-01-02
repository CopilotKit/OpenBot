/**
 * A box that holds words is drawn in the phone's soft fill (`bg-fill`), never in `bg-muted`.
 *
 * FOUND IN THE SIMULATOR SHOTS (2 Jan 2027): an approval's quoted words sat in a dark grey box under dark words in
 * light, and a light grey one under light words in dark. On the phone `muted` is the grey for secondary words
 * (mobile/global.css), not the web's pale surface of the same name, so a box in it hid what it held. A dot, a
 * handle or a status mark in that grey is fine: this looks only at boxes padded to hold words.
 */
import { expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = join(import.meta.dir, "..");

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (name === "node_modules" || name === "generated") return [];
    if (statSync(path).isDirectory()) return sources(path);
    return path.endsWith(".tsx") ? [path] : [];
  });
}

test("no box that holds words is filled with the grey for words", () => {
  const found: string[] = [];
  for (const file of [
    ...sources(join(ROOT, "src")),
    ...sources(join(ROOT, "app")),
  ]) {
    readFileSync(file, "utf8")
      .split("\n")
      .forEach((line, index) => {
        // A padded box (px-/py-/p-) in bg-muted, at any opacity.
        if (/\bbg-muted(\/\d+)?\b/.test(line) && /\bp[xy]?-\d/.test(line))
          found.push(`${relative(ROOT, file)}:${index + 1}`);
      });
  }
  expect(found).toEqual([]);
});
