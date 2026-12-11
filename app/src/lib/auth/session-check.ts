import type { QueryClient } from "@tanstack/react-query";
import { currentUserQueryOptions } from "./queries";

/**
 * What OpenBot said when asked again who is signed in: somebody, nobody, or no answer (the network,
 * a 5xx, a page that is not OpenBot's), which is never read as signed out (lib/auth/signed-out.ts).
 */
export type SessionAnswer = "signed-in" | "signed-out" | "unknown";

/*
 * A SIGNED-OUT TAB MUST STOP ASKING. Some of what the app keeps open never sees a 401 it can read: a
 * browser hides the status of a WebSocket upgrade it was refused, and only tells the page the socket
 * closed. A tab signed out elsewhere (in another tab, by an admin, by the session running out) went
 * on reconnecting every 30 seconds and reading a computer's wheel every second or two, for hours,
 * and never told the person (Cloud alert, 2 Dec 2026: conversation-events refused 401 at 25%).
 *
 * So what was refused that way asks here, once, who is signed in, with the app's own question
 * (`getPerson`, the one the `_authed` gate asks). Nobody: whatever asked stops, and the app is told
 * (`onSignedOutFound`), which runs the gate again (`SignedOutWatch`): the sign-in screen, or inside
 * OpenBot Desktop and embedded, their own ways of signing in again.
 */
const listeners = new Set<() => void>();
let asking: Promise<SessionAnswer> | undefined;

/**
 * Ask OpenBot again whether anybody is signed in, past the cached answer. One question at a time,
 * however many sockets and reads ask together. Nobody signed in is told to `onSignedOutFound`.
 */
export function askWhoIsSignedIn(
  queryClient: QueryClient,
): Promise<SessionAnswer> {
  if (asking) return asking;
  const question = queryClient
    .fetchQuery({ ...currentUserQueryOptions(), staleTime: 0 })
    .then(
      (user): SessionAnswer => (user ? "signed-in" : "signed-out"),
      (): SessionAnswer => "unknown",
    )
    .then((answer) => {
      if (answer === "signed-out")
        for (const listener of [...listeners]) listener();
      return answer;
    })
    .finally(() => {
      if (asking === question) asking = undefined;
    });
  asking = question;
  return question;
}

/** Hear that OpenBot answered nobody is signed in. Returns how to stop hearing. */
export function onSignedOutFound(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Whether the cached answer to who is signed in is somebody: a sign-in again, after nobody. */
export function signedInNow(queryClient: QueryClient): boolean {
  return Boolean(queryClient.getQueryData(currentUserQueryOptions().queryKey));
}
