import { LINK_ORGANIZATION_PARAM } from "@openbot/shared/bot-link";
import { equalJitter } from "@openbot/shared/retry-wait";
import type { QueryClient } from "@tanstack/react-query";
import {
  createFileRoute,
  isRedirect,
  Outlet,
  redirect,
} from "@tanstack/react-router";
import type { ReactNode } from "react";
import { useRedesign } from "@/lib/deployment/queries";
import { markRedesign, RedesignRoot } from "@/lib/deployment/redesign-root";
import { designMemoryFor } from "@/lib/deployment/remembered-design";
import { LastConversationProvider } from "@/lib/sections";
import { redesignToDraw } from "@/routes/_authed/_app/-redesign-old-address";
import { BotLookProvider } from "../components/agents/bot-look";
import { AppOpenedReport } from "../components/auth/app-opened";
import { BeingDeletedGate } from "../components/auth/being-deleted-page";
import { HeldOutGate } from "../components/auth/company-sign-in-page";
import { PersonBoundary } from "../components/auth/person-boundary";
import { SignedOutWatch } from "../components/auth/signed-out-watch";
import { UsagePixel } from "../components/auth/usage-pixel";
import { WebPushKeeper } from "../components/delivery/web-push-keeper";
import { OpenFromApp } from "../components/desktop/open-from-app";
import { TeamFeaturesDialog } from "../components/edition/team-features-dialog";
import { AppFrameSkeleton } from "../components/layout/app-frame-skeleton";
import { ConnectionBanner } from "../components/layout/connection-banner";
import { LiveUpdates } from "../components/layout/live-updates";
import { SupportSessionLayer } from "../components/layout/support-session-banner";
import { BillingLayer } from "../components/licence/billing-bar";
import { CommandMenu } from "../components/navigation/command-menu";
import { NewOrganizationDialog } from "../components/organizations/new-organization-dialog";
import { OrganizationBoundary } from "../components/organizations/organization-boundary";
import { OtherOrganizationGate } from "../components/organizations/other-organization-page";
import { CardNeededDialog } from "../components/plan/card-needed-dialog";
import { FreeRunsHeadsUpDialog } from "../components/plan/free-runs-heads-up-dialog";
import { AccessRequestWatch } from "../components/plugins/access-request-watch";
import { ResumeAccountDeletion } from "../components/settings/delete-account";
import { showBeingDeleted } from "../lib/account-deletion/being-deleted";
import { deletionUnfinished } from "../lib/account-deletion/queries";
import { aiConnectionRequired } from "../lib/ai-connection/queries";
import {
  forgetSignUpClick,
  keepSignUpClick,
  signsInThroughCloud,
  signUpClickApart,
  withSignUpAttributionAsSent,
} from "../lib/auth/hosted";
import {
  connectedThroughDesktop,
  signInRefusedThroughDesktop,
} from "../lib/auth/mutations";
// Loaded with the app, so every answer to who is signed in is heard: another person forgets the page.
import "../lib/auth/person-change";
import {
  type AuthenticatedUser,
  authKeys,
  authProvidersQueryOptions,
  currentUserQueryOptions,
  needsOnboarding,
  refusedForNotBeingItsApp,
  signedInUser,
} from "../lib/auth/queries";
import { resumeUrlFor, signInReturnPath } from "../lib/auth/resume";
import { fittedReturnPath } from "../lib/auth/return-address";
import { forgetSignedIn, rememberSignedIn } from "../lib/auth/was-signed-in";
import {
  letGoOfEarlySocket,
  openEventsSocketEarly,
  waitForEventsSocket,
} from "../lib/channels/early-socket";
import { keepPressAcross } from "../lib/connections/connect-press";
import { CopilotProvider } from "../lib/copilot/provider";
import {
  connectionLost,
  whenConnectionBack,
} from "../lib/desktop/connection-lost";
import { noteUnreachable } from "../lib/desktop/reachability";
import { embedConfig } from "../lib/embed/config";
import {
  EMBED_ANOTHER_PERSON,
  EMBED_REFUSED_DEFAULT_MESSAGE,
  EMBED_UNCONFIRMED,
  type EmbedRefusal,
  embeddedSignedOut,
  renewEmbedSession,
  SIGNED_OUT,
  withoutEmbedRenewal,
} from "../lib/embed/session";
import { ReportedErrorComponent } from "../lib/error-reporting";
import { AppHotkeys } from "../lib/hotkeys/app-hotkeys";
import { firstBillingAnswer } from "../lib/licence/billing";
import { standingInWhileLoadingAgain } from "../lib/load-again";
import { PickerModeAccountSync } from "../lib/models/picker-mode-account-sync";
import { onboardingDestination } from "../lib/onboarding/destination";
import {
  invitationIn,
  rememberInvitationLink,
} from "../lib/organizations/invitation-link";
import {
  linkedOrganizationOf,
  openLinkedOrganization,
} from "../lib/organizations/link-organization";
import { organizationKeys } from "../lib/organizations/queries";
import { restorePersistedReads } from "../lib/persisted-reads";
import { heldConnectReturn } from "../lib/plugins/connect-return";
import { learnShortenedToolNames } from "../lib/plugins/tool-names";
import { serviceTermsRequired } from "../lib/service-terms/queries";
import {
  forgetSupportSession,
  isSupportEntry,
  noteSupportEntry,
  supportSessionMemory,
} from "../lib/support-access/session-memory";
import { SkinAccountSync } from "../skins/account-sync";
import { useSkinId } from "../skins/store";
import { skinBotLook } from "../skins/types";

