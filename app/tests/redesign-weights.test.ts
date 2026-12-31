import { expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { WEIGHTS } from "@openbot/tokens/redesign";

// It reads a directory tree, which grows with the repository (scripts/test-timeouts.ts).
setDefaultTimeout(15_000);

/*
 * Guard: a weight written by number (`font-[550]`) is one of the new design's weights
 * (tokens/src/redesign.ts). Inter is variable, so any number draws; only the design's are the look.
 */

const SRC = join(import.meta.dir, "../src");
const WEIGHT = /\bfont-\[(\d+)\]/g;

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory())
      return name === "generated" ? [] : files(path);
    return /\.(tsx?|css)$/.test(name) ? [path] : [];
  });
}

test("every numbered weight in the web app is one of the design's", () => {
  const known = new Set<number>(WEIGHTS);
  const strays = files(SRC).flatMap((path) =>
    [...readFileSync(path, "utf8").matchAll(WEIGHT)]
      .filter((match) => !known.has(Number(match[1])))
      .map((match) => `${relative(SRC, path)}: ${match[0]}`),
  );
  expect(strays).toEqual([]);
});

test("the rule finds a stray weight and passes the design's", () => {
  const found = (text: string) =>
    [...text.matchAll(WEIGHT)].map((match) => Number(match[1]));
  expect(found('"font-[550] font-[551] font-medium"')).toEqual([550, 551]);
  expect(WEIGHTS).toContain(550);
  expect(WEIGHTS).not.toContain(551);
});
