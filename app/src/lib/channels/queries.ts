import { attachmentUrl as storedAttachmentUrl } from "@openbot/shared/attachments";
import {
  type ReplyAnchors,
  type ReplyRunModel,
  replyRunModel,
} from "@openbot/shared/reply-model";
import {
  type InfiniteData,
  infiniteQueryOptions,
  type QueryClient,
  queryOptions,
} from "@tanstack/react-query";
import { everyPage } from "@/lib/api/every-page";
import {
  getConversation,
  getGetAttachmentUrl,
  listConversationReplyModels,
  listConversations,
  listRefusedTurns,
} from "@/lib/api/generated/conversations/conversations";
import type {
  RefusedTurn as ApiRefusedTurn,
  Conversation,
  ConversationAudience,
  ConversationImportedFrom,
  ConversationMatchedMessage,
  ConversationOthers,
  ConversationSummary,
  ListConversationsMatch,
  LostBot,
} from "@/lib/api/generated/model";
import { organizationId } from "@/lib/api/request";
import { client } from "@/lib/client";
import { afterFirstContent, SHOWN_ON_EVERY_SCREEN } from "@/lib/request-lanes";
import { keepHeldBusy } from "./held-busy";

/**
 * A channel as the browser sees it.
 *
 * `threadId` is what makes two channels with the same coworker independent conversations, and
 * `active` is false once a linked coworker has been deleted: the transcript stays readable, but
 * nothing more can be said in it.
 */
export type AgentChannel = {
  id: string;
  name: string;
  agentIds: string[];
  threadId: string;
  active: boolean;
  /**
   * ISO-8601 when something was last said here, or null for a conversation nobody has used.
   *
   * The conversation screen needs this to tell two silences apart: a new conversation with no
   * history, and one whose history this deployment cannot reach. See `channel-chat.tsx`.
   */
  lastMessageAt: string | null;
  /**
   * What it is called, its first words and its last message, as its row in the list says them: the
   * title (`subthreadTitle`) a screen opened on it alone is headed by. On a read by id; absent from
   * a server that predates carrying them there. See `withListedTitle`.
   */
  summary?: string | null;
  opening?: string | null;
  lastMessage?: string | null;
  /**
   * What this conversation is waiting on right now, oldest first. See `ChannelWork`.
   *
   * Read with the channel and replaced whole by every busy event, so a reload shows the same thing
   * the socket last said. Absent from a server that predates it, which reads as nothing.
   */
  work?: ChannelWork[];
  /**
   * When the server read `work`, from the socket event that last set it. Absent on a fetched read.
   * Kept so an older event arriving late does not put back a list that has moved on.
   */
  workAt?: string;
  /**
   * Where the conversation came from, when it was imported from another assistant ("Imported from
   * ChatGPT"). Absent from one started in OpenBot, and from a server that predates imports.
   */
  importedFrom?: ConversationImportedFrom;
  /** Present and true for a shared conversation: its Bots work for it, its people read every reply. */
  shared?: boolean;
  /**
   * In a shared conversation: who else is in it, by name, which call it until it has a name or first
   * words (`othersTitle`). Absent from any other conversation and from a server that predates it.
   */
  others?: ConversationOthers;
  /**
   * The conversation's Bot, when the person can no longer use it: which, why (unshared or deleted)
   * and who to ask, said in the conversation in place of the box to write in. Absent while they can,
   * and from a server that predates it.
   */
  unavailableBot?: LostBot;
  /**
   * Bot Admin: whether it reaches the audience of its Bots (private, and whether its starter may
   * share it). Present only where getDeployment says `botAdmin`.
   */
  audience?: ConversationAudience;
  /**
   * Bot Admin: what the person may do in a shared conversation, `read` (read only) or `read_reply`.
   * Present only where getDeployment says `botAdmin`; a value the app doesn't know reads as read only.
   */
  access?: string;
  /**
   * Present and true on the person's main chat with its Bot (openMainConversation). Present only
   * where getDeployment says `mainConversations`.
   */
  main?: boolean;
  /** On a subthread: the main chat it was started from. Absent from any other conversation. */
  originConversationId?: string | null;
  /**
   * Who drives a subthread: `person` or `bot`, an open list (`driverOf` reads one it doesn't know as
   * the person). Absent reads as the person.
   */
  driver?: string;
  /**
   * In a shared conversation: the member who drives it, its owner until somebody takes it over.
   * Absent before anything is said in it (nobody drives it yet), from any other conversation, and
   * from a server that predates it.
   */
  driverPersonId?: string;
  /** Present and true on a subthread the person took over from its Bot. */
  tookOver?: boolean;
  /**
   * The run of a subthread or a shared conversation, which take over and hand back name so an older
   * read can't win.
   */
  run?: number;
};

/**
 * Something a conversation is waiting on that nobody's browser is running: a Bot its Bot asked,
 * answering out of sight, or a routine firing into it.
 *
 * The server reads it from the hop queue and the routine runs, so it holds for as long as the work
 * does, across reloads and replicas. `since` is when it started, for the timer a person watches.
 */
