import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { type Budgets, EXPRESSION, jobKey, wildcard } from "./ci-watch";

/**
 * CI cannot grow slow without anybody seeing it. Every job of every workflow stops at its own
 * `timeout-minutes` rather than GitHub's six hours, and every job of a workflow CI watches
 * (.github/workflows/ci-watch.yml) has a budget in .github/ci-budgets.json, under its time limit,
 * which scripts/ci-watch.ts holds each run to.
 */

const ROOT = join(import.meta.dir, "..");
const WORKFLOWS = join(ROOT, ".github/workflows");

type Job = {
  name?: string;
  "runs-on"?: unknown;
  uses?: string;
  "timeout-minutes"?: number | string;
  strategy?: { matrix?: Record<string, unknown> };
};
type Workflow = { name?: string; jobs: Record<string, Job> };

const read = (file: string) =>
  Bun.YAML.parse(readFileSync(join(WORKFLOWS, file), "utf8")) as Workflow;

/** A pull request from a fork, the condition ci.yml picks a fork's standard runner by. */
const FORK =
  "github.event_name == 'pull_request' && github.event.pull_request.head.repo.full_name != github.repository";

/**
 * A job's time limit on the runs CI watches. A limit chosen by where the pull request comes from
 * (`${{ FORK && <fork's> || <ours> }}`) is held to ours: CI watch leaves runs from forks alone.
 * Any other expression is no number, and fails.
 */
function limitOf(timeout: Job["timeout-minutes"]): number {
  if (typeof timeout === "number") return timeout;
  if (timeout !== undefined && /^\d+$/.test(timeout)) return Number(timeout);
  const ours = new RegExp(
    `^\\$\\{\\{ ${FORK.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} && \\d+ \\|\\| (\\d+) \\}\\}$`,
  ).exec(timeout ?? "")?.[1];
  return Number(ours ?? Number.NaN);
}

const files = readdirSync(WORKFLOWS).filter((file) => /\.ya?ml$/.test(file));
const budgets = JSON.parse(
  readFileSync(join(ROOT, ".github/ci-budgets.json"), "utf8"),
) as Budgets;
const watch = Bun.YAML.parse(
  readFileSync(join(WORKFLOWS, "ci-watch.yml"), "utf8"),
) as { on: { workflow_run: { workflows: string[] } } };

type Leg = Record<string, unknown>;

/**
 * A matrix's legs as GitHub builds them: every combination of its arrays, less the `exclude`
 * entries, then each `include` entry added to every leg whose values it keeps, or as a leg of its
 * own when it keeps none. `include` and `exclude` are lists of legs, not axes.
 */
function legs(matrix: Record<string, unknown> | undefined): Leg[] {
  const axes = Object.entries(matrix ?? {}).filter(
    (entry): entry is [string, unknown[]] =>
      entry[0] !== "include" &&
      entry[0] !== "exclude" &&
      Array.isArray(entry[1]),
  );
  const keys = new Set(axes.map(([key]) => key));
  let built: Leg[] =
    axes.length === 0
      ? []
      : axes.reduce<Leg[]>(
          (legsSoFar, [key, values]) =>
            legsSoFar.flatMap((leg) =>
              values.map((value) => ({ ...leg, [key]: value })),
            ),
          [{}],
        );
  const matches = (leg: Leg, entry: Leg) =>
    Object.entries(entry).every(([key, value]) => leg[key] === value);
  const excluded = (matrix?.exclude ?? []) as Leg[];
  built = built.filter((leg) => !excluded.some((entry) => matches(leg, entry)));
  for (const entry of (matrix?.include ?? []) as Leg[]) {
    const kept = built.filter((leg) =>
      Object.entries(entry).every(
        ([key, value]) => !keys.has(key) || leg[key] === value,
      ),
    );
    if (kept.length > 0) for (const leg of kept) Object.assign(leg, entry);
    else built.push({ ...entry });
  }
  return built.length > 0 ? built : [{}];
}

/**
 * The budget names a job reports under: its matrix expanded where the name uses it, and where a
 * part of the name is known only once the run starts, the wildcard every leg shares.
 */
function names(id: string, job: Job): string[] {
  const name = job.name ?? id;
  if (!name.includes(EXPRESSION)) return [name];
  const all = legs(job.strategy?.matrix as Record<string, unknown>);
  const expanded = all.map((leg) =>
    Object.entries(leg)
      .reduce(
        (value, [key, choice]) =>
          value.replaceAll(`${EXPRESSION} matrix.${key} }}`, String(choice)),
        name,
      )
      .replaceAll(`${EXPRESSION} strategy.job-total }}`, String(all.length)),
  );
  return [
    ...new Set(
      expanded.map((n) => (n.includes(EXPRESSION) ? wildcard(n) : jobKey(n))),
    ),
  ];
}

describe("a job's matrix legs", () => {
  test("include and exclude are lists of legs, not axes", () => {
    expect(legs({ shard: [1, 2] })).toEqual([{ shard: 1 }, { shard: 2 }]);
    expect(
      legs({ os: ["a", "b"], shard: [1, 2], exclude: [{ os: "b", shard: 2 }] }),
    ).toHaveLength(3);
    // An entry keeping a leg's values extends it; one keeping none is a leg of its own.
    expect(
      legs({
        shard: [1, 2],
        include: [{ shard: 1, big: true }, { shard: 3 }],
      }),
    ).toEqual([{ shard: 1, big: true }, { shard: 2 }, { shard: 3 }]);
  });
});

describe("every job has a time limit", () => {
  for (const file of files) {
    test(file, () => {
      const missing = Object.entries(read(file).jobs)
        .filter(([, job]) => job["runs-on"] !== undefined)
        .filter(([, job]) => job["timeout-minutes"] === undefined)
        .map(([id]) => id);
      expect({ file, missing }).toEqual({ file, missing: [] });
    });
  }
});

describe("every job CI watches has a budget under its time limit", () => {
  test("every workflow with budgets is one CI watches", () => {
    for (const workflow of Object.keys(budgets))
      expect(watch.on.workflow_run.workflows).toContain(workflow);
  });

  for (const workflow of Object.keys(budgets)) {
    test(workflow, () => {
      const file = files.find((f) => read(f).name === workflow);
      expect(file).toBeDefined();
      const budget = budgets[workflow];
      const problems: string[] = [];
      for (const [id, job] of Object.entries(read(file as string).jobs)) {
        if (job["runs-on"] === undefined) continue;
        const limit = limitOf(job["timeout-minutes"]);
        for (const name of names(id, job)) {
          const allowed = budget?.jobs[name];
          if (allowed === undefined) problems.push(`${name}: no budget`);
          else if (!(allowed < limit))
            problems.push(
              `${name}: budget ${allowed} is not under its limit ${limit}`,
            );
        }
      }
      expect({ workflow, problems }).toEqual({ workflow, problems: [] });
      expect(budget?.run ?? 0).toBeGreaterThan(0);
    });
  }
});
