import {
  type HistoryState,
  type LinkProps,
  type ParsedLocation,
  useLocation,
  useRouter,
} from "@tanstack/react-router";
import { useCallback, useEffect } from "react";

/**
 * A Bot's page goes back where it was opened from, and says so: "‹ Bots" from the roster, the
 * conversation's title from a conversation, the other Bot's name from another Bot's page. It used to
 * say "‹ Bots" whatever the way in, and a Bot opened from the sidebar or from a conversation offered
 * to go back to a page the person had never been on.
 *
 * Every link to a Bot's page is made with {@link useBotPageLink}, which puts the page the person is
 * on, by name, in the new entry's history state. The links between the Bot's page and its own pages
 * (Memory, Setup and the rest) pass it along with {@link keepCameFrom}, so coming back up from them
 * finds it still there. A reload keeps it, as the browser keeps an entry's state. Opened with no way
 * in of the app's (a new tab, a pasted link), the page has none, and Back is "‹ Bots": the page sits
 * under Bots, and on a narrow window the sidebar is folded away.
 */

declare module "@tanstack/react-router" {
  interface HistoryState {
    /** Set by a link to a Bot's page ({@link useBotPageLink}): where it was opened from. */
    cameFrom?: CameFrom;
  }
}

/** A page to go back to, as a Bot's page was given it. */
export type CameFrom = {
  /** The Bot whose page it was given to. Any other Bot's page ignores it. */
  agentId: string;
  /** What Back says: the name the page goes by ({@link useNamesThisPage}), or "Back". */
  label: string;
  pathname: string;
  search: Record<string, unknown>;
  /**
   * That page's own way back, when it was a Bot's page too: going back hands it over again, so a
   * person who went from one Bot to another and back still finds the way they first came in.
   */
  before?: CameFrom;
};

/** How many ways back a chain of Bots keeps: enough to retrace, never an ever-growing entry. */
const KEPT = 4;

/**
 * What the page on screen is called, as it said itself ({@link useNamesThisPage}): the last to say
 * so is on top. A stack, so a sheet that names itself over a page gives the page its name back when
 * it closes.
 */
const shown: { name: string }[] = [];

/** The name the page on screen goes by, if it said one. */
function shownName(): string | undefined {
  return shown.at(-1)?.name;
}

/**
 * Says what the page on screen is called, for a Bot's page opened from it to put on its Back. Every
 * page drawn with `PageShell` says its title; a conversation, its title; home, "Home". A page that
 * says nothing is still gone back to, as "Back".
 */
export function useNamesThisPage(name: string | undefined): void {
  useEffect(() => {
    if (!name) return;
    const mine = { name };
    shown.push(mine);
    return () => {
      const at = shown.indexOf(mine);
      if (at >= 0) shown.splice(at, 1);
    };
  }, [name]);
}

function capped(
  cameFrom: CameFrom | undefined,
  depth = KEPT,
): CameFrom | undefined {
  if (!cameFrom || depth === 0) return undefined;
  return { ...cameFrom, before: capped(cameFrom.before, depth - 1) };
}

/** Whether the person is on the Bot's page or one of its own pages (`/bots/<id>/memory`). */
function onBotsOwnPages(pathname: string, agentId: string): boolean {
  const page = `/bots/${encodeURIComponent(agentId)}`;
  return pathname === page || pathname.startsWith(`${page}/`);
}

/**
 * The way back to give a Bot's page opened from `here`: `here`, by name. From the Bot's own pages
 * (the sidebar's gear while on its Memory), the way back the Bot's page was already given.
 */
export function cameFromHere(
  here: Pick<ParsedLocation, "pathname" | "search" | "state">,
  agentId: string,
): CameFrom | undefined {
  const given = here.state.cameFrom;
  if (onBotsOwnPages(here.pathname, agentId))
    return given?.agentId === agentId ? given : undefined;
  return {
    agentId,
    label: shownName() ?? "Back",
    pathname: here.pathname,
    search: here.search as Record<string, unknown>,
    before: capped(given, KEPT - 1),
  };
}

/**
 * A link to a Bot's page that remembers where it was opened from, for `Link` and `navigate`:
 * `<Link {...toBotPage(bot.id)} />`. The page is read when the link is followed, not when it is
 * drawn, so a link drawn once (the sidebar's) still says the page the person is on now.
 */
export function useBotPageLink() {
  const router = useRouter();
  return useCallback(
    (agentId: string) =>
      ({
        params: { agentId },
        state: (): HistoryState => {
          const cameFrom = cameFromHere(router.latestLocation, agentId);
          return cameFrom ? { cameFrom } : {};
        },
        to: "/bots/$agentId",
      }) as const,
    [router],
  );
}

/**
 * For a link between a Bot's page and its own pages, either way: the way back the Bot's page was
 * given goes along, so it is there again when the person comes back up to it.
 */
export function keepCameFrom(here: HistoryState): HistoryState {
  return here.cameFrom ? { cameFrom: here.cameFrom } : {};
}

/** The Bot page's Back: where it was opened from, by name, or else the Bots it sits under. */
export function useBotPageBack(agentId: string): {
  label: string;
  linkProps: LinkProps;
} {
  const cameFrom = useLocation({
    select: (location) => location.state.cameFrom,
  });
  if (cameFrom?.agentId !== agentId)
    return { label: "Bots", linkProps: { to: "/bots" } };
  return {
    label: cameFrom.label,
    linkProps: {
      search: cameFrom.search,
      state: cameFrom.before ? { cameFrom: cameFrom.before } : {},
      // A page's own address, as it was, not a route's pattern with its params.
      to: cameFrom.pathname as never,
    },
  };
}