export type ChannelWork =
  | {
      kind: "handoff";
      key: string;
      /** The Bot that was asked. */
      botId: string;
      /** Its name when it was asked, or null. Prefer the roster's name when the person has one. */
      botName: string | null;
      /** ISO-8601. */
      since: string;
    }
  | {
      kind: "routine";
      key: string;
      routineId: string;
      /** The Bot the routine runs as. */
      botId: string;
      botName: string | null;
      /** ISO-8601. */
      since: string;
    };

/** A channel plus what the roster renders about it. */
export type ChannelSummary = AgentChannel & {
  /**
   * What the conversation is called, or null: the name its owner gave it, else a few words the
   * server wrote about it. The roster falls back to `opening`, then `name`.
   */
  summary: string | null;
  /**
   * The person's first words in the conversation, as one plain line, or null. What it is called
   * until `summary` names it. Absent from a server that predates it, which reads as null.
   */
  opening?: string | null;
  lastMessage: string | null;
  lastMessageAgentId: string | null;
  /**
   * The person who said the last message, when that is somebody other than this member: another
   * person in a shared conversation, which makes it unread (`hasUnseenActivity`). Null for a Bot's
   * message, this member's own, or a notice; absent from a server that predates it. Both read as no
   * other person.
   */
  lastMessagePersonId?: string | null;
  /**
   * How many messages @mentioned this member since they last read it, as the server counts it: the
   * one count a conversation's row draws (`mentionCount`). Absent from a server that predates it,
   * read as none.
   */
  unreadMentions?: number;
  /**
   * True when the last message is a notice ("This routine failed"), which the conversation's history
   * never holds. Absent for a message, and from a server that can't say, which reads as a message.
   */
  lastMessageIsNotice?: boolean;
  /**
   * Who started the turn the last message belongs to: `person`, `routine` (a routine, check-in or
   * goal) or `task`, or another the server adds later. Null or absent when the server can't say, or
   * predates saying it (`routineSpokeLast`).
   */
  lastTurnInitiator?: string | null;
  /** ISO-8601. Ordering falls back to this, so a channel just created sorts to the top. */
  createdAt: string;
  /** Whether this member pinned the channel. Pinned channels sort first in the roster. */
  pinned: boolean;
  /** ISO-8601 when this member last had the channel open, or null for never. The caller's, only. */
  lastReadAt: string | null;
  /**
   * The newest message this member had on screen at that read: where they left off, which a
   * conversation with something new opens after (`opening-place.ts`). Null when the read named no
   * message; absent from a server that predates it. Both read as not known.
   */
  lastReadMessageId?: string | null;
  /**
   * Whether this member started the conversation and so may rename it. The server's answer, which
   * it enforces too. Absent from a server that predates renaming, which reads as no.
   */
  canRename?: boolean;
  /**
   * Whether this member owns it: who started it until somebody else is made its owner. The one field
   * every menu reads for owner and starter, through `ownsConversation` (lib/channels/owner.ts).
   */
  owner?: boolean;
  /**
   * Whether a turn is running in this channel right now.
   *
   * Mostly socket-only and transient: a person's own run is announced and never stored, so the
   * server's read never says it. A read keeps what the socket said instead (`held-busy.ts`), so a
   * roster read again mid-turn does not put the row out. The roster returns it true for a channel
   * with `work`, which is stored, so a conversation a Bot is still answering in stays lit across a
   * reload. A headless turn — a handoff hop, a relay — sets it, which is how the roster shows work
   * the browser never streamed.
   */
  busy?: boolean;
  /**
   * Where it stands for this member, as the server worked it out on a list's read (ConversationState):
   * approval, input, working, done or idle (shared/conversation-state.ts). Absent from a server that
   * predates it, and from anything but a list or a search.
   */
  state?: string;
  /**
   * How this member answered the newest approval asked of them in it, as the server said on a list's
   * read (ConversationDecision): approved or declined. Absent while it waits, where none was
   * answered, from a server that predates it, and from anything but a list or a search.
   */
  decision?: ConversationSummary["decision"];
  /**
   * Whether this is a task's own conversation, which holds one piece of work started from a
   * check-in. Absent from a server that predates tasks, which reads as not one.
   */
  task?: boolean;
  /**
   * Its place among this member's pins, across every Bot, compared as bytes; null for a pin given no
   * place yet. Absent from a server without personal order. The list keeps its own order: pins are
   * sorted by this where they are drawn.
   */
  pinRank?: string | null;
  /** When this member archived it, or null. Absent from a server without personal order. */
  archivedAt?: string | null;
  /** Who drives it: "person" or "bot", and others the server may add. */
  driver?: string;
  /**
   * On a search's page: the message the words were found in, when they were in the first words or
   * the last message and not in what it is called. Its id opens the conversation there
   * (`conversationAt`), and its text is the line quoted under the result. Absent otherwise, and from
   * a server that predates it, where the search guesses the line itself (`matchLine`).
   */
  matchedMessage?: ConversationMatchedMessage;
};

