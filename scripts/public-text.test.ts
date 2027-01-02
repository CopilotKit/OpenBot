/**
 * This repository's text names nothing that is not public (scripts/public-text.ts): a file may only
 * go down from its count in .github/public-text-baseline.json, and every other file holds none; and
 * a pull request's title and description, which a squash merge makes the commit message on main,
 * name nothing either. The names are hashes, so these tests take their examples from the tree itself
 * rather than spell one out.
 */
import { afterAll, describe, expect, test, setDefaultTimeout } from "bun:test";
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
  newCommitMessages,
  numbered,
  over,
  ROOT,
  readBaseline,
  runNumbers,
} from "./public-text";

// It starts real processes (scripts/test-timeouts.ts): 5x its slowest test (1,423 ms on a laptop), at least 15 s, not bun's default 5 s.
setDefaultTimeout(15_000);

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

/**
 * Comments and test names in this tree carried these, word for word but for the numbers, which are
 * changed here so that this file carries none of the real ones.
 */
const CARRIED_RUN_NUMBERS = [
  "FOUND ON STAGING (1.5, E2E 123): a subthread started from General Assistant's chat opened under",
  'FOUND ON STAGING (1.5, build 123): the row read "Stopped" for a job taken over.',
  "and the server's next one (staging 1.5 build 123: the cache read 31,389 tokens of 156,232). The",
  "that may have started. FOUND ON STAGING 123, WEBKIT: after a reload whose join failed, the",
  "FOUND ON STAGING (1.5, 123): For review titled a row the Bot was waiting in with its question",
  "(409) and the turn never followed live (FOUND ON STAGING, 1.5, 123 and 124). `waits` between reads",
  "Staging builds 123 and 124 lost Take over in the main chat's dock: it was decided from the first page",
  "FOUND IN THE END-TO-END RUN (1.5, builds 123 to 125): the page was reloaded, or closed, a second",
  'finds it (`useFindingTask`). Staging, E2E 123-124: the finding said "This is done." while the',
  'FOUND ON STAGING (1.5, candidate 123): no "Today" over anything, even in a new one-Bot chat. A',
  "A STEP WITH TOOLS OFF KEEPS ITS TOOL LIST. Candidate 2 on staging (12 Dec 2026): the last step of",
  "FOUND ON CANDIDATE 4, 12 DEC 2026: the service that carries a run's events",
  "Found on staging (2026-12-31, rc 123): Home listed a Bot's main chat as a row, and its menu had no",
  "FOUND ON STAGING (candidate-20261213-123, Claude plan): a call on which Anthropic's tool search ran",
  "Found in the parity runs on staging (round 2, 2026-12-04, build staging-20261205-12):",
  'FOUND ON STAGING (#1234, 1 Jan 2027): General Assistant handed "Find Breakwater\'s wave code word" to',
  "left of every other row's (post-ready E2E on staging 123). The design's list row has no quick",
  "E2E 123: a finding's page named the coordinator's Bot \"Chief of Staff\" until the rule's answer came,",
  "test(\"in the new design, a finding in chat is the checks', never Chief of Staff's (E2E 123)\", async () => {",
  "FOUND IN THE SPEED BUILD (candidate 3, PX-53 and PX-57, 12 Dec 2026). Every run called the clock in",
  "the fix went out in build 12x",
];

