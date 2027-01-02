import { equalJitter, fullJitter } from "@openbot/shared/retry-wait";
import {
  onlineManager,
  type Query,
  type QueryClient,
  useQuery,
} from "@tanstack/react-query";
import { useEffect, useRef, useSyncExternalStore } from "react";
import {
  type DesktopConnection,
  desktopConnectionQueryOptions,
  desktopKeys,
} from "./queries";
import {
  openbotUnreachable,
  setReachabilityCheck,
  subscribeReachability,
} from "./reachability";
import { desktopShell } from "./shell";

/**
 * The connection line's moment: this page can't reach the OpenBot it shows. In a browser, the
 * browser is offline, or OpenBot did not answer (`reachability.ts`): the network dropped, or a
 * captive portal or a proxy answered in its place. Inside OpenBot Desktop connected to an OpenBot
 * that runs somewhere else, that OpenBot did not answer the desktop app's relay. While it lasts the
 * line says why, once, and the screens wait for OpenBot instead of each saying in red that its own
 * read failed. The person stays signed in all the while: only OpenBot saying so signs them out
 * (`lib/auth/signed-out.ts`).
 *
 * HOW THE SCREENS WAIT. To TanStack Query this is being offline, and Query already knows how to be
 * offline: a read that would go out is paused, a read that failed is retried once the client is back
 * online, and every read on screen is asked again then (`refetchOnReconnect`). So while the
 * connection is lost the client is offline (`holdReadsWhileConnectionLost`), and a read that fails
 * because of it is retried rather than failed (`retryWhileConnectionLost`). A section is never told
 * its read failed for a cause the line already names; it keeps what it had, or waits as it does
 * while loading, and fills in by itself when OpenBot answers. Writes wait the same way, and go out
 * then. The signed-in gate's first load waits too (`routes/_authed.tsx`), under the line.
 *
 * HOW IT ENDS. While the line shows, OpenBot is asked now and then, backing off, and the line clears
 * on the first answer. A browser coming back online asks at once.
 *
 * Not in a local Desktop: OpenBot runs on the same computer, which has its own status, and every
 * section still says its own read failed.
 */

/**
 * The first check after the line appears, then twice as long each time, up to a minute. Each wait is
 * at least half of that and the rest at random (`equalJitter`).
 */
const FIRST_CHECK_MS = 5_000;
const LONGEST_CHECK_MS = 60_000;

/** Whether this page is in a plain browser, with no OpenBot Desktop around it. */
function inBrowser(): boolean {
  return desktopShell() === null;
}

/** Whether the browser says it is offline. */
function browserOffline(): boolean {
  return typeof navigator !== "undefined" && navigator.onLine === false;
}

/**
 * The address of the OpenBot the line names: the page's own in a browser, the one this window is
 * connected to in OpenBot Desktop, or null in a local Desktop, which has no line.
 */
function lineAddress(client: QueryClient): string | null {
  if (inBrowser())
    return typeof window === "undefined" ? null : window.location.origin;
  const connection = client.getQueryData<DesktopConnection>(
    desktopKeys.connection,
  );
  return connection?.mode === "connected" ? connection.address : null;
}

/** True while the connection line shows: offline, or the OpenBot this page shows did not answer. */
export function connectionLost(client: QueryClient): boolean {
  return (
    lineAddress(client) !== null && (openbotUnreachable() || browserOffline())
  );
}

/** Hears the reachability and the browser going on and offline, for `useSyncExternalStore`. */
function subscribeLine(listener: () => void): () => void {
  const off = subscribeReachability(listener);
  if (typeof window === "undefined") return off;
  window.addEventListener("online", listener);
  window.addEventListener("offline", listener);
  return () => {
    off();
    window.removeEventListener("online", listener);
    window.removeEventListener("offline", listener);
  };
}

/**
 * The connection line's state for a component: whether it shows now, the address of the OpenBot it
 * names, and whether the browser says it is offline.
 */
export function useConnectionLost(): {
  lost: boolean;
  address: string | null;
  offline: boolean;
} {
  const connection = useQuery(desktopConnectionQueryOptions());
  const unreachable = useSyncExternalStore(
    subscribeLine,
    openbotUnreachable,
    () => false,
  );
  const offline = useSyncExternalStore(
    subscribeLine,
    browserOffline,
    () => false,
  );
  const address = inBrowser()
    ? typeof window === "undefined"
      ? null
      : window.location.origin
    : connection.data?.mode === "connected"
      ? connection.data.address
      : null;
  return {
    lost: address !== null && (unreachable || offline),
    address,
    offline,
  };
}

const reconnected = new Set<() => void>();

/**
 * Called each time OpenBot answers again after the line showed. For what Query does not hold: a
 * conversation's transcript, which the conversation reads itself.
 */
export function useReconnected(listener: () => void): void {
  const latest = useRef(listener);
  latest.current = listener;
  useEffect(() => {
    const call = () => latest.current();
    reconnected.add(call);
    return () => {
      reconnected.delete(call);
    };
  }, []);
}

/**
 * A query's retry rule, kept, with one exception: a read that failed while the connection is lost is
 * retried at once, which waits for the client to be online again before it goes out.
 */