export const channelKeys = {
  all: ["channels"] as const,
  list: () => ["channels", "list"] as const,
  /** Every search of the roster, to refetch them together. Never a prefix of `list`. */
  searches: () => ["channels", "search"] as const,
  /**
   * One search, by its normalised text (see `normalizeChannelSearch`) and page size. Its own key,
   * so a search never writes into the roster's pages and the roster never into a search's. A search
   * by the conversations' own words (`match`, the Bots search) is a different answer from the same
   * text matched against everything, so it is a key of its own too.
   */
  search: (query: string, limit: number, match?: ListConversationsMatch) =>
    match
      ? (["channels", "search", { query, limit, match }] as const)
      : (["channels", "search", { query, limit }] as const),
  /**
   * The conversations where something of one Bot's waits on the person, as the server narrows them
   * (`waitingOnQueryOptions`). Among the searches: rows the server matched, patched in place by every
   * event, never read in or read again for a line said.
   */
  waitingOn: (botId: string) =>
    ["channels", "search", "waiting-on", botId] as const,
  /** Every channel read by id, to refetch them together. */
  details: () => ["channels", "detail"] as const,
  detail: (channelId: string) => ["channels", "detail", channelId] as const,
  /** Every Bot's list of its conversations (the Bots panel), to patch or refetch them together. */
  byBots: () => ["channels", "bot"] as const,
  /** One Bot's conversations, as the Bots panel lists them under it. */
  byBot: (botId: string) => ["channels", "bot", botId] as const,
  /** Every list of subthreads the new design reads from the server, to patch or read them together. */
  subthreadLists: () => ["channels", "subthread-list"] as const,
  /** One list of subthreads: every Bot's (Home's) or one Bot's, narrowed to a driver or not. */
  subthreadList: (botId: string | null, driver: "person" | "bot" | null) =>
    ["channels", "subthread-list", { botId, driver }] as const,
  /** The caller's turns in one conversation that were refused before they ran. */
  refusedTurns: (channelId: string) =>
    ["channels", "refused-turns", channelId] as const,
  /** The model that wrote one reply of a conversation, by the reply's last words. */
  replyModel: (channelId: string, replyId: string) =>
    ["channels", "reply-model", channelId, replyId] as const,
  /** The text of one attached file, by the attachment's id. */
  attachmentText: (attachmentId: string) =>
    ["channels", "attachment-text", attachmentId] as const,
  /** The bytes of one attached file, by the attachment's id, for the viewer to draw. */
  attachmentBytes: (attachmentId: string) =>
    ["channels", "attachment-bytes", attachmentId] as const,
};

/**
 * The bytes of a file the conversation holds, for the file viewer to draw (a PDF's pages). Read as
 * {@link attachmentTextQueryOptions} reads text, and kept only while the viewer may open it again:
 * a file can be tens of megabytes, so it is let go a minute after the viewer closes.
 */
export function attachmentBytesQueryOptions(storedUrl: string) {
  const id = decodeURIComponent(
    storedUrl.slice(storedAttachmentUrl("").length).split("?", 1)[0] ?? "",
  );
  return queryOptions({
    queryKey: channelKeys.attachmentBytes(id),
    queryFn: async ({ signal }) =>
      (
        await client(getGetAttachmentUrl(organizationId(), id), {
          signal,
          fallback: "Couldn't load this file.",
        })
      ).arrayBuffer(),
    enabled: storedUrl.startsWith(storedAttachmentUrl("")) && id !== "",
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: 60_000,
    retry: false,
  });
}

/**
 * The text of a file the conversation holds, for drawing it in place: a diff a Bot sent, or one a
 * person attached, drawn as a diff rather than only offered as a download.
 *
 * Read from the attachment's own address (`getAttachment`), with the session like every read, from
 * the stored form a message keeps (`/api/attachments/<id>`). An attachment's bytes never change
 * under its id, so the text is kept for as long as the page is open, and read again only when a
 * reload asks; a file that is gone answers 404, which is the caller's to show as gone.
 */
export function attachmentTextQueryOptions(storedUrl: string) {
  const id = decodeURIComponent(
    storedUrl.slice(storedAttachmentUrl("").length).split("?", 1)[0] ?? "",
  );
  return queryOptions({
    queryKey: channelKeys.attachmentText(id),
    queryFn: async ({ signal }) =>
      (
        await client(getGetAttachmentUrl(organizationId(), id), {
          signal,
          fallback: "Couldn't load this file.",
        })
      ).text(),
    enabled: storedUrl.startsWith(storedAttachmentUrl("")) && id !== "",
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
  });
}

/**
 * One of the caller's turns in a conversation that was refused before it ran: the API's
 * `RefusedTurn`. Nothing of it reaches the conversation's thread, so the transcript draws it from
 * here: the message it was for, after `afterMessageId`, and the refusal under it.
 */
export type RefusedTurn = ApiRefusedTurn;

/** Every refused turn of the caller's in a conversation, newest first, page by page to the end. */
export function refusedTurnsQueryOptions(channelId: string) {
  return queryOptions({
    queryKey: channelKeys.refusedTurns(channelId),
    queryFn: ({ signal }): Promise<RefusedTurn[]> =>
      everyPage(async (cursor) => {
        const page = await listRefusedTurns(
          organizationId(),
          channelId,
          { limit: 100, ...(cursor ? { cursor } : {}) },
          {
            signal,
            fallback: "Couldn't load this conversation's refused turns.",
          },
        );
        return { items: page.refusedTurns, nextCursor: page.nextCursor };
      }),
  });
}