/** Lines in this tree that carry a date, a version, a count or "E2E" alone, and no run number. */
const NEAR_MISSES = [
  "Found on staging, 1 January 2027, in WebKit: leaving /settings/teams while its reads loaded raised",
  "FOUND ON STAGING (2026-12-31): Ines, made the owner of a shared conversation Morgan started, had",
  "the separators sat between items and a wrapped line began with one (staging, 2026-12-07).",
  'Staging, 16 Dec: "Read 2 files and saved a file", though the first read found no file.',
  "as it projects the run's events, and staging held 3,352 of the reply's 5,117 characters when the",
  "working signal this page's own send raised (on staging, within 200 ms of Send, before the join's",
  '"https://api-staging.open.bot:8443",',
  '["OpenBot Cloud (staging) v1.2.10"]',
  "A test build: a candidate or a beta (`1.2.0-rc.5`, `1.2.0-beta.2`), never a stable release and never",
  "gh workflow run downloads-sync.yml --ref main -f tag=v1.0.0-rc.1  # a candidate or beta",
  '"<<<<<<<< HEAD:e2e/fixtures/lane-a/anthropic-2026-12-17T05-53-19-212Z-022083eb.json",',
  'Found on staging\'s E2E (1 Jan 2027): the subthread Work on it made opened empty, "New subthread"',
  'END-TO-END RUN ON STAGING (1 Jan 2027): the step read "Post message on E2E Chat" while the card',
  "Use a candidate to test what will become a release. The details are in",
  "3. Cut the first candidate from `main`:",
];

describe("staging builds' and test runs' numbers", () => {
  test("no tracked file carries one", () => {
    expect(numbered()).toEqual([]);
  });

  test("every shape the tree carried is caught, by its line", () => {
    for (const line of CARRIED_RUN_NUMBERS)
      expect({ line, lines: runNumbers(`Before.\n${line}\n`) }).toEqual({
        line,
        lines: [2],
      });
  });

  test("dates, versions, counts and E2E alone are not", () => {
    for (const line of NEAR_MISSES)
      expect({ line, lines: runNumbers(line) }).toEqual({ line, lines: [] });
  });

  test("a tracked file with one is named, by the line it is on", () => {
    const work = mkdtempSync(join(tmpdir(), "public-text-numbers-"));
    try {
      Bun.spawnSync(["git", "init", "-q"], { cwd: work });
      writeFileSync(
        join(work, "a.ts"),
        `// A comment.\n/* ${CARRIED_RUN_NUMBERS[1]} */\nexport const a = 1;\n`,
      );
      writeFileSync(join(work, "b.ts"), `// ${NEAR_MISSES[0]}\n`);
      Bun.spawnSync(["git", "add", "a.ts", "b.ts"], { cwd: work });
      expect(numbered(work)).toEqual(["a.ts:2"]);
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });

  test("a commit not yet on any remote branch is named for one; a pushed one never is", () => {
    const work = mkdtempSync(join(tmpdir(), "public-text-commits-"));
    const git = (...args: string[]) =>
      Bun.spawnSync(
        [
          "git",
          "-c",
          "user.name=Test",
          "-c",
          "user.email=test@example.com",
          "-c",
          "commit.gpgsign=false",
          ...args,
        ],
        { cwd: work },
      )
        .stdout.toString()
        .trim();
    try {
      git("init", "-q");
      git(
        "commit",
        "-q",
        "--allow-empty",
        "--no-verify",
        "-m",
        `Pushed\n\n${CARRIED_RUN_NUMBERS[0]}`,
      );
      // Already on a remote branch: pushed history is left as it is.
      git("update-ref", "refs/remotes/origin/main", "HEAD");
      git(
        "commit",
        "-q",
        "--allow-empty",
        "--no-verify",
        "-m",
        `Fix the dock\n\n${NEAR_MISSES[0]}`,
      );
      git(
        "commit",
        "-q",
        "--allow-empty",
        "--no-verify",
        "-m",
        `Fix the row\n\n${CARRIED_RUN_NUMBERS[1]}`,
      );
      const numberedOne = git("rev-parse", "HEAD");
      expect(newCommitMessages(work)).toEqual([
        `${numberedOne.slice(0, 12)}: a run number`,
      ]);
      // Once pushed, it is never asked for again.
      git("update-ref", "refs/remotes/origin/fix", "HEAD");
      expect(newCommitMessages(work)).toEqual([]);
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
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

  test("a description that carries a staging build's or a test run's number fails, by its line", () => {
    const carrying = check(
      pullRequest,
      `Fix the thing\n\n${CARRIED_RUN_NUMBERS[1]}\n`,
    );
    expect(carrying.exit).toBe(1);
    expect(carrying.out).toContain("::error title=Public text::");
    expect(carrying.out).toContain("(lines 3)");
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
});
