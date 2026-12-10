/**
 * This repository's text names nothing that is not public (scripts/public-text.ts): a file may only
 * go down from its count in .github/public-text-baseline.json, and every other file holds none; and
 * a pull request's title and description, which a squash merge makes the commit message on main,
 * name nothing either. The names are hashes, so these tests take their examples from the tree itself
 * rather than spell one out.
 */
import { afterAll, describe, expect, test } from "bun:test";
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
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
const allowed = (path: string) => baseline.files[path]?.count ?? 0;

/** A line of the tree with a mention in it: the one example these tests need, never spelled out. */
function borrowedLine(): string {
  const [path] = Object.keys(baseline.files) as [string];
  const text = readFileSync(join(ROOT, path), "utf8").split("\n");
  const [line] = mentions(text.join("\n")) as [number];
  return text[line - 1] as string;
}

describe("public text in the tree", () => {
  test("no file names more than the baseline allows it, and no other file names any", () => {
    expect(over(count(), baseline)).toEqual([]);
  });

  test("a mention added to any file is caught, by the line it is on", () => {
    const fresh = `# A new file.\n\n${borrowedLine()}\n`;
    expect(mentions(fresh)).toEqual([3]);
    expect(over({ "docs/new.md": 1 }, baseline)).toEqual([
      "docs/new.md: 1 (allowed 0)",
    ]);
    // And a listed file that gains one more.
    const [path] = Object.keys(baseline.files) as [string];
    expect(over({ [path]: allowed(path) + 1 }, baseline)).toEqual([
      `${path}: ${allowed(path) + 1} (allowed ${allowed(path)})`,
    ]);
  });

  test("a text file with a NUL deep inside is still read", () => {
    // Git calls a file binary only for a NUL in its first 8000 bytes; a source file whose test data
    // carries one further in (a tar header) was skipped as binary, and its mentions went uncounted.
    const work = mkdtempSync(join(tmpdir(), "public-text-"));
    try {
      Bun.spawnSync(["git", "init", "-q"], { cwd: work });
      writeFileSync(
        join(work, "a.rs"),
        `${"// text\n".repeat(1200)}const TAR: &[u8] = b"\u0000";\n${borrowedLine()}\n`,
      );
      Bun.spawnSync(["git", "add", "a.rs"], { cwd: work });
      expect(count(work)).toEqual({ "a.rs": 1 });
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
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

  test("the baseline only shrinks, says why, and names only what is still there", () => {
    const counts = count();
    for (const [path, entry] of Object.entries(baseline.files)) {
      expect({
        path,
        positive: entry.count > 0,
        why: entry.why.length > 20,
      }).toEqual({
        path,
        positive: true,
        why: true,
      });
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

describe("a pull request's own text", () => {
  const work = mkdtempSync(join(tmpdir(), "public-text-pr-"));
  afterAll(() => rmSync(work, { recursive: true, force: true }));
  // `gh api repos/<repo>/pulls/<n> --jq ...` as GitHub answers it: the title, a blank line, the body.
  writeFileSync(join(work, "gh"), `#!/bin/sh\ncat "$FAKE_PULL_TEXT"\n`);
  chmodSync(join(work, "gh"), 0o755);

  function check(event: object, pullText = "") {
    const eventPath = join(work, `event-${Math.random()}.json`);
    const textPath = join(work, `text-${Math.random()}.txt`);
    writeFileSync(eventPath, JSON.stringify(event));
    writeFileSync(textPath, pullText);
    const run = Bun.spawnSync(
      ["bun", join(ROOT, "scripts/public-text.ts"), "text"],
      {
        env: {
          ...process.env,
          PATH: `${work}:${process.env.PATH}`,
          GITHUB_EVENT_PATH: eventPath,
          GITHUB_REPOSITORY: "example/repo",
          FAKE_PULL_TEXT: textPath,
        },
      },
    );
    return { exit: run.exitCode, out: run.stdout.toString() };
  }
  const pullRequest = {
    pull_request: { number: 7, title: "stale", body: "stale" },
  };

  test("a description that names something not public fails, by its line, and says why", () => {
    const leaking = check(
      pullRequest,
      `Fix the thing\n\n## What\n\n${borrowedLine()}\n`,
    );
    expect(leaking.exit).toBe(1);
    expect(leaking.out).toContain("::error title=Public text::");
    expect(leaking.out).toContain("(lines 5)");
  });

  test("a clean title and description pass", () => {
    const clean = check(
      pullRequest,
      "Fix the thing\n\nThe server answers 404 now.\n",
    );
    expect(clean.exit).toBe(0);
  });

  test("the description is read fresh, not from the event, so an edit after CI started counts", () => {
    const edited = check(
      { pull_request: { number: 7, title: "x", body: borrowedLine() } },
      "Fix the thing\n\nNow clean.\n",
    );
    expect(edited.exit).toBe(0);
  });

  test("a merge group's commit message is checked from the event", () => {
    const merge = (message: string) =>
      check({ merge_group: { head_commit: { message } } });
    expect(merge(`Fix the thing (#7)\n\n${borrowedLine()}`).exit).toBe(1);
    expect(
      merge("Fix the thing (#7)\n\nThe server answers 404 now.").exit,
    ).toBe(0);
  });
});