/**
 * The model that wrote one reply in a conversation (`listConversationReplyModels`), as its run
 * recorded it: the run found by the reply's own messages, else by the person's message it answered
 * (`replyRunModel`). Read when the reply's options open, a page at a time from the newest, until the
 * reply's run is found or the list ends. Null where none is known, as a connected Bot that never
 * says its model: the options then say nothing of it.
 *
 * Kept once found, since a run's model never changes after it. Not found, it is asked again the next
 * time the options open: a run that just ended may not have recorded it yet.
 */
export function replyModelQueryOptions(
  channelId: string,
  replyId: string,
  anchors: () => ReplyAnchors,
) {
  return queryOptions({
    queryKey: channelKeys.replyModel(channelId, replyId),
    queryFn: async ({ signal }): Promise<ReplyRunModel | null> => {
      const reply = anchors();
      let cursor: string | undefined;
      for (;;) {
        const page = await listConversationReplyModels(
          organizationId(),
          channelId,
          { limit: 50, ...(cursor ? { cursor } : {}) },
          { signal, fallback: "Couldn't say which model wrote this reply." },
        );
        const found = replyRunModel(reply, page.replyModels);
        if (found) return found;
        if (!page.nextCursor) return null;
        cursor = page.nextCursor;
      }
    },
    staleTime: (query) => (query.state.data ? Number.POSITIVE_INFINITY : 0),
    retry: false,
  });
}

/** One page of channels, and where the next one starts. */
export type ChannelPage = {
  channels: ChannelSummary[];
  nextCursor: string | null;
};

/**
 * Where one page of the roster starts: the cursor of every page before it, from the first, and how
 * many conversations each of those pages started after. The first page is `{ cursors: [], offsets:
 * [] }`.
 *
 * WHY THE WHOLE TRAIL AND NOT ONE CURSOR. The server's cursor only goes forwards (the roster is a
 * keyset, newest first), and the sidebar keeps a bounded number of pages
 * ({@link CONVERSATION_MAX_PAGES}): scrolled far enough, the first pages are let go of. Scrolled back
 * up, the page before the first one kept is read again, and the only way to name it is the cursor
 * that led to it, so each page carries the trail. The offsets say how many conversations come before
 * a page, so the sidebar keeps the place of the pages it let go of and nothing on screen moves when
 * one goes or comes back.
 */
export type RosterPageParam = { cursors: string[]; offsets: number[] };

/** The first page of the roster. */
export const FIRST_ROSTER_PAGE: RosterPageParam = { cursors: [], offsets: [] };

/**
 * A page param as the cache holds it. Older code, and a cache seeded by hand, wrote a bare cursor
 * (`""` for the first page), so that is read as a trail of one.
 */
export function rosterPageParam(param: unknown): RosterPageParam {
  if (
    typeof param === "object" &&
    param !== null &&
    Array.isArray((param as RosterPageParam).cursors) &&
    Array.isArray((param as RosterPageParam).offsets)
  )
    return param as RosterPageParam;
  return typeof param === "string" && param
    ? { cursors: [param], offsets: [0] }
    : FIRST_ROSTER_PAGE;
}

/** How many conversations come before the page this param names. */
export function rosterOffsetOf(param: unknown): number {
  return rosterPageParam(param).offsets.at(-1) ?? 0;
}

/**
 * How many pages of the roster the sidebar keeps at once: a thousand conversations at the server's
 * fifty a page. Scrolled past that, the page furthest from the screen is let go of, and read again
 * when scrolled back to. Without a bound, somebody with ten thousand conversations who scrolled to
 * the bottom held every one of them, last messages and all, for as long as the tab was open.
 */
export const CONVERSATION_MAX_PAGES = 20;

/** The roster as the cache holds it: pages, and where each one starts. */
export type RosterCache = InfiniteData<ChannelPage, unknown>;

/** Whether the pages held start at the top of the roster, rather than further down after scrolling. */
export function holdsRosterTop(data: { pageParams: unknown[] }): boolean {
  return rosterPageParam(data.pageParams[0]).cursors.length === 0;
}

/**
 * Every conversation the pages hold, once each, in their order. A conversation can be on two pages
 * for a moment: one read again after it moved (somebody spoke in it) still holds it where it was
 * until the page it moved from is read too. The first is kept, which is the one read last.
 */
export function rosterRows(data: { pages: ChannelPage[] }): ChannelSummary[] {
  if (data.pages.length === 1) return data.pages[0]?.channels ?? [];
  const seen = new Set<string>();
  const rows: ChannelSummary[] = [];
  for (const page of data.pages)
    for (const channel of page.channels) {
      if (seen.has(channel.id)) continue;
      seen.add(channel.id);
      rows.push(channel);
    }
  return rows;
}

/**
 * The newest conversations: the rows held, or none while the sidebar holds only pages further down
 * (scrolled a thousand conversations deep, it let go of the top). For a list that offers "the most
 * recent" (the command menu), which would otherwise offer the oldest the sidebar is showing.
 */
