import { useRouterState } from "@tanstack/react-router";
import { type JSX, type ReactNode, useLayoutEffect } from "react";
import { IconLoader } from "@/components/icons";
import { SectionPanel } from "@/components/layout/section-panel";
import { SidebarShell } from "@/components/layout/sidebar-shell";
import { Strip } from "@/components/layout/strip";
import {
  Sidebar,
  SidebarContent,
  SidebarGroup,
  SidebarInset,
  SidebarMenu,
} from "@/components/ui/sidebar";
import { Skeleton } from "@/components/ui/skeleton";
import { wasSignedIn } from "@/lib/auth/was-signed-in";
import { useDesignToDraw } from "@/lib/deployment/queries";
import { markForPlaceholder } from "@/lib/deployment/redesign-root";
import {
  beforeCapabilities,
  navigationFor,
  onTheStrip,
  sidebarNavigation,
} from "@/lib/navigation";
import {
  CONVERSATIONS,
  type SectionId,
  sectionForPath,
  sectionHasPanel,
  sectionRoutesFor,
} from "@/lib/sections";
import { cn } from "@/lib/utils";
import { useSkinId } from "@/skins/store";
import { skinDrawsOwnFrame } from "@/skins/types";

/*
 * The pages `_authed` draws without `_app`'s frame. Admin and Settings have a frame of their own,
 * with a different sidebar, so the app's frame drawn there would change shape when the page came.
 */
const FRAMELESS = ["/onboarding", "/terms", "/sign-in", "/admin", "/settings"];

/*
 * The sections as the real strip draws them on its first render, before the edition and the role
 * are known (`useNavigationItems`): without Memory, which the personal edition never has, so a
 * `/memory` that is no section yet opens on Conversations here as it does there. No question is
 * asked of the server. A skeleton is drawn while those questions run.
 */
const NAVIGATION = beforeCapabilities(navigationFor(undefined));
const SECTION_ROUTES = sectionRoutesFor(NAVIGATION);
const STRIP_DESTINATIONS = sidebarNavigation(NAVIGATION).filter(onTheStrip);

const PANEL_TITLES: Partial<Record<SectionId, string>> = {
  [CONVERSATIONS]: "Conversations",
  bots: "Bots",
};

const WIDTHS = ["w-3/5", "w-4/5", "w-1/2", "w-2/3", "w-3/4"] as const;
const PANEL_ROWS = 8;

// The pulse stands still when less motion is asked for, as `LoadingRows`' does.
const BAR = "motion-reduce:animate-none";

function outsideTheFrame(pathname: string): boolean {
  return FRAMELESS.some(
    (path) => pathname === path || pathname.startsWith(`${path}/`),
  );
}

/** A circle where the orb or the person's avatar will be: 28px in a 36px square, as theirs are. */
function RoundMark() {
  return (
    <div className="flex size-9 shrink-0 items-center justify-center">
      <Skeleton className={cn("size-7 rounded-full", BAR)} />
    </div>
  );
}

/**
 * One section on the strip with neither icon nor name yet. The classes are `StripItem`'s (strip.tsx),
 * whose icon and name are the person's menu, so each placeholder is as tall as the section it holds.
 */
function StripRow() {
  return (
    <div className="flex w-full shrink-0 flex-col items-center gap-1 px-0.5 py-1">
      <Skeleton className={cn("size-9 rounded-lg", BAR)} />
      {/* One line of the name's own type, `text-xs leading-tight`, with the bar in it. */}
      <div className="flex h-[1.25em] items-center text-xs">
        <Skeleton className={cn("h-3 w-8", BAR)} />
      </div>
    </div>
  );
}

/**
 * One conversation that hasn't loaded. The classes are `ChannelRow`'s (conversations-panel.tsx) and
 * `ChannelItemContent`'s, which need the conversation itself: a 32px avatar beside two lines.
 */
