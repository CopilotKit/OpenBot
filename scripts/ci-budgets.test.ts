import { describe, expect, test, setDefaultTimeout } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { legs, readBudgets, watchedBudgets } from "./ci-budget";
import { browserEngines, WEBKIT_SHARDS } from "./ci-changes";
import { WATCHED } from "./ci-sweep";
import { type Budgets, EXPRESSION, jobKey, wildcard } from "./ci-watch";

// It starts real processes (scripts/test-timeouts.ts): 5x its slowest test (3 ms on a laptop), at least 15 s, not bun's default 5 s.
setDefaultTimeout(15_000);

/**
 * CI cannot grow slow without anybody seeing it. Every job of every workflow stops at its own
 * `timeout-minutes` rather than GitHub's six hours, and every job of a workflow CI watches
 * (scripts/ci-sweep.ts, WATCHED) has a budget in .github/ci-budgets.json, under its time limit,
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
const budgets: Budgets = watchedBudgets(readBudgets(ROOT));
/** The workflows the sweep hands CI watch, by name. */
const watched = WATCHED.map((file) => read(file).name);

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

/**
 * The most legs each matrix known only once a run starts can have on a pull request, read from the
 * list in the tree it is filled from. On 12 Dec 2026 the cap on component dockerfiles was 15 while
 * .github/published-images.json had listed 16 images since #2326, so every pull request that built
 * the images started one job more than its files allow (run 48940868883: 67 against 66), and the CI
 * sweep failed main.
 */
const MOST_LEGS: Record<string, () => number> = {
  // The cross-browser list: every shard in each engine a labelled pull request runs.
  "ci.yml/app-browser-webkit": () =>
    browserEngines({
      labels: ["webkit"],
      headRef: "a-branch",
      headRepository: "CopilotKit/OpenBot",
      repository: "CopilotKit/OpenBot",
      head: "c1",
      base: "b1",
    }).length * WEBKIT_SHARDS,
  // ci.yml's component list hands the matrix .github/published-images.json, whole.
  "ci.yml/component-dockerfiles": () =>
    (
      JSON.parse(
        readFileSync(join(ROOT, ".github/published-images.json"), "utf8"),
      ) as unknown[]
    ).length,
  // The harnesses the lock names (shared/model-lock.json's engines), at most.
  "model-lock.yml/check": () =>
    Object.keys(
      (
        JSON.parse(
          readFileSync(join(ROOT, "shared/model-lock.json"), "utf8"),
        ) as {
          engines: Record<string, unknown>;
        }
      ).engines,
    ).length,
  // The most platforms any caller hands desktop-build.yml.
  "desktop-build.yml/app": () =>
    Math.max(
      ...files.flatMap((file) =>
        [
          ...readFileSync(join(WORKFLOWS, file), "utf8").matchAll(
            /^\s*platforms: '(\[.*\])'$/gm,
          ),
        ].map((m) => (JSON.parse(m[1] as string) as unknown[]).length),
      ),
    ),
  // A pull request's run upgrades from the previous release only (`'["previous"]'`).
  "desktop-upgrade.yml/upgrade": () =>
    /github\.event_name == 'pull_request' && '\["previous"\]'/.test(
      readFileSync(join(WORKFLOWS, "desktop-upgrade.yml"), "utf8"),
    )
      ? 1
      : Number.POSITIVE_INFINITY,
};

describe("a matrix known only once the run starts is capped at no fewer legs than its list has", () => {
  const caps = readBudgets(ROOT).limits["matrix legs"] as Record<
    string,
    number
  >;
  test("every cap names the list it is read from here", () => {
    expect(Object.keys(caps).filter((where) => !(where in MOST_LEGS))).toEqual(
      [],
    );
  });
  for (const [where, most] of Object.entries(MOST_LEGS))
    test(where, () => {
      expect({ where, cap: caps[where] ?? 0 }).toEqual({
        where,
        cap: Math.max(caps[where] ?? 0, most()),
      });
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
      expect(watched).toContain(workflow);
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