export function newestRosterRows(data: RosterCache): ChannelSummary[] {
  return holdsRosterTop(data) ? rosterRows(data) : [];
}

/**
 * What the sidebar's roster draws: the conversations held, how many come before them that are not
 * held (pages let go of after scrolling far down), and whether the top of the roster is held.
 */
export type RosterWindow = {
  channels: ChannelSummary[];
  offset: number;
  top: boolean;
};

export function rosterWindow(data: RosterCache): RosterWindow {
  return {
    channels: rosterRows(data),
    offset: rosterOffsetOf(data.pageParams[0]),
    top: holdsRosterTop(data),
  };
}

/**
 * How long a list of conversations is taken as current. The conversation socket keeps it so: each
 * conversation's activity patches it as it happens, and a reconnect or a resync reads it again
 * (`use-channel-events.ts`), as does every change made here. Within this, a screen, a reply or an
 * avatar that mounts uses the list already read; past it, the next one to mount reads it again.
 */
export const CONVERSATION_LIST_FRESH_MS = 5 * 60_000;

/**
 * The sidebar's channels, a page at a time.
 *
 * It used to ask for every channel this person has, one row per channel-agent pair, on every render.
 * Nothing removes a channel, so somebody who talks to their Bot daily accumulates thousands and the
 * query grows monotonically for as long as they use the product.
 *
 * The pages are flattened for the caller, so the sidebar and the socket that patches it both see one
 * array in recency order and neither has to know this is paged.
 *
 * NOT READ AGAIN ON EVERY MOUNT ({@link CONVERSATION_LIST_FRESH_MS}). Everything that names a
 * conversation holds this list, and with no `staleTime` each one that mounted read every page of it
 * again.
 *
 * Each page knows the trail that led to it ({@link RosterPageParam}), so a page before the first one
 * held can be read again: the sidebar keeps {@link CONVERSATION_MAX_PAGES} pages and asks for this
 * with `maxPages` (conversations-panel.tsx). Nothing else here sets it, so nothing else lets go of
 * the top of the roster.
 */
export function channelListQueryOptions() {
  return infiniteQueryOptions({
    queryKey: channelKeys.list(),
    staleTime: CONVERSATION_LIST_FRESH_MS,
    // On every screen, beside what it opens: read ahead of that screen's own reads (lib/request-lanes.ts).
    meta: SHOWN_ON_EVERY_SCREEN,
    initialPageParam: FIRST_ROSTER_PAGE as unknown,
    queryFn: async ({ pageParam, signal }): Promise<ChannelPage> =>
      readRosterPage(rosterPageParam(pageParam).cursors.at(-1), signal),
    getNextPageParam: (
      page: ChannelPage,
      _pages: ChannelPage[],
      param: unknown,
    ): unknown => {
      if (!page.nextCursor) return undefined;
      const { cursors, offsets } = rosterPageParam(param);
      return {
        cursors: [...cursors, page.nextCursor],
        offsets: [...offsets, rosterOffsetOf(param) + page.channels.length],
      } satisfies RosterPageParam;
    },
    getPreviousPageParam: (
      _page: ChannelPage,
      _pages: ChannelPage[],
      param: unknown,
    ): unknown => {
      const { cursors, offsets } = rosterPageParam(param);
      if (cursors.length === 0) return undefined;
      return {
        cursors: cursors.slice(0, -1),
        offsets: offsets.slice(0, -1),
      } satisfies RosterPageParam;
    },
    select: (data): ChannelSummary[] => rosterRows(data),
  });
}

/** One page of the roster, from the top or after `cursor`. */
export async function readRosterPage(
  cursor?: string,
  signal?: AbortSignal,
): Promise<ChannelPage> {
  return channelPageOf(
    await listConversations(organizationId(), cursor ? { cursor } : undefined, {
      signal,
      fallback: "Couldn't load your conversations.",
    }),
  );
}

/**
 * One Bot's conversations, newest first, `limit` at a time: the Bots panel's list under a Bot, read
 * from the server (`botId` on listConversations) so a Bot's older conversations are there too, not
 * only the ones the roster happens to have loaded. Group conversations are listed under each Bot.
 *
 * With `sidebarSet` (only where getDeployment says `subthreadSearch`), the Bot's share of what the new
 * design's sidebar lists, the set its search reads: its subthreads, the work it handed out and the
 * person's main chat with it (listConversations `subthreads` with `mainChats`), archived ones too.
 * FOUND ON STAGING (1.5): a Bot's Activity read the old list, which leaves every subthread out, so a
 * subthread with an approval never showed there with Approved or Declined.
 */
export function botConversationsInfiniteQueryOptions(
  botId: string,
  limit: number,
  sidebarSet = false,
) {
  return infiniteQueryOptions({
    queryKey: sidebarSet
      ? ([...channelKeys.byBot(botId), "sidebar-set"] as const)
      : channelKeys.byBot(botId),
    // Patched by the socket as the roster is, and read again with it on a reconnect.
    staleTime: CONVERSATION_LIST_FRESH_MS,
    initialPageParam: "",
    queryFn: async ({ pageParam, signal }): Promise<ChannelPage> =>
      channelPageOf(
        await listConversations(
          organizationId(),
          {
            botId,
            ...(sidebarSet ? { subthreads: true, mainChats: true } : {}),
            limit,
            ...(pageParam ? { cursor: pageParam as string } : {}),
          },
          { signal, fallback: "Couldn't load this Bot's conversations." },
        ),
      ),
    getNextPageParam: (page: ChannelPage) => page.nextCursor ?? undefined,
    select: (data): ChannelSummary[] =>
      data.pages.flatMap((page) => page.channels),
  });
}

