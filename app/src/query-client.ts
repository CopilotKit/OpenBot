import { equalJitter } from "@openbot/shared/retry-wait";
import {
  type DefaultError,
  type DefaultedQueryObserverOptions,
  type FetchQueryOptions,
  focusManager,
  hashKey,
  MutationCache,
  type Query,
  QueryCache,
  QueryClient,
  type QueryKey,
  type QueryObserverOptions,
  type RefetchOptions,
  type RefetchQueryFilters,
} from "@tanstack/react-query";
import {
  beingDeletedRefusal,
  showBeingDeleted,
} from "@/lib/account-deletion/being-deleted";
import {
  askedElsewhere,
  HELD_OUT_NOW,
  heldOutBySso,
  holdOut,
  releaseHold,
  SUSPENDED_NOW,
  suspendedHere,
} from "@/lib/auth/held-out";
import { cancelledRead, withCancellationNoted } from "@/lib/cancelled-reads";
import { ClientError } from "@/lib/client";
import {
  askWhetherOpenBotAnswers,
  deploymentKeys,
} from "@/lib/deployment/queries";
import {
  holdReadsWhileConnectionLost,
  queryRetryDelayMs,
  retryWhileConnectionLost,
} from "@/lib/desktop/connection-lost";
import {
  askAgainAfterMs,
  QUIET_WHILE_BUSY_MS,
  readForOthers,
  tooManyRequests,
} from "@/lib/load-failure";
import {
  currentOrganizationId,
  onOrganizationChange,
} from "@/lib/organizations/current";
import { inNoOrganization } from "@/lib/organizations/in-no-organization";
import { refusedInOrganization } from "@/lib/organizations/left";
import { askWhetherStillMember } from "@/lib/organizations/queries";
import {
  askedIn,
  FOR_A_PRESS,
  forThePress,
  type Lane,
  laneOfRead,
  withLane,
} from "@/lib/request-lanes";

/**
 * What is the same whichever organization the person works in: the list of their organizations,
 * what the deployment can do, and deleting their account, which is theirs, not an organization's.
 * Everything else is an organization's own.
 */
const EVERY_ORGANIZATION: ReadonlySet<unknown> = new Set([
  "organizations",
  "deployment",
  "account-deletion",
]);

/**
 * How long an answer stands for every part of a screen that shows it, where the read doesn't say
 * otherwise: read once as a screen opens, not once by each part as it mounts. A change made here,
 * a hint from the server and a reconnect still read it again at once (they mark it stale), and a
 * read that polls keeps its own pace.
 *
 * SEEN IN REAL USE (1 Jan 2027): opening a Bot's chat or its computer sent
 * 95 to 111 requests from one tab, a dozen of them the same reads asked again by a second or third
 * part within the same two seconds (who is signed in, the plan, the Bot, its attention, the open
 * requests, the imports, the task list); with two tabs, OpenBot Cloud refused reads at random
 * ("Try again in a second"). TanStack Query reads again on every mount unless `staleTime` says
 * otherwise, and names setting it as the way to stop that ("important defaults"), as TkDodo's
 * "Practical React Query" does (`staleTime` is the setting to adjust).
 */
export const SAME_SCREEN_MS = 5_000;

/**
 * A FAILED READ STANDS AS LONG AS AN ANSWER DOES: a part of a screen that mounts asks a read that
 * failed again only once the failure is {@link SAME_SCREEN_MS} old, as an answer is read again only
 * once it is that old. TanStack Query asks a failed read with nothing to show again on every mount
 * (`retryOnMount`, true by default, with no regard for `staleTime`), so each part that mounted after
 * a failure asked it once more, and a screen whose parts mount as a read settles asked it again as
 * fast as the server could refuse it. SEEN ON THE 1.5 TIP: the Routines list, its coordinator read
 * failing, asked the server again about every 10 ms. Asked again sooner only when something says to:
 * Try again, a change that marks it stale, a reconnect, a Retry-After (`askAgainWhenTold`), its own
 * `retry`. Gates read a query through lib/settled-read.ts.
 */
