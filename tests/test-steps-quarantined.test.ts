/**
 * EVERY CI STEP THAT RUNS TESTS RUNS THEM UNDER THE FLAKY-TEST RULES (scripts/flaky-tests.ts): a
 * test that fails runs once more, on its own in a fresh process, and a test set aside (an open
 * flaky-test issue) runs but does not fail the job. And every job with such a step has the tests set
 * aside written for it, by the flaky-tests-quarantine action or by reading them itself.
 *
 * FOUND 12 Dec 2026: "guards on main's tip" (guards.yml) ran its guards bare, so a guard that flaked
 * once failed the required check, and one set aside still did; every other test step was wrapped.
 * Trunk, Buildkite Test Engine and Datadog quarantine a test for every job it runs in, not the jobs
 * someone remembered: this holds each workflow and composite action to it, a new one included.
 */
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// It reads a directory tree (scripts/test-timeouts.ts): the 15-second floor rather than bun's 5-second default.
setDefaultTimeout(15_000);
const ROOT = join(import.meta.dir, "..");

type Step = { uses?: string; run?: string; name?: string };
type Job = { steps?: Step[] };

/** A command that runs tests: bun's runner, the guards, pytest, Playwright's runner. */
const RUNS_TESTS =
  /(?<![\w./-])bun\s+(?:--[\w=./-]+\s+)*test(?![\w:-])|(?<![\w-])bun\s+run\s+test(?![\w:-])|scripts\/guards-on-tip\.ts\s+run\b|(?<![\w-])pytest(?![\w-])|playwright\s+test\b/;
/** A command run under the rules: the wrapper, or a runner that applies them itself. */
const UNDER_RULES =
  /(?<![\w-])(?:scripts\/)?flaky-tests\.ts\s+run\b|scripts\/test-ci\.ts\b|bun\s+run\s+test:ci\b|scripts\/ci-run-tests\.ts\b/;
/**
 * Not tests of this code but checks of the world outside it, which fail to say the world changed: a
 * live check against a real provider (`*.live.test.ts`, run on a schedule), and the check of a
 * deploy that just happened. Setting one aside would mute the alert it is, and a retry would hide
 * the first sign of the change; so they run bare, on purpose.
 */
const CHECKS_THE_WORLD = /\.live\.test\.ts\b/;
/**
 * Runs that are not this rule's to wrap, each with why:
 * - date-bomb runs the suite again at dates ahead (scripts/date-bomb.ts) and judges each leg
 *   itself: a test that fails there is a date bomb to find, not a flake to retry or set aside;
 * - a release's own gate (publish-release.yml, and the signing workflows' checks before an installer
 *   is signed and published): a test set aside must never let a release through, and a retry there
 *   would hide the first sign of a broken one.
 */
const NOT_THIS_RULES = /\$DATE_BOMB"?\s+run\b|date-bomb\.ts\s+run\b/;
const RELEASE_GATES = [
  ".github/workflows/publish-release.yml gate",
  ".github/workflows/desktop-macos-signing.yml checks",
  ".github/workflows/desktop-signing.yml checks",
  ".github/actions/date-bomb/action.yml",
  ".github/workflows/date-bomb.yml browser",
];
/** Where a job gets its list of the tests set aside: the action, a read, or the list written. */
const GETS_LIST = (step: Step) =>
  /\/flaky-tests-(quarantine|list)(@|$)/.test(step.uses ?? "") ||
  /flaky-tests\.ts\s+quarantine\b|>\s*"\$RUNNER_TEMP\/flaky-tests-quarantine\.json"/.test(
    step.run ?? "",
  );

/** The commands of a run block, a line continued with `\` read as one. */
const commands = (run: string) =>
  run
    .replace(/\\\n\s*/g, " ")
    .split("\n")
    .filter((line) => !/^\s*#/.test(line));

/** Each command in a list of steps that runs tests outside the rules, and whether any step gets a list. */
export function unwrapped(steps: Step[]): {
  bare: string[];
  testing: boolean;
  list: boolean;
} {
  const bare: string[] = [];
  let testing = false;
  for (const step of steps)
    for (const command of commands(step.run ?? ""))
      if (
        RUNS_TESTS.test(command) &&
        !CHECKS_THE_WORLD.test(command) &&
        !NOT_THIS_RULES.test(command)
      ) {
        testing = true;
        if (!UNDER_RULES.test(command)) bare.push(command.trim());
      }
  return { bare, testing, list: steps.some(GETS_LIST) };
}

const read = (path: string) =>
  Bun.YAML.parse(readFileSync(join(ROOT, path), "utf8")) as {
    jobs?: Record<string, Job>;
    runs?: { steps?: Step[] };
  };

function everyStepList(): { where: string; steps: Step[] }[] {
  const out: { where: string; steps: Step[] }[] = [];
  for (const name of readdirSync(join(ROOT, ".github/workflows")))
    if (/\.ya?ml$/.test(name)) {
      const path = `.github/workflows/${name}`;
      for (const [id, job] of Object.entries(read(path).jobs ?? {}))
        out.push({ where: `${path} ${id}`, steps: job.steps ?? [] });
    }
  for (const name of readdirSync(join(ROOT, ".github/actions"))) {
    const path = `.github/actions/${name}/action.yml`;
    try {
      out.push({ where: path, steps: read(path).runs?.steps ?? [] });
    } catch {
      // A folder with no action.yml of its own.
    }
  }
  return out;
}

describe("every CI step that runs tests runs them under the flaky-test rules", () => {
  test("in every workflow job and composite action: wrapped, with the tests set aside written for it", () => {
    const lists = everyStepList();
    // The walk reached the workflows at all.
    expect(lists.length).toBeGreaterThan(40);
    const found: string[] = [];
    for (const { where, steps } of lists) {
      if (RELEASE_GATES.includes(where)) continue;
      const { bare, testing, list } = unwrapped(steps);
      for (const command of bare)
        found.push(`${where}: runs tests bare: ${command}`);
      if (testing && !list)
        found.push(`${where}: runs tests with no list of the tests set aside`);
    }
    expect(found).toEqual([]);
  });

  test("guards.yml's guards, as they ran before 12 Dec 2026, are seen; wrapped, they are not", () => {
    const before = unwrapped([
      { name: "The guards", run: "bun scripts/guards-on-tip.ts run" },
    ]);
    expect(before).toEqual({
      bare: ["bun scripts/guards-on-tip.ts run"],
      testing: true,
      list: false,
    });
    const after = unwrapped([
      {
        run: 'bun scripts/flaky-tests.ts quarantine "$RUNNER_TEMP/flaky-tests-quarantine.json"',
      },
      {
        run: "bun scripts/flaky-tests.ts run -- bun scripts/guards-on-tip.ts run --retry=1",
      },
    ]);
    expect(after).toEqual({ bare: [], testing: true, list: true });
    // A bare `bun test`, one continued over lines under the wrapper, and steps that run no test.
    expect(
      unwrapped([
        { run: "bun test --retry=1 tests/a.test.ts" },
        {
          run: "bun scripts/flaky-tests.ts run -- \\\n  bun --config=x.toml test --retry=1 b.test.ts",
        },
        { run: "bun run test:ci" },
        {
          run: "bun install --frozen-lockfile\nbun scripts/test-packages.ts install",
        },
        {
          uses: "CopilotKit/OpenBot/.github/actions/flaky-tests-quarantine@abc",
        },
      ]),
    ).toEqual({
      bare: ["bun test --retry=1 tests/a.test.ts"],
      testing: true,
      list: true,
    });
  });
});