/** How many subthreads one page of the new design's list reads. */
export const SUBTHREAD_PAGE = 50;

/**
 * One Bot's subthreads for the new design's list: not archived, and only the driver asked for
 * (`person`, `bot`, or every one), newest first with pins at the top, a page at a time. Sent only
 * where getDeployment says `personalOrder`. Kept under the Bot's own key, so the socket patches it as
 * it patches the Bots panel's list (`applyToBotLists`).
 *
 * With `withSubthreads` (only where getDeployment says `mainConversations`), the subthreads the
 * person started from the Bot's main chat and the work the Bot handed out are on it too: the list a
 * Bot's plain conversations make leaves every one of them out. SEEN IN REAL USE:
 * a task the Bot started and a subthread the person started never showed here, even after a reload.
 */
export function subthreadsInfiniteQueryOptions(
  botId: string,
  driver: "person" | "bot" | undefined,
  withSubthreads = false,
) {
  return infiniteQueryOptions({
    queryKey: [
      ...channelKeys.byBot(botId),
      "subthreads",
      { driver: driver ?? null, withSubthreads },
    ] as const,
    staleTime: CONVERSATION_LIST_FRESH_MS,
    initialPageParam: "",
    queryFn: async ({ pageParam, signal }): Promise<ChannelPage> =>
      channelPageOf(
        await listConversations(
          organizationId(),
          {
            botId,
            archived: false,
            ...(driver ? { driver } : {}),
            ...(withSubthreads ? { withSubthreads: true } : {}),
            limit: SUBTHREAD_PAGE,
            ...(pageParam ? { cursor: pageParam as string } : {}),
          },
          { fallback: "Couldn't load this Bot's subthreads.", signal },
        ),
      ),
    getNextPageParam: (page: ChannelPage) => page.nextCursor ?? undefined,
    select: (data): ChannelSummary[] =>
      data.pages.flatMap((page) => page.channels),
  });
}

/** How many conversations a list of subthreads holds for each driver, as its first page says. */
export type DriverCounts = { person: number; bot: number; all: number };

/** A page of a list of subthreads: its first page also says how many each driver holds. */
export type SubthreadPage = ChannelPage & { driverCounts?: DriverCounts };

/**
 * The new design's list of subthreads, from the server (listConversations `subthreads`): every Bot's
 * for Home (`botId` null), or one Bot's. The person's conversations with the subthreads of their main
 * chats and the work their Bots handed out, never a main chat or an archived one, narrowed to the
 * driver asked for, newest first with pins at the top, a page at a time. Its first page says how many
 * each driver holds, whatever driver narrows it, so the filter counts before the list is read to its
 * end. Sent only where getDeployment says `subthreadList`.
 *
 * The socket patches it as it patches every list, and reads it again when a subthread changes
 * driver or turns up new (`applyToSubthreadLists`, use-channel-events.ts).
 */
export function subthreadListInfiniteQueryOptions(
  botId: string | null,
  driver: "person" | "bot" | undefined,
) {
  return infiniteQueryOptions({
    queryKey: channelKeys.subthreadList(botId, driver ?? null),
    staleTime: CONVERSATION_LIST_FRESH_MS,
    initialPageParam: "",
    queryFn: async ({ pageParam, signal }): Promise<SubthreadPage> => {
      const page = await listConversations(
        organizationId(),
        {
          subthreads: true,
          archived: false,
          ...(botId ? { botId } : {}),
          ...(driver ? { driver } : {}),
          limit: SUBTHREAD_PAGE,
          ...(pageParam ? { cursor: pageParam as string } : {}),
        },
        { fallback: "Couldn't load your subthreads.", signal },
      );
      return {
        ...channelPageOf(page),
        ...(page.driverCounts ? { driverCounts: page.driverCounts } : {}),
      };
    },
    getNextPageParam: (page: SubthreadPage) => page.nextCursor ?? undefined,
    select: (data): ChannelSummary[] =>
      data.pages.flatMap((page) => page.channels),
  });
}

/** The most conversations one page of listConversations holds. */
const WAITING_ON_PAGE = 200;

/**
 * Every conversation of one Bot's where something waits on the person (listConversations
 * `subthreads` and `needsInput`, one page of the most it holds): the request dock's way to know who
 * drives each conversation a request was raised in, in one read. Sent only where getDeployment says
 * `listFilters`. A request saved for Later, or past this page, leaves its conversation off it: the
 * dock reads that one by its id.
 *
 * SEEN IN REAL USE (1 Jan 2027): a Bot's main chat, opened cold with requests from eight
 * older subthreads, read each of them by its id, eight reads on top of the screen's own.
 *
 * Under the searches' key (`channelKeys.waitingOn`), so every event patches its rows in place (a take
 * over's new driver, a name, a deletion, `applyToSearches`) and every write of the person's does
 * (`patchRows`), and a line said never reads it again. Sent after what the screen shows (the read
 * lanes' `later`): nobody looks at the order until the dock is drawn.
 */