export function askFailedReadOnMount(query: {
  state: { status: string; errorUpdatedAt: number };
}): boolean {
  return (
    query.state.status !== "error" ||
    Date.now() - query.state.errorUpdatedAt >=
      failedReadWaitMs(failedInARow.get(query) ?? 1)
  );
}

/** The longest a read that keeps failing waits before a mount or its own pace asks it again. */
const LONGEST_FAILED_WAIT_MS = 60_000;

/**
 * Each read's failures in a row since it was last answered (the cache's `onError`, once per failure
 * its retries gave up on). Dropped when it is answered.
 */
const failedInARow = new WeakMap<object, number>();

/**
 * A READ THAT KEEPS FAILING IS ASKED LESS AND LESS OFTEN: after its `times`th failure in a row, a
 * mount asks it again only once the failure is this old, and a read that polls waits at least this
 * long (drawn at random over its second half) before its next ask. {@link SAME_SCREEN_MS} after the
 * first, twice that after each one more, a minute at the most. Whatever the failure was: no answer
 * at all, or the server's error. As the AWS Builders' Library and gRPC's connection backoff say to
 * wait (shared/retry-wait.ts), and as Gmail counts down a longer wait each time it can't connect.
 * Asked sooner only when something says to: Try again, a change that marks it stale, a reconnect.
 *
 * SEEN ON STAGING: a read that kept failing was asked again on every mount and on its own pace,
 * never slower, for as long as it failed.
 */
export function failedReadWaitMs(times: number): number {
  return Math.min(
    SAME_SCREEN_MS * 2 ** Math.max(times - 1, 0),
    LONGEST_FAILED_WAIT_MS,
  );
}

/** Whether a query's answer belongs to the organization it was asked in. */
export function belongsToOrganization(queryKey: QueryKey): boolean {
  return !EVERY_ORGANIZATION.has(queryKey[0]);
}

/**
 * Every query's cache key, with the organization the person is working in put in front.
 *
 * WHY HERE. An answer belongs to the organization it was asked in, whether the request named the
 * organization in its address or the server read it from the session. Written into each key factory,
 * the organization would be one forgotten factory away from showing one organization's rows in
 * another. Put in front of every key where the client hashes it, no factory can leave it out: the
 * same key asked in two organizations is two cache entries.
 *
 * Invalidating by a key factory's root (`agentKeys.all`) still reaches the entries it always did.
 */
export function organizationScopedHash(queryKey: QueryKey): string {
  const organization = currentOrganizationId();
  return organization === undefined || !belongsToOrganization(queryKey)
    ? hashKey(queryKey)
    : hashKey([{ organization }, ...queryKey]);
}

/**
 * A query that refetches when the person comes back to OpenBot does so when the page is shown again
 * AND when its window is focused again.
 *
 * TanStack Query 5 listens only for the page being shown (`visibilitychange`). OpenBot Desktop's
 * window stays shown while the person works in their browser beside it, so coming back to it never
 * hid or showed anything: a membership or an invitation made on the web stayed unseen in Desktop
 * until a reload. Its window being focused again is the moment that says it. A browser window
 * beside another is the same.
 */
focusManager.setEventListener((handleFocus) => {
  if (typeof window === "undefined" || !window.addEventListener) return;
  const refocused = () => handleFocus();
  window.addEventListener("visibilitychange", refocused, false);
  window.addEventListener("focus", refocused, false);
  return () => {
    window.removeEventListener("visibilitychange", refocused);
    window.removeEventListener("focus", refocused);
  };
});

/** Any read in the cache, as its events hand it over. */
type AnyQuery = Query<unknown, unknown, unknown>;

/**
 * The soonest a held read is asked again, whatever Retry-After said: never in a tight loop. The page
 * standing in for a held app waits it too (components/layout/unavailable-page.tsx).
 */
