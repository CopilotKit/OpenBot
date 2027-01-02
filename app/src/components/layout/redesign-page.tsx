import { Link, type LinkProps, useRouter } from "@tanstack/react-router";
import type * as React from "react";
import { useLayoutEffect, useRef } from "react";
import { IconSearch, IconX } from "@/components/icons";
import { openCommandMenu } from "@/components/navigation/command-menu";
import {
  InSkinHead,
  useReportPageTitle,
  useSkinHead,
} from "@/components/redesign-shell/head-slot";
import {
  inSettings,
  sectionOf,
  settingsOwnParent,
  settingsParent,
} from "@/components/settings-frame/places";
import { useConversationBackLabel } from "@/lib/channels/conversation-name";
import { appPageBeforeSettings, goBackToApp } from "@/lib/history-trail";
import { keepsPlace } from "@/lib/list-place";
import { cn } from "@/lib/utils";
import { Button } from "../ui/button";
import { PageIntro, type ShellWidth } from "./page-parts";
import { type BackButton, PageBackLink } from "./page-shell";

/**
 * A CONFIGURATION PAGE IN THE NEW DESIGN: `PageShell` draws this while the new design is drawn.
 *
 * The design's settings page, as one grid over the scroller: the Back link at the top left, the
 * search at the top right, the title under them, then the page, which scrolls on its own under a
 * title that stays put. On a phone the bar is one row: Back, the title, the search. Every measure is
 * in components/layout/redesign-page.css; this file only lays the parts out and decides where Back
 * goes.
 *
 * WHERE BACK GOES. In Settings and Admin, the parent Settings names for the page itself first
 * (`settingsOwnParent`: Invoices goes back to Billing, whatever today's design gives it). Else the
 * page's own `backButton`. Else, in Settings and Admin, the page it sits under (`settingsParent`: an
 * Admin page goes back to Admin settings). Else a section's own page
 * leaves Settings, back to where the person was ("‹ Home"); on a phone, where Settings is one list,
 * it goes back to that list instead. A page that closes (`closes`, its X in the action) has no Back.
 */