function ConversationRow({ index }: { index: number }) {
  return (
    <div className="flex w-full flex-row items-center gap-2 rounded-lg px-2.5 py-2">
      <Skeleton className={cn("size-8 shrink-0 rounded-full", BAR)} />
      <div className="min-w-0 flex-1">
        <div className="flex h-5 items-center">
          <Skeleton
            className={cn("h-3.5", WIDTHS[index % WIDTHS.length], BAR)}
          />
        </div>
        <div className="mt-px flex h-4 items-center">
          <Skeleton className={cn("h-3 w-2/5", BAR)} />
        </div>
      </div>
    </div>
  );
}

/**
 * The app's frame with nothing in it, for somebody who was signed in last time, while the sign-in
 * checks run: the strip, the panel where the open page has one, and the page's empty panel. Drawn
 * from the same shell, strip and panel as `AppFrame` (routes/_authed/_app.tsx), so when the real
 * frame takes its place nothing moves.
 *
 * Drawn in the design the person gets: the server's answer, or before it the one this browser kept
 * for them (`useDesignToDraw`, lib/deployment/remembered-design.ts), so a returning person is drawn
 * in their own design from the first frame. Not knowing draws neither design's frame
 * (`NeutralPending`), never today's by default. FOUND ON STAGING BUILD 305 (1 Jan 2027), every answer
 * held 5 s: a returning person in the new design saw today's frame, its Conversations panel and
 * strip, for the whole wait, because this drew today's frame whenever the answer wasn't a yes.
 *
 * Neither frame for somebody who may not be signed in (they may be on their way to the sign-in
 * screen), under a skin that draws its own frame, or on a page `_app` doesn't frame.
 *
 * `line` is the connection line (`ConnectionBanner`), drawn where `AppFrame` draws it, at the top of
 * the page's panel, while the checks wait for OpenBot. With no frame to draw it is drawn alone.
 */
export function AppFrameSkeleton({
  line = null,
}: {
  line?: JSX.Element | null;
} = {}): JSX.Element | null {
  const ownFrame = skinDrawsOwnFrame(useSkinId());
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  });
  const design = useDesignToDraw();
  if (ownFrame) return line;
  /*
   * Not knowing the design is the same wait everywhere: a first visit, and Admin's, Settings' and
   * onboarding's pages, which draw their own frame, drew nothing here and stayed white.
   */
  if (design === undefined) return <NeutralPending>{line}</NeutralPending>;
  if (!wasSignedIn() || outsideTheFrame(pathname)) return line;
  if (design)
    return (
      <NewDesignSkeleton list={!isInboxPath(pathname)}>
        {line}
      </NewDesignSkeleton>
    );
  // A page no section owns opens on Conversations, as `SectionProvider` does on a first page.
  const section = sectionForPath(pathname, SECTION_ROUTES) ?? CONVERSATIONS;
  return <FrameSkeleton section={section}>{line}</FrameSkeleton>;
}

function isInboxPath(pathname: string): boolean {
  return pathname === "/inbox" || pathname.startsWith("/inbox/");
}

/**
 * WHILE THE DESIGN ISN'T KNOWN: the page's own ground, nothing of either design's frame, and a
 * spinner in the middle, said to a screen reader as OpenBot loading. Whichever design comes replaces
 * it, never the other design. The connection line is drawn in it.
 *
 * It carries on from the page's own boot screen (index.html: the ground at once, "Loading…" after a
 * second), which goes the moment the app draws anything: the spinner fades in after the same second,
 * so a quick answer never flashes it. As the leaders do for a wait of one to ten seconds: an
 * indeterminate spinner, none under a second (nngroup.com/articles/progress-indicators,
 * primer.style/ui-patterns/loading). FOUND ON STAGING, 1 JAN 2027: with the design's answer held 5 s,
 * the page was plain white, with no sign it was loading.
 */
function NeutralPending({ children }: { children?: ReactNode }) {
  return (
    <div
      aria-busy="true"
      className="flex min-h-svh flex-col bg-background"
      data-slot="frame-pending"
    >
      {children}
      <div
        aria-label="Loading OpenBot"
        className="flex flex-1 items-center justify-center"
        role="status"
      >
        <span className="fade-in fill-mode-both animate-in delay-1000 duration-200">
          <IconLoader
            aria-hidden="true"
            className="size-5 animate-spin text-muted-foreground motion-reduce:animate-none"
          />
        </span>
      </div>
    </div>
  );
}