export const SOONEST_ASK_AGAIN_MS = 1_000;
/** The longest a held read waits before it is asked again, whatever Retry-After said. */
const LONGEST_ASK_AGAIN_MS = 60_000;

/**
 * NOT FOUND IS AN ANSWER, NOT A FAILURE: the Bot, the conversation or the thing read is not there for
 * this person, and asking again at once only says the same. Every read the server answers 404 is
 * given that answer once, and the screen draws it calmly (lib/load-failure.tsx); it is read again
 * when something says it changed, as any answered read is. SEEN IN REAL USE: a Bot
 * read refused 404 BOT_NOT_FOUND was asked a second time by the default retry.
 */
const notFound = (error: unknown) =>
  error instanceof ClientError && error.status === 404;

/** One read's run of 429s since it was last answered: when it began, how many, and the wait after the last. */
type Refusals = { since: number; times: number; waitMs: number };

/** Each read refused 429 since it was last answered. Dropped when it is answered. */
const refusedAsTooMany = new WeakMap<AnyQuery, Refusals>();
/** The 429s already counted, so one refusal is counted once wherever it is seen first. */
const counted = new WeakSet<object>();

/**
 * The wait after the `times`th 429 in a row: the Retry-After it gave (a second at the soonest), doubled
 * for each refusal after the first, a minute at the most. Up to a tenth more is added at random, so the
 * many reads one page makes, refused together, are not all asked again in the same moment. Never less
 * than Retry-After: the server is never asked before the time it gave.
 */
export function busyWaitMs(
  retryAfterMs: number | undefined,
  times: number,
  spread: number = Math.random(),
): number {
  const said = Math.max(
    retryAfterMs ?? SOONEST_ASK_AGAIN_MS,
    SOONEST_ASK_AGAIN_MS,
  );
  const grown = Math.min(
    said * 2 ** Math.max(times - 1, 0),
    LONGEST_ASK_AGAIN_MS,
  );
  return Math.min(Math.round(grown * (1 + spread / 10)), LONGEST_ASK_AGAIN_MS);
}

/** Counts `error`, a 429 `query` was answered with, once, and gives the read's run of refusals. */
function refusedTooMany(query: AnyQuery, error: unknown): Refusals {
  const before = refusedAsTooMany.get(query);
  if (
    before &&
    (typeof error !== "object" || error === null || counted.has(error))
  )
    return before;
  if (typeof error === "object" && error !== null) counted.add(error);
  const times = (before?.times ?? 0) + 1;
  const refusals = {
    since: before?.since ?? Date.now(),
    times,
    waitMs: busyWaitMs(
      tooManyRequests(error) ? error.retryAfterMs : undefined,
      times,
    ),
  };
  refusedAsTooMany.set(query, refusals);
  return refusals;
}

