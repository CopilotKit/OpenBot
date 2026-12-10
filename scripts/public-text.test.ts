/**
 * This repository's text names nothing that is not public (scripts/public-text.ts): a file may only
 * go down from its count in .github/public-text-baseline.json, and every other file holds none.
 * The names are hashes, so these tests take their examples from the tree itself rather than spell
 * one out.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  type Baseline,
  count,
  mentions,
  NOT_PUBLIC,
  over,
  ROOT,
  readBaseline,
} from "./public-text";

const baseline = readBaseline();

describe("public text", () => {
  test("no file names more than the baseline allows it, and no other file names any", () => {
    expect(over(count(), baseline)).toEqual([]);
  });

  test("a mention added to any file is caught, by the line it is on", () => {
    // A line of the tree that has one, moved into a file with none.
    const [path] = Object.keys(baseline.files) as [string];
    const text = readFileSync(join(ROOT, path), "utf8").split("\n");
    const [line] = mentions(text.join("\n")) as [number];
    const borrowed = text[line - 1] as string;
    const fresh = `# A new file.\n\n${borrowed}\n`;
    expect(mentions(fresh)).toEqual([3]);
    expect(over({ "docs/new.md": 1 }, baseline)).toEqual([
      "docs/new.md: 1 (allowed 0)",
    ]);
    // And a listed file that gains one more.
    expect(over({ [path]: (baseline.files[path] ?? 0) + 1 }, baseline)).toEqual(
      [
        `${path}: ${(baseline.files[path] ?? 0) + 1} (allowed ${baseline.files[path]})`,
      ],
    );
  });

  test("ordinary words and this repository's own paths are not mentions", () => {
    expect(
      mentions(
        [
          "The server serves the API; scripts/start.sh starts the stack.",
          "app/src/components and shared/attachments.ts, agent-langgraph-ts/src/run.ts",
          "openbot-desktop, open-source, ghcr.io/copilotkit/openbot:main",
        ].join("\n"),
      ),
    ).toEqual([]);
  });

  test("the baseline only shrinks and names only what is still there", () => {
    const counts = count();
    for (const [path, allowed] of Object.entries(baseline.files)) {
      expect({ path, positive: allowed > 0 }).toEqual({ path, positive: true });
      // A file cleaned up, or gone, comes off the list (`bun scripts/public-text.ts baseline`).
      expect({ path, still: (counts[path] ?? 0) > 0 }).toEqual({
        path,
        still: true,
      });
    }
    for (const hash of NOT_PUBLIC) expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect((baseline as Baseline).$comment.length).toBeGreaterThan(0);
  });
});
