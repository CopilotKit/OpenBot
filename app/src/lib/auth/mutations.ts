import { mutationOptions, type QueryClient } from "@tanstack/react-query";
import type { UseNavigateResult } from "@tanstack/react-router";
import { updatePerson } from "@/lib/api/generated/people/people";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import { ClientError, retryAfterOf } from "@/lib/client";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import {
  desktopConnectionQueryOptions,
  desktopLacksCommand,
  desktopRefusalSaid,
  invokeDesktop,
} from "@/lib/desktop/queries";
import { desktopShell } from "@/lib/desktop/shell";
import { inDesktopCookieMode } from "@/lib/desktop/window-sign-in";
import { embedConfig } from "@/lib/embed/config";
import {
  clearEmbeddedSignedOut,
  EMBED_SIGNED_OUT,
  markEmbeddedSignedOut,
} from "@/lib/embed/session";
import { askAgainWhileNotNow } from "@/lib/failure-wait";
import { inBackground } from "@/lib/in-background";
import { TOO_MANY_REQUESTS } from "@/lib/load-failure";
import { forgetPersistedReads } from "@/lib/persisted-reads";
import { forgetThisBrowser } from "@/lib/web-push/mutations";
import { authClient } from "./client";
import { hostedSignOutAddress } from "./hosted";
import { forgetThePerson } from "./person-change";
import { type AuthenticatedUser, authKeys } from "./queries";
import { forgetSignedIn } from "./was-signed-in";

const SIGN_OUT_UNFINISHED = "Signing out did not finish. Try again.";

/** The longest a sign-out refused 429 is sent again before the person is told (`signOut`). */
const SIGN_OUT_WITHIN_MS = 15_000;

/**
 * Sign out through Better Auth's own client, which owns sign-in's addresses. It answers a refusal
 * rather than throwing, so a refused sign-out is thrown here, in one plain sentence whoever refused
 * it (Better Auth, or the organization's sign-in) and whatever kept it from reaching the server.
 */
async function signOut() {
  const embed = embedConfig();
  /*
   * Embedded, nothing renews the session from the host's assertion until the host opens OpenBot
   * afresh. Marked before the sign-out is sent: a request refused while it is out, or a renewal
   * already under way, would otherwise sign the person straight back in (lib/embed/session.ts).
   */
  if (embed) markEmbeddedSignedOut();
  /*
   * A sign-out refused 429 ("not now") is sent again on the app's one rule (lib/failure-wait.ts),
   * never sooner than Retry-After, for a short while before the person is told. FOUND IN AN AUDIT OF
   * REFUSED REQUESTS (Jan 2027): one 429 left the person signed in and told to try again.
   */
  const startedAt = Date.now();
  const answered = await askAgainWhileNotNow(
    async () => {
      let retryAfterMs: number | undefined;
      const answer = await authClient
        .signOut({
          fetchOptions: {
            onError: ({ response }) => {
              retryAfterMs = retryAfterOf(response);
            },
          },
        })
        .catch(() => null);
      if (answer?.error?.status === TOO_MANY_REQUESTS)
        throw new ClientError(
          SIGN_OUT_UNFINISHED,
          TOO_MANY_REQUESTS,
          undefined,
          undefined,
          retryAfterMs,
        );
      return answer;
    },
    { until: () => startedAt + SIGN_OUT_WITHIN_MS },
  ).catch(() => null);
  if (!answered || answered.error) {
    // Still signed in, so renewing is allowed again.
    if (embed) clearEmbeddedSignedOut();
    throw new Error(SIGN_OUT_UNFINISHED);
  }
  if (!embed) return;
  // The host app is told. Whatever it does with that is its own business and never undoes a sign-out.
  try {
    embed.onSignedOut?.();
  } catch {
    // ignored
  }
}

/**
 * Whether this page is inside an OpenBot Desktop connected to an OpenBot that runs somewhere else.
 * There the desktop app holds the sign-in and the page holds none, so the desktop app is what signs
 * out, and it shows its own setup afterwards.
 */
