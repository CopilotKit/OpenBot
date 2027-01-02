import { CancelledError } from "@tanstack/react-query";
import { type AuthenticatedUser, authKeys } from "@/lib/auth/queries";
import { anySignal } from "@/lib/older-browsers";
import { organizationSignal } from "@/lib/organizations/current";
import { forgetThePage, keptByThePage } from "@/lib/page-memory";
import { organizationScopedHash, queryClient } from "@/query-client";

/**
 * WHO IS SIGNED IN, FOR WHAT THIS BROWSER KEEPS FOR THEM: their unsent messages and queued ones
 * (components/channels/composer/saved-draft.ts), their comment drafts on artifacts, a voice call's
 * outbox. Each is kept under the person (and the organization), so that nobody else opens it.
 *
 * The person is read as a member of the organization they work in (`currentUserQueryOptions`), and a
 * move to another organization (a switch, a deletion, being removed, an invitation accepted, a switch
 * in another window) drops every answer held for the one left (query-client.ts) until the signed-in
 * gate reads the person again there. Read from that answer alone, who is signed in was unknown in
 * that moment, and a box drawn in it (home's, at once, after every such move) found no draft and kept
 * nothing typed into it until the page was reloaded. Found on staging on 14 Dec 2026: an organization
 * deleted, and the draft of five files and its words waiting in the person's own came back only
 * after a reload.
 *
 * A person's id is their account's, the same in each of their organizations, so the last answer
 * stands through a move, and only through a move: an answer dropped in the organization the person
 * still works in (signing out clears every answer, and the gate forgets who is signed in to ask
 * again) forgets it, and so does an answer that says nobody is signed in.
 */
let lastAnswered: string | undefined;
let person = new AbortController();
let visit: AbortSignal | undefined;

/**
 * Capture before starting work on a person's behalf. A late result belongs to neither another
 * account on this tab nor a later visit to the same one. A fresh read of the same person, on the
 * other hand, leaves their work alone. Share one signal per visit across all the screens using it.
 */
export function personalSignal(): AbortSignal {
  if (!visit || visit.aborted) {
    // The gate may have answered before this module loaded.
    lastAnswered = signedInPersonId();
    visit = anySignal([person.signal, organizationSignal()]);
  }
  return visit;
}

function answeredAs(id: string | undefined): void {
  if (lastAnswered === id) return;
  lastAnswered = id;
  const left = person;
  person = new AbortController();
  left.abort(new CancelledError({ silent: true }));
}

/**
 * WHOSE THE PAGE'S MEMORY IS: the last person OpenBot answered as signed in here. Another person
 * answered after them forgets everything the page keeps (`forgetThePage`), as a reload would, however
 * they came to be signed in. Embedded, the host can switch people with no page load and no sign-out
 * here: OpenBot renews with the host's assertion, which names the new person, and what the page kept
 * for the last one (the failed requests a bug report sends, replies waiting to be announced) went on
 * as the new person's. Nobody answered in between (a session that ran out) is not another person:
 * the same one renewed keeps what they left.
 */
let pageKeptFor: string | undefined =
  queryClient.getQueryData<AuthenticatedUser | null>(authKeys.currentUser())
    ?.id || undefined;
// A page forgotten (a sign-out) keeps nothing of anybody's: the next person starts it afresh.
keptByThePage(() => {
  pageKeptFor = undefined;
});

function isWhoIsSignedIn(queryKey: readonly unknown[]): boolean {
  const [root, which] = authKeys.currentUser();
  return queryKey[0] === root && queryKey[1] === which;
}

queryClient.getQueryCache().subscribe((event) => {
  if (!isWhoIsSignedIn(event.query.queryKey)) return;
  if (event.type === "updated" && event.action.type === "success") {
    const answered = event.query.state.data as
      | AuthenticatedUser
      | null
      | undefined;
    const id = answered?.id || undefined;
    answeredAs(id);
    if (id !== undefined) {
      if (pageKeptFor !== undefined && pageKeptFor !== id) forgetThePage();
      pageKeptFor = id;
    }
    return;
  }
  // Dropped where the person works now: not a move, so nobody is known until the next answer.
  if (
    event.type === "removed" &&
    event.query.queryHash === organizationScopedHash(authKeys.currentUser())
  )
    answeredAs(undefined);
});

/**
 * The id of the person signed in, or undefined when nobody is, or before the first answer: the
 * organization they work in now answered it, or, just after a move, the organization they left.
 */
export function signedInPersonId(): string | undefined {
  const answered = queryClient.getQueryData<AuthenticatedUser | null>(
    authKeys.currentUser(),
  );
  if (answered === undefined) return lastAnswered;
  return answered?.id || undefined;
}
