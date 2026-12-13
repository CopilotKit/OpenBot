import type {
  RecorderConnectionsResponse,
  RecordingsPage,
} from "@openbot/shared/recorder-api";
import { infiniteQueryOptions, queryOptions } from "@tanstack/react-query";
import {
  listRecorderConnections,
  listRecordings,
} from "@/lib/api/generated/recorder/recorder";
import { organizationId } from "@/lib/api/request";
import { askConnectWait, type ConnectWait } from "./bridge";

export const recorderKeys = {
  all: ["recorder"] as const,
  connections: () => ["recorder", "connections"] as const,
  recordings: () => ["recorder", "recordings"] as const,
  /** The Recorder in the browser OpenBot is open in. Asked of the browser, never of the server. */
  here: () => ["recorder", "here"] as const,
  /** Where one connect, by when it started, has got to on the Recorder's Connect page. Asked of the browser too. */
  connectWait: (id: string, since: number) =>
    ["recorder", "connect-wait", { id, since }] as const,
};

/**
 * How often Settings, Browsers asks again while it is open, as the other settings screens do: so a browser that starts
 * or stops recording, connects or is disconnected shows without a reload.
 */
export const CONNECTIONS_POLL_MS = 10_000;

/**
 * The browsers connected for this person, and the extension ids this OpenBot trusts.
 *
 * `awaiting` polls every 2 s while a "Connect this browser" request waits for the person to confirm
 * it in the Recorder's own tab; `listed`, every {@link CONNECTIONS_POLL_MS} while the list is on screen.
 */
export const recorderConnectionsQueryOptions = (options?: {
  awaiting?: boolean;
  listed?: boolean;
}) =>
  queryOptions({
    queryKey: recorderKeys.connections(),
    // The whole list, as the screen shows it: every page, read to the end. A repeated cursor ends it
    // too, since a server handing back the cursor it was given would never end the list.
    queryFn: async (): Promise<RecorderConnectionsResponse> => {
      const answer: RecorderConnectionsResponse = {
        connections: [],
        extensionIds: [],
      };
      const seen = new Set<string>();
      let cursor: string | undefined;
      do {
        const page = await listRecorderConnections(
          organizationId(),
          "me",
          { limit: 100, ...(cursor ? { cursor } : {}) },
          { fallback: "Couldn't load your connected browsers." },
        );
        answer.connections.push(...page.recorderConnections);
        // Every page says which Recorders this OpenBot trusts; they are the same on each.
        answer.extensionIds = page.extensionIds;
        if (cursor) seen.add(cursor);
        cursor = page.nextCursor ?? undefined;
      } while (cursor && !seen.has(cursor));
      return answer;
    },
    refetchInterval: options?.awaiting
      ? 2000
      : options?.listed
        ? CONNECTIONS_POLL_MS
        : false,
  });

/** How often a page waiting on the Recorder's Connect page asks where its connect has got to. */
const CONNECT_WAIT_POLL_MS = 1000;

/**
 * Where the connect this page started at `since` has got to on the Recorder `id`'s Connect page (`askConnectWait`):
 * asked every second while the page waits, and again the moment the person comes back to this tab, which is when they
 * will have pressed Cancel there or closed it, so the page says so at once rather than when the request runs out. Keyed
 * by when the connect started, so what was said of an earlier one is never read for the next.
 */
export const recorderConnectWaitQueryOptions = (id: string, since: number) =>
  queryOptions({
    queryKey: recorderKeys.connectWait(id, since),
    queryFn: (): Promise<ConnectWait> => askConnectWait(id),
    refetchInterval: CONNECT_WAIT_POLL_MS,
    // Asking costs no request, unlike the app's server reads (query-client.ts).
    refetchOnWindowFocus: true,
  });

/** How often the list of recordings asks again while one of them is still sending. */
export const RECORDINGS_POLL_MS = 10_000;

/**
 * The person's own recordings, newest first, a page at a time. The pages are kept as they came, not flattened: the
 * last one fetched carries `unavailable` when Intelligence could not list it (a later page keeps its cursor, so Show
 * more retries it), which a flat list of rows would lose.
 *
 * Asked again every {@link RECORDINGS_POLL_MS} while any loaded row is still sending, so it turns into its final state,
 * and while `waiting` (a stopped recording that has no row yet because it has not reached the back end, such as one the
 * Recorder holds and sends again later), so it shows up when it lands. Also when the person comes back to the tab,
 * which is how a recording finished elsewhere shows up.
 */
export const recordingsQueryOptions = (options?: { waiting?: boolean }) =>
  infiniteQueryOptions({
    queryKey: recorderKeys.recordings(),
    initialPageParam: "",
    queryFn: ({ pageParam }): Promise<RecordingsPage> =>
      listRecordings(
        organizationId(),
        "me",
        pageParam ? { cursor: pageParam } : undefined,
        { fallback: "Couldn't load your recordings. Try again in a moment." },
      ),
    getNextPageParam: (page: RecordingsPage) => page.nextCursor ?? undefined,
    staleTime: 10_000,
    refetchInterval: (query) =>
      options?.waiting ||
      query.state.data?.pages.some((page) =>
        page.recordings.some((row) => row.ended === "sending"),
      )
        ? RECORDINGS_POLL_MS
        : false,
    refetchOnWindowFocus: true,
  });
