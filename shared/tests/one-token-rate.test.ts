import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { secondRatesIn } from "../one-token-rate";

// It reads the repository's whole source tree, which a busy CI runner can take past bun's 5 seconds
// (scripts/test-timeouts.test.ts).
setDefaultTimeout(15_000);

const ROOT = join(import.meta.dir, "..", "..");

/** Code that ships: every engine, the shared code and the apps. Never tests, fixtures or builds. */
const SKIP =
  /(?:^|\/)(?:node_modules|tests?|__tests__|fixtures|\.venv|venv|dist|build|target|gen|generated|\.turbo|coverage)(?:\/|$)|\.(?:test|spec)\.tsx?$|(?:^|\/)test_[^/]*\.py$/;

function sources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    const rel = relative(ROOT, path);
    if (SKIP.test(rel)) continue;
    const stat = statSync(path);
    if (stat.isDirectory()) sources(path, out);
    else if (/\.(?:tsx?|py)$/.test(name) && !name.endsWith(".d.ts"))
      out.push(path);
  }
  return out;
}

const ROOTS = readdirSync(ROOT).filter(
  (name) =>
    name === "shared" ||
    name === "app" ||
    name === "desktop" ||
    name === "management-agent" ||
    name.startsWith("agent-"),
);

describe("one rate of characters per token", () => {
  test("no file keeps a characters-per-token rate of its own: each reads the room's rule", () => {
    const found: string[] = [];
    for (const top of ROOTS)
      for (const path of sources(join(ROOT, top))) {
        const rel = relative(ROOT, path);
        for (const hit of secondRatesIn(rel, readFileSync(path, "utf8")))
          found.push(`${rel}:${hit.line} ${hit.why}: ${hit.text}`);
      }
    expect(found).toEqual([]);
  });

  test("the check finds a rate of its own, however it is written", () => {
    const kept = [
      ["a.ts", "const CHARS_PER_TOKEN = 2.3;"],
      ["a.ts", "  charsPerToken: 4,"],
      ["a.ts", "const tokens = chars / 4 + images;"],
      ["a.ts", "const tokens = Math.ceil(text.length / 3); // tokens"],
      ["a.ts", "const perToken = CONTEXT_ROOM.chars_per_token_fallback;"],
      ["a.py", "CHARS_PER_TOKEN = 1.5"],
      ["a.py", "tokens = len(text) // 4"],
      ["a.py", "room = int(room_tokens * 2.5) - len(head)"],
    ] as const;
    for (const [path, line] of kept)
      expect(secondRatesIn(path, line)).toHaveLength(1);
    const fine = [
      ["a.ts", "const rate = charsPerTokenOf(rule);"],
      ["a.ts", "const half = text.length / 2; // a split, not a rate"],
      ["a.ts", "// was 4 characters a token"],
      ["a.ts", "const reserve = Math.floor(window / 4);"],
      ["a.py", "tokens = math.ceil(characters / WORST_CHARS_PER_TOKEN)"],
      ["shared/model-call-policy.ts", "chars_per_token_fallback: 3.0"],
    ] as const;
    for (const [path, line] of fine)
      expect(secondRatesIn(path, line)).toEqual([]);
  });
});