/**
 * THE NEW DESIGN'S FRAME WITH NOTHING IN IT, for a returning person in the new design while the
 * sign-in checks run: the Bot rail's column and the subthread list's (none beside Inbox, as the frame
 * draws it), from the frame's own classes (shell.css, rail.css), so when the frame takes its place
 * nothing moves. The phone's frame has no rails. Not the frame (`data-frame-placeholder`): a screen
 * reader hears only that the page is busy.
 */
function NewDesignSkeleton({
  list,
  children,
}: {
  list: boolean;
  children?: ReactNode;
}) {
  // The new design's tokens, on <html> before the first paint (redesign-root.tsx).
  useLayoutEffect(() => markForPlaceholder(), []);
  return (
    <div className="redesign-shell" data-frame-placeholder="">
      {/* Important: shell.css lays the rails out with a stronger selector than a variant's. */}
      <div aria-hidden="true" className="shell-rails phone:hidden!">
        <div className="bot-rail" />
        {list ? (
          <div className="h-full w-(--shell-list) flex-none bg-(--rail)" />
        ) : null}
      </div>
      <div aria-busy="true" className="shell-main">
        {children}
      </div>
    </div>
  );
}

/**
 * THE FRAME'S PLACEHOLDER AROUND A PAGE: the strip and `section`'s panel as skeletons, from the same
 * shell as `AppFrame`, with `children` where the page goes. `AppFrameSkeleton` draws it while the
 * signed-in checks run; onboarding's first task draws its conversation inside it, so the app's real
 * frame takes the placeholder's place when the first task is sent and nothing around it moves.
 */
export function FrameSkeleton({
  section,
  children,
  busy = true,
  className,
  sidebarClassName,
  insetClassName,
}: {
  section: SectionId;
  children?: ReactNode;
  /** Nothing in the page is there yet (the checks still run): said to a screen reader. */
  busy?: boolean;
  className?: string;
  sidebarClassName?: string;
  insetClassName?: string;
}): JSX.Element {
  const panel = sectionHasPanel(section);
  return (
    <SidebarShell
      className={cn("app-frame h-svh overflow-hidden", className)}
      panel={{ available: panel, reveal: () => {} }}
    >
      {/* The classes are `AppSidebar`'s (app-sidebar.tsx), which needs the person's sections. */}
      <Sidebar
        aria-hidden="true"
        className={cn(
          "overflow-hidden border-sidebar-border in-data-[desktop-titlebar=overlay]:pt-2",
          sidebarClassName,
        )}
        collapsible="icon"
      >
        <div className="flex h-full min-h-0 flex-row" data-desktop-drag="">
          <Strip footer={<RoundMark />} header={<RoundMark />}>
            {[CONVERSATIONS, ...STRIP_DESTINATIONS.map(({ id }) => id)].map(
              (id) => (
                <StripRow key={id} />
              ),
            )}
          </Strip>
          {panel ? (
            <SectionPanel title={PANEL_TITLES[section]}>
              <SidebarContent className="overflow-hidden">
                <SidebarMenu>
                  {/* The classes are `ConversationsPanel`'s, with its search box's height. */}
                  <SidebarGroup className="gap-px pt-0">
                    <Skeleton className={cn("h-9 rounded-lg", BAR)} />
                    <div className="h-2 w-full" />
                    {Array.from({ length: PANEL_ROWS }, (_, index) => (
                      // biome-ignore lint/suspicious/noArrayIndexKey: placeholders have no identity of their own.
                      <ConversationRow index={index} key={index} />
                    ))}
                  </SidebarGroup>
                </SidebarMenu>
              </SidebarContent>
            </SectionPanel>
          ) : null}
        </div>
      </Sidebar>
      <SidebarInset
        aria-busy={busy ? "true" : undefined}
        className={cn("min-h-0 overflow-hidden", insetClassName)}
      >
        {children}
      </SidebarInset>
    </SidebarShell>
  );
}