/** The session renewal the guard runs for an embedded page with no session. Replaced in tests. */
export const authedGuardDeps = { renew: renewEmbedSession };

/** What a hover on a link says when it finds no session: it never renews, so there is no API refusal to repeat. */
const EMBED_NO_SESSION = {
  code: "EMBED_NO_SESSION",
  message: EMBED_REFUSED_DEFAULT_MESSAGE,
};

/** The refusal page, with where the person was headed so "Try again" can take them there. */
function refused(refusal: EmbedRefusal, href: string) {
  return redirect({
    to: "/embed-refused",
    // Only the code: the page says what it says for that code, never a sentence from the address.
    search: { code: refusal.code, next: href },
  });
}

type GuardArgs = {
  context: { queryClient: QueryClient };
  location: {
    pathname: string;
    href: string;
    /** The router always hands it; a test that calls the gate by itself may not. */
    search?: Record<string, unknown>;
    /** The visit's router state: a press that goes on to this page carries it. */
    state?: { connectPressed?: boolean };
  };
  preload: boolean;
};

export const Route = createFileRoute("/_authed")({
  /*
   * Convention for every route: a `beforeLoad` or `loader` called with `preload: true` only reads. A hover
   * runs it too, and must not change what the person did not choose, so the writes below wait for the visit.
   * Embedded, that includes renewing the session: no request renews while a hover's reads run.
   */
  beforeLoad: (args) =>
    keepingPress(args, () =>
      args.preload && embedConfig()
        ? withoutEmbedRenewal(() => guard(args))
        : guard(args),
    ),
  /*
   * Somebody who was signed in sees the app's frame from the main script's arrival, not a blank page, while the
   * checks above run. It draws nothing for a visitor who never signed in (the skeleton reads the flag itself).
   * While a page that stood in for the app ("Back in a moment", no organization) loads it again, that page is drawn
   * instead, so it never gives way to the empty frame or a blank page (lib/load-again.ts).
   */
  pendingComponent: () =>
    standingInWhileLoadingAgain() ?? (
      // The connection line while the checks wait for OpenBot: in the frame where the app draws it, else alone.
      <AppFrameSkeleton line={<ConnectionBanner />} />
    ),
  pendingMs: 0,
  pendingMinMs: 0,
  /*
   * A browser opened at the address of OpenBot on one computer is refused on the first question,
   * who is signed in: OpenBot answers only its own app there. It is told to open the app instead.
   * Every other failure is the app's error screen, and is told to OpenBot (lib/error-reporting.tsx).
   * The refusal is OpenBot answering as it should, and is not.
   */
  errorComponent: (props) =>
    refusedForNotBeingItsApp(props.error) ? (
      <OpenFromApp />
    ) : (
      // A support session's bar over the error page too: a refusal is where staff most need Exit.
      <SupportSessionLayer>
        <ReportedErrorComponent {...props} />
      </SupportSessionLayer>
    ),
  // Mounted INSIDE the authed boundary, not at the root: the runtime endpoint requires a session, so
  // a provider above the sign-in gate would open a run for a visitor who has not signed in yet.
  component: () => (
    // A support session's bar on every page under here, from this one place.
    <SupportSessionLayer>
      {/* The being-deleted page in place of all of it, from the moment the account is found to be being deleted. */}
      <BeingDeletedGate>
        {/* The held page in place of all of it, the moment the organization holds the person out while it is open. */}
        <HeldOutGate>
          {/* A failed payment on every page under here, and OpenBot read-only while its plan is locked. */}
          <BillingLayer>
            <AuthedApp />
          </BillingLayer>
        </HeldOutGate>
      </BeingDeletedGate>
    </SupportSessionLayer>
  ),
});

