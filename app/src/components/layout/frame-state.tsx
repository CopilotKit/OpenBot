import type { LinkProps } from "@tanstack/react-router";
import { Link, useRouter } from "@tanstack/react-router";
import type * as React from "react";
import { Button } from "@/components/ui/button";
import { useConversationBackLabel } from "@/lib/channels/conversation-name";
import { pageBefore } from "@/lib/history-trail";
import { NO_ACCESS, type NoAccessThing } from "@/lib/no-access";
import type { BackButton } from "./page-shell";
import { RedesignPage } from "./redesign-page";

/**
 * A WHOLE-PAGE STATE IN THE NEW DESIGN'S FRAME: what the content lane shows in place of a page that
 * can't be drawn, in the design's page (`RedesignPage`: Back at the top left, the title under it,
 * the design's hint under that), so the rails, the list and the banners stay where they are and the
 * person is never taken somewhere else without being told.
 *
 * Each state is its own, as the design keeps them apart (hold, offline, unavailable, denied, feature
 * off, stale and partial are separate states): `unavailable` is an address or an item that isn't
 * there (an unknown address, a deleted conversation or Bot), `error` a page that failed to draw
 * (`RouteError`), `denied` a thing the server refused this person (`NoAccessState`, for a Bot, a
 * conversation, a routine, an Inbox item or a file). A hold says "Back in a moment"
 * (`UnavailablePage`), offline is the connection line, and a link into another organization is its
 * own page (`OtherOrganizationPage`). `data-frame-state` carries which one it is, for tests and for
 * anything that has to tell them apart.
 */
export function FrameState({
  state,
  title,
  said,
  slot,
  children,
}: {
  state: "unavailable" | "error" | "denied";
  title: string;
  said: React.ReactNode;
  /** A `data-slot` of its own, kept from the look this replaces (`conversation-gone`). */
  slot?: string;
  children?: React.ReactNode;
}) {
  const back = useFrameStateBack();
  return (
    // No box of its own: the page fills the lane as any page does.
    <div
      className="contents"
      data-frame-state={state}
      data-slot={slot ?? "frame-state"}
    >
      <RedesignPage
        backButton={back}
        description={said}
        title={title}
        width="prose"
      >
        {children ? <div data-slot="frame-state-body">{children}</div> : null}
      </RedesignPage>
    </div>
  );
}

/**
 * Where such a state's Back goes, as the design has it: the page the person came from in this
 * window, named as Settings' Back names it ("‹ Home", or the conversation's name), and back through
 * the history so it comes back as it was left; with none (opened from a link, in a new window), Home.
 */
function useFrameStateBack(): BackButton {
  const router = useRouter({ warn: false });
  const here = router?.state.location.pathname;
  const before = router ? pageBefore(router) : null;
  const to = before && before !== here ? before : "/";
  const conversation = useConversationBackLabel(to);
  return {
    label: to === "/" ? "Home" : (conversation ?? "Back"),
    linkProps: { to } as unknown as LinkProps,
  };
}

/**
 * A THING THE SERVER REFUSED THIS PERSON (`refusedAccess`), in the new design's frame: the design's
 * denied state, in place of the whole page, so nothing of the thing is drawn (no name in a header,
 * no tabs, no transcript). It says what kind of thing it was and who can let them in, with Back to
 * where they came from and, when Back doesn't already go there, Home. One piece for every kind, so a
 * Bot, a conversation, a routine, an Inbox item and a file are refused in the same way.
 *
 * The design: "Keep a readable access-lost state without cached protected content. Offer switch,
 * request or return." OpenBot has no request to send for these, so it names who to ask; a link into
 * another organization is `OtherOrganizationPage`, which says who can invite them.
 */
export function NoAccessState({ thing }: { thing: NoAccessThing }) {
  const words = NO_ACCESS[thing];
  const backGoesHome = useFrameStateBack().linkProps.to === "/";
  return (
    <FrameState
      said={words.said}
      slot="no-access"
      state="denied"
      title={words.title}
    >
      {backGoesHome ? null : (
        <div className="flex flex-wrap gap-2">
          <Button render={<Link to="/" />} variant="outline">
            Home
          </Button>
        </div>
      )}
    </FrameState>
  );
}

/**
 * The same denied state where the thing sits in a part of the frame rather than the whole lane: the
 * side panel (a Bot's settings, a file beside a conversation) and a conversation whose access ended
 * while it was open. The same words, the same `data-frame-state`, centred in the place it replaces,
 * with no Back of its own: the panel has its own, and a conversation's rails are beside it.
 */
export function NoAccessNotice({
  thing,
  announced = true,
  children,
}: {
  thing: NoAccessThing;
  /** False where what holds it is already the status that announces it. */
  announced?: boolean;
  children?: React.ReactNode;
}) {
  const words = NO_ACCESS[thing];
  return (
    <div
      data-frame-state="denied"
      data-slot="no-access-notice"
      role={announced ? "status" : undefined}
    >
      <p data-slot="no-access-title">{words.title}</p>
      <p data-slot="no-access-said">{words.said}</p>
      {children}
    </div>
  );
}

/** What an address that leads nowhere says: nothing is at it, and why that may be. */
export const UNKNOWN_ADDRESS = {
  title: "This page isn't available",
  said: "There's nothing at this address. The link may be old, or it may have a typo.",
} as const;

/** An address this app has no page for, in the new design's frame: said so, with the way back. */
export function UnknownAddressState() {
  return (
    <FrameState
      said={UNKNOWN_ADDRESS.said}
      state="unavailable"
      title={UNKNOWN_ADDRESS.title}
    />
  );
}
