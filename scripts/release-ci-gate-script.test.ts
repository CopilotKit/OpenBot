/**
 * scripts/release-ci-gate.ts as publish-release.yml's `checks needed` runs it: on a real history,
 * with `gh` answering from the CI runs as the Actions API does, read back from $GITHUB_OUTPUT.
 */
import { afterEach, expect, test, setDefaultTimeout } from "bun:test";
import {
  ciRun,
  cleanUp,
  commit,
  fakeGh,
  GREEN_CI,
  git,
  mainAt,
  publishRun,
  release,
  runGate,
  write,
} from "./release-ci-gate.fixture";

// It starts real processes (scripts/test-timeouts.ts): 5x its slowest test (902 ms on a laptop), at least 15 s, not bun's default 5 s.
setDefaultTimeout(15_000);

afterEach(cleanUp);

// v1.2.10's release, as it happened: a change merged after the last green commit, a release PR on
// it whose publish failed, a release PR taking the change back out, and a last release PR that also
// made one browser test survive a WebKit renderer crash. Every publish ran the whole suite again,
// and the same flaky crash failed each one. The tree differs from the last green commit only in the
// release files and that test, so only that test runs, in Chromium and in WebKit, with the test that
// names it. Before this change, the full suite.
test("regression: v1.2.10's last release PR runs only its changed test, not the whole suite", () => {
  const { repo, parent: green } = mainAt();
  write(repo, { "core/src/index.ts": "export const answer = 'cedar';\n" });
  const cedar = commit(repo, "Boundaries on Cedar (#2880)");
  const firstRelease = release(repo);
  write(repo, { "core/src/index.ts": "export const answer = 42;\n" });
  const revert = commit(
    repo,
    "Take Cedar boundaries (#2880) back out of 1.2.10 (#2903)",
  );
  write(repo, {
    "app/tests/sidebar-current-row.test.tsx":
      'const asked = process.env.OPENBOT_APP_BROWSER === "1";\ntest("survives a WebKit renderer crash", () => {});\n',
  });
  const sha = commit(
    repo,
    "Release v1.2.10: the sidebar test survives a WebKit renderer crash (#2905)",
  );
  const bin = fakeGh(
    [
      ciRun({ id: 47207322412, head_sha: green }),
      ciRun({ id: 47210000001, head_sha: cedar, conclusion: "failure" }),
      publishRun({
        id: 47216728264,
        head_sha: firstRelease,
        conclusion: "failure",
      }),
      ciRun({ id: 47217642701, head_sha: revert, conclusion: "failure" }),
      // main's push run of the release commit, started with the publish.
      ciRun({
        id: 47223608122,
        head_sha: sha,
        status: "in_progress",
        conclusion: null,
      }),
      // The publish deciding.
      publishRun({
        id: 1,
        head_sha: sha,
        status: "in_progress",
        conclusion: null,
      }),
    ],
    { 47207322412: GREEN_CI },
  );
  const { exitCode, stdout, outputs } = runGate(repo, bin, sha);
  expect(exitCode).toBe(0);
  expect(outputs.full_checks).toBe("false");
  expect(outputs.mode).toBe("tests");
  expect(outputs.baseline).toBe(green);
  expect(JSON.parse(outputs.tests ?? "")).toEqual([
    "app/tests/no-fixed-settle-waits.test.ts",
  ]);
  expect(JSON.parse(outputs.browser_tests ?? "")).toEqual([
    "app/tests/sidebar-current-row.test.tsx",
  ]);
  expect(JSON.parse(outputs.webkit_tests ?? "")).toEqual([
    "app/tests/sidebar-current-row.test.tsx",
  ]);
  expect(stdout).toContain(
    "https://github.com/CopilotKit/OpenBot/actions/runs/47207322412",
  );
});

// A second attempt at the same publish, once main's run of the release commit has passed.
test("the release commit's own run that passed means nothing runs again", () => {
  const { repo, parent } = mainAt();
  const sha = release(repo, { "core/src/index.ts": "export const x = 1;\n" });
  const bin = fakeGh(
    [
      ciRun({ head_sha: parent, conclusion: "failure" }),
      ciRun({ id: 47223608122, head_sha: sha }),
    ],
    { 47223608122: GREEN_CI },
  );
  const { exitCode, outputs } = runGate(repo, bin, sha);
  expect(exitCode).toBe(0);
  expect(outputs.full_checks).toBe("false");
  expect(outputs.mode).toBe("reuse");
  expect(outputs.baseline).toBe(sha);
  expect(git(repo, "rev-parse", "HEAD")).toBe(sha);
});

test("the full suite runs when no run the API answers with can stand in", () => {
  const { repo, parent } = mainAt();
  const sha = release(repo);
  const bin = fakeGh([ciRun({ head_sha: parent, conclusion: "failure" })], {});
  const { exitCode, outputs } = runGate(repo, bin, sha);
  expect(exitCode).toBe(0);
  expect(outputs.full_checks).toBe("true");
  expect(outputs.mode).toBe("full");
});
