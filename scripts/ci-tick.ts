/**
 * ONE TICK OF A CI SWEEP, SHARED BY THE PROCESSES IT STARTS. A sweep (this repository's
 * scripts/ci-sweep.ts, and another repository's, which runs CI watch from a copy of this one) hands
 * each run it reads to CI watch (scripts/ci-watch.ts) and Flaky tests (scripts/flaky-tests-watch.ts)
 * in a process of its own. With CI_WATCH_TICK set to a directory, those processes share what one
 * tick has already read and put off what it writes, so nothing is read or written twice in a tick:
 *
 * - Every run's jobs, and the notes its test jobs left, read up front in a few GraphQL queries
 *   (`prefetch`) rather than a REST request or more for each run, and its test jobs' notes one
 *   request each. GraphQL is a bucket of its own (rate_limit's `graphql`), and a query of 50 runs'
 *   jobs costs one point
 *   (https://docs.github.com/en/graphql/overview/rate-limits-and-query-limits-for-the-graphql-api).
 *   A check run there has no `created_at` (when the job began to wait for a runner) and no attempt
 *   of its own, so a run re-run (attempt 2 or more) is not prefetched, and CI watch still reads a
 *   run's jobs by REST where it takes the whole run's time, which leaves each job's queue out.
 * - The issues of a label, listed once a tick and kept current as CI watch opens, reopens and
 *   closes them.
 * - A workflow's `CI budget record` written once a tick, with every run the tick read folded in,
 *   and each issue's comments for the tick posted as one, and a pull request's job-count comment
 *   once (`--flush`, at the end of the tick).
 *
 * The leaders' way: GitHub asks integrations to avoid repeated requests and to cache what they read
 * (https://docs.github.com/en/rest/using-the-rest-api/best-practices-for-using-the-rest-api), and
 * Kubernetes' Prow shares one cache of the API between its components for the same reason
 * (https://docs.prow.k8s.io/docs/ghproxy/).
 *
 * Without CI_WATCH_TICK (a `workflow_run` event, `--run` by hand), CI watch reads and writes each
 * run on its own, as before.
 */
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

/** The tick's directory, when CI watch runs as part of a sweep's tick. */
export function tickDir(): string | undefined {
  const dir = process.env.CI_WATCH_TICK;
  return dir ? dir : undefined;
}

export function readTick<T>(name: string): T | undefined {
  const dir = tickDir();
  if (!dir) return undefined;
  const file = join(dir, name);
  return existsSync(file)
    ? (JSON.parse(readFileSync(file, "utf8")) as T)
    : undefined;
}

export function writeTick(name: string, value: unknown): void {
  const dir = tickDir();
  if (!dir) return;
  const file = join(dir, name);
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, JSON.stringify(value));
}

/** Every file the tick holds under `prefix`, by name. */
export function tickFiles(prefix: string): string[] {
  const dir = tickDir();
  if (!dir || !existsSync(join(dir, prefix))) return [];
  return readdirSync(join(dir, prefix)).map((name) => `${prefix}/${name}`);
}

/** A job as the Actions API gives it, from a check run: what CI watch reads of it. */
export type PrefetchedJob = {
  id: number;
  name: string;
  run_attempt: number;
  conclusion: string | null;
  started_at: string | null;
  completed_at: string | null;
};

/** A test job's notes: its annotations' titles and messages. */
export type CheckNotes = {
  id: number;
  name: string;
  annotations: { title: string | null; message: string }[];
};

export type Prefetched = { jobs?: PrefetchedJob[]; checks?: CheckNotes[] };

/** What a sweep asks to be read up front: each run, and whether its test notes are wanted. */
export type PrefetchRun = {
  id: number;
  run_attempt?: number;
  check_suite_node_id?: string;
  notes?: boolean;
};

const runFile = (id: number, attempt: number) => `runs/${id}-${attempt}.json`;

/** What the tick read of a run up front, or undefined (no tick, or not prefetched). */
export function prefetched(
  id: number,
  attempt: number | undefined,
): Prefetched | undefined {
  return readTick<Prefetched>(runFile(id, attempt ?? 1));
}

/** Runs per query: 50 runs' jobs cost one point, 25 runs' notes about 25. */
export const JOBS_PER_QUERY = 50;
export const NOTES_PER_QUERY = 25;

