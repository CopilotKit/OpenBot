/**
 * What the Actions token's hour went on (scripts/api-spend.ts), as each CI sweep tick says it: the
 * measured spend since the tick before, the declared spend of the runs it saw by workflow, and the
 * rule that every workflow that uses the token declares what a run costs.
 */
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { carriedFrom, perRunOf, spendOf } from "./api-spend";
import {
  type Annotation,
  carriedIn,
  NOTE_TITLE,
  noteFor,
  sweptTo,
} from "./ci-sweep";

// It imports the CI sweep, whose helpers start processes.
setDefaultTimeout(15_000);

const ROOT = join(import.meta.dir, "..");

describe("each tick's API spend", () => {
  // The backend's hour on 12 Dec 2026, 01:44 to 01:52: 800 requests in 8 minutes against 5,000.
  const now = Date.parse("2026-12-12T01:52:00Z");
  const reset = Date.parse("2026-12-12T02:14:00Z") / 1000;
  const runs = [
    ...Array(40).fill(".github/workflows/stop-run.yml"),
    ...Array(30).fill(".github/workflows/ci.yml"),
    ...Array(6).fill(".github/workflows/security_zizmor.yml"),
    ".github/workflows/new-poller.yml",
    ".github/workflows/ci.yml@refs/heads/main",
  ];
  const perRun = {
    "stop-run.yml": { rest: 5 },
    "ci.yml": { rest: 6 },
    "security_zizmor.yml": { rest: 21 },
  };

  test("the measured spend since the tick before, the pace, and the workflows that spent it, largest first", () => {
    const spend = spendOf({
      now,
      count: { used: 3900, limit: 5000, reset },
      previous: { used: 3100, reset },
      runs,
      perRun,
    });
    expect(spend.measured).toBe(800);
    // 40×5 + 31×6 + 6×21
    expect(spend.declared).toBe(200 + 186 + 126);
    expect(spend.undeclared).toEqual(["new-poller.yml"]);
    // 800 measured against 512 declared: a caller spends more a run than it says.
    expect(spend.unattributed).toBe(true);
    expect(spend.line).toContain("stop-run.yml 40×5=200");
    expect(spend.line.indexOf("stop-run.yml")).toBeLessThan(
      spend.line.indexOf("ci.yml"),
    );
    // 38 minutes into the hour, 3,900 used: a pace of about 6,158 an hour.
    expect(spend.line).toContain("pace 6158/h");
    expect(spend.table).toContain("| new-poller.yml | 1 | ? | ? |");
  });

  test("within a quarter of what the runs declare is attributed; across a reset nothing is measured", () => {
    expect(
      spendOf({
        now,
        count: { used: 3600, limit: 5000, reset },
        previous: { used: 3100, reset },
        runs,
        perRun,
      }).unattributed,
    ).toBe(false);
    const across = spendOf({
      now,
      count: { used: 100, limit: 5000, reset },
      previous: { used: 4900, reset: reset - 3600 },
      runs,
      perRun,
    });
    expect(across.measured).toBeUndefined();
    expect(across.unattributed).toBe(false);
  });

  test("the window notice carries the token's count to the next tick, and still says where it stopped", () => {
    const line = noteFor("2026-12-12T01:52:00Z", { used: 3900, reset });
    const message = line.replace(/^::notice title=[^:]+::/, "");
    const note: Annotation = { title: NOTE_TITLE, message };
    expect(sweptTo([note])).toBe("2026-12-12T01:52:00Z");
    expect(carriedIn([note])).toEqual({ used: 3900, reset });
    expect(carriedFrom(message)).toEqual({ used: 3900, reset });
    // A tick from before this change left no count: it still says where it stopped.
    const old: Annotation = {
      title: NOTE_TITLE,
      message: "Swept to 2026-12-12T01:42:00Z.",
    };
    expect(sweptTo([old])).toBe("2026-12-12T01:42:00Z");
    expect(carriedIn([old])).toBeUndefined();
  });
});

/**
 * A file that reaches GitHub's API with the Actions token: it names the token (`github.token` or
 * `secrets.GITHUB_TOKEN`, as a step's env, an input or an input's default), runs
 * actions/github-script (which takes the token by itself), runs the GitHub CLI, or calls
 * api.github.com. On 12 Dec 2026 three workflows ran with no line (guards.yml, commit-images.yml,
 * model-lock.yml) and the CI sweep failed main (run 48943656679): the rule held only workflows whose
 * text handed the token over as `KEY: ${{ github.token }}` to a line, so a workflow that reached the API through a workflow it calls,
 * or through an action whose token is an input's default, had none.
 */
