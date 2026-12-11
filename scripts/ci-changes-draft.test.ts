import { expect, setDefaultTimeout, test } from "bun:test";
import { liveDraft } from "./ci-changes";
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
