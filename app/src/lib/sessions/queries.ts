import { queryOptions } from "@tanstack/react-query";
import { everyPage } from "@/lib/api/every-page";
import type { Session } from "@/lib/api/generated/model";
import { listSessions } from "@/lib/api/generated/sessions/sessions";
import { organizationId } from "@/lib/api/request";
// The API refuses sessions as it refuses API keys, with the same two answers (`SignInUnavailable`,
// `SignedInOwnOnly`), so the same two readings of them.
import {
  apiKeysAbsent as signsNobodyIn,
  apiKeysNeedBrowser as needsBrowser,
} from "@/lib/api-keys/queries";

/** Somewhere the person is signed in, as the API lists it: never the session's token. */
export type SignInSession = Session;

export const sessionKeys = {
  all: ["sessions"] as const,
  list: () => ["sessions", "list"] as const,
};

const LOAD_FALLBACK = "Couldn't load where you're signed in.";

/**
 * What the screen has to show: where the person is signed in, or one of the two reasons there is no
 * list. Both reasons are the API's answers, not failures, and the screen says them in a sentence,
 * as API keys does: the two refusals are the same ones (`SignInUnavailable`, `SignedInOwnOnly`).
 */
export type SessionList =
  | { state: "ready"; sessions: SignInSession[] }
  /** This OpenBot signs nobody in (the API's 503 `SIGN_IN_UNAVAILABLE`), so it has no sessions. */
  | { state: "unavailable" }
  /** Signed in as an app (OpenBot Desktop connected to an OpenBot elsewhere): only a browser may list them. */
  | { state: "browser-only" };

/**
 * The current session first, then the rest as the API orders them, newest sign-in first. Leaders
 * that mark the current one list it at the top (Linear), so "this device" is where the eye starts.
 */
export function currentFirst(sessions: SignInSession[]): SignInSession[] {
  return [
    ...sessions.filter((session) => session.current),
    ...sessions.filter((session) => !session.current),
  ];
}

/** Every page of where the person is signed in. A handful at most, so the screen reads them all. */
export function sessionListQueryOptions() {
  return queryOptions({
    queryKey: sessionKeys.list(),
    queryFn: async ({ signal }): Promise<SessionList> => {
      try {
        const sessions = await everyPage<SignInSession>(async (cursor) => {
          const page = await listSessions(
            organizationId(),
            "me",
            { limit: 100, ...(cursor ? { cursor } : {}) },
            { signal, fallback: LOAD_FALLBACK },
          );
          return { items: page.sessions, nextCursor: page.nextCursor };
        });
        return { state: "ready", sessions: currentFirst(sessions) };
      } catch (error) {
        if (signsNobodyIn(error)) return { state: "unavailable" };
        if (needsBrowser(error)) return { state: "browser-only" };
        throw error;
      }
    },
    /*
     * A sign-in happens away from this screen: on a phone, in another browser. Coming back to the
     * window, or to the screen, asks again, so a new one is listed and one that ended is gone.
     */
    refetchOnWindowFocus: "always",
    refetchOnMount: "always",
  });
}
