import { useNavigate, useRouterState } from "@tanstack/react-router";
import { type ReactNode, useEffect, useRef } from "react";
import { IconHome } from "@/components/icons";
import { inSettings } from "@/components/settings-frame/places";
import { usePhoneViewport } from "@/lib/phone/phone-viewport";
import { PhoneEdgeBack } from "./edge-back";
import { type PhoneTab, PhoneTabBar } from "./tab-bar";

/**
 * THE NEW DESIGN ON A PHONE: the bottom tab bar, and the keyboard states every screen reads.
 *
 * The new design's frame draws it on a small screen only. The tab bar sits at the foot of Home, the
 * Inbox and Settings, beside the page (the page ends where the bar begins). Subthreads and Bots open
 * their lists full screen, with the same tab bar at their foot and Home at their head. A conversation,
 * and a page opened from a tab (a finding, a page of Settings), has no tab bar: the message box, or the
 * page, has the foot of the screen.
 *
 * Moving between tabs never puts the focus in a text field, so the keyboard never rises on its own.
 *
 * In a subthread, a swipe to the right across the transcript goes Back (PhoneEdgeBack): the
 * conversation marks its transcript `data-phone-transcript` and its Back button `data-phone-back`.
 *
 * The frame passes the way to open and close the lists (the side panel's), so this file depends on
 * nothing of the frame's own.
 */

export type PhoneList = "chats" | "bots";

export type PhoneShellProps = {
  /** Open the Subthreads or Bots list full screen, with this head and foot. */
  openList: (
    kind: PhoneList,
    options: { phoneHeader: ReactNode; phoneFooter: ReactNode },
  ) => void;
  /** Close the list shown, if any. */
  closeList: () => void;
  /** The list shown now, or null. */
  listShown: PhoneList | null;
  /** Whether the tab bar is drawn: a skin with tabs of its own draws those instead. Default true. */
  tabs?: boolean;
  /**
   * Hands the frame the way to open a list as its tab opens it (Home at its head, the tab bar at its
   * foot), for a list its address names after a reload; null once the shell is gone.
   */
  shareListOpener?: (open: ((kind: PhoneList) => void) | null) => void;
};

/** Where the Inbox is. */
export const INBOX_PATH = "/inbox";
const SETTINGS_PATH = "/settings";

const LIST_OF: Partial<Record<PhoneTab, PhoneList>> = {
  subthreads: "chats",
  bots: "bots",
};
const TAB_OF: Record<PhoneList, PhoneTab> = {
  chats: "subthreads",
  bots: "bots",
};

/** The tab whose place this is, or null (Home, a conversation). */
export function tabAt(
  pathname: string,
  list: PhoneList | null,
): PhoneTab | null {
  if (list) return TAB_OF[list];
  if (pathname === INBOX_PATH || pathname.startsWith(`${INBOX_PATH}/`))
    return "inbox";
  // Settings and Admin settings are Account's.
  if (inSettings(pathname)) return "account";
  return null;
}

/**
 * Where the tab bar shows at the foot of the page (not in a list, where the list draws its own): the
 * tabs' own first screens only, Home, the Inbox and Settings, as the design has it. A page opened from
 * one of them (a finding, a page of Settings) has its Back at the top and the whole screen, with no
 * tab bar: the prototype draws `.phoneRoutes` for the Subthreads, Bots and Inbox lists and Settings'
 * `general` page only (prototype.html 16875, 20211-20227; its `finding` and `notifications` phone
 * scenes have none).
 */
export function tabBarOnPage(pathname: string): boolean {
  const page = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  return page === "/" || page === INBOX_PATH || page === SETTINGS_PATH;
}

function scrollToTop(element: Element | null) {
  if (!(element instanceof HTMLElement)) return;
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  element.scrollTo({ top: 0, behavior: reduce ? "auto" : "smooth" });
}

export function PhoneShell({
  openList,
  closeList,
  listShown,
  tabs = true,
  shareListOpener,
}: PhoneShellProps) {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const navigate = useNavigate();
  const { notice, dismiss } = usePhoneViewport(true);
  const current = tabAt(pathname, listShown);

  // The notice shows for 2.4s, as the design's does.
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(dismiss, 2400);
    return () => clearTimeout(timer);
  }, [notice, dismiss]);

  const home = (
    <button
      aria-label="Home"
      className="phone-home"
      data-phone-home=""
      onClick={() => {
        closeList();
        void navigate({ to: "/" });
      }}
      type="button"
    >
      <IconHome aria-hidden="true" />
    </button>
  );

  const onTabRef = useRef<(tab: PhoneTab) => void>(() => {});
  const bar = (tab: PhoneTab | null) => (
    <PhoneTabBar current={tab} onTab={(next) => onTabRef.current(next)} />
  );

  onTabRef.current = (tab) => {
    const list = LIST_OF[tab];
    if (tab === current) {
      // Account again, on a page under Settings: back to Settings' own list, as a tab bar pops to its root.
      if (tab === "account" && pathname !== SETTINGS_PATH) {
        void navigate({ to: SETTINGS_PATH });
        return;
      }
      scrollToTop(
        list
          ? document.getElementById("side-panel-body")
          : (document.querySelector("[data-slot=page-scroll]") ??
              document.scrollingElement),
      );
      // Subthreads again: the list for every Bot, as it opens.
      if (list === "chats")
        openList(list, { phoneHeader: home, phoneFooter: bar(tab) });
      return;
    }
    if (list) {
      openList(list, { phoneHeader: home, phoneFooter: bar(tab) });
      return;
    }
    closeList();
    void navigate({ to: tab === "inbox" ? INBOX_PATH : SETTINGS_PATH });
  };

  const openAsTab = useRef<(kind: PhoneList) => void>(() => {});
  openAsTab.current = (kind) =>
    openList(kind, { phoneHeader: home, phoneFooter: bar(TAB_OF[kind]) });
  useEffect(() => {
    if (!shareListOpener) return;
    shareListOpener((kind) => openAsTab.current(kind));
    return () => shareListOpener(null);
  }, [shareListOpener]);

  const onPage = tabs && !listShown && tabBarOnPage(pathname);
  useEffect(() => {
    const root = document.documentElement;
    root.toggleAttribute("data-phone-tabs-shown", onPage);
    return () => root.removeAttribute("data-phone-tabs-shown");
  }, [onPage]);

  return (
    <>
      {onPage ? (
        <div className="phone-tabs-dock" data-phone-tabs-dock="">
          {bar(current)}
        </div>
      ) : null}
      <PhoneEdgeBack />
      <p
        aria-live="polite"
        className="phone-notice"
        data-phone-notice=""
        hidden={!notice}
        role="status"
      >
        {notice}
      </p>
    </>
  );
}
