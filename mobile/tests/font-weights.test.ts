/**
 * A weight on the phone is a face of Inter, picked by its class (`font-medium`, `font-semibold`, `font-bold`, global.css
 * names one family per weight). React Native picks a custom font by its family's name, so a `fontWeight` in a style
 * beside the Text component's own family (Inter_400Regular) draws regular: the shared conversation's Take over, its
 * People sheet's names and its file names all drew at 400 where the design asks 535 to 560. This reads the source and
 * fails on any `fontWeight` other than "normal" (which only resets the weight beside a family that already names it).
 */
import { expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

// It reads a directory tree, which grows with the repository (scripts/test-timeouts.ts).
setDefaultTimeout(15_000);

const mobile = join(import.meta.dir, "..");

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      if (name === "node_modules" || name === "generated") continue;
      out.push(...sourceFiles(path));
    } else if (/\.tsx?$/.test(name) && !name.endsWith(".d.ts")) {
      out.push(path);
    }
  }
  return out;
}

/** Each `fontWeight` set to something other than "normal", as `file:line`. */
function weightsByStyle(files: readonly string[]): string[] {
  const found: string[] = [];
  for (const file of files) {
    const lines = readFileSync(file, "utf8").split("\n");
    lines.forEach((line, index) => {
      const match = line.match(/fontWeight\s*:\s*(["'`]?)([^"'`,}\s]+)\1/);
      if (match && match[2] !== "normal")
        found.push(`${relative(mobile, file)}:${index + 1}`);
    });
  }
  return found;
}

test("no screen sets a weight by style: it would draw in Inter's regular face", () => {
  const files = [
    ...sourceFiles(join(mobile, "src")),
    ...sourceFiles(join(mobile, "app")),
  ];
  expect(weightsByStyle(files)).toEqual([]);
});
