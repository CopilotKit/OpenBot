/**
 * WHAT THE ACTIONS TOKEN'S HOUR WENT ON, said by every CI sweep tick (scripts/ci-sweep.ts), so the
 * next time it runs out the tick's own notice names the caller that grew.
 *
 * - MEASURED: the token's REST count (`rate_limit`, free) as the tick ends, against the count the
 *   tick before left in its window notice (`Swept to <time>; REST used <n>, resets <epoch>.`): what
 *   every workflow together spent since. And the pace: the hour's count so far, per hour.
 * - DECLARED: every run created since the tick before, by workflow file, times what one run of that
 *   workflow may spend (`per run` in .github/api-budgets.json). scripts/api-spend.test.ts holds every
 *   workflow that calls GitHub's API with the Actions token to an entry there, so a new caller says
 *   what it costs in the pull request that adds it.
 * - When the measured spend is over the declared by more than UNATTRIBUTED_SHARE, the notice says so:
 *   a caller spends more a run than it declared, and the ranking shows which workflows ran most.
 *
 * GitHub's own guidance is to read the `x-ratelimit-*` counts and pace by them, and that
 * `GET /rate_limit` costs nothing (docs.github.com, "Rate limits for the REST API", read 12 Dec 2026).
 */

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export type PerRun = Record<string, { rest: number; graphql?: number }>;

/** `per run` from a repository's .github/api-budgets.json; none when it has no such file. */
export function perRunOf(root: string): PerRun {
  const file = join(root, ".github/api-budgets.json");
  if (!existsSync(file)) return {};
  const budgets = JSON.parse(readFileSync(file, "utf8")) as {
    "per run"?: PerRun & { $comment?: unknown };
  };
  const { $comment: _, ...perRun } = budgets["per run"] ?? {};
  return perRun as PerRun;
}

/** The counts a tick carries to the next in its window notice. */
export type Carried = { used: number; reset: number };

/** Over this share above the declared spend, the measured spend is called unattributed. */
export const UNATTRIBUTED_SHARE = 0.25;

/** The words a tick's window notice adds after `Swept to <time>`. */
export function carriedText(count: { used: number; reset: number }): string {
  return `REST used ${count.used}, resets ${count.reset}`;
}

/** The counts the tick before carried, from its notice's message, or undefined. */
export function carriedFrom(message: string): Carried | undefined {
  const m = /REST used (\d+), resets (\d+)/.exec(message);
  return m ? { used: Number(m[1]), reset: Number(m[2]) } : undefined;
}

export type Spend = {
  /** One line, for the `API spend` notice. */
  line: string;
  /** A markdown table for the job summary. */
  table: string;
  /** REST spent since the tick before, measured; undefined when the hour reset between. */
  measured?: number;
  declared: number;
  /** Workflow files with runs and no `per run` entry. */
  undeclared: string[];
  unattributed: boolean;
};

/**
 * The tick's report. `runs` are the paths of the runs created since the tick before
 * (`.github/workflows/ci.yml`; a dynamic run's path carries `@ref`, which is dropped).
 */
export function spendOf(options: {
  now: number;
  count: { used: number; limit: number; reset: number };
  previous?: Carried;
  runs: string[];
  perRun: PerRun;
}): Spend {
  const { now, count, previous, runs, perRun } = options;
  const byFile = new Map<string, number>();
  for (const path of runs) {
    const file = (path.split("@")[0] ?? path).split("/").at(-1) ?? path;
    byFile.set(file, (byFile.get(file) ?? 0) + 1);
  }
  const rows = [...byFile]
    .map(([file, n]) => {
      const each = perRun[file]?.rest;
      return {
        file,
        n,
        each,
        total: each === undefined ? undefined : each * n,
      };
    })
    .sort((a, b) => (b.total ?? -1) - (a.total ?? -1) || b.n - a.n);
  const declared = rows.reduce((sum, row) => sum + (row.total ?? 0), 0);
  const undeclared = rows
    .filter((row) => row.each === undefined)
    .map((row) => row.file);
  const measured =
    previous && previous.reset === count.reset
      ? Math.max(0, count.used - previous.used)
      : undefined;
  // The window is the hour before its reset; the pace is this hour's count, per hour so far.
  const into = Math.max(1, 60 - Math.ceil((count.reset * 1000 - now) / 60_000));
  const pace = Math.round((count.used * 60) / into);
  const unattributed =
    measured !== undefined &&
    measured > declared * (1 + UNATTRIBUTED_SHARE) &&
    measured - declared >= 20;
  const top = rows
    .filter((row) => row.total)
    .slice(0, 5)
    .map((row) => `${row.file} ${row.n}×${row.each}=${row.total}`)
    .join(", ");
  const line = [
    `REST ${count.used} of ${count.limit} used ${into} min into the hour (pace ${pace}/h)`,
    measured === undefined
      ? "since the last tick: not measured (no earlier count, or the hour reset between)"
      : `since the last tick: ${measured} measured, ${declared} declared${unattributed ? ` (${measured - declared} unattributed: a caller spends more a run than .github/api-budgets.json says)` : ""}`,
    top ? `top: ${top}` : "no runs with a declared cost",
    undeclared.length ? `undeclared: ${undeclared.join(", ")}` : "",
  ]
    .filter(Boolean)
    .join("; ");
  const table = [
    "| Workflow | Runs | REST a run | REST |",
    "| --- | ---: | ---: | ---: |",
    ...rows.map(
      (row) =>
        `| ${row.file} | ${row.n} | ${row.each ?? "?"} | ${row.total ?? "?"} |`,
    ),
    `| **Declared** | ${runs.length} | | **${declared}** |`,
    `| **Measured** | | | **${measured ?? "?"}** |`,
  ].join("\n");
  return { line, table, measured, declared, undeclared, unattributed };
}