export function waitingOnQueryOptions(botId: string) {
  return infiniteQueryOptions({
    queryKey: channelKeys.waitingOn(botId),
    staleTime: CONVERSATION_LIST_FRESH_MS,
    meta: { readLane: "later" },
    initialPageParam: "",
    queryFn: async ({ signal }): Promise<ChannelPage> =>
      channelPageOf(
        await listConversations(
          organizationId(),
          {
            subthreads: true,
            botId,
            needsInput: true,
            limit: WAITING_ON_PAGE,
          },
          { fallback: "Couldn't load your requests' conversations.", signal },
        ),
      ),
    // One page: a conversation past it is read by its id.
    getNextPageParam: () => undefined,
    select: (data): ChannelSummary[] =>
      data.pages.flatMap((page) => page.channels),
  });
}

/** How many results one page of a search asks for: the server's own default. */
export const CHANNEL_SEARCH_PAGE = 20;

/** The fewest characters, in code points, that are sent to the server as a search. */
export const CHANNEL_SEARCH_MIN_CODE_POINTS = 2;

/**
 * What the server compares a search as: trimmed, and composed so an accent typed as two code points
 * is the same search as one typed as one. The server does this too; doing it here as well means two
 * spellings of one search share a cache entry.
 */
export function normalizeChannelSearch(text: string): string {
  return text.trim().normalize("NFC");
}

/** Whether this text is long enough to search history with. One character matches nearly everything. */
export function isChannelSearchable(text: string): boolean {
  return (
    Array.from(normalizeChannelSearch(text)).length >=
    CHANNEL_SEARCH_MIN_CODE_POINTS
  );
}

/**
 * Every conversation of this person's that matches `query`, searched by the server a page at a time.
 *
 * The server searches the roster's own text (name, summary, opening and latest message) across the
 * person's whole history. It does not search inside every message of a transcript, which is why
 * the sidebar says what it searches.
 *
 * Disabled until the text is searchable, so a caller can hold this with whatever is in the box. A
 * request is abandoned through the query's signal once its key goes out of use, and a slower answer
 * to an earlier search cannot land on a later one, because each search is its own cache entry.
 * Pages are flattened like the roster's.
 *
 * `match: "words"` leaves the Bots' names out, so a conversation is found only by its own words: the
 * Bots search, which lists the Bots that match beside it, asks so, and only where the server says
 * `conversationSearchWords` (`useConversationSearchWords`). Left out, the server matches everything.
 *
 * Shared by the sidebar, the command menu and the Bots search.
 */
export function channelSearchInfiniteQueryOptions(
  query: string,
  limit: number = CHANNEL_SEARCH_PAGE,
  { match }: { match?: ListConversationsMatch } = {},
) {
  const normalized = normalizeChannelSearch(query);
  return infiniteQueryOptions({
    queryKey: channelKeys.search(normalized, limit, match),
    enabled: isChannelSearchable(normalized),
    initialPageParam: "",
    queryFn: async ({ pageParam, signal }): Promise<ChannelPage> =>
      channelPageOf(
        await listConversations(
          organizationId(),
          {
            q: normalized,
            ...(match ? { match } : {}),
            limit,
            ...(pageParam ? { cursor: pageParam as string } : {}),
          },
          { fallback: "Couldn't search your conversations.", signal },
        ),
      ),
    getNextPageParam: (page: ChannelPage) => page.nextCursor ?? undefined,
    select: (data): ChannelSummary[] =>
      data.pages.flatMap((page) => page.channels),
  });
}

/**
 * How long a conversation's own read stands for every part of a screen that shows it: read once as
 * a screen opens, not once by each of the dozen parts that mount. The socket keeps it current after
 * that (`use-channel-events.ts`), a reconnect reads it again, and so does every change made here.
 *
 * SEEN IN REAL USE (1 Jan 2027): opening a conversation read it 14 to 16 times in its
 * first three seconds, one read for each part that showed it, with no time set for it to stand.
 * TanStack Query reads again each time a part mounts unless a time is set (its "important
 * defaults"), and sets that time as the way to stop it.
 */
export const CONVERSATION_FRESH_MS = 30_000;

export function channelQueryOptions(channelId: string) {
  return queryOptions({
    queryKey: channelKeys.detail(channelId),
    staleTime: CONVERSATION_FRESH_MS,
    queryFn: async ({ signal }): Promise<AgentChannel> =>
      channelOf(
        (
          await getConversation(organizationId(), channelId, {
            signal,
            fallback: "Couldn't load this conversation.",
          })
        ).conversation,
      ),
  });
}

/**
 * A conversation read only to rank what it raised, not to show it: the request dock's read of each
 * conversation a request came from that no list holds. After what the screen shows, as a Bot's main
 * chat opens with requests from a dozen of them (lib/request-lanes.ts).
 */