/**
 * A PRESS THE GATES SEND ELSEWHERE FIRST IS KEPT. A Connect or Reconnect goes on to its page in
 * router state (lib/connections/connect-press.ts), which no redirect carries: a session that lapsed
 * sends the visit to sign-in, and new terms or onboarding send it there first, each bringing the
 * person back to the page with the press gone, so they had to press again. Whichever gate redirects
 * a pressed visit, the press is kept for that page and the person who pressed, taken once on arrival.
 * A hover keeps nothing, and neither does a press nobody is known to have made.
 */
async function keepingPress<T>(
  { context, location, preload }: GuardArgs,
  run: () => Promise<T>,
): Promise<T> {
  const pressedBy =
    !preload && location.state?.connectPressed === true
      ? context.queryClient.getQueryData(currentUserQueryOptions().queryKey)?.id
      : undefined;
  try {
    return await run();
  } catch (thrown) {
    if (pressedBy !== undefined && isRedirect(thrown))
      keepPressAcross(location.pathname, pressedBy);
    throw thrown;
  }
}

async function guard({ context, location, preload }: GuardArgs) {
  /*
   * Embedded, a person who signed out here is refused before anybody is read: a session a renewal
   * started as they signed out may have outlived the attempt to end it (lib/embed/session.ts), and
   * reading the person with it would show them the app again.
   */
  if (embedConfig() && embeddedSignedOut())
    throw refused(SIGNED_OUT, location.href);
  // Support's entry lands with `?support=entered`: this tab asks for its support session from now on.
  if (!preload && isSupportEntry(location.search)) noteSupportEntry();
  /*
   * Nobody signed in only when OpenBot says so, in its own words (lib/auth/signed-out.ts): a network
   * that dropped waits for OpenBot under the connection line ({@link whoIsSignedIn}). Embedded, it is
   * asked without renewing: each request in this read would renew on its own refusal (lib/client.ts),
   * and the host's assertion is good for one use. The visit renews once, below.
   */
  let user = embedConfig()
    ? await withoutEmbedRenewal(() =>
        whoIsSignedIn(context.queryClient, preload),
      )
    : await whoIsSignedIn(context.queryClient, preload);
  /*
   * Embedded, the person is signed in to the app that hosts OpenBot, so the web sign-in screen is
   * never theirs: the host's assertion is traded for a session, and a refusal is shown on its own
   * page. A hover only reads, so it does not renew and is sent there with a generic reason.
   */
  if (!user && embedConfig()) {
    if (preload) throw refused(EMBED_NO_SESSION, location.href);
    forgetSignedIn();
    const renewed = await authedGuardDeps.renew();
    /*
     * Renewed as another person than the page's: it was forgotten for them, and they go on in.
     * Renewed when OpenBot never said whose it is: the gate asks who is signed in itself, below.
     */
    if (
      renewed !== "ok" &&
      renewed.code !== EMBED_ANOTHER_PERSON &&
      renewed.code !== EMBED_UNCONFIRMED
    )
      throw refused(renewed, location.href);
    // Only the answers read as nobody are dropped, so the person is asked for again under the new session.
    await Promise.all([
      context.queryClient.resetQueries({ queryKey: organizationKeys.mine() }),
      context.queryClient.resetQueries({ queryKey: authKeys.currentUser() }),
    ]);
    // Asked again without renewing: this visit has had its one renewal.
    user = await withoutEmbedRenewal(() => signedInUser(context.queryClient));
    if (!user) throw refused(EMBED_NO_SESSION, location.href);
  }
  if (!user) {
    // A socket opened for the last person (lib/channels/early-socket.ts) goes: nobody is signed in now.
    if (!preload) letGoOfEarlySocket();
    /*
     * A support session ends with its cookie: turned off, run out, or left. A tab that was in one is
     * shown that it ended, never OpenBot's sign-in screen, which isn't the support staff member's.
     * Every way it ends comes here (`SignedOutWatch` finds the session gone and loads the page again).
     */
    if (!preload && supportSessionMemory() === "live") {
      forgetSupportSession();
      throw redirect({ to: "/support-ended" });
    }
    // A hover on a link must not leave the invitation behind; only the visit does.
    if (!preload) {
      forgetSupportSession();
      // Nobody is signed in any more, so the next visit must not draw the app's frame before the sign-in screen.
      forgetSignedIn();
      // An invitation's link is kept while they sign in, and home hands them on to it.
      rememberInvitationLink(location.pathname);
    }
    /*
     * The page they opened goes with them (`?next=`, path and query), and sign-in brings them
     * back to it: a link from OpenBot Desktop's Settings, an email or a shared conversation lands
     * where it points, not on home. An invitation's link is the exception, as it has its own way
     * back above; carrying both would hand them on to it twice. A page too long to carry (home's
     * `?ask=`, the what-if page's action) goes as its path, its query kept in this tab until
     * sign-in brings them back (`fittedReturnPath`); a hover keeps nothing.
     */
    let next: string | undefined;
    if (preload)
      next = invitationIn(location.pathname)
        ? undefined
        : signInReturnPath(location.href);
    else if (
      await signsInThroughCloud(
        async () =>
          (
            await context.queryClient.ensureQueryData(
              authProvidersQueryOptions(),
            )
          ).hosted,
      )
    ) {
      const landing = invitationIn(location.pathname)
        ? undefined
        : signUpClickApart(
            // An ad click goes as the visitor's address carried it, not as the router rewrote it.
            withSignUpAttributionAsSent(location.href, window.location),
            window.location.origin,
          );
      next = landing && signInReturnPath(fittedReturnPath(landing.path));
      /*
       * The click of a landing too long to carry waits in this tab for the sign-in screen returning
       * to exactly this page (`keepSignUpClick`), not parked with the rest of its query; any other
       * visit sent here forgets one kept before.
       */
      keepSignUpClick(
        resumeUrlFor(window.location.origin, undefined, next),
        landing?.attribution,
      );
    }
    // Any other OpenBot (or none read): the page as it was, nothing of an ad click read or kept, and
    // none kept by an earlier visit left for the sign-in screen.
    else {
      forgetSignUpClick();
      next = invitationIn(location.pathname)
        ? undefined
        : signInReturnPath(fittedReturnPath(location.href));
    }
    throw redirect({ to: "/sign", search: next ? { next } : {} });
  }
  // Somebody is signed in: a click a long landing kept for the sign-in has gone with it.
  if (!preload) forgetSignUpClick();
  // The design answers this browser keeps are theirs from here (lib/deployment/remembered-design.ts).
  designMemoryFor(user.id);
  /*
   * THE CONVERSATION EVENTS SOCKET OPENS NOW, while the questions below are out, so it is live before
   * the page's first read (lib/channels/early-socket.ts): not on a hover, and not while onboarding
   * is open, where the app keeps no socket (`LiveUpdates`).
   */
  if (!preload && !needsOnboarding(user))
    openEventsSocketEarly(user.id, context.queryClient);
  /*
   * The last model list, Bots and apps this browser saw for this person, back in the cache before
   * any screen asks for them, so the composer and its model picker draw at once and refresh quietly
   * (lib/persisted-reads.ts). Read from this browser's own storage: it never waits on the server.
   * A hover changes nothing: the visit puts them back.
   */
  if (!preload) await restorePersistedReads(context.queryClient, user.id);
  /*
   * A link that names its organization opens there (lib/organizations/link-organization.ts): the
   * app works in it first when it is one of the person's, and the address drops it, landing on the
   * address itself, never home: every notification and link the server writes names its organization.
   * One that isn't theirs stays in the address, and the page says so (`OtherOrganizationGate`). A
   * hover changes nothing, and nor does an
   * embedded OpenBot, which works in the one organization its host named. A switch refused "not now"
   * is asked again; one that still fails leaves the person where they were, told why in the server's
   * own sentence, and the page says what it finds there.
   */
  const linked = linkedOrganizationOf(location.search ?? {});
  if (
    !preload &&
    !embedConfig() &&
    linked !== undefined &&
    (await openLinkedOrganization(context.queryClient, linked)) === "here"
  ) {
    const { [LINK_ORGANIZATION_PARAM]: _named, ...search } =
      location.search ?? {};
    throw redirect({ to: location.pathname, search, replace: true } as never);
  }
  /*
   * The questions the gates below decide on go out together, so the wait is the slowest one and
   * not the sum of them. They are decided in the order they always were: an unfinished deletion,
   * the billing state, terms, onboarding, the AI connection, then the shortened tool names. A question an earlier gate
   * never reads, because it returned or redirected, must not become an unhandled rejection, so each
   * keeps a handler on a side reference; a failure is still thrown where its gate awaits it.
   */
  const unfinished = deletionUnfinished(context.queryClient);
  const terms = serviceTermsRequired(context.queryClient);
  const ai =
    location.pathname !== "/onboarding" && !needsOnboarding(user)
      ? aiConnectionRequired(context.queryClient)
      : null;
  const toolNames = learnShortenedToolNames(context.queryClient);
  /*
   * Which design to draw: the answer this browser kept for the person in this organization, at once,
   * when there is one; the server's is read behind it, and wins. With none kept and a read that
   * failed, it rejects: the gate's error page says OpenBot isn't answering and asks again, never
   * today's design in its place (`redesignToDraw`). Awaited below, where the design is needed.
   */
  const design = redesignToDraw(context.queryClient);
  design.catch(() => undefined);
  // The visit's to wait for: a hover draws nothing.
  const billing = preload ? null : firstBillingAnswer(context.queryClient);
  terms.catch(() => undefined);
  ai?.catch(() => undefined);
  toolNames.catch(() => undefined);
  billing?.catch(() => undefined);
  /*
   * An account still being deleted (a deletion that stopped partway), before everything else: the
   * app is only the page that says so and offers to finish it (`BeingDeletedGate`). A server that
   * refuses every other request for it is found out the same way, by the first refusal
   * (lib/error-reporting.tsx). Asked alongside the others, its refusals of them are answered by
   * the handlers above.
   */
  if (await unfinished) {
    // Showing the page is the visit's to do, not a hover's. The page is drawn without the frame, so
    // a flag left from an earlier visit would draw the frame first on every load.
    if (!preload) {
      forgetSignedIn();
      showBeingDeleted();
      // The page that says so keeps nothing live: the socket opened above goes.
      letGoOfEarlySocket();
    }
    return;
  }
  /*
   * An OpenBot locked until its company pays (`BillingLayer`): waited for here, for a short fixed time,
   * so it is read-only from the first thing drawn, and a message box is never taken from under somebody.
   */
  await billing;
  /*
   * Terms to agree to (OpenBot Cloud), before onboarding and everything else: from anywhere to
   * the terms screen, which remembers where they were headed. The terms screen itself is let
   * through here, past the gates after this one, until they agree.
   */
  if (await terms) {
    if (location.pathname === "/terms") return;
    if (!preload) forgetSignedIn();
    throw redirect({ to: "/terms", search: { next: location.href } });
  }
  /*
   * Somebody who has not finished onboarding goes there and nowhere else. Here rather than in
   * `_app`, so admin and settings are behind the same gate; checked against the destination so
   * the onboarding route itself stays reachable.
   *
   * This gate and the next keep where the person was headed (`?next=`), an invitation's link
   * included, and onboarding's last button takes them there: an app's Reconnect after the move to
   * OpenBot Cloud runs Connect your AI and then opens that app, never home
   * (lib/onboarding/destination.ts).
   */
  const next = onboardingDestination(location.href);
  if (
    needsOnboarding(user) &&
    location.pathname !== "/onboarding" &&
    !onboardingLetsThrough(location, heldConnectReturn())
  ) {
    if (!preload) forgetSignedIn();
    throw redirect({ to: "/onboarding", search: next ? { next } : {} });
  }
  /*
   * Where OpenBot provides no AI (OpenBot Cloud), somebody whose runs have none, neither their own
   * nor their organization's, connects their own before anything else: from anywhere, and
   * somebody who finished onboarding before that step existed too. The onboarding route admits
   * them while it holds. Its question was only asked for somebody who needs no onboarding.
   */
  if (ai && (await ai)) {
    // These pages are drawn without the frame, so a flag left from an earlier visit would draw it, then redirect, on every load.
    if (!preload) forgetSignedIn();
    throw redirect({
      to: "/onboarding",
      search: next ? { step: "ai", next } : { step: "ai" },
    });
  }
  // Before any conversation is drawn, so a long-named action's step never shows its cut name.
  await toolNames;
  /*
   * THE DESIGN IS KNOWN BEFORE ANY PAGE IS DRAWN. Seen on staging: every page only the new design
   * has (Every Bot, Account access, Billing, a member's page, Usage's tokens...) opened from a link
   * or a reload landed on General. The page asked "is the new design drawn?" as it first drew, and
   * both answers to that were still "no": the server's (`useRedesign`, false while its read is on
   * its way) and the mark on `<html>` (`useRedesignDrawn`), which RedesignRoot and the frame put on
   * only in an effect, after the page under them had drawn and sent itself elsewhere. A link within
   * the app never saw it, as the mark was already on.
   *
   * So, as the router's own guides do for auth and flags (decide in the layout route's
   * `beforeLoad`, with the data in the cache, never in a component that draws first): the answer is
   * read here, beside the gates' other questions, and the mark is put on before the first page is
   * drawn. Every page under here then draws with the design known, whichever way it asks. A hover
   * reads it too, into the cache, and marks nothing. Taking the mark off stays RedesignRoot's.
   */
  if ((await design) && !preload) markRedesign(true);
  /*
   * SUBSCRIBE, THEN READ. The conversation events socket opened above is let go live before the
   * page's first read, so nothing said between a read's answer and the socket going live is missed
   * (lib/channels/early-socket.ts). Opened while the questions above were out, it is live by now on
   * a load, and this waits for nothing. Never long: at most a moment (`EVENTS_SOCKET_WAIT_MS`), and
   * not at all when it was refused or closed, or the connection is lost. The page draws anyway, and
   * the socket's first opening reads again what was asked before it was live (lib/live/resync.ts).
   */
  if (!preload && !connectionLost(context.queryClient))
    await waitForEventsSocket();
  /*
   * Only somebody who got past every check into the app is remembered, so the next visit may draw the frame while
   * they run. Onboarding and the terms are let through while the gates still hold, and are drawn without the
   * frame: somebody partway through either would see the frame on their next visit, then be sent back there.
   */
  if (
    !preload &&
    !needsOnboarding(user) &&
    location.pathname !== "/onboarding" &&
    location.pathname !== "/terms"
  )
    rememberSignedIn();
}

