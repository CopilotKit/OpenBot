import { infiniteQueryOptions, queryOptions } from "@tanstack/react-query";
import type { Routine, RoutineRun } from "@/lib/api/generated/model";
import {
  listRoutineRuns,
  listRoutines,
} from "@/lib/api/generated/routines/routines";
import { organizationId } from "@/lib/api/request";
import { hinted } from "@/lib/live/hinted";

/**
 * One standing instruction, as the Routines page sees it: the API's `Routine`, generated from the
 * spec.
 *
 * `schedule` IS OPAQUE DISPLAY TEXT, NEVER A VALUE TO PARSE. The server computes it once, from the
 * same library that decides when the routine actually fires — prose for a shape it recognizes, the
 * raw five-field cron expression for anything stranger than that. Rendering it verbatim is the only
 * correct thing to do with it; a second cron-to-English implementation in the browser would drift
 * out of step with the server's the first time either one changes.
 *
 * `botId` is the Bot that carries it out, so a Bot's own dialog can show only its routines.
 * `conversation` is where it posts: name it by its `title`, the conversation as the sidebar titles
 * it, since `name` is only its Bots' names, so every conversation with General Assistant is called
 * "General Assistant". `lastRun` null means no run has ever finished; a `status` of null means a
 * run is open — started but not yet finished, whether genuinely in flight or stuck there after
 * repeated dispatch failures. Neither is a failure; only `status: "failed"` is. `goalId` is the
 * goal it runs, or null: the server resolves it, older routines included, so the Routines list
 * draws such a routine as a start of that goal's row (`lib/routines/merged.ts`).
 */
export type RoutineRecord = Routine;

/**
 * Whether its conversation can be opened: not deleted, and begun. A routine an import brought has
 * none until its first run (`started: false`), which posts in the person's conversation with its
 * Bot. A server that doesn't say `started` means begun.
 */
export function conversationOpens(routine: RoutineRecord): boolean {
  return !routine.conversation.gone && routine.conversation.started !== false;
}

/** What the routines screens read: every one of the person's routines. */
export type RoutinesPage = { routines: RoutineRecord[] };

export const routineKeys = {
  all: ["routines"] as const,
  list: () => ["routines", "list"] as const,
  runs: (id: string) => ["routines", id, "runs"] as const,
};

/** One firing of a routine, scheduled or Run now: the API's `RoutineRun`. */
export type RoutineRunRecord = RoutineRun;

/**
 * Every item of a list, page by page.
 *
 * The API pages every list (`cursor`, `limit`, `nextCursor`), and the screens here want the whole
 * list, so this reads to the end. A server that hands back the cursor it was given is a server that
 * would never end the list, so a repeated cursor ends it too.
 */
export async function everyPage<T>(
  read: (params: {
    limit: number;
    cursor?: string;
  }) => Promise<{ items: T[]; nextCursor: string | null }>,
): Promise<T[]> {
  const all: T[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = await read({ limit: 100, ...(cursor ? { cursor } : {}) });
    all.push(...page.items);
    if (cursor) seen.add(cursor);
    cursor = page.nextCursor ?? undefined;
  } while (cursor && !seen.has(cursor));
  return all;
}

/** How many runs a routine's history shows at first, and how many more each Show more adds. */
export const RUNS_PAGE = 20;

/** One page of a run history, as the screens keep it: the runs, and where the next page starts. */
export type RunsPage<T> = { runs: T[]; nextCursor: string | null };

/**
 * A routine's runs, newest first, a page at a time: the first page, and more on Show more.
 *
 * A HISTORY ONLY GROWS, SO IT IS NEVER READ TO ITS END. It was, every five seconds while a routine was
 * on screen: a routine that runs every five minutes holds about 8,600 runs after a month, 87 pages a
 * read. Now the newest page is read, kept, and read again when the server says one of the routine's
 * runs started or ended (its `routines` hint, `lib/live/hinted.ts`).
 */
export function routineRunsQueryOptions(id: string) {
  return infiniteQueryOptions({
    queryKey: routineKeys.runs(id),
    queryFn: async ({
      pageParam,
      signal,
    }): Promise<RunsPage<RoutineRunRecord>> => {
      const page = await listRoutineRuns(
        organizationId(),
        id,
        { limit: RUNS_PAGE, ...(pageParam ? { cursor: pageParam } : {}) },
        { signal, fallback: "This routine's runs could not be loaded." },
      );
      return { runs: page.runs ?? [], nextCursor: page.nextCursor ?? null };
    },
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    select: (data): RoutineRunRecord[] => data.pages.flatMap((p) => p.runs),
    ...hinted("routines"),
  });
}

/**
 * The signed-in person's own routines, newest first.
 *
 * Owner-scoped by the server on every read; there is no version of this that takes an owner id,
 * the same way `connectionsQueryOptions` answers only for whoever is asking.
 */
export function routinesQueryOptions() {
  return queryOptions({
    queryKey: routineKeys.list(),
    queryFn: async ({ signal }): Promise<RoutinesPage> => ({
      routines: await everyPage(async (params) => {
        const page = await listRoutines(organizationId(), params, {
          signal,
          fallback: "Your routines could not be loaded.",
        });
        return { items: page.routines, nextCursor: page.nextCursor };
      }),
    }),
    // Read again when the server says a routine or a goal changed, not every ten seconds.
    ...hinted(["routines", "activity"]),
  });
}
