import type { QueryClient } from "@tanstack/react-query";
import { toast } from "@/components/ui/toast";
import { getPerson } from "@/lib/api/generated/people/people";
import { forgetDeviceCopiesOf } from "@/lib/auth/device-copies";
import { forgetAgents } from "@/lib/copilot/kept-agents";
import { forgetTranscripts } from "@/lib/copilot/kept-transcripts";
import {
  EMBED_UNCONFIRMED_MESSAGE,
  embedSessionDeps,
  withoutEmbedRenewal,
} from "@/lib/embed/session";
import { askAgainAfterMs } from "@/lib/load-failure";
import { clearOnboardingAttempts } from "@/lib/onboarding/attempt";
import { currentOrganizationId } from "@/lib/organizations/current";
import { forgetThePage, keptByThePage } from "@/lib/page-memory";
import {
  checkingWho,
  pagePerson,
  personForgotten,
  setPagePerson,
  whoConfirmed,
  whoUnconfirmed,
} from "@/lib/page-person";
import { forgetPersistedReads } from "@/lib/persisted-reads";
import { queryClient as appQueryClient } from "@/query-client";
import { clearSkin } from "@/skins/store";
import { type AuthenticatedUser, authKeys } from "./queries";

/**
 * A DIFFERENT PERSON IS HERE: EVERYTHING THE LAST ONE LEFT ON THE PAGE GOES, WHICHEVER WAY THEY WENT.
 *
 * A reload forgets the page. Signing out here forgets it too, and so does another person arriving
 * without either: embedded, the host app can sign one person out and another in with no page load and
 * no sign-out here, and OpenBot renews the session with the host's assertion, which names the new
 * person (lib/embed/session.ts). Before, the page stayed the last person's: their queued messages were
 * on the next person's screen and went with their turn, a request of theirs refused as the session
 * ran out was sent again under the next person's session, and their conversations and lists stayed in
 * the cache.
 *
 * So one step forgets all of it, for a sign-out and a switch alike (`forgetThePerson`): every store
 * the page keeps (`forgetThePage`), what was on screen of each conversation and its agent, every
 * cached answer, the lists and conversations kept in this browser for them, their onboarding tries
 * and their skin; and every screen is built again (components/auth/person-boundary.tsx). What this
 * browser keeps under the person's own id (drafts, comment drafts, a voice call's outbox, files held
 * for a draft) stays for their return after a sign-out. Once another person is here, the device is
 * theirs, and those go too (`replaced`, lib/auth/device-copies.ts).
 *
 * Whose the page is: the last person OpenBot answered as signed in here (`pagePerson`,
 * lib/page-person.ts). Nobody answered in between (a session that ran out) is not another person: the
 * same one renewed keeps what they left. Nor is a question OpenBot never answered: nothing is
 * forgotten on a guess, and nothing is sent until it is known (`whoAfterRenewal`).
 */

setPagePerson(
  appQueryClient.getQueryData<AuthenticatedUser | null>(authKeys.currentUser())
    ?.id || undefined,
);
/*
 * A page forgotten (a sign-out, a reload in a test) is nobody's, and what its last person asked for
 * and was not sent yet is never sent: the next person starts it afresh.
 */
keptByThePage(personForgotten);

/**
 * Forget everything the page and this browser keep of the person who was here. `leaving`: the page
 * is going on to the signed-out screen, so every cached answer is dropped; otherwise the next person
 * is here already, and the answers on screen are read again as theirs. `replaced`: the person who
 * was here, when another is here now: what the device keeps under their id goes too.
 */
export async function forgetThePerson(
  queryClient: QueryClient,
  { leaving, replaced }: { leaving: boolean; replaced?: string },
): Promise<void> {
  forgetThePage();
  // What was on screen of each conversation, and each conversation's agent (neither is page memory's).
  forgetTranscripts();
  forgetAgents();
  clearOnboardingAttempts();
  clearSkin();
  if (leaving) queryClient.removeQueries();
  // Never inside the cache's own notice of an answer (`answered`): the reset starts reads of its own.
  else queueMicrotask(() => void queryClient.resetQueries());
  // And what this browser keeps for them: the lists and their conversations' copies.
  await forgetPersistedReads();
  if (replaced !== undefined) await forgetDeviceCopiesOf(replaced);
}

