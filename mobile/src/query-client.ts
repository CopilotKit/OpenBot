/**
 * What the phone holds of OpenBot's answers, shared by every screen: one copy of each, read once however many screens
 * show it, and read again only when something says it changed. Nothing here reads on a timer.
 *
 * What says so: the conversation events socket (./live-updates.ts), which names what changed as it happens; the
 * person's own changes, which read again what they touched; a pull; and a screen whose data no event covers, when it
 * comes into view (./use-focus-refresh.ts). Every key starts with the kind of data it holds, which is how an event
 * finds what to read again (./queries.ts).
 *
 * It imports nothing from the phone, so it can be tested without one.
 */
import { QueryClient, type QueryKey } from "@tanstack/react-query";
import { pageHolds } from "./load-pages";
import { readAt } from "./shared-copy/unread";

/** An answer younger than this is shown as it is when a screen opens on it again; an older one is read again too. */
const FRESH_MS = 30_000;
/** How long an answer nothing shows is kept, so going back to a screen shows it at once. */
const KEPT_MS = 30 * 60_000;

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: FRESH_MS,
      gcTime: KEPT_MS,
      // Once more, then the screen says what failed and a pull tries again.
      retry: 1,
      // The socket says when to read again; coming back to the app opens it again, and it reads everything then.
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
    },
    mutations: { retry: false },
  },
});

/**
 * Read again what the keys starting with `prefix` hold, for the screens that show it now; what no screen shows is read
 * when one does. Changes that come close together are read once: each read starts over when another change arrives,
 * so the answer is never older than the last change.
 */
export function readAgain(...prefixes: QueryKey[]): void {
  for (const prefix of prefixes) waiting.set(JSON.stringify(prefix), prefix);
  if (!flush) flush = setTimeout(readWaiting, COALESCE_MS);
}

/** Changes this close together are read as one. */
const COALESCE_MS = 250;
const waiting = new Map<string, QueryKey>();
let flush: ReturnType<typeof setTimeout> | undefined;
function readWaiting() {
  flush = undefined;
  const prefixes = [...waiting.values()];
  waiting.clear();
  for (const queryKey of prefixes)
    void queryClient.invalidateQueries({ queryKey });
}

/**
 * Read again the newest pages under `prefix` (./newest-pages.ts) that don't have the item `id` on them, for the screens
 * that show them now: a message in a chat already listed changes nothing such a list shows, a new chat does.
 */
export function readAgainUnlessHeld(prefix: QueryKey, id: string): void {
  void queryClient.invalidateQueries({
    queryKey: prefix,
    predicate: (query) => !pageHolds(query.state.data, id),
  });
}

/** A conversation's newest message, as its activity on the socket says it (./conversation-events.ts). */
export type NewestMessage = {
  channelId: string;
  deleted?: boolean;
  lastMessage?: string | null;
  lastMessageAt?: string | null;
  /** The Bot that said it, or null for a person: whether the conversation is unread turns on it. */
  lastMessageBotId?: string | null;
  /** The other person who said it, or null for a Bot, the signed-in person or a notice: unread turns on it too. */
  lastMessagePersonId?: string | null;
};

/**
 * Write a conversation's newest message into the pages read a page at a time under `prefix` (a search's matches),
 * rather than read every page again: its last message, when, and who said it, so a Bot's new answer makes it unread
 * there as in the Chats list; or the conversation taken out once it is deleted. Pages that don't have it are left as
 * they are.
 */
export function writeNewestMessage(
  prefix: QueryKey,
  message: NewestMessage,
): void {
  type Item = {
    id: string;
    lastMessage?: unknown;
    lastMessageAt?: unknown;
    lastMessageBotId?: unknown;
    lastMessagePersonId?: unknown;
  };
  type Pages = { pages: { items: Item[] }[]; pageParams: unknown[] };
  const said =
    message.lastMessage !== undefined ||
    message.lastMessageAt !== undefined ||
    message.lastMessageBotId !== undefined;
  if (!said && !message.deleted) return;
  queryClient.setQueriesData<Pages>({ queryKey: prefix }, (held) => {
    if (!held || !Array.isArray(held.pages)) return held;
    if (
      !held.pages.some((page) =>
        page.items?.some((item) => item.id === message.channelId),
      )
    )
      return held;
    return {
      ...held,
      pages: held.pages.map((page) => ({
        ...page,
        items: message.deleted
          ? page.items.filter((item) => item.id !== message.channelId)
          : page.items.map((item) =>
              item.id === message.channelId
                ? {
                    ...item,
                    ...(message.lastMessage !== undefined
                      ? { lastMessage: message.lastMessage }
                      : {}),
                    ...(message.lastMessageAt !== undefined
                      ? { lastMessageAt: message.lastMessageAt }
                      : {}),
                    ...(message.lastMessageBotId !== undefined
                      ? { lastMessageBotId: message.lastMessageBotId }
                      : {}),
                    // Who said it goes with the message it is about: a server older than the field says
                    // nothing of a person, and the last one's would mark the person's own message unread.
                    ...(message.lastMessageAt !== undefined
                      ? {
                          lastMessagePersonId:
                            message.lastMessagePersonId ?? null,
                        }
                      : {}),
                  }
                : item,
            ),
      })),
    };
  });
}

