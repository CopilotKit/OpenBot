import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { waitAfterFailure } from "@/lib/failure-wait";
import { deploymentCapabilitiesQueryOptions } from "./queries";

/** The wait after the first failed read, doubled after each failure in a row (`failure-wait.ts`). */
const FIRST_WAIT_MS = 1_000;

/**
 * What the server can do, read again by itself after a failure until it is in.
 *
 * WHY. The signed-in gate reads it before the app is drawn and goes on without it when the read fails
 * (routes/_authed.tsx), and nothing asked again: the query client reads nothing again when the window
 * is looked at, and the answer is never stale once in. So one 503 or 429 at load left the visit
 * without it, and every turn after drew with CopilotKit's own design guidance instead of OpenBot's,
 * or with no generated interface at all (tests/generative-ui-every-turn.test.tsx).
 *
 * Asked again on the one rule for a failed read (`failure-wait.ts`): each failure in a row doubles
 * the wait, drawn at random, never sooner than the server's Retry-After, up to a minute; and not
 * again on a timer when asking again can't change the answer (a 4xx other than 408 and 429). Each
 * try is one read: the query's own `retry: false` stands, so the gate never waits on these.
 *
 * For the one place that holds it for the whole signed-in app, CopilotKit's provider
 * (lib/copilot/provider.tsx); every other page reads the same answer from the cache.
 */
export function useDeploymentCapabilities() {
  const query = useQuery(deploymentCapabilitiesQueryOptions());
  const { status, isFetching, error, errorUpdatedAt, refetch } = query;
  /** Failures in a row, and the last one counted, so a render of the same failure counts once. */
  const failures = useRef({ count: 0, counted: 0 });
  // planned retry: the read's own, each wait doubled (tests/gate-reads-settled.test.ts).
  useEffect(() => {
    /*
     * Only an answer ends the run of failures. Asked again with nothing to show, the read is
     * `pending` until the request settles (lib/settled-read.ts): counted as an answer, every wait was
     * the first, and the read was asked about every second for as long as it failed.
     */
    if (status === "success") {
      failures.current = { count: 0, counted: 0 };
      return;
    }
    if (status !== "error" || isFetching) return;
    if (failures.current.counted !== errorUpdatedAt)
      failures.current = {
        count: failures.current.count + 1,
        counted: errorUpdatedAt,
      };
    const wait = waitAfterFailure(error, failures.current.count, FIRST_WAIT_MS);
    if (wait === null) return;
    const timer = setTimeout(() => void refetch(), wait);
    return () => clearTimeout(timer);
  }, [status, isFetching, error, errorUpdatedAt, refetch]);
  return query;
}
