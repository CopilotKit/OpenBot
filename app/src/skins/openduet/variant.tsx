import { useRouterState } from "@tanstack/react-router";
import { useCallback, useState } from "react";
import type { SkinVariant } from "../types";
import { PageHeader, TabHeader } from "./header";
import { isSkinScreen, tabForPath } from "./places";
import { TabBar } from "./tab-bar";
import { DuetMenu } from "./variant-menu";

/**
 * OPENDUET IN THE NEW DESIGN: the new design's frame, shaped like a phone.
 *
 * Chat and Tasks are one column the width of a phone, centred on a wide screen, with OpenDuet's
 * floating header (the menu, the orb that talks, the person's initial) and its frosted tab bar at
 * the foot. Every other page opens with a back disc and keeps the width the page gives itself. The
 * Bots and their subthreads are the new design's own lists, opened from the menu in the frame's
 * side panel, so order, groups, pins and New Bot work as they do everywhere else; a Bot's computer
 * and settings open in the same side panel, beside the column.
 *
 * The pages are the new design's: main chats, subthreads, the dock, Inbox and the glass message box,
 * in the new design's colours and each Bot's finish. OpenDuet keeps its shape, its type and its
 * pill-shaped, finger-sized controls (variant.css). It opens no connection of its own: the frame's
 * one live connection serves it.
 */
export const openduetVariant: SkinVariant = {
  rails: "hidden",
  ownsPhoneTabs: true,
  column: (pathname) => (tabForPath(pathname) ? "phone" : "page"),
  Top: DuetTop,
  Bottom: DuetBottom,
};

function useDuetPlace() {
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  });
  return {
    pathname,
    tab: tabForPath(pathname),
    ownScreen: isSkinScreen(pathname),
  };
}

function DuetTop() {
  const { pathname, tab, ownScreen } = useDuetPlace();
  const [menuOpen, setMenuOpen] = useState(false);
  // Any navigation closes the menu, a Bot or a page picked from inside it included.
  const [shownPath, setShownPath] = useState(pathname);
  if (shownPath !== pathname) {
    setShownPath(pathname);
    setMenuOpen(false);
  }
  // The page's column, where the composer the orb talks through is drawn.
  const [main, setMain] = useState<HTMLElement | null>(null);
  const anchor = useCallback((node: HTMLElement | null) => {
    setMain(node?.closest<HTMLElement>(".shell-main") ?? null);
  }, []);
  return (
    <>
      <span hidden ref={anchor} />
      {tab ? (
        <TabHeader
          floating={ownScreen}
          main={main}
          menuOpen={menuOpen}
          onMenu={() => setMenuOpen(true)}
        />
      ) : (
        <PageHeader main={main} />
      )}
      <DuetMenu onOpenChange={setMenuOpen} open={menuOpen} />
    </>
  );
}

function DuetBottom() {
  const { tab } = useDuetPlace();
  return tab ? <TabBar current={tab} /> : null;
}
