import {
  hashKey,
  type ManagedTimerId,
  partialMatchKey,
  type QueryClient,
  type QueryKey,
  timeoutManager,
} from "@tanstack/react-query";
import { inBackground } from "@/lib/in-background";

/**
 * How long a run of writes stays open after its last write settles: a write that settles inside it
 * is read again with the rest, once, when it closes. Long enough for a person's next press down a
 * list (about a second apart, measured in a real browser), and for the server's gathering of its
 * `dataChanged` hints (at most one a second on a connection), so the hint a press causes lands
 * inside it and is answered by the run's read. What a later press changed is drawn at once meanwhile
 * (lib/optimistic.ts), so the wait is not seen.
 */
export const SETTLED_QUIET_MS = 2_000;

/**
 * The longest a run of writes holds a hint back, from its first write. Past it, a hint is read at
 * once, and any it held is read then, even while a write of the run is still out: a save that never
 * answers never hides anybody else's change for longer.
 */
export const SETTLED_LONGEST_MS = 10_000;

/**
 * One run of writes with the same `among` key: the reads they read again, and the reads a hint
 * asked for that the run answers instead. Writes with another key run on their own, so a write on
 * one screen never holds up another's.
 */
type Run = {
  among: QueryKey;
  /** What to read again, by key. */
  keys: Map<string, QueryKey>;
  /** The reads a hint named since the run last read, by key: read when the run closes. */
  held: Map<string, QueryKey>;
  /** The run has read its lists again once, when its first write settled. */
  read: boolean;
  /** A write settled since the run last read: its lists are read again when the run closes. */
  owed: boolean;
  /**
   * A read that is read at once (the run's first, or a refusal's) came while another write of the
   * run was out: it is read as the last of them settles.
   */
  due: boolean;
  quiet?: ManagedTimerId;
  longest?: ManagedTimerId;
  /** The run has gone on longer than it may: it holds no hint. */
  overdue: boolean;
};

/** Each client's runs of writes, by `among`, while one is out or settled within the window. */
const runs = new WeakMap<QueryClient, Map<string, Run>>();

function runsOf(queryClient: QueryClient): Map<string, Run> {
  let byAmong = runs.get(queryClient);
  if (!byAmong) {
    const started = new Map<string, Run>();
    byAmong = started;
    runs.set(queryClient, started);
    // A run ends with its writes: once the client has none of them left (cleared, as on signing
    // out), the next write starts a run of its own and reads at once.
    const mutations = queryClient.getMutationCache();
    mutations.subscribe((event) => {
      if (event.type !== "removed") return;
      queueMicrotask(() => {
        for (const [id, run] of started)
          if (mutations.findAll({ mutationKey: run.among }).length === 0) {
            if (run.quiet !== undefined) timeoutManager.clearTimeout(run.quiet);
            if (run.longest !== undefined)
              timeoutManager.clearTimeout(run.longest);
            started.delete(id);
          }
      });
    });
  }
  return byAmong;
}

function runOf(
  queryClient: QueryClient,
  among: QueryKey,
  keys: readonly QueryKey[],
): Run {
  const byAmong = runsOf(queryClient);
  const id = hashKey(among);
  let run = byAmong.get(id);
  if (!run) {
    const started: Run = {
      among,
      keys: new Map(),
      held: new Map(),
      read: false,
      owed: false,
      due: false,
      overdue: false,
    };
    started.longest = timeoutManager.setTimeout(() => {
      started.longest = undefined;
      started.overdue = true;
      // What it held back is read now, whether or not a write is still out.
      readHeld(queryClient, started);
    }, SETTLED_LONGEST_MS);
    byAmong.set(id, started);
    run = started;
  }
  for (const key of keys) run.keys.set(hashKey(key), key);
  return run;
}

/** Read every list the run's writes change again, which answers every hint it held. */
function readLists(queryClient: QueryClient, run: Run): void {
  run.read = true;
  run.owed = false;
  run.due = false;
  run.held.clear();
  inBackground(
    ...[...run.keys.values()].map((queryKey) =>
      queryClient.invalidateQueries({ queryKey }),
    ),
  );
}

