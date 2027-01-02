import {
  onlineManager,
  type Query,
  type QueryClient,
} from "@tanstack/react-query";
import { heldBusy } from "./held-busy";
import {
  type ChannelPage,
  type ChannelSummary,
  channelKeys,
  FIRST_ROSTER_PAGE,
  holdsRosterTop,
  type RosterCache,
  type RosterPageParam,
  readRosterPage,
  rosterPageParam,
} from "./queries";

/*
 * THE ROSTER IS READ AGAIN FROM ITS FIRST PAGE, NOT FROM EVERY PAGE IT HOLDS.
 *
 * A reconnect, the server's word that it may have missed something, and a Bot's line in a
 * conversation no page holds all used to mark the whole roster stale, and TanStack Query reads an
 * infinite query again page by page, in a row, from the first: somebody who had scrolled through a
 * few thousand conversations waited on a few dozen reads one after another before the sidebar was
 * right, every time the socket came back. What those moments can change is almost all at the top:
 * a conversation somebody spoke in moves to the top of the roster, and a new one starts there. So
 * the first page is read again on its own and laid over what is held (`withFreshHead`), and the
 * pages under it keep their rows, less any that moved up.
 *
 * This is how the leaders keep a long list live: ChatGPT's sidebar and Slack's channel list read
 * the newest page and patch the rest from their sockets, rather than reading the list again.
 */

/** The sort key the server orders the roster by: pinned first, then newest activity, then id. */
function sortKey(channel: ChannelSummary): [number, string, string] {
  return [
    channel.pinned ? 1 : 0,
    channel.lastMessageAt ?? channel.createdAt,
    channel.id,
  ];
}

/** Whether `left` sorts after (below) `right` in the roster. */
function sortsAfter(left: ChannelSummary, right: ChannelSummary): boolean {
  const [lp, lr, li] = sortKey(left);
  const [rp, rr, ri] = sortKey(right);
  if (lp !== rp) return lp < rp;
  if (lr !== rr) return lr < rr;
  return li < ri;
}

/** Newest first, as the server sorts a page (the pin is lifted at render, `pinnedFirst`). */
function byRecency(left: ChannelSummary, right: ChannelSummary) {
  const at = (channel: ChannelSummary) =>
    channel.lastMessageAt ?? channel.createdAt;
  return at(right).localeCompare(at(left));
}

/**
 * A row said to be working when nothing says so any more: no work it waits on, and no turn this tab
 * runs or the socket has said is running since it connected again. After a reconnect, the end of a
 * turn may have been said while nobody was listening, and only the first page is read again, so a
 * row further down would say Working for good.
 */
function settled(channel: ChannelSummary): ChannelSummary {
  if (
    channel.busy !== true ||
    (channel.work?.length ?? 0) > 0 ||
    heldBusy(channel.id)
  )
    return channel;
  const { busy: _stale, ...rest } = channel;
  return rest;
}

/**
 * The pages held, with the first one read again laid over them.
 *
 * - The first page is the one just read.
 * - A conversation on it is taken off every page under it: it moved up (somebody spoke in it, or it
 *   was pinned), and the page under still had it where it was.
 * - A conversation the old first page had and the new one does not either moved down, pushed under
 *   by newer ones, and goes to the top of the second page, or is gone (deleted, or never listed),
 *   which is when it would sort above the new first page's last row, or there is no second page.
 * - Each page's offset is counted again, so the places kept for pages let go of stay right.
 * - With `settleBusy` (after a reconnect), a row under the first page says Working only while
 *   something still says so (`settled`).
 *
 * Only for pages that start at the top of the roster: anything else is returned as it was. Rows that
 * did not change keep their identity, so nothing redraws for nothing.
 */
export function withFreshHead(
  data: RosterCache,
  head: ChannelPage,
  { settleBusy = false }: { settleBusy?: boolean } = {},
): RosterCache {
  if (!holdsRosterTop(data) || data.pages.length === 0) return data;
  const fresh = new Set(head.channels.map((channel) => channel.id));
  const last = head.channels.at(-1);
  const below = data.pages.length > 1 || head.nextCursor !== null;
  const pushedDown = (data.pages[0]?.channels ?? []).filter(
    (channel) =>
      !fresh.has(channel.id) &&
      below &&
      last !== undefined &&
      sortsAfter(channel, last),
  );

  const pages: ChannelPage[] = [head];
  for (const [at, page] of data.pages.slice(1).entries()) {
    const kept = page.channels
      .filter((channel) => !fresh.has(channel.id))
      .map((channel) => (settleBusy ? settled(channel) : channel));
    const channels =
      at === 0 && pushedDown.length > 0
        ? [...pushedDown, ...kept].sort(byRecency)
        : kept;
    const same =
      channels.length === page.channels.length &&
      channels.every((channel, index) => channel === page.channels[index]);
    pages.push(same ? page : { ...page, channels });
  }
  /*
   * Only the first page held and more below it: what was pushed down from it is not dropped, it is
   * on the server's second page, which the next scroll reads.
   */

  const pageParams: RosterPageParam[] = [];
  let offset = 0;
  const cursors: string[] = [];
  const offsets: number[] = [];
  for (const [at, page] of pages.entries()) {
    if (at > 0) {
      // The cursor each page was read from still names where it starts: a keyset, not a count.
      const held = rosterPageParam(data.pageParams[at]);
      cursors.push(held.cursors.at(-1) ?? "");
      offsets.push(offset);
    }
    pageParams.push({ cursors: [...cursors], offsets: [...offsets] });
    offset += page.channels.length;
  }
  return { pages, pageParams };
}