export async function connectedThroughDesktop(
  queryClient: QueryClient,
): Promise<boolean> {
  /*
   * Not a window on the OpenBot's own address, which holds its own session cookie as a browser does
   * (`lib/desktop/window-sign-in.ts`): there OpenBot refusing it sends it to the sign-in screen.
   */
  if (desktopShell() === null || inDesktopCookieMode()) return false;
  const connection = await queryClient.ensureQueryData(
    desktopConnectionQueryOptions(),
  );
  return connection.mode === "connected";
}

/** Ask the desktop app to sign out of the OpenBot it is connected to. */
export async function signOutThroughDesktop() {
  try {
    await invokeDesktop("sign_out");
  } catch {
    throw new Error(SIGN_OUT_UNFINISHED);
  }
}

/**
 * What OpenBot Desktop made of OpenBot refusing this window's sign-in:
 *
 * - `ended`: the sign-in is over. Desktop renewed it, OpenBot truly refused, and Desktop forgot it
 *   and shows its setup with a notice saying why. Or a desktop app older than the question signed
 *   out, as every Desktop did before.
 * - `unreachable`: Desktop could not ask OpenBot (the network, a 5xx, a 429). The sign-in is kept;
 *   the page waits for OpenBot as the connection line does, then asks who is signed in again.
 * - `signed-in`: Desktop's renewed sign-in was accepted, so the refusal was stale. Ask again.
 */
export type SignInRefusedAnswer = "ended" | "unreachable" | "signed-in";

/**
 * Tell OpenBot Desktop that OpenBot refused this window's sign-in (a 401 in OpenBot's own words,
 * `./signed-out.ts`), and let it decide: it renews the sign-in, and ends it only when OpenBot
 * refuses that too (`sign_in_refused`). A refusal of the question keeps the sign-in, whatever it
 * says: only Tauri's own refusal of a command this window can't call (`desktopLacksCommand`: not
 * found, or not allowed), which is a desktop app older than the question, signs out through
 * `sign_out`, as every Desktop did before it.
 */
export async function signInRefusedThroughDesktop(): Promise<SignInRefusedAnswer> {
  try {
    await invokeDesktop("sign_in_refused");
    return "ended";
  } catch (refusal) {
    const said = desktopRefusalSaid(refusal);
    // The command's own answers, which keep the sign-in, are never read as an older Desktop.
    const kept = /\b(unreachable|signed-in)\b/.test(said);
    if (!kept && desktopLacksCommand(refusal)) {
      await invokeDesktop("sign_out").catch(() => undefined);
      return "ended";
    }
    if (!/\bunreachable\b/.test(said) && /\bsigned-in\b/.test(said))
      return "signed-in";
    // `unreachable`, and anything else Desktop refused with: the sign-in is kept, and asked again.
    return "unreachable";
  }
}

/**
 * Whether this is a hosted OpenBot (`hostedSignIn`), asked before the sign-out while the answer is still the
 * signed-in person's to read. Not known reads as not hosted: the sign-out here still happens.
 */
async function hostedHere(queryClient: QueryClient): Promise<boolean> {
  try {
    const capabilities = await queryClient.ensureQueryData(
      deploymentCapabilitiesQueryOptions(),
    );
    return capabilities.hostedSignIn === true;
  } catch {
    return false;
  }
}

/**
 * How a sign-out ended: `leaving` when the window is going somewhere else to finish it, the desktop app taking it
 * back to its setup, or a hosted OpenBot's own sign-out.
 */
export type SignedOut = { leaving: boolean };

/**
 * Where the app goes after a sign-out that did not leave: the sign-in screen, or, embedded, the page
 * that says the person is signed out. The web sign-in screen is never theirs inside the host's page.
 */
export function openSignedOutPage(
  navigate: UseNavigateResult<string>,
): Promise<void> {
  if (embedConfig())
    return navigate({
      to: "/embed-refused",
      search: { code: EMBED_SIGNED_OUT },
    });
  return navigate({ to: "/sign" });
}