const CALLS_API =
  /github\.token\b|secrets\.GITHUB_TOKEN\b|actions\/github-script@|(^|[\s"'(;|&/])gh(\.sh"?)?\s+(api|pr|run|issue|release|workflow|label|repo|search|cache|variable|secret)\b|api\.github\.com/m;

/** The workflows and actions of this repository a file uses: `$/` or `./` before `.github/`. */
function localUses(text: string): string[] {
  return [
    ...text.matchAll(
      /uses:\s*['"]?[.$]\/(\.github\/(?:workflows\/[^\s'"@]+|actions\/[^\s'"@/]+))/g,
    ),
  ].map((m) => (m[1] as string).replace(/\/$/, ""));
}

/** Whether a workflow or action calls the API, itself or through what it uses, in this tree. */
function callsApi(path: string, seen = new Set<string>()): boolean {
  if (seen.has(path)) return false;
  seen.add(path);
  const file = path.startsWith(".github/actions/")
    ? join(ROOT, path, "action.yml")
    : join(ROOT, path);
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return false;
  }
  return (
    CALLS_API.test(text) || localUses(text).some((used) => callsApi(used, seen))
  );
}

describe("every caller declares its cost", () => {
  const perRun = perRunOf(ROOT);
  const workflows = readdirSync(join(ROOT, ".github/workflows")).filter(
    (file) => /\.ya?ml$/.test(file),
  );

  test("every workflow file has a `per run` line, and no line names a workflow that is gone", () => {
    // A tick prices every run it saw; a workflow with no line is one it cannot (`undeclared`).
    expect(workflows.filter((file) => !perRun[file])).toEqual([]);
    expect(
      Object.keys(perRun).filter((file) => !workflows.includes(file)),
    ).toEqual([]);
  });

  test("every workflow that reaches GitHub's API with the Actions token, itself, through an action or through a workflow it calls, declares more than nothing", () => {
    const callers = workflows.filter((file) =>
      callsApi(`.github/workflows/${file}`),
    );
    expect(callers.length).toBeGreaterThan(5);
    expect(callers.filter((file) => !((perRun[file]?.rest ?? 0) > 0))).toEqual(
      [],
    );
  });

  /**
   * ci.yml's line is what its steps spend on a green pull request's run, each step at the line of
   * .github/api-budgets.json its own test holds it to. On 12 Dec 2026 the line was 6, a guess from the
   * steps, and the token's count put it at about 53: the API spec job fetched 38 releases' manifests
   * a request at a time on every run that checks the release policy, which no line priced. Now every
   * step that hands GitHub's API the token is here, priced, so a new one fails this until it is.
   */
  test("ci.yml's `per run` is the sum of what each of its steps spends on a green pull request's run", () => {
    const budgets = JSON.parse(
      readFileSync(join(ROOT, ".github/api-budgets.json"), "utf8"),
    ) as Record<string, { rest: number; graphql: number }>;
    const rest = (key: string) => {
      const line = budgets[key];
      if (!line) throw new Error(`.github/api-budgets.json has no "${key}".`);
      return line.rest;
    };
    /** Each step that reaches the API, by job and name (or the action it uses), and its price. */
    const PRICED: Record<string, { rest: number; why: string }> = {
      "changes: $/.github/actions/stop-on-failure": {
        rest: rest("stop-on-failure start in CI, before its cancels"),
        why: "cancels the older heads' runs (stop-on-failure-runs.test.ts)",
      },
      "changes: Decide what runs": {
        rest:
          rest(
            "ci-changes per pull request run, a new head on an earlier head and a base that passed",
          ) + rest("ci-changes live draft state per ready pull request run"),
        why: "the history of earlier runs plus the ready event's live draft-state read (ci-changes.test.ts, ci-changes-draft.test.ts)",
      },
      "settle: Wait for main's batch": {
        rest: 0,
        why: "never on a pull request; on main's push that waited, at the end of its window it lists main's runs and compares commits once, then, only when a newer push landed in the window, reads its own jobs and that run's about once a minute until that run's browser jobs finished, for 15 minutes at most",
      },
      "settle: Cancel this run's real-browser jobs": {
        rest: 0,
        why: "never on a pull request; on main's push, only once a newer run in its window tested it, one request",
      },
      "changes: $/.github/actions/flaky-tests-list": {
        rest: rest("flaky-tests list per run"),
        why: "the tests set aside, once a run (flaky-tests.test.ts)",
      },
      "api: The published releases": {
        rest: 0,
        why: "gh release list is GraphQL: the line's graphql",
      },
      "api: Fetch the release manifests of the releases this one upgrades from":
        {
          rest: 0,
          why: `only when the release policy is checked (main, a release's pull request, one that runs everything): ${rest("release manifests, however many releases")} (release-manifests.test.ts)`,
        },
      "test-total: The shards passed and add up to the floor": {
        rest: 0,
        why: "reads the API only when the shards were cancelled",
      },
      "component-dockerfiles: Expose the build cache to the builds": {
        rest: 0,
        why: "github-script only copies the runner's ACTIONS_* values into the job's environment; it makes no request",
      },
      "server: The server's checks, on this commit": {
        rest: 0,
        why: "the CI App's token, not the Actions token",
      },
      "budget: The required checks match main's ruleset": {
        rest: 0,
        why: "on main's push only",
      },
      "watched: Every watched workflow passed on this commit": {
        rest: rest(
          "watched-on-pull per pull request run, no watched workflow ran on its head",
        ),
        why: `one listing of Desktop's runs on the head; on a pull request Desktop runs on, ${rest("watched-on-pull per minute it waits for a watched workflow's run")} a minute while it does, and one more for its jobs when it failed (watched-on-pull.test.ts)`,
      },
      "verify: Require every check": {
        rest: 0,
        why: "reads the run's jobs only on a red run",
      },
      "verify: Follow current code validation": {
        rest: 0,
        why: "Only a metadata edit polls for existing validation.",
      },
      "verify: Require current ready validation": {
        rest: rest("ci-ready per ready pull request run"),
        why: "reads the current run, one bounded page of that workflow's same-head runs, the live pull request and its lifecycle (ci-ready.test.ts); deferred runs fail before this step",
      },
      "verify: Wait for the release ahead to be tagged": {
        rest: rest("release-refs freeze, not behind a release"),
        why: "over git (release-refs.test.ts)",
      },
    };
    const workflow = Bun.YAML.parse(
      readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8"),
    ) as {
      jobs: Record<
        string,
        { steps?: { name?: string; uses?: string; if?: string }[] }
      >;
    };
    const found: string[] = [];
    for (const [job, { steps = [] }] of Object.entries(workflow.jobs))
      for (const step of steps) {
        const uses = step.uses?.match(/^[.$]\/(\.github\/actions\/[^@\s]+)/);
        if (
          !CALLS_API.test(JSON.stringify(step)) &&
          !(uses && callsApi(uses[1] as string))
        )
          continue;
        // A step that runs only on a failed or cancelled run spends nothing on a green one.
        if (/^\s*(failure|cancelled)\(\)/.test(step.if ?? "")) continue;
        found.push(`${job}: ${step.name ?? step.uses}`);
      }
    expect(found.sort()).toEqual(Object.keys(PRICED).sort());
    const sum = Object.values(PRICED).reduce((all, step) => all + step.rest, 0);
    expect(perRun["ci.yml"]?.rest).toBe(sum);
  });

  test("the rule finds the ways a workflow reaches the API", () => {
    for (const text of [
      `env:\n  GH_TOKEN: \${{ github.token }}`,
      `  token:\n    default: \${{ github.token }}`,
      `GH_TOKEN: \${{ steps.app.outputs.token || secrets.GITHUB_TOKEN }}`,
      "- uses: actions/github-script@60a0d83039c74a4aee543508d2ffcb1c3799cdea",
      "run: gh pr comment 1 --body x",
      'run: bash scripts/gh.sh api "repos/x/y"',
      "curl -fsS https://api.github.com/repos/x/y",
    ])
      expect(CALLS_API.test(text)).toBe(true);
    for (const text of [
      "uses: actions/checkout@v7\n  with:\n    persist-credentials: false",
      "run: bun scripts/guards-on-tip.ts run",
      'curl --data-binary @- "$WEBHOOK"',
    ])
      expect(CALLS_API.test(text)).toBe(false);
    expect(
      localUses(
        "    uses: $/.github/workflows/images.yml\n      - uses: ./.github/actions/main-green",
      ),
    ).toEqual([".github/workflows/images.yml", ".github/actions/main-green"]);
  });
});