/**
 * Move a conversation somebody just spoke in to the top of the first page, from the page further
 * down that held it. A patch re-sorts only the page that holds a row, so without this a
 * conversation from far down the roster with something new in it stayed down there until the whole
 * roster was read again, which nothing does any more. Only while the first page is held; the cache
 * as it was otherwise.
 */
export function liftToTop(data: RosterCache, channelId: string): RosterCache {
  if (!holdsRosterTop(data)) return data;
  const holding = data.pages.findIndex((page) =>
    page.channels.some((channel) => channel.id === channelId),
  );
  if (holding <= 0) return data;
  const from = data.pages[holding] as ChannelPage;
  const row = from.channels.find((channel) => channel.id === channelId);
  const top = data.pages[0] as ChannelPage;
  if (!row) return data;
  const pages = data.pages.slice();
  pages[holding] = {
    ...from,
    channels: from.channels.filter((channel) => channel.id !== channelId),
  };
  pages[0] = { ...top, channels: [row, ...top.channels].sort(byRecency) };
  return { ...data, pages };
}

/**
 * Every list and read of conversations marked stale and read again where on screen, with the roster
 * read from its first page only (`refreshRoster`), for a write that changed a conversation.
 */
export function refreshConversations(
  queryClient: QueryClient,
): Promise<unknown> {
  return Promise.all([
    refreshRoster(queryClient),
    queryClient.invalidateQueries({
      queryKey: channelKeys.all,
      predicate: (query) => query.queryKey[1] !== channelKeys.list()[1],
    }),
  ]);
}

type HeadState = {
  /** A read of the first page under way. */
  reading: boolean;
  /** Read once more when it lands: something changed while it was on its way. */
  again: boolean;
  /** Settle busy rows when the read lands (asked for by a reconnect). */
  settleBusy: boolean;
  /** Conversations somebody spoke in that the roster didn't hold, for the next read to look for. */
  lookingFor: Set<string>;
  /** How many reads of the first page, begun after somebody spoke in it, have not brought it in. */
  missedBy: Map<string, number>;
};

const states = new WeakMap<QueryClient, HeadState>();

function stateOf(queryClient: QueryClient): HeadState {
  let state = states.get(queryClient);
  if (!state) {
    state = {
      reading: false,
      again: false,
      settleBusy: false,
      lookingFor: new Set(),
      missedBy: new Map(),
    };
    states.set(queryClient, state);
  }
  return state;
}

/**
 * How many fresh reads of the roster's first page must leave out a conversation somebody just spoke
 * in before it is taken as one the roster never lists. Two, not one: a read answered a moment before
 * the server wrote the message would leave out a conversation that does belong at the top.
 */
const MISSED_READS_OFF_ROSTER = 2;

/**
 * Whether the roster never lists this conversation: somebody spoke in it, and the first page read
 * since ({@link MISSED_READS_OFF_ROSTER} times) still didn't hold it. A subthread and a task's thread
 * are such conversations (they are listed under their Bot, `applyToSubthreadLists`), and nothing said
 * in them brings them onto the roster.
 *
 * SEEN IN REAL USE (1 Jan 2027): three short turns in a new subthread read the roster's
 * first page about 20 times, since each event in it (a line, busy, not busy, its name) named a
 * conversation the roster didn't hold, and each was taken as the roster being stale.
 */
export function neverOnRoster(
  queryClient: QueryClient,
  channelId: string,
): boolean {
  return (
    (stateOf(queryClient).missedBy.get(channelId) ?? 0) >=
    MISSED_READS_OFF_ROSTER
  );
}

/** The roster's query, or undefined when nothing has read it yet. */
function rosterQuery(queryClient: QueryClient): Query | undefined {
  return queryClient
    .getQueryCache()
    .find({ queryKey: channelKeys.list(), exact: true });
}

/** Resolves once the roster's own read under way (a next page, or a refetch) has landed. */
function rosterLanded(queryClient: QueryClient): Promise<void> {
  const query = rosterQuery(queryClient);
  if (query?.state.fetchStatus !== "fetching") return Promise.resolve();
  return new Promise((done) => {
    const stop = queryClient.getQueryCache().subscribe((event) => {
      if (event.query !== query || query.state.fetchStatus === "fetching")
        return;
      stop();
      done();
    });
  });
}

/** Reads of the top of the roster on their way, by query client: one at a time. */
const jumping = new WeakSet<QueryClient>();