/** The longest the gate waits before asking again after OpenBot Desktop said the sign-in still stands. */
const LONGEST_ASK_AGAIN_MS = 30_000;

/** Forgets the answers to who is signed in, so the next question asks OpenBot again. */
function forgetWhoIsSignedIn(queryClient: QueryClient): void {
  queryClient.removeQueries({ queryKey: authKeys.currentUser() });
  queryClient.removeQueries({ queryKey: organizationKeys.mine() });
}

/**
 * The signed-in person, or null when OpenBot says nobody is.
 *
 * Inside an OpenBot Desktop connected to an OpenBot that runs somewhere else, the desktop app holds
 * the sign-in and this page has none to renew: the web sign-in screen would sign in a window that
 * cannot keep it. So OpenBot refusing it is told to the desktop app (`sign_in_refused`), which
 * renews the sign-in. When OpenBot refuses that too, Desktop ends the sign-in itself, says why and
 * shows its own setup, where the person signs in again; if it can't, the sign-in screen is still
 * here. When Desktop can't reach OpenBot to renew it, the sign-in is kept: the connection line shows,
 * and who is signed in is asked again once OpenBot answers. When the renewed sign-in was accepted,
 * it is asked again at once, and then after a growing wait, never in a tight loop.
 *
 * A hover (`preload`) only reads, and never asks the desktop app anything.
 */
