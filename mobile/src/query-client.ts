/**
 * What the phone holds of OpenBot's answers, shared by every screen: one copy of each, read once however many screens
 * show it, and read again only when something says it changed. Nothing here reads on a timer.
 *
 * What says so: the conversation events socket (./live-updates.ts), which names what changed as it happens; the
 * person's own changes, which read again what they touched; a pull; and a screen whose data no event covers, when it
 * comes into view (./use-focus-refresh.ts). Every key starts with the kind of data it holds, which is how an event
 * finds what to read again (./queries.ts).
 *
 * It imports nothing from the phone, so it can be tested without one.
 */
import { QueryClient, type QueryKey } from "@tanstack/react-query";

/** An answer younger than this is shown as it is when a screen opens on it again; an older one is read again too. */
const FRESH_MS = 30_000;
/** How long an answer nothing shows is kept, so going back to a screen shows it at once. */
const KEPT_MS = 30 * 60_000;

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: FRESH_MS,
      gcTime: KEPT_MS,
      // Once more, then the screen says what failed and a pull tries again.
      retry: 1,
      // The socket says when to read again; coming back to the app opens it again, and it reads everything then.
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
    },
    mutations: { retry: false },
  },
});

/**
 * Read again what the keys starting with `prefix` hold, for the screens that show it now; what no screen shows is read
 * when one does. Changes that come close together are read once: each read starts over when another change arrives,
 * so the answer is never older than the last change.
 */
export function readAgain(...prefixes: QueryKey[]): void {
  for (const prefix of prefixes) waiting.set(JSON.stringify(prefix), prefix);
  if (!flush) flush = setTimeout(readWaiting, COALESCE_MS);
}

/** Changes this close together are read as one. */
const COALESCE_MS = 250;
const waiting = new Map<string, QueryKey>();
let flush: ReturnType<typeof setTimeout> | undefined;
function readWaiting() {
  flush = undefined;
  const prefixes = [...waiting.values()];
  waiting.clear();
  for (const queryKey of prefixes)
    void queryClient.invalidateQueries({ queryKey });
}

/**
 * Read again everything read before `since` (ms since the epoch): what the screens show may have changed while nobody
 * was saying so, as while the socket was closed. What was read after it is as fresh as the socket, and so is a read
 * already on its way, unless `evenUnderway`: then that one starts over too.
 */
export function readAllAgain({
  since = Date.now(),
  evenUnderway = false,
}: {
  since?: number;
  evenUnderway?: boolean;
} = {}): void {
  void queryClient.invalidateQueries({
    predicate: (query) =>
      (evenUnderway || query.state.fetchStatus !== "fetching") &&
      (query.state.status === "error" || query.state.dataUpdatedAt < since),
  });
}

/**
 * The person now works in another organization: nothing held is theirs to show there. Every answer goes, a read still
 * on its way is dropped, and the screens read again in the new one.
 */
export async function forgetOrganization(): Promise<void> {
  await queryClient.cancelQueries();
  await queryClient.resetQueries();
}

/** Somebody else, or nobody, is signed in now: nothing held is theirs. */
export function forgetEverything(): void {
  queryClient.clear();
}
