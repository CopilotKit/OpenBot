import { pollJitter } from "@openbot/shared/retry-wait";
import {
  mutationOptions,
  type QueryClient,
  queryOptions,
} from "@tanstack/react-query";
import {
  createHostAccessGrant,
  deleteHostAccessGrant,
  getHostAccess,
  stopHostAccess,
} from "@/lib/api/generated/host-access/host-access";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import { inBackground } from "@/lib/in-background";
import { HINT_FALLBACK_MS, hintsSent } from "@/lib/live/hinted";

/** Folder access is a person's own: the API answers it for the person asking, as `me`. */
const ME = "me";

export type HostFolderGrant = {
  id: string;
  botId: string;
  actorId: string;
  displayName: string;
  revoked?: boolean;
  ownerName?: string;
  ownerEmail?: string;
};

export type HostAccessPendingOperation = {
  operationId: string;
  kind?:
    | "choose_folder"
    | "list_files"
    | "read_file"
    | "write_file"
    | "run_command"
    | "cancel"
    | "stop";
  botId: string;
  actorId?: string;
  displayName?: string;
  writable?: boolean;
  ownerName?: string;
  ownerEmail?: string;
  status?: "pending" | "approved" | "refused";
};

export type HostAccessStatus = {
  connected: boolean;
  /**
   * Whether this OpenBot runs in OpenBot Desktop, the only thing that can open folders on this
   * computer. Absent from a server that predates it, which is read as yes.
   */
  desktop?: boolean;
  grants: HostFolderGrant[];
  pending: HostAccessPendingOperation[];
};

export const hostAccessKeys = {
  all: ["host-access"] as const,
  status: () => ["host-access", "status"] as const,
};

function invalidateHostAccess(queryClient: QueryClient) {
  return queryClient.invalidateQueries({ queryKey: hostAccessKeys.all });
}

/** The folders read again behind the screen: the write is done when the server answers. */
const refreshHostAccess = (queryClient: QueryClient) =>
  inBackground(invalidateHostAccess(queryClient));

/**
 * The folders with one grant as the server just left it. The read is polled, so one already on its
 * way is dropped first: it was asked before the write and would draw the folder as it was.
 */
async function withGrants(
  queryClient: QueryClient,
  change: (grants: HostFolderGrant[]) => HostFolderGrant[],
) {
  await queryClient.cancelQueries({ queryKey: hostAccessKeys.status() });
  queryClient.setQueryData<HostAccessStatus>(
    hostAccessKeys.status(),
    (status) => status && { ...status, grants: change(status.grants) },
  );
}

/** Every request for a folder, so each Bot's row can tell its own from another's. */
export const requestHostFolderGrantMutationKey = [
  ...hostAccessKeys.all,
  "grant",
] as const;
/** Every revoke of one folder, so each folder can tell its own revoke from another's. */
export const revokeHostFolderGrantMutationKey = [
  ...hostAccessKeys.all,
  "revoke",
] as const;

/**
 * From a server that sends no word of a change to folder access: how often it is read while something
 * waits on it (a folder being chosen, a file read), and on a screen that draws what a Bot asks for
 * (`showsAsks`), so a new ask shows within this.
 */
export const MOVING_MS = 2_000;
/** From such a server, how often while nothing waits, where no screen draws the asks. */
export const IDLE_MS = 15_000;
/**
 * From a server that says when folder access changes, how often it is read anyway, in case a word was
 * lost: about once a minute, drawn once for this tab (`pollJitter`), so tabs opened together drift
 * apart rather than ask on the same beat. Drawn once, not per read: a screen that draws again would
 * otherwise restart the wait each time and never read.
 */
export const SAFETY_MS = pollJitter(HINT_FALLBACK_MS);