async function whoIsSignedIn(
  queryClient: QueryClient,
  preload: boolean,
): Promise<AuthenticatedUser | null> {
  /*
   * Asked first, so the relay's own answer for an OpenBot it couldn't reach is known as the
   * connection lost from the first request, not only once the desktop app has said where it is.
   */
  const connected = await connectedThroughDesktop(queryClient);
  let stillSignedIn = 0;
  for (;;) {
    const user = await signedInUser(queryClient);
    if (user || preload || !connected) return user;
    const answer = await signInRefusedThroughDesktop();
    if (answer === "ended") return null;
    if (answer === "unreachable") {
      noteUnreachable();
      await whenConnectionBack();
    } else {
      // At once, then half a doubling wait and the rest at random, so windows don't ask together.
      const wait = equalJitter(
        Math.min(
          stillSignedIn === 0 ? 0 : 1000 * 2 ** (stillSignedIn - 1),
          LONGEST_ASK_AGAIN_MS,
        ),
      );
      stillSignedIn += 1;
      if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    }
    forgetWhoIsSignedIn(queryClient);
  }
}

function AuthedApp() {
  return (
    // Built again for each person the page is for: nothing a screen held stays for the next one.
    <PersonBoundary>
      {/* Built again for each organization the person works in, the conversation that was running too. */}
      <OrganizationBoundary>
        <CopilotProvider>
          {/*
           * Around everything, the command palette included. It sat outside, so it drew every Bot as a
           * face in the colors of another palette while the sidebar and the Bots list drew its orb.
           */}
          <SkinBotLook>
            <AppHotkeys />
            {/* Nobody signed in any more, found out by a socket or a read refused: the gate again, so the tab signs in. */}
            <SignedOutWatch />
            {/*
             * Every screen kept live (the conversation events socket) and the browser's notices, once,
             * above every frame: no frame has to remember them, and changing frames never drops them.
             */}
            <LiveUpdates />
            {/* That the person opened the signed-in app, once per load, session new or kept. */}
            <AppOpenedReport />
            {/* The same load, counted with the usage pixel: OpenBot Cloud and OpenBot Desktop only, as the server says. */}
            <UsagePixel />
            {/* This browser's push subscription, saved again in each organization OpenBot starts in. */}
            <WebPushKeeper />
            {/* For an admin: requests for apps kept counted, and a notice for a new one while OpenBot is out of sight. */}
            <AccessRequestWatch />
            {/* The skin saved on the account, drawn over the browser's cached one once it loads. */}
            <SkinAccountSync />
            {/* The new design, marked on the page only where the server offers it to this person. */}
            <RedesignRoot />
            {/* How the model picker offers models, kept on the account and drawn over this browser's copy. */}
            <PickerModeAccountSync />
            {/* Opened by the "OpenBot for Business" entry (personal edition and OpenBot Cloud), from whichever skin draws it. */}
            <TeamFeaturesDialog />
            {/*
             * Opened when the free trial is used up, and on every try at something that uses the AI
             * after that, from whichever skin it is tried in (components/plan/card-needed-dialog.tsx).
             */}
            <CardNeededDialog />
            {/*
             * Opened once at 100 free Bot runs to go and once at 50, on OpenBot Cloud: a heads-up that
             * stops nothing (components/plan/free-runs-heads-up-dialog.tsx).
             */}
            <FreeRunsHeadsUpDialog />
            {/* Opened by New organization in the account menu, for somebody who may create one. */}
            <NewOrganizationDialog />
            {/* The command palette, from Cmd/Ctrl+K and from the skins' menus. */}
            <CommandMenu />
            {/* Back from signing in again to delete the account: General settings, where the dialog opens again. */}
            <ResumeAccountDeletion />
            {/* A link into an organization the person isn't in says so, with the way home, wherever it opens. */}
            <OtherOrganizationGate>
              <LastConversationProvider>
                <Outlet />
              </LastConversationProvider>
            </OtherOrganizationGate>
          </SkinBotLook>
        </CopilotProvider>
      </OrganizationBoundary>
    </PersonBoundary>
  );
}

