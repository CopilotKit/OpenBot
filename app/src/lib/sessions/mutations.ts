import { mutationOptions, type QueryClient } from "@tanstack/react-query";
import { deleteSession } from "@/lib/api/generated/sessions/sessions";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import { ClientError } from "@/lib/client";
import { inBackground } from "@/lib/in-background";
import { type SessionList, sessionKeys } from "./queries";

const SIGN_OUT_FALLBACK = "Couldn't sign out that device. Try again.";

/** The API's code for "no such session": it ended, or it was never the person's. */
export const SESSION_NOT_FOUND = "SESSION_NOT_FOUND";

/**
 * Whether a refusal says the session has already ended: the API's own 404, `SESSION_NOT_FOUND`.
 * Signed out in another tab, or it ran out, which is what the person asked for, so it is success.
 * Any other 404 (a proxy, a missing route) says nothing about the session, which may still be
 * signed in, and is a failure.
 */
export function alreadyEnded(error: unknown): boolean {
  return (
    error instanceof ClientError &&
    error.status === 404 &&
    error.code === SESSION_NOT_FOUND
  );
}

/** End one session; one that has already ended counts as ended. */
async function endSession(sessionId: string): Promise<void> {
  try {
    await deleteSession(
      organizationId(),
      "me",
      sessionId,
      { "Idempotency-Key": idempotencyKey() },
      { fallback: SIGN_OUT_FALLBACK },
    );
  } catch (error) {
    if (alreadyEnded(error)) return;
    throw error;
  }
}

/** Read the list again behind the screen: the write is done when the server answers. */
function refreshSessions(queryClient: QueryClient) {
  inBackground(queryClient.invalidateQueries({ queryKey: sessionKeys.all }));
}

/** The listed sessions without the ones the server ended. */
function withoutSessions(queryClient: QueryClient, ended: readonly string[]) {
  queryClient.setQueryData<SessionList>(sessionKeys.list(), (list) =>
    list?.state === "ready"
      ? {
          ...list,
          sessions: list.sessions.filter(
            (session) => !ended.includes(session.id),
          ),
        }
      : list,
  );
}

/**
 * Sign one other browser or device out. Never the current one: that is the app's own Sign out,
 * which also clears what this window keeps (`lib/auth/mutations.ts`), as the leaders offer it.
 */
export function signOutSessionMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (sessionId: string): Promise<void> => endSession(sessionId),
    // Out of the list once the server has ended it: until then it is still signed in.
    onSuccess: (_answer, sessionId) =>
      withoutSessions(queryClient, [sessionId]),
    onSettled: () => refreshSessions(queryClient),
  });
}

/**
 * Sign every other browser and device out, keeping this one, as Notion, Linear and Slack do. The API
 * ends one session at a time, so each is ended in turn; any that fails is said, and the ones that
 * ended leave the list either way.
 */
export function signOutOtherSessionsMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (sessionIds: readonly string[]): Promise<void> => {
      const ended: string[] = [];
      const results = await Promise.allSettled(
        sessionIds.map(async (sessionId) => {
          await endSession(sessionId);
          ended.push(sessionId);
        }),
      );
      withoutSessions(queryClient, ended);
      const failed = results.find(
        (result): result is PromiseRejectedResult =>
          result.status === "rejected",
      );
      if (failed) throw failed.reason;
    },
    onSettled: () => refreshSessions(queryClient),
  });
}
