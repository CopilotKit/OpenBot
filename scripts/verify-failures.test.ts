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

// It starts real processes (scripts/test-timeouts.ts): 5x its slowest test (49 ms on a laptop), at least 15 s, not bun's default 5 s.
setDefaultTimeout(15_000);

// verify names what failed, on the job and at the top of the run's summary. A pull request's run
// stops at its first failure (.github/actions/stop-on-failure), and GitHub records the job that
// stopped it as cancelled, like every job it stopped. On 2 December a lint failure stopped
// #2706's run three times, and the run read as cancelled by something else: verify's message split
// "format, lint, types" at its commas and listed `tests`, which failed only because its shards were
// cancelled. These run verify's own step, as ci.yml writes it, on the job lists GitHub returned for
// real runs (scripts/verify-failures.fixtures, trimmed to the fields verify reads, without verify
// itself, which is still running when it reads them), with `gh` answering from the fixture.

const ROOT = join(import.meta.dir, "..");
const FIXTURES = join(import.meta.dir, "verify-failures.fixtures");

type Step = {
  name?: string;
  if?: string;
  run?: string;
  env?: Record<string, string>;
};
type Job = { name?: string; steps?: Step[] };
const ci = Bun.YAML.parse(
  readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8"),
) as { jobs: Record<string, Job> };
const step = ci.jobs.verify?.steps?.find(
  (candidate) => candidate.name === "Require every check",
);