/**
 * Every way out of OpenBot signs out through here, the skins' own menus included.
 *
 * Push notifications in this browser end with the sign-out (`forgetThisBrowser`), so the next
 * person to sign in here is not sent the last one's.
 *
 * The skin is the account's, and this browser only caches it to paint before the preferences load.
 * Clearing it here means the next person on a shared machine starts from the default rather than
 * from the last person's skin.
 *
 * On a hosted OpenBot the person is also signed in to OpenBot by CopilotKit in this browser, and that sign-in is
 * what "Continue with OpenBot by CopilotKit" uses. So once OpenBot has signed them out, the browser goes through
 * the hosted sign-out, which ends that sign-in too and comes back to the sign-in screen: the next person to sign in
 * here chooses their own account rather than being signed in as the last one.
 *
 * Embedded, the page belongs to the host app, so it is never sent to the hosted sign-out: the person
 * stays on the host's page and is shown that they are signed out (`openSignedOutPage`).
 *
 * `returnTo`, an address on this OpenBot, is where the hosted sign-out comes back to instead of the
 * sign-in screen: an invitation's link, signing out to accept it as the account it was sent to.
 */
export function signOutMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (
      then: { returnTo?: string } | undefined = undefined,
    ): Promise<SignedOut> => {
      // Forgotten before any branch, so the desktop and hosted paths forget too and the next visit shows no app frame to a visitor.
      forgetSignedIn();
      // And the lists kept in this browser for them (lib/persisted-reads.ts): nothing of theirs stays behind.
      await forgetPersistedReads();
      if (await connectedThroughDesktop(queryClient)) {
        await signOutThroughDesktop();
        return { leaving: true };
      }
      // Embedded, the window is the host app's: it is never sent anywhere else to finish the sign-out.
      const hosted =
        embedConfig() === undefined && (await hostedHere(queryClient));
      // While still signed in, so the server can be told. Never holds the sign-out up for long.
      await forgetThisBrowser();
      await signOut();
      // Forgotten again: a gate that passed while the request was out has remembered them since.
      forgetSignedIn();
      /*
       * OpenBot Desktop's window on this OpenBot's own address: signed out here as a browser is,
       * then the desktop app forgets this address's cookies and shows its setup. The hosted sign-out
       * is the person's own browser's to do, never this window's.
       */
      if (inDesktopCookieMode()) {
        await signOutThroughDesktop();
        return { leaving: true };
      }
      if (!hosted) return { leaving: false };
      window.location.assign(
        hostedSignOutAddress(
          then?.returnTo ?? `${window.location.origin}/sign`,
        ),
      );
      return { leaving: true };
    },
    onSuccess: () => {
      forgetSignedIn();
      /*
       * Everything the page and this browser keep of the person goes with them, the one step another
       * person arriving takes too (lib/auth/person-change.ts): what they queued, a first message's
       * kept try with its words and run, a start that failed, outgoing messages, what was on screen
       * of each conversation and its agent, every cached answer, their onboarding tries and skin.
       * A sign-out that stays on the page (embedded, or a server of their own) leaves none of it for
       * whoever is next.
       */
      void forgetThePerson(queryClient, { leaving: true });
    },
  });
}

/**
 * Saves the person's display name. Their name as the server answered it is on the current user at
 * once, and who they are is read again behind the screen.
 */
export function updateProfileNameMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (name: string) =>
      updatePerson(
        organizationId(),
        "me",
        { name },
        { "Idempotency-Key": idempotencyKey() },
        { fallback: "Your name could not be saved" },
      ),
    onSuccess: ({ person }) => {
      queryClient.setQueryData<AuthenticatedUser | null>(
        authKeys.currentUser(),
        (user) =>
          user && {
            ...user,
            name: person.name,
            needsName: person.needsName,
          },
      );
      inBackground(
        queryClient.invalidateQueries({
          queryKey: authKeys.currentUser(),
          refetchType: "all",
        }),
      );
    },
  });
}