/** OpenBot answered `id` as the person signed in here: another than the page's forgets the page. */
function answered(id: string, queryClient: QueryClient): void {
  const was = pagePerson();
  if (was !== undefined && was !== id)
    void forgetThePerson(queryClient, { leaving: false, replaced: was });
  setPagePerson(id);
  whoConfirmed();
}

function isWhoIsSignedIn(queryKey: readonly unknown[]): boolean {
  const [root, which] = authKeys.currentUser();
  return queryKey[0] === root && queryKey[1] === which;
}

// Every answer to who is signed in, however it was asked (the gate, a screen, OpenBot Desktop).
appQueryClient.getQueryCache().subscribe((event) => {
  if (!isWhoIsSignedIn(event.query.queryKey)) return;
  if (event.type !== "updated" || event.action.type !== "success") return;
  const id = (event.query.state.data as AuthenticatedUser | null | undefined)
    ?.id;
  /*
   * As the answer is heard, so nothing kept for the next person in the same moment (a queue, a draft)
   * is forgotten after it; only the reset of the cached answers waits (`forgetThePerson`).
   */
  if (id) answered(id, appQueryClient);
});

/**
 * Who the page is for now: the last person OpenBot answered as signed in here, or undefined. A write
 * kept to be sent again after a renewal notes it, and keeps it with the write (even across a load).
 */
export { pagePerson };

/** How many times who is signed in is asked after a renewal, and how long each try may take. */
const WHO_TRIES = 3;
const WHO_TRY_MS = 10_000;

/**
 * Who OpenBot says is signed in now, read from OpenBot itself (never the cache, which holds the last
 * answer for up to a minute). Asked again after a failure, each wait about twice the last, jittered
 * (`embedSessionDeps.retryDelayMs`); undefined when it never answered.
 */
async function whoIsSignedIn(): Promise<string | undefined> {
  const organization = currentOrganizationId();
  if (!organization) return undefined;
  for (let tried = 1; ; tried++) {
    let failed: unknown;
    try {
      const { person } = await withoutEmbedRenewal(() =>
        getPerson(organization, "me", {
          fallback: "Could not load the current user",
          // Goes while every other send waits on this answer (lib/page-person.ts).
          signal: checkingWho(AbortSignal.timeout(WHO_TRY_MS)),
        }),
      );
      return person.id;
    } catch (error) {
      if (tried >= WHO_TRIES) return undefined;
      failed = error;
    }
    const wait = embedSessionDeps.retryDelayMs * 2 ** (tried - 1);
    // Never sooner than a 429's or a hold's Retry-After: the app's one rule (lib/failure-wait.ts).
    await new Promise((resolve) =>
      setTimeout(
        resolve,
        Math.max(
          wait / 2 + Math.random() * (wait / 2),
          askAgainAfterMs(failed) ?? 0,
        ),
      ),
    );
  }
}

/**
 * After the session was renewed, whether it is still `was`'s: the page's person unless a kept write
 * names its own (`pagePerson`, noted when it was refused). Asked before anything refused or waiting
 * is sent (lib/embed/session.ts): a session that is now another person's never carries the last one's
 * request, words included.
 *
 * - "same": it is `was`'s, or nobody's was noted (a page nobody was answered on).
 * - "another": the page is forgotten (`forgetThePerson`), and is the new person's.
 * - "unknown": OpenBot never said, though asked a few times. Nothing is forgotten on a guess, and the
 *   person is told nothing was sent; what they wrote stays where it was.
 */
export async function whoAfterRenewal(
  was: string | undefined = pagePerson(),
): Promise<"same" | "another" | "unknown"> {
  if (was === undefined) return "same";
  const now = await whoIsSignedIn();
  if (now === was) {
    whoConfirmed();
    return "same";
  }
  if (now === undefined) {
    toast.add({
      id: "who-is-signed-in-unconfirmed",
      type: "error",
      title: EMBED_UNCONFIRMED_MESSAGE,
    });
    // Until OpenBot says, each send asks again first, and goes only as `was`.
    whoUnconfirmed(async () => {
      await whoAfterRenewal(was);
    });
    return "unknown";
  }
  await forgetThePerson(appQueryClient, { leaving: false, replaced: was });
  setPagePerson(now);
  return "another";
}

/** Whether the renewed session is still `was`'s (`whoAfterRenewal`): false when another's or unknown. */
export async function samePersonAfterRenewal(
  was: string | undefined = pagePerson(),
): Promise<boolean> {
  return (await whoAfterRenewal(was)) === "same";
}
