/**
 * What a failure cancels, run by the action's real script against a fake `gh` that answers the way
 * GitHub's API does (.github/actions/stop-on-failure, scripts/fake-gh-runs.ts).
 *
 * - The failing job never cancels its own run, so it ends as failed and names its failing test. It
 *   used to, which recorded it as cancelled: a reader of the run saw no failed test and re-ran the
 *   whole suite. It asks Stop a run to cancel its run once it has ended (scripts/stop-run.test.ts).
 * - Every other run of the head is cancelled, whichever workflow failed, in every state GitHub lists
 *   before a run is over, and one created while the stop was cancelling.
 * - A run that starts after the head failed elsewhere cancels itself before its work.
 * - Nobody else's runs: another pull request on the same commit, a fork, an older commit.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  type FakeRun,
  fakeGitHub,
  OWN,
  ours,
  ownRun,
  SHA,
  type Step,
  stepEnv,
} from "./fake-gh-runs";

const ROOT = join(import.meta.dir, "..");
const REPOSITORY = "CopilotKit/OpenBot";
const action = Bun.YAML.parse(
  readFileSync(
    join(ROOT, ".github/actions/stop-on-failure/action.yml"),
    "utf8",
  ),
) as { inputs: Record<string, { default?: string }>; runs: { steps: Step[] } };
const stopStep = action.runs.steps[0];

const fake = fakeGitHub(REPOSITORY);
afterAll(fake.cleanup);
const { run, job } = fake;

/** The action's script, as a job of the workflow given, in run OWN. */
function runStop(
  file: string,
  runs: FakeRun[],
  inputs: Record<string, string> = {},
) {
  const given = Object.fromEntries(
    Object.entries(action.inputs ?? {}).map(([name, input]) => [
      name,
      inputs[name] ?? input.default ?? "",
    ]),
  );
  const env = stepEnv(stopStep, {
    "github.token": "token",
    "github.repository": REPOSITORY,
    "github.run_id": String(OWN),
    "github.job": "format",
    "inputs.job || github.job": given.job || "format",
    "inputs.at": given.at ?? "failure",
    "github.event.pull_request.head.sha": SHA,
    "github.event.pull_request.head.ref": ours.head_branch,
    "github.event.repository.default_branch": "main",
    "github.workflow_ref": `${REPOSITORY}/.github/workflows/${file}@refs/pull/1/merge`,
  });
  return fake.bash(stopStep.run ?? "", { ...env, RELIST_AFTER: "0" }, runs);
}

// This pull request's head: one run of each workflow, in every state GitHub lists before a run is
// over, and the runs nobody may touch.
const HEAD = [
  run(1, "ci.yml"),
  run(2, "desktop.yml", { status: "queued" }),
  run(3, "desktop-upgrade.yml", { status: "waiting" }),
  run(4, "model-lock.yml", { status: "pending" }),
  run(5, "desktop-signing.yml", { status: "requested" }),
  run(6, "desktop-upgrade.yml", { status: "completed" }),
  run(7, "desktop-macos-signing.yml"),
  // Created while the stop was cancelling: only the second list has it.
  run(8, "security_zizmor.yml", { status: "queued", listed_from: 2 }),
  // Another pull request of this repository whose head is the same commit.
  run(9, "desktop.yml", { head_branch: "fix/theirs" }),
  run(10, "desktop-upgrade.yml", { head_branch: "fix/theirs" }),
  // A fork's pull request with the same commit on a branch of the same name.
  run(11, "desktop.yml", { repo: "someone/OpenBot" }),
  // Our branch at an older commit.
  run(12, "desktop.yml", { head_sha: "2".repeat(40) }),
];

describe("a workflow on the opt-out list stops nothing", () => {
  test("a model lock failure cancels no run and dispatches nothing", () => {
    const after = runStop("model-lock.yml", [
      ...HEAD,
      ownRun(fake, "model-lock.yml"),
    ]);
    expect(after.cancelled).toEqual([]);
    expect(after.dispatched).toEqual([]);
  });
});

describe("a failure anywhere cancels every other run of this pull request's head, and no one else's", () => {
  test.each([
    "ci.yml",
    "desktop.yml",
    "desktop-upgrade.yml",
    "desktop-signing.yml",
  ])(
    "a failure in %s cancels the head's other runs, queued, waiting, pending or requested, and never its own",
    (file) => {
      const runs = [
        ...HEAD.filter(
          (other) => !other.path.endsWith(`/${file}`) || other.id === 6,
        ),
        ownRun(fake, file),
      ];
      const expected = runs
        .filter((other) => other.id <= 8 && other.status !== "completed")
        .map((other) => String(other.id));
      const after = runStop(file, runs);
      expect(after.cancelled).toEqual(expected);
      // Its own run is cancelled by Stop a run, from the default branch, once this job has ended.
      expect(after.cancelled).not.toContain(String(OWN));
      expect(after.dispatched).toEqual([
        {
          workflow: "stop-run.yml",
          inputs: { run_id: String(OWN), job: "format" },
        },
      ]);
      expect(after.calls).toContainEqual(
        expect.stringContaining("workflow run stop-run.yml --repo"),
      );
      expect(
        after.calls.find((call) => call.startsWith("workflow run")),
      ).toContain("--ref main");
    },
  );
});

describe("a run that starts after the head failed elsewhere cancels itself", () => {
  const started = (extra: FakeRun[]) =>
    runStop(
      "desktop-signing.yml",
      [...HEAD.filter((other) => other.id !== 5), ...extra],
      { at: "start" },
    ).cancelled;

  test("another workflow's job failed: this run is cancelled", () => {
    const failed = run(20, "desktop.yml", {
      status: "completed",
      jobs: [
        job("live (engines)", "failure", ["success", "failure", "success"]),
        job("live (apps)", "cancelled", ["success", "cancelled"]),
        job("verify (desktop)", "failure", ["failure"]),
      ],
    });
    expect(started([failed])).toEqual([String(OWN)]);
  });

  test("a head whose runs were only cancelled (a newer push, by hand) starts as usual", () => {
    const cancelled = run(20, "desktop.yml", {
      status: "completed",
      jobs: [
        job("live (engines)", "cancelled", ["success", "cancelled"]),
        // verify runs always() and reports a cancelled run red: no failure of the head's.
        job("verify (desktop)", "failure", ["failure"]),
      ],
    });
    expect(started([cancelled])).toEqual([]);
  });

  test("a failure on another pull request's runs, or in a run of this workflow it replaced, stops nothing", () => {
    const failing = [job("plain", "failure", ["failure"])];
    expect(
      started([
        run(21, "desktop.yml", { head_branch: "fix/theirs", jobs: failing }),
        run(22, "desktop.yml", { repo: "someone/OpenBot", jobs: failing }),
        run(23, "desktop.yml", { head_sha: "2".repeat(40), jobs: failing }),
        run(24, "desktop-signing.yml", { status: "completed", jobs: failing }),
      ]),
    ).toEqual([]);
  });

  test("a failure of a workflow on the opt-out list (an outside system's live state) stops nothing", () => {
    const failing = [job("check", "failure", ["success", "failure"])];
    expect(
      started([
        run(25, "model-lock.yml", { status: "completed", jobs: failing }),
        run(26, "provider-live.yml", { status: "completed", jobs: failing }),
      ]),
    ).toEqual([]);
  });

  test("the gate and the stop are one action: its default is the stop", () => {
    expect(action.inputs?.at?.default).toBe("failure");
  });
});