/**
 * The app's client. Every query's retry rule is its own, wrapped once here so that a read failing
 * while OpenBot Desktop can't reach the OpenBot it is connected to waits for it instead of failing
 * (`lib/desktop/connection-lost.ts`). Wrapped where options are resolved, so a query that turns its
 * retries off is held the same way.
 *
 * Being in no organization is an answer, not a failure: asking again at once says the same and only
 * holds the page back, so it is never retried. So is being held out until signing in through the
 * company (`heldOutBySso`), and a refusal that may mean the person left the organization
 * (`refusedInOrganization`), which reads their organizations instead. A 503 that says when to ask
 * again is not retried at once either: the screen shows its sentence, and the read is asked again
 * after the time it gave, and again after each refusal until it answers (`askAgainWhenTold`). Not
 * through `retry` and `retryDelay`: a read that is being retried keeps its failure to itself until
 * the last try (TanStack Query hands it over as `failureReason`, not `error`), and the screen would
 * say nothing about the hold while it waits. Said here rather than in one query's options, where it
 * would replace the retry rule this client was given.
 *
 * A 429 (too many requests from this person for now) is the opposite case: nothing is said about it.
 * Before this, a read refused 429 drew its "Couldn't load" in red, and a polling read asked again on
 * its own interval, however often it was refused, which kept the person over the limit. Now it is
 * retried through `retry` and `retryDelay`, which keeps the refusal to itself (`failureReason`): a
 * read with something to show keeps showing it, and one loading for the first time keeps loading. Each
 * try waits the Retry-After the last refusal gave, doubled for each refusal in a row, up to a minute
 * (`busyWaitMs`). TanStack Query asks nothing else of a read while its retry waits, so a polling read's
 * own interval waits too, and the interval is lengthened the same way while the read is refused
 * (`refetchInterval` below). Once answered, it polls as before. A read with nothing to show that is
 * still refused after {@link QUIET_WHILE_BUSY_MS} fails with the 429, which screens draw as the calm
 * sentence (lib/load-failure.tsx), and is asked again after each wait until it is answered.
 *
 * Two reads step outside that window. A read that turned its retries off (`retry: false`) and has
 * nothing to show fails with the 429 at once: it asked never to be asked again by itself, and a read
 * that waits on another (each answer taken from the deployment, lib/deployment/queries.ts) would
 * otherwise start a quiet window of its own after the one it waited on, and ask the server once per
 * answer. And a read others wait on (`READ_FOR_OTHERS`, lib/load-failure.tsx) is asked again quietly for as long as
 * it is refused, on one schedule, while each read waiting on it says OpenBot is busy in its own time.
 *
 * FOUND IN REVIEW, 1 JAN 2027: the 429 was checked before a read's own `retry`, so `retry: false` did
 * nothing for it. With the deployment read refused, the calm sentence came after about 60 seconds,
 * and after it each answer was asked again on its own, one request per answer at every step.
 */
/** The signal of each read's fetch under way, once its query function has read it (`fetchForAPress`). */
const fetchingWith = new WeakMap<object, AbortSignal>();
/** Reads a press waits on whose fetch under way has not read its signal yet. */
const pressWaits = new WeakSet<object>();

/**
 * A read a press waits on: `fetchQuery`, with this fetch in the press's own places (`FOR_A_PRESS`,
 * lib/request-lanes.ts), so it never waits behind the screen's reads. What is known and fresh is
 * answered at once, as `fetchQuery` answers it. Where the screen already asked for the same read and it
 * waits for a place, the press takes that fetch as its own: what it has waiting moves to the press's
 * places, and the two share one answer. The read's options, and every other fetch of it, keep their
 * lane.
 *
 * For what a send needs before it can leave (the facts a run is sent with), where the screen opening
 * beside it asks for dozens of reads.
 */
export function fetchForAPress<
  TQueryFnData,
  TError = DefaultError,
  TData = TQueryFnData,
  TQueryKey extends QueryKey = QueryKey,
>(
  client: QueryClient,
  options: FetchQueryOptions<TQueryFnData, TError, TData, TQueryKey>,
): Promise<TData> {
  const defaulted = client.defaultQueryOptions(
    options as QueryObserverOptions<
      TQueryFnData,
      TError,
      TData,
      TQueryFnData,
      TQueryKey
    >,
  );
  // As `fetchQuery`: a read a press waits on is not asked again on its own when it fails.
  if (defaulted.retry === undefined) defaulted.retry = false;
  const query = client.getQueryCache().build(client, defaulted);
  const staleTime =
    typeof defaulted.staleTime === "function"
      ? defaulted.staleTime(query)
      : defaulted.staleTime;
  if (!query.isStaleByTime(staleTime))
    return Promise.resolve(query.state.data as TData);
  if (query.state.fetchStatus !== "idle") {
    const under = fetchingWith.get(query);
    if (under) forThePress(under);
    else pressWaits.add(query);
  }
  // The lane rides with this one fetch (`fetchMeta`), as a resync's does (lib/live/resync.ts).
  const forPress = { meta: FOR_A_PRESS } as Parameters<typeof query.fetch>[1];
  return query.fetch(defaulted, forPress) as unknown as Promise<TData>;
}

