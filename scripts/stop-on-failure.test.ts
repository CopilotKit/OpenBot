import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// It reads a directory tree, which grows with the repository (scripts/test-timeouts.ts).
setDefaultTimeout(15_000);

// A pull request's checks stop at the first failure (.github/actions/stop-on-failure). The failing
// job cancels its own run with its own token, so stopping holds no runner of its own. It used to be
// a watcher workflow (ci-stop.yml) that sat on a 16-core runner for the whole of every pull
// request's CI, and those runners are the pool CI's own jobs queue for. These pin both halves: the
// stop lives in the failing job, and no watcher comes back on a larger runner.

const ROOT = join(import.meta.dir, "..");
const WORKFLOWS = ".github/workflows";
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");
const yaml = <T>(path: string) => Bun.YAML.parse(read(path)) as T;

type Step = {
  name?: string;
  if?: string;
  uses?: string;
  run?: string;
  shell?: string;
  with?: Record<string, unknown>;
  env?: Record<string, string>;
};
type Job = {
  if?: string;
  uses?: string;
  "runs-on"?: string | string[];
  steps?: Step[];
  permissions?: Record<string, string>;
};
type Workflow = {
  on: Record<string, unknown>;
  permissions?: Record<string, string>;
  jobs: Record<string, Job>;
};

const STOP = "$/.github/actions/stop-on-failure";
/** The stop of a job that runs after a job it needs did not succeed (scripts/stop-on-failure-cascade.test.ts). */
const STOP_IF_OWN_FAILURE =
  "failure() && !contains(needs.*.result, 'cancelled') && !contains(needs.*.result, 'failure')";
const CI = `${WORKFLOWS}/ci.yml`;
const DESKTOP = `${WORKFLOWS}/desktop.yml`;
const STOPPED = [CI, DESKTOP];

const action = yaml<{ runs: { using: string; steps: Step[] } }>(
  ".github/actions/stop-on-failure/action.yml",
);
const stopStep = action.runs.steps.find((step) =>
  step.run?.includes("/cancel"),
);

const allWorkflows = readdirSync(join(ROOT, WORKFLOWS))
  .filter((name) => name.endsWith(".yml") || name.endsWith(".yaml"))
  .map((name) => `${WORKFLOWS}/${name}`);

/** The workflows a pull request starts, and the reusable ones they call. */
function pullRequestWorkflows(): string[] {
  const found = new Set(
    allWorkflows.filter((path) =>
      Object.keys(yaml<Workflow>(path).on ?? {}).includes("pull_request"),
    ),
  );
  for (const path of [...found])
    for (const job of Object.values(yaml<Workflow>(path).jobs))
      if (job.uses?.startsWith(`$/${WORKFLOWS}/`))
        found.add(job.uses.slice(2).split("@")[0]);
  return [...found].sort();
}

const onLargerRunner = (job: Job) =>
  [job["runs-on"] ?? []].flat().some((label) => label.includes("openbot-"));

/** A step that waits on or cancels other runs: what a watcher does. */
const WATCHES =
  /\b(gh|gh\.sh"?|GH_SH"?) run (cancel|watch)\b|\/actions\/runs\/[^\s/]+\/cancel\b|ci-stop/;

/**
 * Pull request workflows whose jobs may run on the larger runners. Each is a workflow of checks; a
 * new one goes here only with the reason it needs 16 cores.
 */
const LARGER_RUNNER_WORKFLOWS = [
  CI,
  DESKTOP,
  // Desktop's app builds, called by Desktop.
  `${WORKFLOWS}/desktop-build.yml`,
  // Signs the Windows app, on a change to its signing.
  `${WORKFLOWS}/desktop-signing.yml`,
  // Upgrades a Desktop install end to end.
  `${WORKFLOWS}/desktop-upgrade.yml`,
  // Locks each harness's model list, a job per harness.
  `${WORKFLOWS}/model-lock.yml`,
];

describe("stopping at the first failure holds no runner of its own", () => {
  test("there is no watcher workflow", () => {
    expect(existsSync(join(ROOT, WORKFLOWS, "ci-stop.yml"))).toBe(false);
    expect(existsSync(join(ROOT, "scripts/ci-stop.ts"))).toBe(false);
  });

  test("no pull request job on a larger runner waits on or cancels other runs", () => {
    const watchers: string[] = [];
    for (const path of pullRequestWorkflows())
      for (const [id, job] of Object.entries(yaml<Workflow>(path).jobs))
        if (
          onLargerRunner(job) &&
          (job.steps ?? []).some((step) => WATCHES.test(step.run ?? ""))
        )
          watchers.push(`${path}: ${id}`);
    expect(watchers).toEqual([]);
  });

  test("only known workflows of checks put pull request jobs on the larger runners", () => {
    const larger = pullRequestWorkflows().filter((path) =>
      Object.values(yaml<Workflow>(path).jobs).some(onLargerRunner),
    );
    expect(
      larger.filter((path) => !LARGER_RUNNER_WORKFLOWS.includes(path)),
    ).toEqual([]);
  });
});