/** Read what hints asked for while the run held them, and nothing else. */
function readHeld(queryClient: QueryClient, run: Run): void {
  const held = [...run.held.values()];
  run.held.clear();
  inBackground(
    ...held.map((queryKey) =>
      queryClient.invalidateQueries(
        { queryKey, exact: true },
        { cancelRefetch: false },
      ),
    ),
  );
}

/** The run's window is up: read what it still owes, unless a write of it is still out. */
function close(queryClient: QueryClient, run: Run): void {
  const byAmong = runsOf(queryClient);
  const id = hashKey(run.among);
  if (byAmong.get(id) !== run) return;
  run.quiet = undefined;
  // A write of the run is still out: its own settling reads after it, or it would be drawn over.
  if (queryClient.isMutating({ mutationKey: run.among }) > 0) return;
  if (run.longest !== undefined) timeoutManager.clearTimeout(run.longest);
  byAmong.delete(id);
  // `due` too: writes that settle in the same moment each count the other as still out.
  if (run.owed || run.due) readLists(queryClient, run);
  else readHeld(queryClient, run);
}

/**
 * A write of `among` is on its way, and `keys` are read again once it is settled
 * ({@link refreshWhenSettled}). Called as it starts, so a `dataChanged` hint the server sends for
 * it before its answer arrives is answered by that read ({@link hintHeld}).
 */
export function expectRefresh(
  queryClient: QueryClient,
  among: QueryKey,
  keys: readonly QueryKey[],
): void {
  runOf(queryClient, among, keys);
}

/**
 * A write settled, either way: read `keys` again behind the screen. The first write of a run, and
 * any write the server refused, is read again as it settles, as every write was before (TanStack
 * Query, "Optimistic Updates": always refetch after error or success,
 * https://tanstack.com/query/latest/docs/framework/react/guides/optimistic-updates), once no other
 * write of the run is out: with one out, as the last of them settles (TkDodo, "Concurrent Optimistic
 * Updates in React Query", https://tkdodo.eu/blog/concurrent-optimistic-updates-in-react-query: a
 * read that lands without a press still saving turns that switch back). A write that settles while
 * the run is still open, within {@link SETTLED_QUIET_MS} of the one before, is read again with the
 * rest of the run, once, when it closes and no write of it is still out.
 *
 * So one switch reads its lists once, at once, and switches pressed one after another read each list
 * twice however many there are: after the first, and after the last. Read after every press, with the
 * server's hint for each read again too, a person going down a Bot's skills read its grants again
 * and again. What the screen shows meanwhile is each press, drawn at once and kept once the server
 * took it (lib/optimistic.ts), so waiting for the last changes nothing a person sees.
 */
export function refreshWhenSettled(
  queryClient: QueryClient,
  among: QueryKey,
  keys: readonly QueryKey[],
  refused = false,
): void {
  const run = runOf(queryClient, among, keys);
  if (refused || !run.read || run.due) {
    // This write is still counted while it settles, so 1 means no other of the run is out. With
    // another out, the read waits for the last of them to settle, or it would land without it.
    if (queryClient.isMutating({ mutationKey: among }) <= 1)
      readLists(queryClient, run);
    else run.due = true;
  } else run.owed = true;
  if (run.quiet !== undefined) timeoutManager.clearTimeout(run.quiet);
  run.quiet = timeoutManager.setTimeout(
    () => close(queryClient, run),
    SETTLED_QUIET_MS,
  );
}

/**
 * Whether a `dataChanged` hint's read at `queryKey` is left to a run of this tab's own writes that
 * will read it again, and so is not read now. The run reads it after the hint came, with its lists
 * or on its own when it closes, so it shows whatever the hint was about, this tab's write or
 * anybody else's change. A run past {@link SETTLED_LONGEST_MS} holds nothing.
 */
export function hintHeld(
  queryClient: QueryClient,
  queryKey: QueryKey,
): boolean {
  for (const run of runsOf(queryClient).values()) {
    if (run.overdue) continue;
    for (const key of run.keys.values())
      if (partialMatchKey(queryKey, key)) {
        run.held.set(hashKey(queryKey), queryKey);
        return true;
      }
  }
  return false;
}