export function RedesignPage({
  action,
  backButton,
  children,
  className,
  closes = false,
  description,
  learnMore,
  media,
  page,
  phoneTitle,
  title,
  width,
}: {
  action?: React.ReactNode;
  backButton?: BackButton;
  children: React.ReactNode;
  className?: string;
  /** The page closes with an X in its action (`ClosePage`) rather than going back. */
  closes?: boolean;
  description?: React.ReactNode;
  learnMore?: React.ReactNode;
  media?: React.ReactNode;
  page?: string;
  phoneTitle?: string;
  title: string;
  width: ShellWidth;
}) {
  const router = useRouter({ warn: false });
  const pathname = page ?? "";
  const settings = inSettings(pathname);
  const exists = (path: string) => routeExists(router, path);
  // A page that closes (a Bot's page in Bot admin) has its X as its one way out: no Back as well.
  const listed = settings ? settingsParent(pathname) : undefined;
  const parent = closes
    ? undefined
    : ((settings ? settingsOwnParent(pathname) : undefined) ??
      // A Back of the page's own to the page Settings lists above it says that page's name, as listed.
      (backButton && listed && backButton.linkProps.to === listed.linkProps.to
        ? { ...backButton, label: listed.label }
        : backButton) ??
      listed);
  const leave = useLeaveSettings(settings && !parent && !closes);
  const isGeneral = pathname === "/settings" || pathname === "/settings/";
  const sectionPage =
    settings && !parent && !!sectionOf(pathname, exists) && !isGeneral;

  const scroller = useRef<HTMLDivElement>(null);
  // Another page opens at its top, as `PageColumn` does it.
  useLayoutEffect(() => {
    if (page === undefined) return;
    const element = scroller.current;
    if (element && element.scrollTop !== 0) element.scrollTop = 0;
  }, [page]);

  const skinHead = useSkinHead();
  // The page's name, for a skin's bar that names the page it is on (OpenDots' breadcrumb).
  const reportTitle = useReportPageTitle(title);

  return (
    <div
      className="redesign-page"
      data-slot="page-shell"
      data-width={width}
      ref={reportTitle}
    >
      <div data-slot="settings-bar">
        {parent ? (
          <PageBackLink back={parent} className="settings-back" />
        ) : leave ? (
          <>
            <PageBackLink
              back={leave}
              className={cn(
                "settings-back",
                sectionPage ? "phone:hidden" : undefined,
              )}
            />
            {sectionPage ? (
              <PageBackLink
                back={{ label: "Settings", linkProps: { to: "/settings" } }}
                className="settings-back hidden phone:inline-flex"
              />
            ) : null}
          </>
        ) : (
          <span aria-hidden />
        )}
        <div data-slot="page-heading">
          {media}
          {/* `data-title`: the page's name for the window's title (settings-frame/behaviour.tsx). */}
          <h1 data-slot="page-title" data-title={title} tabIndex={-1}>
            {phoneTitle ? (
              <>
                <span className="phone:hidden">{title}</span>
                <span className="hidden phone:inline">{phoneTitle}</span>
              </>
            ) : (
              title
            )}
          </h1>
        </div>
        {/*
         * Under a skin's bar the search is in the bar (head-slot.tsx), or not drawn where the bar has
         * its own: one search, never a second row of the page's buttons under the bar.
         */}
        {settings && !(skinHead.element && skinHead.ownSearch) ? (
          <InSkinHead>
            <Button
              aria-keyshortcuts="Meta+K Control+K"
              aria-label="Search OpenBot"
              data-slot="settings-search"
              onClick={() => openCommandMenu()}
              size="icon"
              title="Search OpenBot"
              variant="ghost"
            >
              <IconSearch />
            </Button>
          </InSkinHead>
        ) : null}
        {action ? <div data-slot="page-action">{action}</div> : null}
      </div>
      <div data-slot="page-scroll" ref={scroller} {...keepsPlace("page")}>
        <div className={className} data-slot="page-body">
          {description ? (
            <PageIntro learnMore={learnMore}>{description}</PageIntro>
          ) : null}
          {children}
        </div>
      </div>
    </div>
  );
}

/**
 * Whether this app has a page at `path`. An index page is listed by the router with its slash
 * ("/admin/"), a page under a layout without one.
 */
export function routeExists(
  router: { routesByPath: object } | undefined | null,
  path: string,
): boolean {
  const routes = router?.routesByPath;
  if (!routes) return false;
  return Object.hasOwn(routes, path) || Object.hasOwn(routes, `${path}/`);
}

/**
 * The way out of Settings: back to the last page of the app before it, named as the design names
 * it ("‹ Home", or the conversation's name), through the history so it comes back as it was left.
 * With no such page in this window (Settings opened from a link), Home.
 */
function useLeaveSettings(wanted: boolean): BackButton | undefined {
  const router = useRouter({ warn: false });
  const before =
    wanted && router ? appPageBeforeSettings(router, inSettings) : null;
  const conversation = useConversationBackLabel(before);
  if (!wanted || !router) return undefined;
  const to = before ?? "/";
  const label = to === "/" ? "Home" : (conversation ?? "Back");
  return {
    label,
    linkProps: { to } as unknown as LinkProps,
    onClick: (event: React.MouseEvent) => {
      if (goBackToApp(router, undefined, inSettings)) event.preventDefault();
    },
  };
}

/** A page that closes, in the new design's bar: its action, then an X to where it was opened over. */
export function ClosePage({
  action,
  close,
}: {
  action?: React.ReactNode;
  close: { linkProps: LinkProps; label: string; title: string };
}) {
  return (
    <div className="flex items-center gap-2">
      {action}
      <Button
        aria-label={close.label}
        render={(props) => <Link {...close.linkProps} {...props} />}
        size="icon-lg"
        title={close.title}
        variant="outline"
      >
        <IconX />
      </Button>
    </div>
  );
}