/**
 * How often folder access is read again.
 *
 * ON THE SERVER'S WORD, NOT A TIMER. A server that names `hostAccess` in its deployment answer says
 * on the conversation events socket whenever it changes: a Bot's new ask, an ask answered, withdrawn
 * or run out, a folder given or ended, OpenBot Desktop coming or going (`dataChanged`, read again in
 * `lib/live/apply-hints.ts`). So it is read once, again on that word, and otherwise only about once a
 * minute, never while the page is hidden (TanStack Query's `refetchIntervalInBackground` is left
 * false). As the leaders do (read 2 Jan 2027): Slack sends an app each event as it happens ("Slack
 * calls you", docs.slack.dev/apis/events-api); TanStack Query's maintainer answers a socket's event by
 * invalidating the query it names (TkDodo, "Using WebSockets with React Query", 6 Jun 2021), which
 * reads again at once any query on screen (tanstack.com/query/v5/docs/framework/react/guides/
 * query-invalidation); and where GitHub makes clients poll its notifications, it asks for no more than
 * once a minute in its example (X-Poll-Interval, docs.github.com/en/rest/activity/notifications).
 *
 * FOUND IN REVIEW (1 Jan 2027): the server said nothing of a new ask, so a screen listing the asks
 * read folder access every two seconds for as long as it was open, 31 requests a minute.
 *
 * FROM A SERVER THAT SAYS NOTHING (one released before it), as before: every couple of seconds while
 * an operation waits or where a screen draws the asks (`showsAsks`), every fifteen seconds otherwise.
 *
 * Never where this OpenBot can't open folders on this computer (not OpenBot Desktop), where nothing it
 * shows can change.
 */
export function hostAccessInterval(
  status: HostAccessStatus | undefined,
  showsAsks = false,
): number | false {
  if (status?.desktop === false) return false;
  if (hintsSent("hostAccess")) return SAFETY_MS;
  return showsAsks || (status && status.pending.length > 0)
    ? MOVING_MS
    : IDLE_MS;
}

export function hostAccessQueryOptions({
  showsAsks = false,
}: {
  /**
   * The screen draws what OpenBot Desktop is still asking: read quickly from a server that sends no
   * word of a new ask (`hostAccessInterval`).
   */
  showsAsks?: boolean;
} = {}) {
  return queryOptions<HostAccessStatus>({
    queryKey: hostAccessKeys.status(),
    refetchInterval: (query) => hostAccessInterval(query.state.data, showsAsks),
    // Several parts of one page show it: read once for all of them, not once as each appears.
    staleTime: MOVING_MS,
    queryFn: ({ signal }): Promise<HostAccessStatus> =>
      getHostAccess(organizationId(), ME, {
        signal,
        fallback: "Folder access could not be loaded.",
      }),
  });
}

export function requestHostFolderGrantMutationOptions(
  queryClient: QueryClient,
) {
  return mutationOptions({
    mutationKey: requestHostFolderGrantMutationKey,
    // Answered once the person has chosen a folder in the desktop app, or turned it down.
    mutationFn: (variables: { botId: string }): Promise<HostFolderGrant> =>
      createHostAccessGrant(
        organizationId(),
        ME,
        { botId: variables.botId },
        { "Idempotency-Key": idempotencyKey() },
        { fallback: "The desktop app could not open the folder chooser." },
      ),
    // The folder chosen is the answer: under its Bot at once, the rest read again behind it.
    onSuccess: async (grant) => {
      await withGrants(queryClient, (grants) => [
        ...grants.filter((one) => one.id !== grant.id),
        grant,
      ]);
      refreshHostAccess(queryClient);
    },
    onError: () => refreshHostAccess(queryClient),
  });
}

export function revokeHostFolderGrantMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationKey: revokeHostFolderGrantMutationKey,
    mutationFn: async (variables: { grantId: string }) => {
      await deleteHostAccessGrant(
        organizationId(),
        ME,
        variables.grantId,
        { "Idempotency-Key": idempotencyKey() },
        { fallback: "Access to that folder could not be revoked." },
      );
    },
    /*
     * Gone when the server has revoked it, never before: until then the Bot can still read the
     * folder, so it stays, saying "Revoking…". Then it goes at once, rather than a poll later.
     */
    onSuccess: async (_done, { grantId }) => {
      await withGrants(queryClient, (grants) =>
        grants.map((grant) =>
          grant.id === grantId ? { ...grant, revoked: true } : grant,
        ),
      );
      refreshHostAccess(queryClient);
    },
  });
}

export function stopHostAccessMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async () => {
      await stopHostAccess(
        organizationId(),
        ME,
        { "Idempotency-Key": idempotencyKey() },
        { fallback: "Folder access could not be stopped." },
      );
    },
    /*
     * Waited for, and only this read: the server answers nothing about what stopping ended (the
     * folders, what was waiting), so "Stopping…" stays until the one read the section is drawn from
     * says so.
     */
    onSuccess: () => invalidateHostAccess(queryClient),
  });
}
