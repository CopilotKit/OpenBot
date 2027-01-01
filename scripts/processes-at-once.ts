/**
 * HOW MANY TEST OR CHECK PROCESSES A RUNNER STARTS AT ONCE: every runner here that starts them side
 * by side (scripts/guards-on-tip.ts, scripts/test-ci-lanes.ts, scripts/ci-run-tests.ts) asks this,
 * and scripts/processes-at-once.test.ts fails on one under scripts/ that picks its own count.
 *
 * - A count the run is given by name (PARALLEL, or the runner's own variable) wins, anywhere.
 * - In CI (the CI variable, set by GitHub Actions and every other CI service), the runner's own count:
 *   a runner has its machine to itself, and its counts were measured for it.
 * - Anywhere else, one: a run on a developer's machine shares it. A local run is started inside a
 *   shared slot (one of a few commands at a time on a machine many people or agents share), and a
 *   runner that then started four `bun test` batches at once, or a worker per core, used most of the
 *   machine from one slot (1 Jan 2027). One process is what a slot is for; a person who has the
 *   machine to themselves says more by name.
 */

/** Whether the run is in CI: the CI variable, set to anything but empty, "false" or "0". */
export function inCi(env: Record<string, string | undefined>): boolean {
  const ci = (env.CI ?? "").trim().toLowerCase();
  return ci !== "" && ci !== "false" && ci !== "0";
}

/** A local run's count when nothing names one. */
export const LOCAL_AT_ONCE = 1;

/**
 * The count: the first of `names` set to a whole number of 1 or more, else `ci` in CI, else
 * LOCAL_AT_ONCE. `ci` may be something other than a number (a flag that leaves the count to Bun).
 */
export function processesAtOnce<C = number>(
  env: Record<string, string | undefined>,
  names: readonly string[],
  ci: C,
): number | C {
  for (const name of names) {
    const given = Number.parseInt(env[name] ?? "", 10);
    if (given >= 1) return given;
  }
  return inCi(env) ? ci : LOCAL_AT_ONCE;
}
