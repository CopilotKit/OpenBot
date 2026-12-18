/**
 * Which run is newest, and which is a workflow's result (scripts/run-order.ts).
 *
 * FOUND 17 DECEMBER 2026, pull request 4274: `watched workflows` picked the newest Desktop run on the
 * head by `created_at` alone, and two runs created in the same second came in the order GitHub listed
 * them, which is not fixed. It read the cancelled one and failed the pull request.
 *
 * The first part holds the rule to every run on 4274's head as GitHub listed it. The second holds the
 * class: no script orders runs, check runs or artifacts by a timestamp alone, so a tie never falls to
 * the listing's order again. A new one fails here until it breaks the tie by id or says why it need
 * not.
 */
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import {
  byNewest,
  isNewer,
  newest,
  type OrderedRun,
  resultOf,
  supersededBy,
} from "./run-order";

setDefaultTimeout(15_000);

const ROOT = join(import.meta.dir, "..");
const fixture = <T>(name: string) =>
  JSON.parse(
    readFileSync(
      join(import.meta.dir, "watched-on-pull.fixtures", name),
      "utf8",
    ),
  ) as T;

type Listed = OrderedRun & { run_number: number; created_at: string };
/** Every run on 4274's head (c5f50eec), as GitHub listed them on 17 Dec 2026: two of each workflow. */
const head = fixture<{ workflow_runs: Listed[] }>(
  "pull-4274-head-runs.json",
).workflow_runs;

describe("the rule, on 4274's head", () => {
  test("runs created in one second break their tie by id, which goes up with GitHub's run_number", () => {
    let tied = 0;
    for (const a of head)
      for (const b of head) {
        if (a.id === b.id || a.workflow_id !== b.workflow_id) continue;
        if (a.created_at === b.created_at) tied++;
        // GitHub documents run_number as going up with each new run of a workflow.
        expect(isNewer(a, b)).toBe(a.run_number > b.run_number);
      }
    // Every workflow on that head ran twice in the same second.
    expect(tied).toBeGreaterThanOrEqual(10);
  });

  test("the newest of each workflow is the same whichever order GitHub lists them in", () => {
    const byWorkflow = Map.groupBy(head, (run) => run.workflow_id);
    for (const runs of byWorkflow.values()) {
      const top = Math.max(...runs.map((run) => run.run_number));
      expect(newest(runs)?.run_number).toBe(top);
      expect(newest([...runs].reverse())?.run_number).toBe(top);
      expect(byNewest([...runs].reverse())[0]?.run_number).toBe(top);
    }
  });

  test("a cancelled run is not the result once a run on its commit replaced it; a cancel nothing replaced is", () => {
    // Release note: 50146306610 cancelled by its group, 50146308017 passed.
    const note = head.filter((run) => run.name === "Release note");
    const cancelled = note.find((run) => run.conclusion === "cancelled");
    expect(cancelled && supersededBy(cancelled, note)?.conclusion).toBe(
      "success",
    );
    expect(resultOf(note)?.conclusion).toBe("success");
    expect(resultOf([...note].reverse())?.conclusion).toBe("success");
    // The live run cancelled, and nothing after it: its cancel is the result.
    const alone = note.map((run) => ({ ...run, conclusion: "cancelled" }));
    expect(resultOf(alone)?.id).toBe(newest(note)?.id);
    // Another commit's run replaces nothing here.
    const other = note.map((run) =>
      run.conclusion === "success" ? { ...run, head_sha: "f".repeat(40) } : run,
    );
    expect(cancelled && supersededBy(cancelled, other)).toBeUndefined();
  });
});

// ---- The class: no ordering by a timestamp alone ----

const TIMES = "created_at|updated_at|started_at|run_started_at|completed_at";
/**
 * Two different things' same timestamp, compared or subtracted: `a.created_at.localeCompare(b.created_at)`,
 * `other.created_at > run.created_at`, `Date.parse(a.updated_at) - Date.parse(b.updated_at)`.
 */
const ORDERING = new RegExp(
  String.raw`\b([a-z]\w*)(?:\.run)?\.(${TIMES})\b[^;]{0,40}?(?:localeCompare\(|\s-\s|\s[<>]=?\s)[^;]{0,30}?\b([a-z]\w*)(?:\.run)?\.\2\b`,
  "g",
);
/** A tie broken by id (or a number that goes up with it) within the statement. */
const TIE_BROKEN = /\.id\b|\.number\b|run_number/;

/**
 * Orderings by a timestamp alone that may stay, each with why a tie cannot mislead it. Keyed by file
 * and the line's text.
 */
const ALLOWED: Record<string, string> = {};

const scripts = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory())
      return name === "node_modules" || name.endsWith(".fixtures")
        ? []
        : scripts(path);
    return name.endsWith(".ts") &&
      !name.endsWith(".test.ts") &&
      !name.startsWith("fake-") &&
      name !== "run-order.ts"
      ? [path]
      : [];
  });

/** Every ordering by a timestamp alone in the scripts, as `<file>: <line>`. */
function timeOnlyOrderings(files: string[]): string[] {
  const found: string[] = [];
  for (const file of files) {
    const lines = readFileSync(file, "utf8").split("\n");
    for (const [i, line] of lines.entries()) {
      if (/^\s*(\*|\/\/)/.test(line)) continue;
      const window = [line, lines[i + 1] ?? "", lines[i + 2] ?? ""].join(" ");
      for (const match of window.matchAll(ORDERING)) {
        if ((match.index ?? 0) >= line.length) continue;
        if (match[1] === match[3]) continue;
        if (TIE_BROKEN.test(window)) continue;
        found.push(`${relative(ROOT, file)}: ${line.trim()}`);
      }
    }
  }
  return found;
}

describe("no script orders runs by a timestamp alone", () => {
  test("the scan finds the orderings 4274 was caught by", () => {
    // Lines this change replaced: watched-on-pull's newest, main-is-green's stale, timed-out's next.
    const old = [
      "  return [...runs].sort((a, b) => b.created_at.localeCompare(a.created_at))[0];",
      "    if (!seen || run.created_at > seen.created_at)",
      "        Date.parse(a.created_at as string) - Date.parse(b.created_at as string),",
    ];
    for (const line of old)
      expect([...line.matchAll(ORDERING)].length).toBeGreaterThan(0);
    // Not a gap between two times of different things, nor one thing's duration.
    for (const line of [
      "  const gap = Date.parse(run.updated_at) - Date.parse(next.created_at);",
      "    ? Date.parse(job.completed_at) - Date.parse(job.started_at)",
    ])
      expect(
        [...line.matchAll(ORDERING)].filter((m) => m[1] !== m[3]).length,
      ).toBe(0);
  });

  test("every ordering by a timestamp in scripts/ breaks a tie by id, or says here why it need not", () => {
    const found = timeOnlyOrderings(scripts(join(ROOT, "scripts")));
    expect(found.sort()).toEqual(Object.keys(ALLOWED).sort());
  });
});