export class OpenBotQueryClient extends QueryClient {
  override defaultQueryOptions<
    TQueryFnData = unknown,
    TError = DefaultError,
    TData = TQueryFnData,
    TQueryData = TQueryFnData,
    TQueryKey extends QueryKey = QueryKey,
    TPageParam = never,
  >(
    options:
      | QueryObserverOptions<
          TQueryFnData,
          TError,
          TData,
          TQueryData,
          TQueryKey,
          TPageParam
        >
      | DefaultedQueryObserverOptions<
          TQueryFnData,
          TError,
          TData,
          TQueryData,
          TQueryKey
        >,
  ): DefaultedQueryObserverOptions<
    TQueryFnData,
    TError,
    TData,
    TQueryData,
    TQueryKey
  > {
    if (options._defaulted)
      return options as DefaultedQueryObserverOptions<
        TQueryFnData,
        TError,
        TData,
        TQueryData,
        TQueryKey
      >;
    const resolved = super.defaultQueryOptions(options);
    const retry = resolved.retry ?? false;
    const retryDelay = resolved.retryDelay;
    const interval = resolved.refetchInterval;
    // The read these options are for, looked up when it is refused: the cache makes it after this.
    const cache = this.getQueryCache();
    const queryHash = resolved.queryHash;
    const read = (): AnyQuery | undefined =>
      queryHash === undefined
        ? undefined
        : (cache.get(queryHash) as AnyQuery | undefined);
    const queryFn = resolved.queryFn;
    /*
     * What this read shows goes out first, and what can wait after it (lib/request-lanes.ts): by its
     * options, or by the one fetch that says so (`fetchMeta`, as a resync's reads do, lib/live/resync.ts),
     * and a press's places by the one fetch a press waits on (`fetchForAPress`).
     */
    const readLane = laneOfRead(resolved.meta);
    const laneOfFetch = (): Lane => {
      const asked = laneOfRead(
        (read()?.state.fetchMeta as
          | Record<string, unknown>
          | null
          | undefined) ?? undefined,
      );
      return asked === "later" || asked === "act" ? asked : readLane;
    };
    const retries = retryWhileConnectionLost<TError>(
      this,
      (failureCount, error) => {
        if (tooManyRequests(error)) {
          const query = read();
          if (!query) return false;
          const { since } = refusedTooMany(query, error);
          // Others wait on it, each to say OpenBot is busy in its own time: it is never given up.
          if (readForOthers(resolved.meta)) return true;
          if (query.state.data !== undefined) return true;
          // A read that turned its retries off is never asked again by itself, not even quietly.
          if (retry === false) return false;
          return Date.now() - since < QUIET_WHILE_BUSY_MS;
        }
        if (
          notFound(error) ||
          inNoOrganization(error) ||
          heldOutBySso(error) ||
          suspendedHere(error) ||
          beingDeletedRefusal(error) ||
          refusedInOrganization(error) ||
          askAgainAfterMs(error) !== undefined
        )
          return false;
        if (typeof retry === "function") return retry(failureCount, error);
        if (typeof retry === "number") return failureCount < retry;
        return retry;
      },
      (failureCount, error) => {
        if (tooManyRequests(error)) {
          const query = read();
          return query
            ? refusedTooMany(query, error).waitMs
            : busyWaitMs(error.retryAfterMs, 1);
        }
        if (typeof retryDelay === "function")
          return retryDelay(failureCount, error);
        if (typeof retryDelay === "number") return retryDelay;
        // Query's own default, drawn at random up to its ceiling.
        return queryRetryDelayMs(failureCount);
      },
    );
    return {
      ...resolved,
      /*
       * A read cancelled on purpose is never reported as an error (`lib/cancelled-reads.ts`). A read
       * that can wait sends its requests in the `later` lane, by its signal and, for one that never
       * reads its signal, as it is asked (`lib/request-lanes.ts`).
       */
      ...(typeof queryFn === "function"
        ? {
            queryFn: (context: Parameters<typeof queryFn>[0]) => {
              const lane = laneOfFetch();
              const query = read();
              if (query) fetchingWith.delete(query);
              return askedIn(lane, () =>
                queryFn(
                  withLane(withCancellationNoted(context), lane, (signal) => {
                    if (!query) return;
                    fetchingWith.set(query, signal);
                    // A press came to wait on it before it had asked for anything.
                    if (pressWaits.delete(query)) forThePress(signal);
                  }),
                ),
              );
            },
          }
        : {}),
      /*
       * Nor asked again: a read given up (its screen closed, the page leaving) has nobody waiting for
       * it, and a request sent as the page goes fails at once (`lib/cancelled-reads.ts`). Before the
       * connection-lost rule, which would otherwise hold it for an OpenBot that never stopped answering.
       */
      retry: (failureCount: number, error: TError) =>
        !cancelledRead(error) && retries.retry(failureCount, error),
      retryDelay: retries.retryDelay,
      ...(interval === undefined || interval === false
        ? {}
        : {
            refetchInterval: (
              query: Query<TQueryFnData, TError, TQueryData, TQueryKey>,
            ) => {
              const every =
                typeof interval === "function" ? interval(query) : interval;
              if (every === undefined || every === false) return every;
              const refused = refusedAsTooMany.get(
                query as unknown as AnyQuery,
              );
              const failures = failedInARow.get(query);
              return Math.max(
                every,
                refused?.waitMs ?? 0,
                failures === undefined
                  ? 0
                  : equalJitter(failedReadWaitMs(failures)),
              );
            },
          }),
    };
  }