export function rankingConversationQueryOptions(channelId: string) {
  return queryOptions(afterFirstContent(channelQueryOptions(channelId)));
}

/**
 * The conversation's work as the server says it now, read afresh, or null when it can't say. A
 * verdict about this moment, not kept: the conversation's own read stays the socket's to keep, so a
 * read that lands after a newer event never puts an older list back on the screen.
 */
export async function conversationWorkNow(
  channelId: string,
): Promise<ChannelWork[] | null> {
  try {
    const { conversation } = await getConversation(
      organizationId(),
      channelId,
      {
        fallback: "Couldn't load this conversation.",
      },
    );
    return channelOf(conversation).work ?? [];
  } catch {
    return null;
  }
}

/**
 * A conversation as the sidebar's list already holds it, or undefined when the list has not read it.
 * Nothing is asked: for a screen to name a conversation while its own read is still on its way, as
 * it is for as long as OpenBot Desktop can't reach the OpenBot it is connected to.
 */
export function listedChannel(
  queryClient: QueryClient,
  channelId: string,
): ChannelSummary | undefined {
  return queryClient
    .getQueryData<InfiniteData<ChannelPage>>(channelKeys.list())
    ?.pages.flatMap((page) => page.channels)
    .find((one) => one.id === channelId);
}

/**
 * A conversation's row in any list the app already holds: every Bot's list (the Bots panel's, a
 * Bot's subthreads in each driver filter), the new design's lists of subthreads, and the roster
 * (Home's). Nothing is asked. Where several
 * hold it, a row with a title (`summary`) first, so a list the socket has named it in wins over one
 * read before it was named.
 *
 * FOUND ON STAGING (2026-12-31): a subthread a Bot started, opened from its Bot's list, was headed
 * "New subthread" while that list named it by its subject: the heading looked for the row in the
 * roster only, which a Bot's list doesn't read.
 */
export function heldRow(
  queryClient: QueryClient,
  channelId: string,
): ChannelSummary | undefined {
  const rows = [
    ...queryClient.getQueriesData<InfiniteData<ChannelPage>>({
      queryKey: channelKeys.list(),
      exact: true,
    }),
    ...queryClient.getQueriesData<InfiniteData<ChannelPage>>({
      queryKey: channelKeys.byBots(),
    }),
    ...queryClient.getQueriesData<InfiniteData<ChannelPage>>({
      queryKey: channelKeys.subthreadLists(),
    }),
  ].flatMap(([, data]) =>
    Array.isArray(data?.pages)
      ? data.pages.flatMap((page) =>
          Array.isArray(page?.channels)
            ? page.channels.filter((one) => one.id === channelId)
            : [],
        )
      : [],
  );
  return rows.find((one) => one.summary) ?? rows[0];
}

/**
 * A conversation read by its id, named as its row in the list names it: the row's title words when
 * the list holds it (kept live by the socket, so a rename shows at once), else the read's own.
 *
 * FOUND ON STAGING (2026-12-31): a shared conversation opened at its address was headed "New
 * subthread" over its transcript, because a read by id carried no name and the one title function
 * fell back. The read carries it now; this keeps a header current after that read.
 */
export function withListedTitle<T extends AgentChannel>(
  channel: T,
  listed:
    | Pick<ChannelSummary, "summary" | "opening" | "lastMessage">
    | undefined,
): T {
  if (!listed) return channel;
  return {
    ...channel,
    summary: listed.summary ?? channel.summary,
    opening: listed.opening ?? channel.opening,
    lastMessage: listed.lastMessage ?? channel.lastMessage,
  };
}

/**
 * Whether a routine spoke last in a conversation and nobody has written since: the last message is a
 * Bot's, in a turn a routine started. A person's message starts a turn of their own, so it ends
 * this. Read only from what the server says; one that says nothing of who started the turn shows
 * none.
 */
export function routineSpokeLast(
  channel: Pick<ChannelSummary, "lastTurnInitiator" | "lastMessageAgentId">,
): boolean {
  return (
    channel.lastTurnInitiator === "routine" &&
    channel.lastMessageAgentId !== null
  );
}

/**
 * A conversation as the API answers it, in the names the app's screens and its socket events use:
 * the API calls a conversation's Bots `botIds`.
 */
export function channelOf({ botIds, ...rest }: Conversation): AgentChannel {
  return { ...rest, agentIds: botIds, work: rest.work as ChannelWork[] };
}

export function channelSummaryOf({
  botIds,
  lastMessageBotId,
  ...rest
}: ConversationSummary): ChannelSummary {
  return {
    ...rest,
    agentIds: botIds,
    lastMessageAgentId: lastMessageBotId,
    work: rest.work as ChannelWork[],
  };
}

/**
 * A page of the roster as the server answered it, with the turns the server can't see kept: a row it
 * says nothing of busy in stays busy while a turn is known to be running there (`held-busy.ts`).
 */
export function channelPageOf(page: {
  conversations: ConversationSummary[];
  nextCursor: string | null;
}): ChannelPage {
  return keepHeldBusy({
    channels: page.conversations.map(channelSummaryOf),
    nextCursor: page.nextCursor,
  });
}
