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