/**
 * Bots are drawn the way the active skin asks for, on every authed page and in every dialog over one.
 * In the new design a Bot is its one orb, in the finish it saved, in every skin: a skin is a variant
 * of the new design's frame, and a Bot drawn as a face in one place and an orb in the next is two
 * Bots to the person.
 */
function SkinBotLook({ children }: { children: ReactNode }) {
  const skinLook = skinBotLook(useSkinId());
  return (
    <BotLookProvider value={useRedesign() ? "orb" : skinLook}>
      {children}
    </BotLookProvider>
  );
}

/**
 * The one page the onboarding gate lets through while onboarding is open: where an app's sign-in,
 * opened in a new tab from Your apps, comes back to.
 *
 * A finished sign-in comes back to the app's own page (`/connections/<app>`, nothing in the query),
 * so that page is let through only in the tab the sign-in was opened in: the tab that holds the
 * note `useConnectInNewTab` wrote for that app (`held`, lib/plugins/connect-return.ts). A failed
 * one comes back to the list with `?connected=failed`, and the per-action verifier with
 * `?authorized=`. Nothing else: the list without a report, another app's page, Settings.
 */
export function onboardingLetsThrough(
  location: { pathname: string; search?: Record<string, unknown> },
  held: string | null,
): boolean {
  if (location.pathname === "/connections") {
    const search = location.search ?? {};
    return search.connected !== undefined || search.authorized !== undefined;
  }
  const app = /^\/connections\/([^/]+)$/.exec(location.pathname)?.[1];
  return app !== undefined && held !== null && decodeURIComponent(app) === held;
}