const work = mkdtempSync(join(tmpdir(), "verify-failures-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));
// `gh api --paginate` prints each page as the API returns it; verify slurps them.
writeFileSync(
  join(work, "gh"),
  [
    "#!/usr/bin/env bash",
    'if [ "$1 $2" != "api --paginate" ] || [ -z "$FAKE_JOBS" ]; then exit 1; fi',
    'cat "$FAKE_JOBS"',
  ].join("\n"),
);
chmodSync(join(work, "gh"), 0o755);

function verify(results: string, fixture?: string) {
  const summary = join(work, `summary-${crypto.randomUUID()}.md`);
  writeFileSync(summary, "");
  const result = Bun.spawnSync(["bash", "-c", step?.run ?? "exit 99"], {
    env: {
      PATH: `${work}:${process.env.PATH}`,
      HOME: process.env.HOME ?? work,
      RESULTS: results,
      CHANGES: "success",
      REPOSITORY: "CopilotKit/OpenBot",
      RUN_ID: "1",
      RUN_ATTEMPT: "1",
      NAME_FAILURES: step?.env?.NAME_FAILURES ?? "",
      GITHUB_STEP_SUMMARY: summary,
      // The step's gh retry, with no wait between its tries.
      GH_FIRST_DELAY: "0",
      GH_RATE_LIMIT_DELAY: "0",
      ...(fixture ? { FAKE_JOBS: join(FIXTURES, fixture) } : {}),
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  const out = result.stdout.toString();
  return {
    code: result.exitCode,
    errors: out
      .split("\n")
      .filter((line) => line.startsWith("::error::"))
      .map((line) => line.slice("::error::".length)),
    warnings: out.split("\n").filter((line) => line.startsWith("::warning::")),
    summary: readFileSync(summary, "utf8"),
  };
}

describe("verify names what failed", () => {
  test("verify still reports on failed runs once either checkout has brought the helper", () => {
    const condition = (step?.if ?? "")
      .replace(/^\$\{\{\s*|\s*\}\}\s*$/g, "")
      .replace(/steps\.([\w-]+)/g, 'steps["$1"]');
    const enabled = new Function(
      "always",
      "steps",
      "hashFiles",
      "github",
      `return Boolean(${condition});`,
    );
    const report = (
      first: string,
      retry: string,
      helper = true,
      action = "synchronize",
      changes: object = {},
    ) =>
      enabled(
        () => true,
        {
          "checkout-2": { outcome: first },
          "verify-checkout-retry": { outcome: retry },
        },
        (path: string) => (helper && path === "scripts/gh.sh" ? "hash" : ""),
        { event_name: "pull_request", event: { action, changes } },
      );
    expect(report("success", "skipped")).toBe(true);
    expect(report("failure", "success")).toBe(true);
    // A partial failed checkout can leave files behind. Those are not proof of a checkout.
    expect(report("failure", "failure")).toBe(false);
    expect(report("skipped", "skipped")).toBe(false);
    expect(report("success", "skipped", false)).toBe(false);
    expect(report("success", "skipped", true, "edited")).toBe(false);
    expect(report("success", "skipped", true, "edited", { base: {} })).toBe(
      true,
    );
  });

  test("the job that stopped the run is named in full, with its step, and nothing it stopped is (#2706)", () => {
    const run = verify(
      "success cancelled cancelled cancelled success cancelled cancelled cancelled cancelled failure skipped cancelled cancelled cancelled cancelled cancelled skipped skipped",
      "lint-stopped-the-run.json",
    );
    expect(run.code).toBe(1);
    expect(run.errors).toEqual([
      'Stopped the run: format, lint, types failed at "Run bun run lint". Its log shows why; the jobs it stopped are marked cancelled.',
      "A required check reported cancelled",
    ]);
    expect(run.summary).toBe(
      '- Stopped the run: format, lint, types failed at "Run bun run lint". Its log shows why; the jobs it stopped are marked cancelled.\n',
    );
  });

  // Stop a run (.github/workflows/stop-run.yml) cancels the run once the failed job ended, so that
  // job is recorded as failed and only the jobs it stopped as cancelled. The same run as above, as
  // it is recorded now.
  test("the job that stopped the run, recorded as failed, is named the same way", () => {
    const run = verify(
      "success cancelled cancelled cancelled success cancelled cancelled cancelled cancelled failure skipped cancelled cancelled cancelled cancelled cancelled skipped skipped",
      "lint-failed-the-rest-stopped.json",
    );
    expect(run.code).toBe(1);
    expect(run.errors).toEqual([
      'Stopped the run: format, lint, types failed at "Run bun run lint". Its log shows why; the jobs it stopped are marked cancelled.',
      "A required check reported cancelled",
    ]);
  });

  test("a stop by the last job to run is named the same way", () => {
    const run = verify(
      "success cancelled success success skipped success success success success success skipped success skipped skipped skipped success skipped skipped",
      "release-note-stopped-the-run.json",
    );
    expect(run.errors).toEqual([
      'Stopped the run: release note failed at "CHANGELOG.md is the release\'s, and the description has the note". Its log shows why; the jobs it stopped are marked cancelled.',
      "A required check reported cancelled",
    ]);
  });

  test("a run that went to the end names each failed job, first failure first, and not `tests` when a shard failed", () => {
    const run = verify(
      "success success success success success failure success failure failure",
      "ran-to-the-end.json",
    );
    expect(run.code).toBe(1);
    expect(run.errors).toEqual([
      'Failed: tests (shard 1 of 5) failed at "Run bun run test:ci".',
      'Failed: app (real browser, WebKit) failed at "Run docker run --rm --ipc=host \\".',
      "A required check reported failure",
    ]);
  });

  test("a run cancelled with no failed job says so, so it is not read as a stop", () => {
    const run = verify(
      "success cancelled cancelled cancelled",
      "superseded-by-a-newer-push.json",
    );
    expect(run.code).toBe(1);
    expect(run.errors).toEqual([
      'No job of this run failed: something outside it cancelled it, named by the step "What cancelled this run".',
      "A required check reported cancelled",
    ]);
  });

  test("a passing run names nothing and reads no jobs", () => {
    const run = verify("success skipped success");
    expect(run.code).toBe(0);
    expect(run.errors).toEqual([]);
    expect(run.summary).toBe("");
  });

  test("when the jobs cannot be read, verify still fails, with a warning", () => {
    const run = verify("success failure");
    expect(run.code).toBe(1);
    expect(run.warnings).toEqual([
      "::warning::Could not read this run's jobs to name the ones that failed.",
    ]);
    expect(run.errors).toEqual(["A required check reported failure"]);
  });

  // The rule reads jobs by the names ci.yml gives them.
  test("ci.yml still names the shards and their total as the rule expects", () => {
    expect(ci.jobs.test?.name).toStartWith("tests (shard ");
    expect(ci.jobs["test-total"]?.name).toBe("tests");
  });
});