  /**
   * A read asked for in code (`fetchQuery`, and `prefetchQuery` and `fetchInfiniteQuery` through it)
   * is asked of the server unless its own options say how long an answer stands: the default
   * {@link SAME_SCREEN_MS} is for the parts of a screen that show a read, not for code that asks
   * for one to know what the server says now.
   */
  override fetchQuery<
    TQueryFnData,
    TError = DefaultError,
    TData = TQueryFnData,
    TQueryKey extends QueryKey = QueryKey,
    TPageParam = never,
  >(
    options: FetchQueryOptions<
      TQueryFnData,
      TError,
      TData,
      TQueryKey,
      TPageParam
    >,
  ): Promise<TData> {
    return super.fetchQuery(
      options.staleTime === undefined ? { ...options, staleTime: 0 } : options,
    );
  }

  /**
   * A refresh is over for whoever waits on it (a save's `onSuccess`, through `invalidateQueries`) once
   * each read it asked for has answered, failed, or been refused 429. A refused read goes on being
   * asked again by itself, quietly, as any read refused 429 is (`retry` above).
   *
   * A save that worked used to wait on that. Its `onSuccess` returns the refresh, a mutation stays
   * pending until its `onSuccess` is done, and a read refused 429 is retried after each Retry-After,
   * doubled, up to a minute: the button said "Saving…" all that time about a save that was done.
   * TanStack Query already lets go of a read that is paused (offline) the same way.
   */
  override refetchQueries<TTaggedQueryKey extends QueryKey = QueryKey>(
    filters?: RefetchQueryFilters<TTaggedQueryKey>,
    options?: RefetchOptions,
  ): Promise<void> {
    const refetched = super.refetchQueries(filters, options);
    const cache = this.getQueryCache();
    const reads = cache
      .findAll(filters)
      .filter((query) => !query.isDisabled() && !query.isStatic());
    return Promise.race([
      refetched,
      Promise.all(
        reads.map((query) => answeredOrRefusedTooMany(cache, query)),
      ).then(() => undefined),
    ]);
  }
}

