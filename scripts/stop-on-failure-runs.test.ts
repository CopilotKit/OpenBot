/**
 * What a failure cancels, run by the action's real script against a fake `gh` that answers the way
 * GitHub's API does (.github/actions/stop-on-failure, scripts/fake-gh-runs.ts).
 *
 * - The failing job never cancels its own run, so it ends as failed and names its failing test. It
 *   used to, which recorded it as cancelled: a reader of the run saw no failed test and re-ran the
 *   whole suite. It asks Stop a run to cancel its run once it has ended (scripts/stop-run.test.ts).
 * - Every other run of the head is cancelled, whichever workflow failed, in every state GitHub lists
 *   before a run is over, and one created while the stop was cancelling.
 * - CI's start cancels the pull request's older heads' runs, and itself when a run of its head ended
 *   failed, with one listing; every other workflow's start makes no API call.
 * - What each costs of the Actions token's hour (1,000 REST requests for the whole repository).
 * - Nobody else's runs: another pull request on the same commit, a fork, an older commit.
 */
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  FAILING_RUNNER,
  type FakeRun,
  fakeGitHub,
  OWN,
  ours,
  ownRun,
  recordedRun,
  SHA,
  type Step,
  stepEnv,
} from "./fake-gh-runs";

// It starts real processes (scripts/test-timeouts.ts): 5x its slowest test (370 ms on a laptop), at least 15 s, not bun's default 5 s.
setDefaultTimeout(15_000);

const ROOT = join(import.meta.dir, "..");
const REPOSITORY = "CopilotKit/OpenBot";
const action = Bun.YAML.parse(
  readFileSync(
    join(ROOT, ".github/actions/stop-on-failure/action.yml"),
    "utf8",
  ),
) as {
  inputs: Record<string, { default?: string }>;
  runs: { steps: (Step & { id?: string })[] };
};
const stopStep = action.runs.steps.find((step) => step.id === "stop");

const fake = fakeGitHub(REPOSITORY);
afterAll(fake.cleanup);
const OUTPUTS = mkdtempSync(join(tmpdir(), "stop-on-failure-outputs-"));
afterAll(() => rmSync(OUTPUTS, { recursive: true, force: true }));
const { run, job } = fake;

const LIST = action.inputs.required?.default ?? "";
/** This repository's own list of required workflows. */
const OWN_LIST = readFileSync(join(ROOT, LIST), "utf8");
/**
 * The list the mechanics below run against: the workflows they fail in are required, the model lock
 * and any *-live workflow are not (an outside system's live state).
 */
const TEST_LIST = JSON.stringify({
  checks: [
    ["ci.yml", "verify"],
    ["desktop.yml", "verify (desktop)"],
    ["desktop-upgrade.yml", "verify"],
    ["desktop-signing.yml", "verify"],
    ["desktop-macos-signing.yml", "verify"],
    ["security_zizmor.yml", "zizmor"],
  ].map(([workflow, context]) => ({ context, workflow, job: "verify" })),
});