/**
 * Write whether a conversation is pinned into the pages read a page at a time under `prefix` (a search's matches),
 * so a pin made from a search shows at once. Pages that don't have it are left as they are.
 */
export function writePinned(
  prefix: QueryKey,
  channelId: string,
  pinned: boolean,
): void {
  type Item = { id: string; pinned?: boolean };
  type Pages = { pages: { items: Item[] }[]; pageParams: unknown[] };
  queryClient.setQueriesData<Pages>({ queryKey: prefix }, (held) => {
    if (!held || !Array.isArray(held.pages)) return held;
    if (
      !held.pages.some((page) =>
        page.items?.some((item) => item.id === channelId),
      )
    )
      return held;
    return {
      ...held,
      pages: held.pages.map((page) => ({
        ...page,
        items: page.items.map((item) =>
          item.id === channelId ? { ...item, pinned } : item,
        ),
      })),
    };
  });
}

/**
 * Write that the person read a conversation at `now` into every list under `prefix` that holds it: the Chats list and
 * each Bot's (a newest page, `{ items }`) and each search's matches (`{ pages: [{ items }] }`), as the server writes
 * it (shared-copy/unread.ts, `readAt`). So opening a conversation clears it in every list in the same moment, as in
 * the web app, rather than when a list is next read: the server says nothing on the socket about a read. Lists that
 * don't have it are left as they are.
 */
export function writeRead(prefix: QueryKey, channelId: string, now: string) {
  type Item = { id: string; lastMessageAt?: string | null };
  const mark = (items: Item[]) =>
    items.some((item) => item.id === channelId)
      ? items.map((item) =>
          item.id === channelId
            ? {
                ...item,
                lastReadAt: readAt(
                  { lastMessageAt: item.lastMessageAt ?? null },
                  now,
                ),
                // Read, it has no unread mentions left: otherwise the count it was listed with comes back.
                unreadMentions: 0,
              }
            : item,
        )
      : items;
  queryClient.setQueriesData<unknown>({ queryKey: prefix }, (held: unknown) => {
    if (!held || typeof held !== "object") return held;
    if ("items" in held && Array.isArray(held.items)) {
      const items = mark(held.items as Item[]);
      return items === held.items ? held : { ...held, items };
    }
    if ("pages" in held && Array.isArray(held.pages)) {
      let changed = false;
      const pages = (held.pages as { items?: Item[] }[]).map((page) => {
        if (!Array.isArray(page.items)) return page;
        const items = mark(page.items);
        if (items === page.items) return page;
        changed = true;
        return { ...page, items };
      });
      return changed ? { ...held, pages } : held;
    }
    return held;
  });
}

/**
 * Read again everything read before `since` (ms since the epoch): what the screens show may have changed while nobody
 * was saying so, as while the socket was closed. What was read after it is as fresh as the socket, and so is a read
 * already on its way, unless `evenUnderway`: then that one starts over too.
 */
export function readAllAgain({
  since = Date.now(),
  evenUnderway = false,
}: {
  since?: number;
  evenUnderway?: boolean;
} = {}): void {
  void queryClient.invalidateQueries({
    predicate: (query) =>
      (evenUnderway || query.state.fetchStatus !== "fetching") &&
      (query.state.status === "error" || query.state.dataUpdatedAt < since),
  });
}

/**
 * The person now works in another organization: nothing held is theirs to show there. Every answer goes, a read still
 * on its way is dropped, and the screens read again in the new one.
 */
export async function forgetOrganization(): Promise<void> {
  await queryClient.cancelQueries();
  await queryClient.resetQueries();
}

/** Somebody else, or nobody, is signed in now: nothing held is theirs. */
export function forgetEverything(): void {
  queryClient.clear();
}