describe("the failing job stops the pull request's checks", () => {
  for (const path of STOPPED) {
    test(`${path}: every job but verify ends by stopping its run when it fails, and may cancel`, () => {
      const workflow = yaml<Workflow>(path);
      const missing = Object.entries(workflow.jobs)
        // `app-failed` stops for the shared build it needs (scripts/stop-on-failure-cascade.test.ts).
        .filter(
          ([id, job]) => id !== "verify" && id !== "app-failed" && job.steps,
        )
        .filter(([id, job]) => {
          const last = job.steps?.at(-1);
          // The schema marker must be skipped without allocating a runner.
          if (id === "activity")
            return job.if !== `\${{ !always() }}` || last?.run !== "exit 1";
          return (
            last?.uses !== STOP ||
            (last.if !== "failure()" && last.if !== STOP_IF_OWN_FAILURE) ||
            job.permissions?.actions !== "write"
          );
        })
        .map(([id]) => id);
      expect(missing).toEqual([]);
      // Least privilege by default: the grant is each job's, never the workflow's.
      expect(workflow.permissions).toEqual({ contents: "read" });
    });
  }

  // A called job cannot ask for more than its caller grants: one that did would stop the release's
  // call of CI from starting at all.
  test("ci.yml: no job asks for more than the release's call of it grants", () => {
    const release = yaml<Workflow>(`${WORKFLOWS}/publish-release.yml`);
    const call = Object.values(release.jobs).find(
      (job) => job.uses === `$/${CI}`,
    );
    const grant = call?.permissions ?? {};
    const rank = (level?: string) =>
      ({ none: 0, read: 1, write: 2 })[level ?? "none"] ?? 0;
    for (const [id, job] of Object.entries(yaml<Workflow>(CI).jobs))
      for (const [scope, level] of Object.entries(job.permissions ?? {}))
        expect(`${id} ${scope}: ${rank(level) <= rank(grant[scope])}`).toBe(
          `${id} ${scope}: true`,
        );
  });

  test("the stop acts only on a pull request from this repository, with the job's own token", () => {
    expect(action.runs.using).toBe("composite");
    // Every step: the stop itself, and the Actions cache marker's lookup and save around it.
    for (const step of action.runs.steps)
      expect(step.if?.split(" && ").slice(0, 3).join(" && ")).toBe(
        "!cancelled() && github.event_name == 'pull_request' && github.event.pull_request.head.repo.full_name == github.repository",
      );
    expect(stopStep?.shell).toBe("bash");
    expect(stopStep?.env?.GH_TOKEN).toMatch(/^\$\{\{ github\.token \}\}$/);
    expect(stopStep?.env?.RUN_ID).toMatch(/^\$\{\{ github\.run_id \}\}$/);
    expect(stopStep?.env?.HEAD_SHA).toMatch(
      /^\$\{\{ github\.event\.pull_request\.head\.sha \}\}$/,
    );
  });

  // Which runs a failure cancels, every workflow of the head, and that the failing job's own run is
  // cancelled only once it ended as failed: scripts/stop-on-failure-runs.test.ts.
  test("the stopping workflows run on a pull request", () => {
    for (const path of STOPPED)
      expect(Object.keys(yaml<Workflow>(path).on)).toContain("pull_request");
  });

  test("ci.yml: verify still runs on a cancelled run, counts a cancelled check as a failure, and names the jobs that failed", () => {
    const verify = yaml<Workflow>(CI).jobs.verify;
    expect(verify.if).toBe("always()");
    // pull-requests: read is for the release freeze (scripts/release-refs.test.ts); checks: read
    // names what cancelled a cancelled run (scripts/cancelled-by.test.ts).
    expect(verify.permissions).toEqual({
      contents: "read",
      actions: "read",
      checks: "read",
      "pull-requests": "read",
    });
    const step = verify.steps?.find(
      (candidate) => candidate.name === "Require every check",
    );
    const script = step?.run ?? "";
    expect(step?.if).toContain("always()");
    expect(script).toContain("success|skipped) ;;");
    expect(script).toContain('echo "::error::A required check reported');
    // How it names them: scripts/verify-failures.test.ts.
    expect(step?.env?.NAME_FAILURES).toContain('.conclusion == "failure"');
    // Named before every red exit, `changes` reporting cancelled included: a run stopped at its
    // first failure cancels `changes` too (seen live on the first proof run).
    for (const red of [
      "::error::Deciding what runs reported",
      "::error::A required check reported",
    ])
      expect(script).toMatch(
        new RegExp(`name_failures\\n\\s*echo "${red.replace(/[.*]/g, "\\$&")}`),
      );
  });
});