export function retryWhileConnectionLost<TError>(
  client: QueryClient,
  retry: boolean | number | ((failureCount: number, error: TError) => boolean),
  retryDelay:
    | number
    | ((failureCount: number, error: TError) => number)
    | undefined,
): {
  retry: (failureCount: number, error: TError) => boolean;
  retryDelay: (failureCount: number, error: TError) => number;
} {
  return {
    retry: (failureCount, error) => {
      if (connectionLost(client)) return true;
      if (typeof retry === "function") return retry(failureCount, error);
      if (typeof retry === "number") return failureCount < retry;
      return retry;
    },
    retryDelay: (failureCount, error) => {
      if (connectionLost(client)) return 0;
      if (typeof retryDelay === "function")
        return retryDelay(failureCount, error);
      if (typeof retryDelay === "number") return retryDelay;
      return queryRetryDelayMs(failureCount);
    },
  };
}

/**
 * How long a failed read waits before it is tried again, when its query names no wait of its own:
 * TanStack Query's own doubling from a second up to 30, but drawn at random up to that ceiling
 * (`fullJitter`). Query's default waits exactly 1, 2, 4 s, so every tab a deploy cut off asked
 * again in the same second; drawn at random, they come back spread over the wait.
 */
export function queryRetryDelayMs(
  failureCount: number,
  random: number = Math.random(),
): number {
  return fullJitter(Math.min(1000 * 2 ** failureCount, 30_000), random);
}

/**
 * Settles once the connection is back: at once when it isn't lost, else when OpenBot answers again.
 * For what waits on OpenBot outside a query: the signed-in gate asking again who is signed in.
 */
export function whenConnectionBack(): Promise<void> {
  return new Promise((resolve) => {
    if (onlineManager.isOnline()) {
      resolve();
      return;
    }
    const off = onlineManager.subscribe((online) => {
      if (!online) return;
      off();
      resolve();
    });
  });
}

/** A read of OpenBot's that failed and still says so. */
function failed(query: Query): boolean {
  return (
    query.state.status === "error" && query.queryKey[0] !== desktopKeys.all[0]
  );
}

function isConnectionQuery(query: Query): boolean {
  const [scope, name] = desktopKeys.connection;
  return query.queryKey[0] === scope && query.queryKey[1] === name;
}

/**
 * Makes the client offline while the connection is lost, and online again when OpenBot answers.
 * Called once, for the app's one client, with how to ask OpenBot whether it answers (the cheapest
 * question it answers, `askWhetherOpenBotAnswers`), whose answer clears the line.
 *
 * When the line appears, a read that had already failed is put back to waiting, so no section's
 * error is left under it. While it shows, OpenBot is asked after five seconds, then twice as long
 * each time, up to a minute; a browser that comes back online asks at once. When it clears, the
 * client is online again, which retries what was waiting and asks again for every read on screen;
 * a read that still says it failed is asked again too, so no section keeps an error from while
 * OpenBot was away.
 *
 * The desktop app's own commands are answered on this computer, so they never wait.
 */
export function holdReadsWhileConnectionLost(
  client: QueryClient,
  askWhetherOpenBotAnswers: () => Promise<void> = async () => undefined,
): void {
  client.setQueryDefaults(desktopKeys.all, { networkMode: "always" });
  // A request with no answer asks this before the line shows (`reachability.ts` `noteNoAnswer`).
  setReachabilityCheck(askWhetherOpenBotAnswers);
  if (desktopShell() !== null)
    void client.prefetchQuery(desktopConnectionQueryOptions());

  onlineManager.setEventListener((setOnline) => {
    if (typeof window === "undefined") return;
    let lost = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let wait = FIRST_CHECK_MS;
    let asking = false;

    const ask = async () => {
      if (asking) return;
      asking = true;
      try {
        await askWhetherOpenBotAnswers();
      } finally {
        asking = false;
      }
    };
    const stopChecking = () => {
      clearTimeout(timer);
      timer = undefined;
      wait = FIRST_CHECK_MS;
    };
    const checkLater = () => {
      clearTimeout(timer);
      // Half the doubling wait, the rest at random: every client of a server that went down asks.
      timer = setTimeout(async () => {
        timer = undefined;
        // An offline browser has nothing to ask with; its coming back online asks.
        if (!browserOffline() && openbotUnreachable()) await ask();
        if (!lost) return;
        wait = Math.min(wait * 2, LONGEST_CHECK_MS);
        checkLater();
      }, equalJitter(wait));
    };

    const update = () => {
      const was = lost;
      lost = connectionLost(client);
      setOnline(!lost && !browserOffline());
      if (lost && !was) {
        /*
         * Asked again now, which waits for OpenBot (the client is offline): a read with nothing to
         * show waits as it does while loading, its failure put away, and one with an answer keeps
         * it on screen. Never reset: that drops what a read holds and that it was ever settled, so
         * every list gated on it (lib/settled-read.ts) emptied under the line. SEEN ON STAGING:
         * the Bot rail, the Subthreads and the Routines lists went blank while one read failed.
         */
        void client
          .refetchQueries(
            { predicate: failed, type: "active" },
            { cancelRefetch: false },
          )
          .catch(() => undefined);
        checkLater();
      }
      if (!lost && was) {
        stopChecking();
        void client.invalidateQueries({ predicate: failed });
        for (const listener of reconnected) listener();
      }
    };
    const online = () => {
      update();
      // Back online, but OpenBot is not known to answer yet: ask it now, not at the next check.
      if (lost && openbotUnreachable()) void ask();
    };
    window.addEventListener("online", online, false);
    window.addEventListener("offline", update, false);
    const offReachability = subscribeReachability(update);
    const offCache = client.getQueryCache().subscribe((event) => {
      if (isConnectionQuery(event.query)) update();
    });
    return () => {
      stopChecking();
      window.removeEventListener("online", online);
      window.removeEventListener("offline", update);
      offReachability();
      offCache();
    };
  });
}