/** Settles once `query` is no longer being fetched, or its fetch has been refused 429. */
function answeredOrRefusedTooMany(
  cache: QueryCache,
  query: Query,
): Promise<void> {
  const done = () =>
    query.state.fetchStatus !== "fetching" ||
    tooManyRequests(query.state.fetchFailureReason);
  if (done()) return Promise.resolve();
  return new Promise((resolve) => {
    const unsubscribe = cache.subscribe((event) => {
      if (event.query !== query || !done()) return;
      unsubscribe();
      resolve();
    });
  });
}

/**
 * A refusal for being held out or suspended, from any read or write while the app is open: it began since the page
 * loaded, and the app gives way to the held page at once (lib/auth/held-out.ts). In the server's own sentence.
 */
function holdOutWhenRefusedForIt(error: unknown): void {
  if (suspendedHere(error)) {
    holdOut(
      error instanceof Error ? error.message : SUSPENDED_NOW,
      "suspended",
    );
    return;
  }
  if (!heldOutBySso(error)) return;
  holdOut(error instanceof Error ? error.message : HELD_OUT_NOW);
}

/**
 * A refusal because the person's account is being deleted, from any read or write while the app is
 * open: the app gives way to the being-deleted page at once (lib/account-deletion/being-deleted.ts).
 */
function showBeingDeletedWhenRefusedForIt(error: unknown): void {
  if (beingDeletedRefusal(error)) showBeingDeleted();
}

/** The reads waiting to be asked again after a 503's or a 429's Retry-After: one wait each, never two. */
const askingAgain = new WeakSet<AnyQuery>();

/**
 * A read refused 503 with a Retry-After (an organization being moved, or its database out of reach,
 * `lib/load-failure.tsx`): asked again by itself after that long, and again after each refusal for as
 * long as the hold lasts, so the screen fills in within one Retry-After of OpenBot being back. Not
 * when the read is gone by then (the person works in another organization now) or nobody shows it
 * any more: the next screen that wants it asks for it afresh.
 *
 * It was asked again only once. A hold longer than one Retry-After (a database down for a few
 * minutes) left the screen saying the hold until the person reloaded.
 *
 * One read, one wait: a read refused again while its wait runs (a second screen asking for it)
 * waits the same wait, and the server is asked about it once per Retry-After at most.
 *
 * A read that failed with a 429 (refused for longer than {@link QUIET_WHILE_BUSY_MS} with nothing to
 * show) waits its run of refusals' wait, which grows with each one (`busyWaitMs`).
 */
function askAgainWhenTold(error: unknown, query: AnyQuery): void {
  const wait = tooManyRequests(error)
    ? refusedTooMany(query, error).waitMs
    : askAgainAfterMs(error);
  if (wait === undefined || askingAgain.has(query)) return;
  askingAgain.add(query);
  setTimeout(
    () => {
      askingAgain.delete(query);
      if (queryClient.getQueryCache().get(query.queryHash) !== query) return;
      // Answered meanwhile (Try again was pressed): nothing to ask.
      if (!query.isActive() || query.state.status !== "error") return;
      // Refused again, the cache's onError brings it back here for the next wait.
      void query.fetch().catch(() => undefined);
    },
    Math.min(Math.max(wait, SOONEST_ASK_AGAIN_MS), LONGEST_ASK_AGAIN_MS),
  );
}

/**
 * A refusal that may mean the person is no longer a member of the organization they work in: their
 * organizations are read again, which moves them to one they are still in when it is so
 * (lib/organizations/left.ts). Not for a read of that list itself, which would ask it again forever.
 */
