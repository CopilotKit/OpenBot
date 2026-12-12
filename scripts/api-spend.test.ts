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

/** A step env or action input that hands GitHub's API the Actions token. */
const USES_TOKEN =
  /(GH_TOKEN|GITHUB_TOKEN|github-token|TOKEN):\s*\$\{\{\s*(github\.token|secrets\.GITHUB_TOKEN)\s*\}\}/;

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

describe("every caller declares its cost", () => {
  test("every workflow that hands the Actions token to GitHub's API, itself or through an action, has a `per run` line", () => {
    const actions = readdirSync(join(ROOT, ".github/actions")).filter(
      (name) => {
        try {
          return USES_TOKEN.test(
            readFileSync(
              join(ROOT, ".github/actions", name, "action.yml"),
              "utf8",
            ),
          );
        } catch {
          return false;
        }
      },
    );
    const perRun = perRunOf(ROOT);
    const callers = readdirSync(join(ROOT, ".github/workflows"))
      .filter((file) => /\.ya?ml$/.test(file))
      .filter((file) => {
        const text = readFileSync(
          join(ROOT, ".github/workflows", file),
          "utf8",
        );
        return (
          USES_TOKEN.test(text) ||
          actions.some((name) => text.includes(`.github/actions/${name}`))
        );
      });
    expect(callers.length).toBeGreaterThan(5);
    expect(callers.filter((file) => !perRun[file])).toEqual([]);
    // And no line for a workflow that is gone.
    expect(
      Object.keys(perRun).filter((file) => !callers.includes(file)),
    ).toEqual([]);
  });
});
