#!/usr/bin/env bun
/**
 * Which steps of a workflow run tests, and whether each one runs them under the flaky-test
 * quarantine: a failed test runs once more, a test that then passes is named in the run's "Flaky
 * tests" notes (and gets a `flaky-test` issue from scripts/flaky-tests-watch.ts), and a test set
 * aside does not fail the job. A step is under it when it:
 *
 * - runs its tests through `scripts/flaky-tests.ts run` (bun test, directly or inside docker);
 * - runs a script of ours that applies scripts/flaky-tests.ts itself (`bun run test:ci`,
 *   scripts/ci-run-tests.ts);
 * - runs a package script that runs Playwright with a config that adds a flaky reporter
 *   (Playwright's own `retries`, and a reporter that reads the list and judges the run).
 *   OpenBot's browser tests run under `bun test`, and so under scripts/flaky-tests.ts.
 *
 * Anything else that runs `bun test`, a package's `test` script, Playwright, `cargo test` (not
 * `--no-run`, which only builds) or pytest is not, and a flake there fails the job and ejects the
 * pull request from the merge queue. scripts/flaky-coverage.test.ts holds every workflow a merge
 * group runs to this.
 *
 *   bun scripts/flaky-coverage.ts [workflow file...]   prints the steps that are not, and fails
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..");

type Step = {
  name?: string;
  uses?: string;
  run?: string;
  "working-directory"?: string;
};
type Job = {
  name?: string;
  defaults?: { run?: { "working-directory"?: string } };
  steps?: Step[];
};
type Workflow = { name?: string; jobs?: Record<string, Job> };

/** A command that runs tests, by the runners this repository uses. */
const RUNS_TESTS =
  /(?:^|[\s;&|(`])(?:bun test|bun run (?:--cwd \S+ )?test(?::[\w:-]+)?|(?:bunx |npx )?playwright test|bash playwright\.sh test|cargo test|cargo nextest run|go test|(?:python3? -m )?pytest)(?=[\s;&|)`]|$)/m;

export type TestStep = {
  workflow: string;
  job: string;
  /** The job's name as GitHub lists it (its `name`, else its id). */
  jobName: string;
  step: string;
  command: string;
  covered: boolean;
  why: string;
};

function lines(run: string): string {
  // Comment lines say what a step does; only its commands count.
  return run
    .split("\n")
    .filter((line) => !/^\s*#/.test(line))
    .join("\n");
}

function readJson(path: string): Record<string, unknown> | undefined {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

/**
 * Whether `bun run <script>` in `dir` ends in Playwright with a config that adds the flaky reporter,
 * or in scripts/test-ci.ts. Follows `bun run --cwd <dir> <script>` from one package to another.
 */
function scriptCovered(
  root: string,
  dir: string,
  script: string,
  depth = 0,
): { covered: boolean; why: string } {
  const manifest = readJson(join(root, dir, "package.json"));
  const body = (manifest?.scripts as Record<string, string> | undefined)?.[
    script
  ];
  if (!body || depth > 3) {
    return {
      covered: false,
      why: `no script ${script} in ${dir}/package.json`,
    };
  }
  if (/flaky-tests\.ts run/.test(body)) {
    return { covered: true, why: `${script}: ${body}` };
  }
  // A script of ours that runs the tests itself: covered when it runs them through flaky-tests.ts.
  const own = /^bun (\S+\.ts)\b/.exec(body)?.[1];
  if (own) {
    const path = join(root, dir, own);
    const text = existsSync(path) ? readFileSync(path, "utf8") : "";
    return /from "\.\/flaky-tests"|flaky-tests\.ts/.test(text)
      ? {
          covered: true,
          why: `${script}: ${own} applies scripts/flaky-tests.ts`,
        }
      : {
          covered: false,
          why: `${script}: ${own} runs tests outside scripts/flaky-tests.ts`,
        };
  }
  const next = /bun run --cwd (\S+) ([\w:-]+)/.exec(body);
  if (next?.[1] && next[2]) {
    return scriptCovered(root, join(dir, next[1]), next[2], depth + 1);
  }
  const config = /playwright(?:\.sh)? test\b.*?-c (\S+)/.exec(body)?.[1];
  if (config) {
    const path = join(root, dir, config);
    const text = existsSync(path) ? readFileSync(path, "utf8") : "";
    return /flaky-reporter/.test(text) && /flakyReporterOn\(\)/.test(text)
      ? {
          covered: true,
          why: `${script}: ${join(dir, config)} adds the flaky reporter`,
        }
      : {
          covered: false,
          why: `${script}: ${join(dir, config)} does not add harness/flaky-reporter.ts`,
        };
  }
  return { covered: false, why: `${script}: ${body}` };
}

function judgeCommand(
  root: string,
  dir: string,
  command: string,
): { covered: boolean; why: string } {
  if (/flaky-tests\.ts run\b/.test(command)) {
    // The wrapper judges what the runner reports, and must know how to retry it: cargo test and
    // go test have no retry of their own (`--rerun cargo|go` runs their failed tests once more);
    // pytest retries with pytest-rerunfailures (`--reruns 1`) and reports in JUnit (`--junit`).
    if (/\bcargo test\b/.test(command) && !/--rerun cargo\b/.test(command)) {
      return {
        covered: false,
        why: "cargo test wrapped without --rerun cargo",
      };
    }
    if (/\bcargo nextest run\b/.test(command) && !/--junit\b/.test(command)) {
      return { covered: false, why: "cargo nextest wrapped without --junit" };
    }
    if (/\bgo test\b/.test(command) && !/--rerun go\b/.test(command)) {
      return { covered: false, why: "go test wrapped without --rerun go" };
    }
    if (
      /\bpytest\b/.test(command) &&
      !(/--reruns\s+1\b/.test(command) && /--junit\b/.test(command))
    ) {
      return {
        covered: false,
        why: "pytest wrapped without --reruns 1 and --junit (pytest-rerunfailures)",
      };
    }
    return { covered: true, why: "scripts/flaky-tests.ts run" };
  }
  const script = /bun run (?:--cwd (\S+) )?(test[\w:-]*)/.exec(command);
  if (script?.[2] && !/\bbun test\b/.test(command)) {
    return scriptCovered(root, join(dir, script[1] ?? ""), script[2]);
  }
  return { covered: false, why: "runs tests outside scripts/flaky-tests.ts" };
}

/** The steps of a composite action the repository holds (`uses: ./.github/actions/<name>`). */
function actionSteps(root: string, uses: string): Step[] {
  const local = /^[.$]\/(\.github\/actions\/[\w.-]+)$/.exec(uses)?.[1];
  if (!local) return [];
  const path = join(root, local, "action.yml");
  if (!existsSync(path)) return [];
  const action = Bun.YAML.parse(readFileSync(path, "utf8")) as {
    runs?: { steps?: Step[] };
  };
  return action.runs?.steps ?? [];
}

/** Every step of `file` (under .github/workflows) that runs tests, and whether it is covered. */
export function testSteps(file: string, root = ROOT): TestStep[] {
  const workflow = Bun.YAML.parse(
    readFileSync(join(root, ".github/workflows", file), "utf8"),
  ) as Workflow;
  const found: TestStep[] = [];
  for (const [id, job] of Object.entries(workflow.jobs ?? {})) {
    const steps = (job.steps ?? []).flatMap((step) => [
      step,
      ...(step.uses ? actionSteps(root, step.uses) : []),
    ]);
    for (const step of steps) {
      const command = lines(step.run ?? "");
      if (!RUNS_TESTS.test(command)) continue;
      // `cargo test --no-run` builds the tests and runs none.
      if (
        /\bcargo (test|nextest run)\b/.test(command) &&
        /--no-run\b/.test(command) &&
        !/\bbun test\b|pytest|playwright/.test(command)
      ) {
        continue;
      }
      const dir =
        step["working-directory"] ??
        job.defaults?.run?.["working-directory"] ??
        ".";
      const verdict = judgeCommand(root, dir, command);
      found.push({
        workflow: file,
        job: id,
        jobName: job.name ?? id,
        step: step.name ?? command.trim().split("\n")[0] ?? "",
        command: command.trim(),
        ...verdict,
      });
    }
  }
  return found;
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const at = args.indexOf("--root");
  const root = at >= 0 ? (args[at + 1] ?? ROOT) : ROOT;
  const files =
    at >= 0 ? args.filter((_, i) => i !== at && i !== at + 1) : args;
  let missing = 0;
  for (const file of files) {
    for (const step of testSteps(file, root)) {
      if (step.covered) continue;
      missing += 1;
      console.log(`${file} > ${step.job} > ${step.step}: ${step.why}`);
    }
  }
  process.exit(missing ? 1 : 0);
}