function askWhetherStillMemberWhenRefused(
  error: unknown,
  queryKey: QueryKey | undefined,
): void {
  if (!refusedInOrganization(error)) return;
  // Members and sent invitations also start with "organizations". Either can be the first
  // request refused after an admin removes the person working in Settings.
  if (queryKey?.[0] === "organizations" && queryKey[1] === "mine") return;
  void askWhetherStillMember(queryClient);
}

/**
 * A refusal saying Bot admin isn't offered here (403 `BOT_ADMIN_OFF`), from any Bot admin read or
 * write: the server switched it off while the tab stayed open. Whether it is offered is read again, so
 * every Bot admin screen and link hides at once rather than at the next minute's read. Known by the
 * refusal's code, never its sentence. Not for that read itself, which never answers with it.
 */
function askAgainWhetherBotAdminWhenRefused(
  error: unknown,
  queryKey: QueryKey | undefined,
): void {
  if (
    typeof error !== "object" ||
    error === null ||
    (error as { code?: unknown }).code !== "BOT_ADMIN_OFF" ||
    (queryKey?.[0] === "deployment" && queryKey[1] === "bot-admin")
  )
    return;
  void queryClient.invalidateQueries({
    queryKey: deploymentKeys.botAdmin(currentOrganizationId()),
  });
}

export const queryClient = new OpenBotQueryClient({
  queryCache: new QueryCache({
    onError: (error, query) => {
      // A read given up (the page leaving) was refused nothing.
      if (cancelledRead(error)) return;
      failedInARow.set(query, (failedInARow.get(query) ?? 0) + 1);
      // A hold is the organization's that refused: another one's leaves the app open in this one.
      if (!askedElsewhere(query.meta, currentOrganizationId()))
        holdOutWhenRefusedForIt(error);
      showBeingDeletedWhenRefusedForIt(error);
      askAgainWhenTold(error, query);
      askWhetherStillMemberWhenRefused(error, query.queryKey);
      askAgainWhetherBotAdminWhenRefused(error, query.queryKey);
    },
    // Answered: a later 429 starts a new run of refusals, waited from its own Retry-After.
    onSuccess: (_data, query) => {
      refusedAsTooMany.delete(query);
      failedInARow.delete(query);
    },
  }),
  mutationCache: new MutationCache({
    onError: (error) => {
      if (cancelledRead(error)) return;
      holdOutWhenRefusedForIt(error);
      showBeingDeletedWhenRefusedForIt(error);
      askWhetherStillMemberWhenRefused(error, undefined);
      askAgainWhetherBotAdminWhenRefused(error, undefined);
    },
  }),
  defaultOptions: {
    queries: {
      staleTime: SAME_SCREEN_MS,
      retry: 1,
      retryOnMount: askFailedReadOnMount,
      refetchOnWindowFocus: false,
      queryKeyHashFn: organizationScopedHash,
    },
  },
});

holdReadsWhileConnectionLost(queryClient, askWhetherOpenBotAnswers);

/**
 * The client on the page, where TanStack Query's devtools extension looks for it
 * (`window.__TANSTACK_QUERY_CLIENT__`). The browser tests read it too: a screen is measured only once
 * no read is on its way, a retry's wait included (app/tests/page-still.ts). It holds nothing a script
 * on the page couldn't already ask the API for.
 */
if (typeof window !== "undefined")
  (
    window as { __TANSTACK_QUERY_CLIENT__?: QueryClient }
  ).__TANSTACK_QUERY_CLIENT__ = queryClient;

/**
 * Moving from one organization to another drops everything the app held for the one left, in
 * flight or answered, so a screen can only be drawn from what the new one answers. Becoming known
 * for the first time drops nothing.
 */
onOrganizationChange((next, previous) => {
  // A hold is the organization's that found it: working in another, nothing holds the person out.
  releaseHold();
  if (next === undefined || previous === undefined) return;
  const left = {
    predicate: (query: { queryKey: QueryKey }) =>
      belongsToOrganization(query.queryKey),
  };
  void queryClient.cancelQueries(left);
  queryClient.removeQueries(left);
});