/**
 * Back to the top of the roster in one read, from a long way down.
 *
 * Scrolled to the top (a drag of the scrollbar, Home) with the top let go of, walking back up the
 * pages one by one would read every page in between, one after another, before the first one
 * showed. The first page is read on its own instead, and the roster holds it alone, as it does
 * when it is first drawn. True once it does; false when the read failed (the walk back is the way
 * left) or the roster holds the top already; null when a read of the top is already on its way.
 */
export async function readRosterTop(
  queryClient: QueryClient,
): Promise<boolean | null> {
  if (jumping.has(queryClient)) return null;
  // Offline, or OpenBot away: nothing is asked; the walk back waits with the roster's own reads.
  if (!onlineManager.isOnline()) return false;
  jumping.add(queryClient);
  try {
    const head = await readRosterPage();
    await rosterLanded(queryClient);
    let replaced = false;
    queryClient.setQueryData<RosterCache>(channelKeys.list(), (held) => {
      if (!held || holdsRosterTop(held)) return held;
      replaced = true;
      return { pages: [head], pageParams: [FIRST_ROSTER_PAGE] };
    });
    return replaced;
  } catch {
    return false;
  } finally {
    jumping.delete(queryClient);
  }
}

/**
 * A patch was made to the roster: a read of its first page on its way may have begun before it, so
 * that read is followed by another once it lands.
 */
export function rosterPatched(queryClient: QueryClient): void {
  const state = stateOf(queryClient);
  if (state.reading) state.again = true;
}

/**
 * Read the roster again where it can have changed, without reading every page it holds.
 *
 * - Nothing holds the roster yet: it is only marked stale, and read when something draws it.
 * - Its pages start at the top: the first page is read again on its own and laid over them
 *   (`withFreshHead`).
 * - Its pages start further down (the sidebar let go of the top after a long scroll): those pages
 *   are read again, at most the sidebar's bound of them, since none of them is the first page. The
 *   top is read fresh anyway as the person scrolls back up to it.
 *
 * One read of the first page at a time; asked again while one is on its way, it reads once more
 * after it. A read of the roster TanStack Query already has under way (a next page) is let land
 * first, since it would put back the pages it began with.
 *
 * `settleBusy` after a reconnect: see `withFreshHead`.
 */
export async function refreshRoster(
  queryClient: QueryClient,
  {
    settleBusy = false,
    lookFor,
  }: {
    settleBusy?: boolean;
    /** A conversation somebody spoke in that the roster didn't hold (`neverOnRoster`). */
    lookFor?: string;
  } = {},
): Promise<void> {
  const state = stateOf(queryClient);
  if (settleBusy) state.settleBusy = true;
  if (lookFor !== undefined) state.lookingFor.add(lookFor);
  const data = queryClient.getQueryData<RosterCache>(channelKeys.list());
  /*
   * WAITS WHILE OFFLINE, AS EVERY READ DOES. This first page is read here, past the query client,
   * which pauses its own reads while the browser is offline or OpenBot is away (networkMode
   * `online`, lib/desktop/connection-lost.ts). So the roster is only marked stale, and read when the
   * client is back online (`refetchOnReconnect`). SEEN ON STAGING (Safari's engine): the
   * conversations list was asked again and again while the browser was offline.
   */
  if (!onlineManager.isOnline()) {
    await queryClient.invalidateQueries({
      queryKey: channelKeys.list(),
      exact: true,
      refetchType: "none",
    });
    return;
  }
  if (!data) {
    await queryClient.invalidateQueries({
      queryKey: channelKeys.list(),
      exact: true,
    });
    return;
  }
  if (!holdsRosterTop(data)) {
    await queryClient.invalidateQueries(
      { queryKey: channelKeys.list(), exact: true },
      { cancelRefetch: false },
    );
    return;
  }
  if (state.reading) {
    state.again = true;
    return;
  }
  state.reading = true;
  // Looked for by this read: each was spoken in before it began.
  const looking = [...state.lookingFor];
  state.lookingFor.clear();
  try {
    let head: ChannelPage;
    try {
      head = await readRosterPage();
      for (const id of looking)
        if (head.channels.some((channel) => channel.id === id))
          state.missedBy.delete(id);
        else state.missedBy.set(id, (state.missedBy.get(id) ?? 0) + 1);
    } catch {
      // Not read: the roster is left as it is, marked stale so the next screen to draw it reads it.
      await queryClient.invalidateQueries({
        queryKey: channelKeys.list(),
        exact: true,
        refetchType: "none",
      });
      return;
    }
    await rosterLanded(queryClient);
    const settle = state.settleBusy;
    state.settleBusy = false;
    queryClient.setQueryData<RosterCache>(channelKeys.list(), (held) =>
      held ? withFreshHead(held, head, { settleBusy: settle }) : held,
    );
  } finally {
    state.reading = false;
  }
  if (state.again) {
    state.again = false;
    await refreshRoster(queryClient);
  }
}