/** The action's script, as a job of the workflow given, in run OWN. */
function runStop(
  file: string,
  runs: FakeRun[],
  inputs: Record<string, string> = {},
  runner = FAILING_RUNNER,
  files: Record<string, string> = { [LIST]: TEST_LIST },
  context: {
    /** The pull request's event (`opened`, `synchronize`, ...). */
    event?: string;
    kind?: string;
    liveHead?: string;
    /** What the Actions cache lookup found: "true" when a job of the run attempt stopped already. */
    stopped?: string;
    /** The job's workspace (GITHUB_WORKSPACE): a checkout, made by `checkout` below. */
    workspace?: string;
    /** The run's attempt (GITHUB_RUN_ATTEMPT): 2 or more for a re-run. */
    attempt?: number;
  } = {},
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
    "inputs.job": given.job ?? "",
    "inputs.at": given.at ?? "failure",
    "inputs.cancel-older-heads": given["cancel-older-heads"] ?? "",
    "inputs.runner": given.runner ?? "",
    "inputs.required": given.required ?? "",
    "inputs.only-job": given["only-job"] ?? "",
    "github.event.action": context.event ?? "synchronize",
    "steps.seen.outputs.cache-hit": context.stopped ?? "",
    "github.event.pull_request.number": "1",
    "github.base_ref": "main",
    "github.event.pull_request.base.sha": SHA,
    "github.event.pull_request.updated_at": "2027-01-01T00:00:00Z",
    "(github.event.action == 'edited' && !github.event.changes.base && 'metadata') || (toJSON(github.event.pull_request.draft) == 'true' && 'draft') || (toJSON(github.event.pull_request.draft) == 'false' && 'ready') || 'other'":
      context.kind ?? "ready",
    "github.event.pull_request.head.sha": SHA,
    "github.event.pull_request.head.ref": ours.head_branch,
    "github.event.repository.default_branch": "main",
    "github.workflow_ref": `${REPOSITORY}/.github/workflows/${file}@refs/pull/1/merge`,
    // The action's own folder: it runs scripts/gh.sh from its repository's copy beside it.
    "github.action_path": join(ROOT, ".github/actions/stop-on-failure"),
  });
  const output = join(OUTPUTS, `output-${Math.random()}`);
  writeFileSync(output, "");
  const after = fake.bash(
    stopStep?.run ?? "",
    // A runner always sets RUNNER_NAME; "" here leaves it unset, to hold the script to `set -u`.
    {
      ...env,
      RELIST_AFTER: "0",
      GITHUB_OUTPUT: output,
      ...(runner ? { RUNNER_NAME: runner } : {}),
      ...(context.workspace ? { GITHUB_WORKSPACE: context.workspace } : {}),
      GITHUB_RUN_ATTEMPT: String(context.attempt ?? 1),
    },
    runs.map((run) => ({
      pull_requests: [{ number: 1, base: { ref: "main" } }],
      run_attempt: 1,
      ...run,
      jobs: [
        ...(run.jobs ?? []),
        ...(run.marker === false
          ? []
          : [
              job(
                run.marker ??
                  `Validation event: ready synchronize PR 1 at 2027-01-01T00:00:00Z into main base ${SHA}`,
                "skipped",
                [],
              ),
            ]),
      ],
    })),
    files,
    [
      [
        {
          number: 1,
          state: "open",
          draft: false,
          created_at: "2026-12-01T00:00:00Z",
          head: {
            sha: context.liveHead ?? SHA,
            ref: ours.head_branch,
            repo: { full_name: REPOSITORY },
          },
          base: { sha: SHA, ref: "main", repo: { full_name: REPOSITORY } },
        },
      ],
    ],
  );
  // The step's outputs: `stopped` tells the action's next steps to save the run's marker.
  return { ...after, outputs: readFileSync(output, "utf8") };
}

