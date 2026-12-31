import { expect, setDefaultTimeout, test } from "bun:test";
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deferredCi, liveDraft } from "./ci-changes";
import { GH } from "./gh";

// Imports a script that starts processes (scripts/test-timeouts.ts): its tests take milliseconds,
// so the 15-second floor rather than bun's 5-second default, for a busy runner.
setDefaultTimeout(15_000);

/**
 * FOUND ON CI (11 Dec 2026): a pull request opened as a draft and marked ready seconds later. The
 * opening run took its draft state from its event, so it left the browser and startup jobs out
 * although the pull request was ready by the time `changes` ran. Now that marking ready waits for
 * that run instead of cancelling it (scripts/workflow-concurrency.test.ts), those jobs would start
 * only after the whole run ended. `changes` reads the pull request as it is now.
 *
 * The stand-in answers as `gh api repos/{owner}/{repo}/pulls/{n} --jq .draft` does: the value and a
 * newline, or a failure (no `pull-requests: read`: "HTTP 403: Resource not accessible by
 * integration").
 */
function gh(answer: string | Error) {
  const asked: string[][] = [];
  const command = (cmd: string[]) => {
    asked.push(cmd);
    if (answer instanceof Error) throw answer;
    return answer;
  };
  return { asked, command };
}

const event = (draft: boolean) => ({
  action: "opened",
  pull_request: {
    number: 3500,
    draft,
    head: { ref: "a-branch", sha: "a".repeat(40) },
    base: { sha: "b".repeat(40) },
  },
});

test("a run opened as a draft, marked ready before `changes` ran, runs what a ready one runs", () => {
  const { asked, command } = gh("false\n");
  expect(
    liveDraft("pull_request", event(true), "CopilotKit/OpenBot", command),
  ).toBe(false);
  expect(asked).toEqual([
    [...GH, "api", "repos/CopilotKit/OpenBot/pulls/3500", "--jq", ".draft"],
  ]);
});

test("a draft that is still a draft runs the fast set", () => {
  const { command } = gh("true\n");
  expect(
    liveDraft("pull_request", event(true), "CopilotKit/OpenBot", command),
  ).toBe(true);
});

test("a ready pull request's run, a push and a schedule ask nothing and are not drafts", () => {
  const { asked, command } = gh("true\n");
  expect(
    liveDraft("pull_request", event(false), "CopilotKit/OpenBot", command),
  ).toBe(false);
  expect(liveDraft("push", {}, "CopilotKit/OpenBot", command)).toBe(false);
  expect(liveDraft("schedule", {}, "CopilotKit/OpenBot", command)).toBe(false);
  expect(asked).toEqual([]);
});

test("`ci-changes.ts draft`, the step Desktop upgrade runs, writes the draft state now", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ci-changes-draft-"));
  try {
    // A `gh` on PATH that answers `gh api repos/{o}/{r}/pulls/{n} --jq .draft` as GitHub's does for
    // a pull request marked ready, and records what it was asked.
    const asked = join(dir, "asked");
    writeFileSync(
      join(dir, "gh"),
      `#!/usr/bin/env bash\necho "$*" >> "${asked}"\necho false\n`,
    );
    chmodSync(join(dir, "gh"), 0o755);
    writeFileSync(join(dir, "event.json"), JSON.stringify(event(true)));
    const out = join(dir, "output");
    writeFileSync(out, "");
    const run = Bun.spawn(
      ["bun", join(import.meta.dir, "ci-changes.ts"), "draft"],
      {
        env: {
          ...process.env,
          PATH: `${dir}:${process.env.PATH}`,
          GITHUB_EVENT_NAME: "pull_request",
          GITHUB_EVENT_PATH: join(dir, "event.json"),
          GITHUB_REPOSITORY: "CopilotKit/OpenBot",
          GITHUB_OUTPUT: out,
        },
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    expect(await run.exited).toBe(0);
    expect(readFileSync(out, "utf8")).toMatch(/^draft<<(\S+)\nfalse\n\1\n$/);
    expect(readFileSync(asked, "utf8")).toBe(
      "api repos/CopilotKit/OpenBot/pulls/3500 --jq .draft\n",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("when the pull request cannot be read, the event's word stands", () => {
  const { command } = gh(
    new Error(
      "gh api: HTTP 403: Resource not accessible by integration (https://api.github.com/repos/CopilotKit/OpenBot/pulls/3500)",
    ),
  );
  expect(
    liveDraft("pull_request", event(true), "CopilotKit/OpenBot", command),
  ).toBe(true);
});

// Price readiness separately from the existing history traversal, which has its own fixture.
test("CI's live ready-state read stays within its declared request count; draft events read nothing", () => {
  const budgets = JSON.parse(
    readFileSync(join(import.meta.dir, "../.github/api-budgets.json"), "utf8"),
  );
  const { asked, command } = gh("false\n");
  expect(
    deferredCi("pull_request", event(false), "CopilotKit/OpenBot", command),
  ).toBe(false);
  expect(asked).toEqual([
    [...GH, "api", "repos/CopilotKit/OpenBot/pulls/3500", "--jq", ".draft"],
  ]);
  expect(asked.length).toBe(
    budgets["ci-changes live draft state per ready pull request run"]?.rest,
  );
  const draft = gh("false\n");
  expect(
    deferredCi(
      "pull_request",
      event(true),
      "CopilotKit/OpenBot",
      draft.command,
    ),
  ).toBe(true);
  expect(draft.asked).toEqual([]);
});
