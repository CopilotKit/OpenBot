/**
 * WHICH RUN IS NEWEST, AND WHICH ONE IS A WORKFLOW'S RESULT. One rule for every script that picks
 * "the newest run" (or check run, or artifact) from what GitHub lists.
 *
 * FOUND 17 DECEMBER 2026, pull request 4274. Marking a draft ready right after a push started two runs
 * of every workflow on the same head in the same second: GitHub stamps `created_at` to the second, so
 * the two Desktop runs, 50146306520 and 50146308021, both said 2026-12-17T20:08:00Z. Desktop's
 * concurrency group cancelled the first at once. `watched workflows` (scripts/watched-on-pull.ts)
 * picked the newest by `created_at` alone, so the pick between the two fell to the order GitHub listed
 * them in, which is not fixed within a second: for 25 minutes it read the live run, then at 20:33:30 it
 * read the cancelled one, failed the pull request on it, and its stop-on-failure cancelled the live
 * run. A builder had to run it again by hand.
 *
 * THE RULE:
 * - Newest is the later `created_at`; in the same second, the higher `id`. GitHub hands out run ids in
 *   the order it creates runs, and keeps a run's id when it is run again: `run_number`, which GitHub
 *   documents as "increments with each new run" of a workflow, goes up with them (3252 for
 *   50146306520, 3253 for 50146308021), so the id breaks a tie the timestamp cannot.
 * - A cancelled run is not its workflow's result on a commit when another run of the same workflow on
 *   the same commit was queued after it: a newer run, or an older run started again after it (a run
 *   again joins the concurrency group as new, and its `run_started_at` is that attempt's start, which
 *   is why a run of attempt 2 or more counts from then). That run replaced it, so it is the result.
 *
 * Sources (read 17 Dec 2026): GitHub's "Control the concurrency of workflows and jobs" (with
 * cancel-in-progress a new run in the group cancels the one in it); "Contexts reference"
 * (`github.run_id` does not change on a run again, `github.run_number` increments with each new run);
 * the REST "List workflow runs" endpoints document no sort order at all, and 4274's listing put
 * 50146306520 first. lewagon/wait-on-check-action keeps the latest run per name by `started_at`
 * alone, and poseidon/wait-for-status-checks by `started_at` with the first listed winning a tie:
 * both carry the tie this rule breaks.
 */

/** A run, a check run or an artifact: what GitHub lists with an id and a creation time. */
export type Ordered = {
  /** Always there on what GitHub lists; optional for the types that leave it out. */
  id?: number | null;
  created_at?: string | null;
};

/** A workflow run, as much of it as the result rule reads. */
export type OrderedRun = Ordered & {
  status?: string | null;
  conclusion?: string | null;
  head_sha?: string | null;
  workflow_id?: number | null;
  path?: string | null;
  name?: string | null;
  run_attempt?: number | null;
  run_started_at?: string | null;
};

const time = (at: string | null | undefined) => Date.parse(at ?? "") || 0;
const idOf = (thing: Ordered) => thing.id ?? 0;

/** Sorts newest first: the later `created_at`, then the higher id. */
export function newerFirst(a: Ordered, b: Ordered): number {
  return time(b.created_at) - time(a.created_at) || idOf(b) - idOf(a);
}

/** Sorts oldest first: the earlier `created_at`, then the lower id. */
export function olderFirst(a: Ordered, b: Ordered): number {
  return time(a.created_at) - time(b.created_at) || idOf(a) - idOf(b);
}

/** Whether `a` was created after `b`: a later `created_at`, or the same second and a higher id. */
export function isNewer(a: Ordered, b: Ordered): boolean {
  return newerFirst(a, b) < 0;
}

/** The runs newest first, as a new list. */
export function byNewest<T extends Ordered>(runs: readonly T[]): T[] {
  return [...runs].sort(newerFirst);
}

/** The newest of the runs, or undefined when there are none. */
export function newest<T extends Ordered>(runs: readonly T[]): T | undefined {
  let found: T | undefined;
  for (const run of runs) if (!found || isNewer(run, found)) found = run;
  return found;
}

/** `.github/workflows/ci.yml@refs/heads/main` -> `.github/workflows/ci.yml`. */
const pathOf = (run: OrderedRun) => (run.path ?? "").split("@")[0] ?? "";

/** Whether two runs are of one workflow: by its id when both carry it, else its file, else its name. */
export function sameWorkflow(a: OrderedRun, b: OrderedRun): boolean {
  if (a.workflow_id != null && b.workflow_id != null)
    return a.workflow_id === b.workflow_id;
  if (a.path && b.path) return pathOf(a) === pathOf(b);
  return (a.name ?? "") === (b.name ?? "");
}

/**
 * When a run last joined its concurrency group: its creation, or for a run started again (attempt 2
 * or more) that attempt's start.
 */
function queuedAt(run: OrderedRun): number {
  if ((run.run_attempt ?? 1) > 1 && run.run_started_at)
    return time(run.run_started_at);
  return time(run.created_at);
}

/**
 * The run of the same workflow on the same commit that replaced a cancelled run: one queued after it
 * (`queuedAt`, then the id). Undefined for a run that is not cancelled, or that nothing replaced (a
 * cancel by hand, or by a push to another commit), whose cancel is its result.
 */
export function supersededBy<T extends OrderedRun>(
  run: T,
  runs: readonly T[],
): T | undefined {
  if (run.conclusion !== "cancelled") return undefined;
  const after = (other: T) =>
    queuedAt(other) - queuedAt(run) > 0 ||
    (queuedAt(other) === queuedAt(run) && idOf(other) > idOf(run));
  return newest(
    runs.filter(
      (other) =>
        other !== run &&
        sameWorkflow(other, run) &&
        (other.head_sha ?? "") === (run.head_sha ?? "") &&
        after(other),
    ),
  );
}

/**
 * A workflow's result among its runs on one commit: the newest run that nothing replaced. Undefined
 * when there are none.
 */
export function resultOf<T extends OrderedRun>(
  runs: readonly T[],
): T | undefined {
  return byNewest(runs).find((run) => !supersededBy(run, runs));
}