/** A job's checkout, as actions/checkout leaves it: a git repository whose origin is the one given. */
function checkout(origin: string, files: Record<string, string>) {
  const dir = mkdtempSync(join(OUTPUTS, "workspace-"));
  for (const args of [
    ["init", "-q"],
    ["remote", "add", "origin", `https://github.com/${origin}`],
  ])
    expect(Bun.spawnSync(["git", "-C", dir, ...args]).exitCode).toBe(0);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  return dir;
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

// CI's run on a pull request whose test shard failed on purpose (scripts/stop-on-failure.fixtures),
// as it stood the moment the shard's test step failed. A stop used to name only the job id
// ("test"), not the leg the checks list shows, and to cancel its own run, which recorded the failed
// leg as cancelled.
const RECORDED = JSON.parse(
  readFileSync(
    join(
      ROOT,
      "scripts/stop-on-failure.fixtures/shard-failed-rest-stopped.json",
    ),
    "utf8",
  ),
);

describe("a matrix leg that fails, as in a recorded CI run", () => {
  // The leg's name comes from its step (`job:`), not a listing of the run's jobs: no context holds a
  // job's display name, and the listing was a request a stop (12 Dec 2026).
  test("is named as the checks list shows it, without reading the run's jobs, and never cancels its own run", () => {
    const leg = recordedRun(fake, "ci.yml", RECORDED);
    expect(leg.name).toBe("tests (shard 5 of 5)");
    const after = runStop("ci.yml", [leg.run], { job: leg.name }, leg.runner);
    expect(after.out).toContain(
      `::error title=Stopped at the first failure::${leg.name} failed,`,
    );
    expect(after.calls.some((call) => call.includes("/jobs"))).toBe(false);
    expect(after.cancelled).not.toContain(String(OWN));
    expect(after.dispatched).toEqual([
      {
        workflow: "stop-run.yml",
        inputs: { run_id: String(OWN), job: leg.name },
      },
    ]);
  });

  test("every matrix job's stop passes the leg's name, exactly as the job names it", () => {
    const legs: string[] = [];
    // ci-reads: .github/workflows/**
    for (const file of new Bun.Glob("*.yml").scanSync(
      join(ROOT, ".github/workflows"),
    )) {
      const wf = Bun.YAML.parse(
        readFileSync(join(ROOT, ".github/workflows", file), "utf8"),
      ) as {
        jobs?: Record<
          string,
          {
            name?: string;
            strategy?: { matrix?: unknown };
            steps?: { uses?: string; with?: Record<string, string> }[];
          }
        >;
      };
      for (const [id, one] of Object.entries(wf.jobs ?? {})) {
        if (!one.strategy?.matrix) continue;
        for (const step of one.steps ?? []) {
          if (!step.uses?.includes("stop-on-failure")) continue;
          if (step.with?.at === "start") continue;
          legs.push(`${file} ${id}`);
          expect(`${file} ${id}: ${step.with?.job}`).toBe(
            `${file} ${id}: ${one.name}`,
          );
        }
      }
    }
    expect(legs.length).toBeGreaterThan(0);
  });
});

// On the shared pool, Stop a run waited 4 min 49 s behind the jobs it was to cancel (10 Dec 2026).
describe("Stop a run is dispatched with the runner the stop was given", () => {
  test("a runner given goes with the dispatch", () => {
    const after = runStop("ci.yml", [ownRun(fake, "ci.yml")], {
      runner: "reserved-linux",
      job: "test (3)",
    });
    expect(after.dispatched).toEqual([
      {
        workflow: "stop-run.yml",
        inputs: {
          run_id: String(OWN),
          job: "test (3)",
          runner: "reserved-linux",
        },
      },
    ]);
  });

  test("none given, none passed: a Stop a run without the input still takes the dispatch", () => {
    const after = runStop("ci.yml", [ownRun(fake, "ci.yml")]);
    // Named by its id, with no `job:` given.
    expect(after.dispatched[0]?.inputs).toEqual({
      run_id: String(OWN),
      job: "format",
    });
  });
});

describe("a cancel that does not take", () => {
  // Seen 10 Dec 2026: a run waiting for a runner had its cancel answered 202 and never applied, and
  // it started later on runners a release was waiting for.
  test("a run still waiting to start after its cancel is force-cancelled; one already running is left to its always() jobs", () => {
    const runs = [
      run(1, "ci.yml", { ignores_cancel: true }),
      run(2, "desktop.yml", { status: "queued", ignores_cancel: true }),
      run(3, "desktop-upgrade.yml", { status: "waiting" }),
      ownRun(fake, "desktop-signing.yml"),
    ];
    const after = runStop("desktop-signing.yml", runs);
    expect(after.cancelled).toEqual(["1", "2", "3"]);
    expect(after.forceCancelled).toEqual(["2"]);
    expect(
      Object.fromEntries(after.runs.map((one) => [one.id, one.status])),
    ).toMatchObject({ 1: "in_progress", 2: "completed", 3: "completed" });
  });
});

/*
 * 10 Dec 2026: an advisory check (one no branch rule requires) failed on every pull request and its
 * stop cancelled the required end-to-end tests with it. Only a required workflow's failure stops
 * anything: the repository's list says which (the action's `required`).
 */
describe("only a required workflow's failure stops anything", () => {
  test("an advisory workflow's failure (the model lock, a check against another repository) cancels no run and dispatches nothing", () => {
    for (const file of ["model-lock.yml", "candidate.yml"]) {
      const after = runStop(file, [...HEAD, ownRun(fake, file)]);
      expect({ file, cancelled: after.cancelled }).toEqual({
        file,
        cancelled: [],
      });
      expect(after.dispatched).toEqual([]);
      expect(after.out).toContain("is advisory");
    }
  });

  test("the list is read from the pull request's head, through the API", () => {
    const after = runStop("ci.yml", [
      run(41, "desktop.yml"),
      ownRun(fake, "ci.yml"),
    ]);
    expect(after.calls).toContainEqual(
      `api repos/${REPOSITORY}/contents/${LIST}?ref=${SHA} -H Accept: application/vnd.github.raw+json`,
    );
  });

  // 12 Dec 2026, backend #1893 (run 48937255058): the API refused the list's read, an unreadable list
  // counted every workflow as required, and the OpenBot candidate's failing shard (no merge requires
  // it) cancelled the required test shards, none of which had failed a test. Only a failure known
  // to be in a required check stops anything, as a soft-failing Buildkite step never cancels its
  // build.
  test("a list that cannot be read stops nothing, whichever workflow failed, and says so", () => {
    for (const file of ["model-lock.yml", "ci.yml"]) {
      const after = runStop(
        file,
        [run(41, "desktop.yml"), ownRun(fake, file)],
        {},
        FAILING_RUNNER,
        {},
      );
      expect({ file, cancelled: after.cancelled }).toEqual({
        file,
        cancelled: [],
      });
      expect(after.dispatched).toEqual([]);
      expect(after.out).toContain(
        "::warning::Could not read the required checks",
      );
    }
  });

  test("a start whose head has a failed run, with a list that cannot be read, is not cancelled", () => {
    const failed = run(20, "desktop.yml", {
      status: "completed",
      jobs: [job("plain", "failure", ["failure"])],
    });
    const after = runStop(
      "ci.yml",
      [failed],
      { at: "start", "cancel-older-heads": "true" },
      FAILING_RUNNER,
      {},
    );
    expect(after.cancelled).toEqual([]);
  });

  // 12 Dec 2026: re-running only the failed and cancelled jobs is how a job that hit a registry's rate
  // limit is tried again (a new push restarts every check). CI's start cancelled its own run whenever
  // another run of the head had ended failed, the run the person had not re-run among them, so a
  // re-run of CI could never get past it. Only a failure in the re-run's own attempt stops it.
  describe("a re-run", () => {
    const failedBefore = () =>
      run(20, "desktop.yml", {
        status: "completed",
        conclusion: "failure",
        jobs: [job("plain", "failure", ["failure"])],
      });
    const CI_START = { at: "start", "cancel-older-heads": "true" };

    test("attempt 2 of a run, on a head where attempt 1 or another run failed, is not cancelled at its start", () => {
      const after = runStop(
        "ci.yml",
        [failedBefore()],
        CI_START,
        FAILING_RUNNER,
        { [LIST]: TEST_LIST },
        { attempt: 2 },
      );
      expect(after.cancelled).toEqual([]);
      expect(after.calls).toEqual([]);
    });

    test("a first attempt on that head is still cancelled before its work", () => {
      const after = runStop("ci.yml", [failedBefore()], CI_START);
      expect(after.cancelled).toEqual([String(OWN)]);
    });

    test("a fresh failure in attempt 2 stops its own jobs and preserves other runs", () => {
      const after = runStop(
        "ci.yml",
        [run(41, "desktop.yml"), ownRun(fake, "ci.yml")],
        { job: "tests (shard 2 of 5)" },
        FAILING_RUNNER,
        { [LIST]: TEST_LIST },
        { attempt: 2 },
      );
      expect(after.cancelled).toEqual([]);
      expect(after.dispatched).toEqual([
        {
          workflow: "stop-run.yml",
          inputs: { run_id: String(OWN), job: "tests (shard 2 of 5)" },
        },
      ]);
    });

    test("the one-stop marker belongs to the run attempt, so attempt 2's first failure stops again", () => {
      const saves = action.runs.steps.filter((step) =>
        String((step as { with?: { key?: string } }).with?.key ?? "").includes(
          "stop-on-failure-",
        ),
      );
      expect(saves.length).toBe(2);
      for (const step of saves)
        expect((step as { with: { key: string } }).with.key).toBe(
          `stop-on-failure-\${{ github.run_id }}-\${{ github.run_attempt }}`,
        );
    });
  });

  test("the list comes from the job's checkout of this repository, with no request, when the API cannot give it", () => {
    const workspace = checkout(REPOSITORY, { [LIST]: TEST_LIST });
    const required = runStop(
      "ci.yml",
      [run(41, "desktop.yml"), ownRun(fake, "ci.yml")],
      {},
      FAILING_RUNNER,
      {},
      { workspace },
    );
    expect(required.cancelled).toEqual(["41"]);
    expect(required.calls.some((call) => call.includes("/contents/"))).toBe(
      false,
    );
    const advisory = runStop(
      "model-lock.yml",
      [run(41, "ci.yml"), ownRun(fake, "model-lock.yml")],
      {},
      FAILING_RUNNER,
      {},
      { workspace },
    );
    expect(advisory.cancelled).toEqual([]);
    expect(advisory.out).toContain("is advisory");
  });

  test("another repository's checkout (one that makes this the default path) is never read as this one's list", () => {
    // Lists model-lock.yml as required: read, it would make the advisory failure below stop.
    const theirs = JSON.stringify({
      checks: [{ context: "x", workflow: "model-lock.yml", job: "x" }],
    });
    const workspace = checkout("someone/elsewhere", { [LIST]: theirs });
    const after = runStop(
      "model-lock.yml",
      [run(41, "ci.yml"), ownRun(fake, "model-lock.yml")],
      {},
      FAILING_RUNNER,
      { [LIST]: TEST_LIST },
      { workspace },
    );
    expect(after.cancelled).toEqual([]);
    expect(after.calls).toContainEqual(
      `api repos/${REPOSITORY}/contents/${LIST}?ref=${SHA} -H Accept: application/vnd.github.raw+json`,
    );
  });

  test("with this repository's own list, a CI failure stops the head and a Desktop one does not", () => {
    const own = { [LIST]: OWN_LIST };
    const fromCi = runStop(
      "ci.yml",
      [run(41, "desktop.yml"), ownRun(fake, "ci.yml")],
      {},
      FAILING_RUNNER,
      own,
    );
    expect(fromCi.cancelled).toEqual(["41"]);
    const fromDesktop = runStop(
      "desktop.yml",
      [run(41, "ci.yml"), ownRun(fake, "desktop.yml")],
      {},
      FAILING_RUNNER,
      own,
    );
    expect(fromDesktop.cancelled).toEqual([]);
    expect(fromDesktop.dispatched).toEqual([]);
  });

  test("a required check marked not to stop (the release note) stops nothing", () => {
    const after = runStop(
      "release-note.yml",
      [run(41, "ci.yml"), ownRun(fake, "release-note.yml")],
      {},
      FAILING_RUNNER,
      { [LIST]: OWN_LIST },
    );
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
      // A matrix leg, which names itself (`job:`).
      const after = runStop(file, runs, { job: "test (3)" });
      expect(after.cancelled).toEqual(expected);
      // Its own run is cancelled by Stop a run, from the default branch, once this job has ended.
      expect(after.cancelled).not.toContain(String(OWN));
      expect(after.dispatched).toEqual([
        {
          workflow: "stop-run.yml",
          inputs: { run_id: String(OWN), job: "test (3)" },
        },
      ]);
      // One request, from the default branch.
      expect(
        after.calls.filter((call) => call.includes("/dispatches")),
      ).toEqual([
        `api -X POST repos/${REPOSITORY}/actions/workflows/stop-run.yml/dispatches -f ref=main -f inputs[run_id]=${OWN} -f inputs[job]=test (3) --silent`,
      ]);
    },
  );
});

describe("CI's start: the older heads' runs, and a head that already failed", () => {
  const CI_START = { at: "start", "cancel-older-heads": "true" };
  // Without run 12 (an older head of this pull request, which the start cancels: below).
  const started = (extra: FakeRun[]) =>
    runStop(
      "desktop-signing.yml",
      [...HEAD.filter((other) => other.id !== 5 && other.id !== 12), ...extra],
      CI_START,
    ).cancelled;

  // Seen 10 Dec 2026: a push did not cancel the older head's run of a path-filtered workflow, since
  // the new head did not touch its paths and so never started it, and only a new run of the same
  // workflow cancels the older one through its concurrency group.
  // A workflow this head started again (desktop.yml: run 2) is cancelled by its own concurrency
  // group (scripts/workflow-concurrency.test.ts holds every pull request workflow to one), for no
  // request; on 12 Dec 2026 the start spent a cancel on such a run, already ending, about every
  // other push.
  test("it cancels the pull request's runs of an older head in each workflow this head did not start, and nothing newer or anyone else's", () => {
    const OLD = "3".repeat(40);
    expect(
      started([
        run(30, "security_zizmor.yml", { head_sha: OLD }),
        run(31, "desktop.yml", { head_sha: OLD, status: "queued" }),
        run(35, "model-lifecycle.yml", { head_sha: OLD, status: "queued" }),
        run(32, "desktop-upgrade.yml", { head_sha: OLD, status: "completed" }),
        // Created after this run: a newer head, never cancelled by an older one's re-run.
        run(2000, "ci.yml", { head_sha: "4".repeat(40) }),
        run(33, "desktop.yml", { head_sha: OLD, head_branch: "fix/theirs" }),
        run(34, "desktop.yml", { head_sha: OLD, repo: "someone/OpenBot" }),
      ]),
    ).toEqual(["30", "35"]);
  });

  test("another workflow's run ended failed: this run is cancelled", () => {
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

  // A cancelled run ends cancelled whatever its jobs say, even a failed one (11 Dec 2026: a run
  // whose tests job failed concluded cancelled once its stop cancelled it).
  test("a head whose runs were only cancelled (a newer push, by hand) starts as usual", () => {
    const cancelled = run(20, "desktop.yml", {
      status: "completed",
      conclusion: "cancelled",
      jobs: [
        job("live (engines)", "cancelled", ["success", "cancelled"]),
        // verify runs always() and reports a cancelled run red: no failure of the head's.
        job("verify (desktop)", "failure", ["failure"]),
      ],
    });
    expect(started([cancelled])).toEqual([]);
  });

  // A called workflow's jobs are named after the job that calls it ("install and upgrade / verify
  // (install and upgrade)"). Its verify reports a cancelled run red like any other, so it is no
  // failure of the head's either.
  test("a called workflow's verify, red only because its run was cancelled, starts as usual", () => {
    const cancelled = run(20, "desktop.yml", {
      status: "completed",
      conclusion: "cancelled",
      jobs: [
        job("install and upgrade / wait (3.18)", "cancelled", [
          "success",
          "cancelled",
        ]),
        job("install and upgrade / verify (install and upgrade)", "failure", [
          "failure",
        ]),
      ],
    });
    expect(started([cancelled])).toEqual([]);
  });

  // The real API scopes the list by head_sha and branch (checked 10 Dec 2026: a head's own runs and
  // no other head's of the same branch); the script filters again on its own.
  test("a failed run of an older head of this pull request never stops this run; that run is only cancelled as superseded", () => {
    const after = runStop(
      "desktop-signing.yml",
      [
        run(40, "desktop.yml", {
          head_sha: "2".repeat(40),
          jobs: [job("plain", "failure", ["failure"])],
        }),
      ],
      CI_START,
    );
    expect(after.cancelled).toEqual(["40"]);
  });

  test("with no RUNNER_NAME the stop still names the job and stops the head", () => {
    const after = runStop(
      "desktop.yml",
      [run(41, "ci.yml"), ownRun(fake, "desktop.yml")],
      {},
      "",
    );
    expect(after.cancelled).toEqual(["41"]);
    expect(after.out).toContain(
      "::error title=Stopped at the first failure::format failed",
    );
  });

  test("a failure on another pull request's runs, or in a run of this workflow it replaced, stops nothing", () => {
    const failing = [job("plain", "failure", ["failure"])];
    expect(
      started([
        run(21, "desktop.yml", { head_branch: "fix/theirs", jobs: failing }),
        run(22, "desktop.yml", { repo: "someone/OpenBot", jobs: failing }),
        run(23, "desktop.yml", {
          head_sha: "2".repeat(40),
          status: "completed",
          jobs: failing,
        }),
        run(24, "desktop-signing.yml", { status: "completed", jobs: failing }),
      ]),
    ).toEqual([]);
  });

  test("a failure of an advisory workflow (an outside system's live state, a check against another repository) stops nothing", () => {
    const failing = [job("check", "failure", ["success", "failure"])];
    expect(
      started([
        run(25, "model-lock.yml", { status: "completed", jobs: failing }),
        run(26, "provider-live.yml", { status: "completed", jobs: failing }),
        run(27, "candidate.yml", { status: "completed", jobs: failing }),
      ]),
    ).toEqual([]);
  });

  test("an advisory workflow still stops itself when a required one already failed", () => {
    const failed = run(20, "ci.yml", {
      status: "completed",
      jobs: [job("test", "failure", ["success", "failure"])],
    });
    expect(
      runStop(
        "model-lock.yml",
        [...HEAD.filter((other) => other.id !== 4 && other.id !== 12), failed],
        CI_START,
      ).cancelled,
    ).toEqual([String(OWN)]);
  });

  test("the gate and the stop are one action: its default is the stop", () => {
    expect(action.inputs?.at?.default).toBe("failure");
  });

  test("CI is the one workflow whose start lists the runs, and it starts on every pull request head", () => {
    const starts: string[] = [];
    for (const file of new Bun.Glob("*.yml").scanSync(
      join(ROOT, ".github/workflows"),
    )) {
      const text = readFileSync(join(ROOT, ".github/workflows", file), "utf8");
      if (/cancel-older-heads:\s*"true"/.test(text)) starts.push(file);
    }
    expect(starts).toEqual(["ci.yml"]);
    const ci = Bun.YAML.parse(
      readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8"),
    ) as { on: { pull_request?: Record<string, unknown> } };
    expect(ci.on.pull_request?.paths).toBeUndefined();
    expect(ci.on.pull_request?.["paths-ignore"]).toBeUndefined();
  });
});

test("cross-workflow stops leave another PR, another target and metadata on the same branch alone", () => {
  const input = [
    {
      ...run(41, "desktop.yml"),
      pull_requests: [{ number: 2, base: { ref: "main" } }],
    },
    {
      ...run(42, "desktop.yml"),
      pull_requests: [{ number: 1, base: { ref: "other" } }],
    },
    {
      ...run(43, "desktop.yml"),
      marker: `Validation event: metadata edited PR 1 at 2027-01-01T00:00:00Z into main base ${SHA}`,
    },
    { ...run(44, "desktop.yml"), marker: false as const },
    { ...run(45, "desktop.yml"), run_attempt: 2 },
    {
      ...run(46, "desktop.yml"),
      marker: "Validation event schema v2",
      display_title: `Validation event: ready synchronize PR 1 at 2027-01-01T00:00:00Z into main base ${SHA}`,
    },
    {
      ...run(47, "desktop.yml"),
      marker: false as const,
      display_title: `Validation event: ready synchronize PR 1 at 2027-01-01T00:00:00Z into main base ${SHA}`,
    },
    {
      ...run(48, "desktop.yml"),
      marker: "Validation event schema v2",
      display_title: `Validation event: metadata edited PR 1 at 2027-01-01T00:00:00Z into main base ${SHA}`,
    },
    {
      ...run(49, "desktop.yml"),
      marker: "Validation event schema v2",
      display_title: `Validation event: ready synchronize PR 1 at 2027-01-01T00:00:00Z into main base ${SHA}`,
      on_read: { display_title: "receipt changed" },
    },
  ];
  expect(runStop("ci.yml", input).cancelled).toEqual(["46"]);
  expect(
    runStop(
      "ci.yml",
      input,
      {},
      FAILING_RUNNER,
      { [LIST]: TEST_LIST },
      { event: "edited", kind: "metadata" },
    ).calls,
  ).toEqual([]);
  const older = input.map((run) => ({ ...run, head_sha: "a".repeat(40) }));
  const at = { at: "start", "cancel-older-heads": "true" };
  expect(
    runStop(
      "ci.yml",
      older,
      at,
      FAILING_RUNNER,
      { [LIST]: TEST_LIST },
      { liveHead: "b".repeat(40) },
    ).cancelled,
  ).toEqual([]);
  expect(runStop("ci.yml", older.slice(0, 2), at).cancelled).toEqual([]);
});

// 11 Dec 2026 (in a repository that runs this action): the start read every other run's jobs (one
// request each) in the first job of every pull request workflow, five workflows listed and cancelled
// the same older-head runs, and the stop listed twice. That spent the Actions token's 1,000 requests
// an hour about 50 minutes in. Counted against the fake, which answers as GitHub's API does: each
// call it answers is one REST request. `gh run cancel` (a read of the run, one of its workflow, then
// the cancel) and `gh workflow run` (a lookup of the workflow, then the dispatch) are gone.
describe("what a start and a stop cost of the token's hour", () => {
  /** The REST requests .github/api-budgets.json allows for one unit of the action's work. */
  const budget = (key: string) =>
    (
      JSON.parse(
        readFileSync(join(ROOT, ".github/api-budgets.json"), "utf8"),
      ) as Record<string, { rest?: number }>
    )[`stop-on-failure ${key}`]?.rest ?? -1;
  /** The requests that are not one run's cancel. */
  const beyondCancels = (calls: string[]) =>
    calls.filter((call) => !/\/runs\/\d+(?:\/|$)|\/pulls\/\d+$/.test(call));
  /** The kind of each request a stop made. */
  const kinds = (calls: string[]) =>
    calls.map((call) =>
      call.includes("/jobs")
        ? "jobs"
        : call.includes("/contents/")
          ? "list"
          : call.includes("/dispatches")
            ? "dispatch"
            : call.endsWith("/cancel --silent")
              ? "cancel"
              : call.includes("actions/runs")
                ? "runs"
                : call,
    );
  const passing = [job("checks", "success", ["success"])];
  const busyHead = () => [
    ...Array.from({ length: 12 }, (_, i) =>
      run(100 + i, i % 2 ? "desktop.yml" : "desktop-upgrade.yml", {
        jobs: passing,
      }),
    ),
    // An older head's runs: one of a workflow this head did not start (a path-filtered one), one of
    // a workflow it did, which that workflow's concurrency group cancels.
    run(150, "desktop-macos-signing.yml", { head_sha: "3".repeat(40) }),
    run(151, "desktop.yml", { head_sha: "3".repeat(40) }),
  ];

  test("every workflow's start but CI's makes no API request, not even for the list", () => {
    for (const file of [
      "desktop.yml",
      "desktop-upgrade.yml",
      "model-lock.yml",
    ]) {
      const after = runStop(file, busyHead(), { at: "start" });
      expect({ file, calls: after.calls.length }).toEqual({
        file,
        calls: budget("start, outside CI"),
      });
      expect(after.cancelled).toEqual([]);
    }
  });

  test("CI's start uses one listing and rechecks the PR and the obsolete run before cancelling", () => {
    const after = runStop("ci.yml", busyHead(), {
      at: "start",
      "cancel-older-heads": "true",
    });
    expect(after.calls).toEqual([
      expect.stringMatching(/^api -X GET repos\/[^ ]+\/actions\/runs /),
      `api repos/${REPOSITORY}/pulls/1`,
      `api repos/${REPOSITORY}/actions/runs/150`,
      `api -X POST repos/${REPOSITORY}/actions/runs/150/cancel --silent`,
    ]);
    expect(beyondCancels(after.calls)).toHaveLength(
      budget("start in CI, before its cancels"),
    );
    expect(after.cancelled).toEqual(["150"]);
  });

  test("CI's start on a pull request's first head makes no request", () => {
    const after = runStop(
      "ci.yml",
      busyHead().slice(0, 12),
      { at: "start", "cancel-older-heads": "true" },
      FAILING_RUNNER,
      { [LIST]: TEST_LIST },
      { event: "opened" },
    );
    expect(after.calls).toHaveLength(
      budget("start in CI, on a pull request's first head"),
    );
  });

  test("a stop checks the same event and attempt before each cancel and records the run marker", () => {
    const runs = [...busyHead().slice(0, 12), ownRun(fake, "ci.yml")];
    const after = runStop("ci.yml", runs);
    expect(after.cancelled).toHaveLength(12);
    expect(kinds(after.calls)).toEqual([
      "list",
      "runs",
      ...Array.from({ length: 12 }, () => ["jobs", "runs", "cancel"]).flat(),
      "dispatch",
    ]);
    expect(beyondCancels(after.calls)).toHaveLength(
      budget("stop, before its cancels"),
    );
    expect(after.calls.length - beyondCancels(after.calls).length).toBe(
      12 * budget("per cancel"),
    );
    // The action's next steps save the run attempt's marker in the Actions cache on this output.
    expect(after.outputs).toContain("stopped=true");
  });

  // 12 Dec 2026: every failing job of a run repeated the stop (the list, a listing, a cancel of each
  // run still ending, a dispatch), and while Stop a run was off a run's jobs went on failing one
  // after another, each stopping the head again.
  test("a later failure in a run attempt that stopped the head already makes no request", () => {
    const runs = [...busyHead().slice(0, 12), ownRun(fake, "ci.yml")];
    const after = runStop(
      "ci.yml",
      runs,
      { job: "tests (shard 4 of 10)" },
      FAILING_RUNNER,
      { [LIST]: TEST_LIST },
      { stopped: "true" },
    );
    expect(after.calls).toHaveLength(
      budget("later stop of the same run attempt"),
    );
    expect(after.cancelled).toEqual([]);
    expect(after.dispatched).toEqual([]);
    expect(after.outputs).not.toContain("stopped=true");
  });

  // A repository's Guards on main's tip, one job: 53 of the 103 stops of 12 Dec 2026's busy hour.
  test("a stop in a run with no other job asks nothing of Stop a run", () => {
    const runs = [...busyHead().slice(0, 12), ownRun(fake, "ci.yml")];
    const after = runStop("ci.yml", runs, {
      job: "guards on main's tip",
      "only-job": "true",
    });
    expect(after.cancelled).toHaveLength(12);
    expect(kinds(after.calls)).toEqual([
      "list",
      "runs",
      ...Array.from({ length: 12 }, () => ["jobs", "runs", "cancel"]).flat(),
    ]);
    expect(beyondCancels(after.calls)).toHaveLength(
      budget("stop of a one-job run, before its cancels"),
    );
    expect(after.outputs).toContain("stopped=true");
  });
});

describe("the action's steps around the stop", () => {
  const steps = action.runs.steps as (Step & {
    id?: string;
    uses?: string;
    with?: Record<string, string | boolean>;
    "continue-on-error"?: boolean;
  })[];
  const ids = steps.map((step) => step.id);
  const seen = steps.find((step) => step.id === "seen");
  const save = steps.find((step) =>
    step.uses?.startsWith("actions/cache/save@"),
  );

  // The marker is the run attempt's: a re-run is a new attempt, whose first failure stops the head
  // again; another run, or another pull request, never shares it.
  test("the lookup comes first, finds the key the save writes, and neither can fail the job", () => {
    expect(ids.indexOf("seen")).toBe(0);
    expect(ids.indexOf("stop")).toBe(1);
    expect(seen?.uses).toMatch(/^actions\/cache\/restore@[0-9a-f]{40}$/);
    expect(seen?.with?.["lookup-only"]).toBe(true);
    expect(seen?.with?.key).toBe(
      `stop-on-failure-\${{ github.run_id }}-\${{ github.run_attempt }}`,
    );
    expect(save?.with?.key).toBe(seen?.with?.key);
    expect(save?.with?.path).toBe(seen?.with?.path);
    expect(seen?.["continue-on-error"]).toBe(true);
    expect(save?.["continue-on-error"]).toBe(true);
    expect(stopStep?.env?.STOPPED).toBe(`\${{ steps.seen.outputs.cache-hit }}`);
    expect(save?.if).toContain("steps.stop.outputs.stopped == 'true'");
    // The start makes no lookup: it never reads the marker.
    expect(seen?.if).toContain("inputs.at != 'start'");
  });
});