type GraphCheckRun = {
  databaseId: number;
  name: string;
  conclusion?: string | null;
  startedAt?: string | null;
  completedAt?: string | null;
  annotations?: { nodes: { title: string | null; message: string }[] };
};
type GraphSuite = {
  id: string;
  checkRuns: {
    totalCount: number;
    pageInfo: { hasNextPage: boolean };
    nodes: GraphCheckRun[];
  };
} | null;

export const JOBS_QUERY = `query($ids: [ID!]!) {
  nodes(ids: $ids) {
    ... on CheckSuite {
      id
      checkRuns(first: 100, filterBy: {checkType: ALL}) {
        totalCount
        pageInfo { hasNextPage }
        nodes { databaseId name conclusion startedAt completedAt }
      }
    }
  }
}`;

export const NOTES_QUERY = `query($ids: [ID!]!) {
  nodes(ids: $ids) {
    ... on CheckSuite {
      id
      checkRuns(first: 100, filterBy: {checkType: ALL}) {
        totalCount
        pageInfo { hasNextPage }
        nodes { databaseId name annotations(first: 50) { nodes { title message } } }
      }
    }
  }
}`;

/**
 * Reads the runs' jobs (and, where asked, their test jobs' notes) in a few GraphQL queries and
 * keeps each run's in the tick. `graphql` sends one query; it throws when GitHub refuses, and that
 * batch's runs are left to CI watch's own REST reads. Only a run's first attempt is read here: its
 * every job is of attempt 1, which a check run cannot say. A run with more than 100 jobs is left too.
 * Returns how many queries it sent and how many runs it holds.
 */
export function prefetch(
  runs: PrefetchRun[],
  graphql: (query: string, ids: string[]) => { nodes: GraphSuite[] },
  say: (line: string) => void = console.log,
): { queries: number; runs: number } {
  const first = runs.filter(
    (run) => (run.run_attempt ?? 1) === 1 && run.check_suite_node_id,
  );
  const unique = [...new Map(first.map((r) => [r.id, r])).values()];
  const held = new Map<number, Prefetched>();
  let queries = 0;
  const batches = (list: PrefetchRun[], size: number) =>
    Array.from({ length: Math.ceil(list.length / size) }, (_, i) =>
      list.slice(i * size, (i + 1) * size),
    );
  const ask = (
    query: string,
    batch: PrefetchRun[],
    keep: (run: PrefetchRun, nodes: GraphCheckRun[]) => void,
  ) => {
    const ids = batch.map((run) => run.check_suite_node_id as string);
    let answer: { nodes: GraphSuite[] };
    try {
      queries += 1;
      answer = graphql(query, ids);
    } catch (error) {
      say(
        `Read up front: ${batch.length} run(s) not read (${(error as Error).message.slice(0, 300)}); CI watch reads them itself.`,
      );
      return;
    }
    const byId = new Map(
      answer.nodes.flatMap((node) => (node ? [[node.id, node] as const] : [])),
    );
    for (const run of batch) {
      const suite = byId.get(run.check_suite_node_id as string);
      if (
        !suite ||
        suite.checkRuns.pageInfo.hasNextPage ||
        suite.checkRuns.totalCount > suite.checkRuns.nodes.length
      )
        continue;
      keep(run, suite.checkRuns.nodes);
    }
  };
  for (const batch of batches(unique, JOBS_PER_QUERY))
    ask(JOBS_QUERY, batch, (run, nodes) => {
      held.set(run.id, {
        ...held.get(run.id),
        jobs: nodes.map((node) => ({
          id: node.databaseId,
          name: node.name,
          run_attempt: 1,
          // GraphQL's CheckConclusionState (SUCCESS, TIMED_OUT, ...) is the REST conclusion upper-cased.
          conclusion: node.conclusion ? node.conclusion.toLowerCase() : null,
          started_at: node.startedAt ?? null,
          completed_at: node.completedAt ?? null,
        })),
      });
    });
  for (const batch of batches(
    unique.filter((run) => run.notes),
    NOTES_PER_QUERY,
  ))
    ask(NOTES_QUERY, batch, (run, nodes) => {
      held.set(run.id, {
        ...held.get(run.id),
        checks: nodes.map((node) => ({
          id: node.databaseId,
          name: node.name,
          annotations: node.annotations?.nodes ?? [],
        })),
      });
    });
  for (const [id, value] of held) writeTick(runFile(id, 1), value);
  return { queries, runs: held.size };
}
