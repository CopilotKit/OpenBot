import type { Message } from "@ag-ui/core";
import { MessageSchema } from "@ag-ui/core/schemas";
import { SCREEN_HISTORY_PAGE } from "@openbot/shared/run-parts";
import {
  readableStoredTurns,
  withCurrentA2uiVersion,
} from "@openbot/shared/stored-turns";
import { retryAfterOf, tryClient } from "@/lib/client";
import { TOO_MANY_REQUESTS } from "@/lib/load-failure";
import { askedIn } from "@/lib/request-lanes";
import {
  currentOrganizationId,
  organizationHeaders,
} from "@/lib/organizations/current";
import { busyWaitMs } from "@/query-client";

/**
 * The messages a thread already holds, for restoring a conversation somebody comes back to.
 *
 * A plain fail-closed function rather than a query. Nothing caches it — the transcript this seeds is
 * then owned by the running agent, so a cached copy would be a second version of the same
 * conversation — and an unreadable history is not a reason to keep somebody from typing. Every
 * failure returns nothing and lets the composer open.
 *
 * WHAT ARRIVES HERE IS NOT TRUSTED. This used to end `stored as Message[]`, which is a cast rather
 * than a check: whatever the history store held was handed to `setMessages` and then to every
 * projection that reads a transcript. A turn shaped differently reached a renderer that dereferenced
 * `toolCall.function.arguments` and took the whole conversation down with it. One bad turn made a
 * thread unreadable.
 *
 * So each turn is parsed against the schema AG-UI ships, and one that does not parse is left out.
 * Checked here rather than in a projection because there are several projections and one history:
 * fixing it in the reader that is closest to the wire is what makes every consumer safe at once.
 *
 * BUT `{id, name, args}` IS NOT A CORRUPTION, AND TREATING IT AS ONE DELETED REAL WORK. That shape
 * was read as damage from an interrupted run and dropped. It is how the runtime persists every tool
 * call it stores, so dropping it meant every turn in which a Bot used a tool vanished on reload: the
 * transcript kept the sentence the Bot wrote and lost the browsing that produced it, the inline
 * screen went with it, and the footer said some messages could not be read. Observed against a live
 * thread, where every browsing turn was counted unreadable and every one of them was well formed in
 * the store's own dialect.
 *
 * So it is translated rather than refused. The check stays for turns that really are malformed; a
 * reader is entitled to insist on one shape, but not to throw away the history because the writer
 * spells it another way. The translation is `shared/stored-turns.ts`, which the server reads a run's
 * left-out history through too, so a Bot is sent exactly what this reads.
 *
 * A LONG CONVERSATION IS READ A PAGE AT A TIME (`pageSize`). It used to be read whole on every
 * opening: thousands of messages built by the store, sent, parsed and drawn before anybody could
 * read the last one. Where the server puts a run's older messages back itself
 * (`runHistoryByReference`), the conversation is read from its newest {@link HISTORY_PAGE} messages,
 * and older pages as the person scrolls back ({@link readOlderThreadMessages}), as ChatGPT reads a
 * long conversation. A read that did not reach the start says where the older messages begin
 * (`olderThan`). A store that does not page answers the whole conversation, which is then read as
 * the whole of it, as before.
 */

/**
 * How many of a conversation's newest messages a paged read asks for, and each older page. The
 * server reads the same newest page to fill a run sent from outside the screen (`run-parts.ts`).
 */
export const HISTORY_PAGE = SCREEN_HISTORY_PAGE;

/**
 * What a read gives back: the turns that parsed, and how many did not.
 *
 * The count is returned rather than logged. A turn quietly missing from a record people read back is
 * worse than a visible failure — it is a conversation that reads as though it never had that message,
 * with nothing to say otherwise. The caller is expected to say so on screen.
 */
export type StoredThread = {
  messages: Message[];
  /** Zero on every ordinary read. Above zero means the history store holds something unreadable. */
  unreadable: number;
  /**
   * `"unavailable"` means the history endpoint failed or could not be read. It is not evidence that
   * the thread is empty or belongs to another project.
   */
  availability: "ready" | "unavailable";
  /**
   * Set on a shared read given up at {@link HISTORY_READ_CEILING_MS} with no answer from the store.
   * Asking again at once would only have the store build the same history again.
   */
  noAnswer?: true;
  /**
   * Set when the store answered that it holds no such thread (404), told apart from a read that
   * failed. A subagent's thread is made only once it starts, so a stopped subtask with none never
   * began. With the runner's own store an unknown thread answers 200 with no messages instead.
   */
  missing?: true;
  /**
   * Set when the store refused the read because this person asked too much of OpenBot at once (429),
   * with the `Retry-After` it gave. Nothing is lost: the history is there to read a little later.
   * A shared read waits that long, doubled for each refusal in a row, before it asks again
   * ({@link sharedRead}), and a conversation asks again rather than saying its history is gone.
   */
  tooManyRequests?: { retryAfterMs: number | undefined };
  /**
   * Present only on a paged read that did not reach the start of the conversation: the id of the
   * oldest stored message it covers, which is where the next older page is read from (`before`).
   * Absent, `messages` is the conversation from its first message.
   */
  olderThan?: string;
};

const UNAVAILABLE_THREAD: StoredThread = {
  messages: [],
  unreadable: 0,
  availability: "unavailable",
};

const NO_ANSWER_THREAD: StoredThread = {
  ...UNAVAILABLE_THREAD,
  noAnswer: true,
};

const THREAD_MESSAGES_DEADLINE_MS = 1500;

/** The store holds no such thread. */
const NOT_FOUND = 404;

/**
 * How long a shared read of a thread's history is let run before it is given up.
 *
 * A LONG CONVERSATION TAKES SECONDS TO READ, AND THAT IS NOT A FAILURE. The store builds the whole
 * history for every read, so the read of a conversation with a long history takes several seconds
 * however healthy everything is. It used to be cut off at the 1.5 seconds a message waiting to be
 * sent can afford, counted as a failure, and asked again, up to five times on one opening, each one
 * cut off the same way. None of them could answer, so the conversation opened empty and said it
 * couldn't load earlier messages; and the store went on building every one of those histories to
 * the end, because only the browser had stopped listening, which made each read after them slower
 * still. A long conversation opened only when the store happened to answer inside 1.5 seconds.
 *
 * So a shared read runs until it answers, up to this, and whoever asks for the same thread while it
 * is on its way waits for the same answer rather than asking again. Past this the store is taken to
 * have stopped answering, which a conversation says, as it does for a store that refuses.
 */
export const HISTORY_READ_CEILING_MS = 15_000;

/**
 * The reads one open conversation shares: its opening's read, the read after a slow join and the
 * refreshes after them are one request while it is on its way. One per conversation on screen
 * ({@link readShare}), so a conversation never takes an answer another one asked for.
 */
export type ReadShare = Map<string, Promise<StoredThread>>;

/** A new {@link ReadShare}, for a conversation as it is put on screen. */
export function readShare(): ReadShare {
  return new Map();
}

type ReadThreadMessagesOptions = {
  /**
   * How long this caller waits before it is told the history is unavailable. Shorter only in tests
   * for an unshared read; production uses the mount/send ordering deadline unless it says more.
   */
  deadlineMs?: number;
  /**
   * Join a read of the same thread on its way in this share instead of starting another, and let
   * the read run past this caller's deadline (to {@link HISTORY_READ_CEILING_MS}) so the next caller
   * gets its answer. For the reads a conversation makes as it opens and refreshes; a read that must
   * see what was stored after it was asked (a turn's own read-back) leaves it unset.
   */
  share?: ReadShare;
  /**
   * With `share`: ask the store again rather than join a read already on its way, which began before
   * what this read is for (a Bot's turn just stored). Later reads in the share join this one.
   */
  fresh?: boolean;
  /** Shorter only in tests: how long a shared read runs before it is given up. */
  ceilingMs?: number;
  /**
   * The history this screen already has, to ask only for what is newer (`historyAnchor`): what a
   * conversation opened again showed the last time (`kept-transcripts.ts`). Without it, the whole
   * history is read.
   */
  known?: readonly Message[] | null;
  /**
   * How many of the stored messages behind `known` could not be read. Above zero, the whole history
   * is read, as without `known`: a read after the anchor counts only the unreadable messages after
   * it, and which turn the others were in is not known, so adding the two could count one twice.
   * Conversations with an unreadable message are few, so reading them whole costs little.
   */
  knownUnreadable?: number;
  /** Where `known` begins, when it does not begin at the start of the conversation (`olderThan`). */
  knownOlderThan?: string;
  /**
   * Read only the newest this many messages (the whole conversation without it). Given only where
   * the server puts a run's left-out history back (`runHistoryByReference`): a page of the
   * conversation can only be held where a run need not carry the rest.
   */
  pageSize?: number;
};

/** What a read asks the store for besides the thread. */
type ReadQuery = {
  anchor: HistoryAnchor | null;
  limit?: number;
  before?: string;
};

/** What a paged answer says of its page, or undefined when it says nothing (the whole history). */
function pageOf(
  body: object,
): { olderThan: string | undefined; truncated: boolean } | undefined {
  const page = "page" in body ? body.page : undefined;
  if (typeof page !== "object" || page === null) return undefined;
  const { hasOlder, olderThan, truncated } = page as Record<string, unknown>;
  return {
    olderThan:
      hasOlder === true && typeof olderThan === "string" && olderThan !== ""
        ? olderThan
        : undefined,
    truncated: truncated === true,
  };
}

/** The address of a read of the thread's stored messages. */
function threadMessagesUrl(
  threadId: string,
  agentId: string,
  query: ReadQuery,
): string {
  const params = new URLSearchParams({ agentId });
  if (query.anchor) params.set("after", query.anchor.messageId);
  else if (query.before !== undefined) params.set("before", query.before);
  if (query.limit !== undefined) params.set("limit", String(query.limit));
  // window from the caller: every read through here is one of the readers below, each guarded.
  return `/api/copilotkit/threads/${encodeURIComponent(threadId)}/messages?${params}`;
}

/** One request for a thread's stored messages. Never rejects: a failure is unavailable history. */
async function fetchThread(
  threadId: string,
  agentId: string,
  signal: AbortSignal,
  query: ReadQuery = { anchor: null },
): Promise<StoredThread & { beforeNotFound?: true }> {
  try {
    // What a conversation is there to show: ahead of every other read it asks (`now`, request-lanes.ts).
    const response = await askedIn("now", () =>
      tryClient(threadMessagesUrl(threadId, agentId, query), {
        signal,
        // Read in the organization this tab works in, as its runs are (copilot/provider.tsx).
        headers: organizationHeaders(currentOrganizationId()),
      }),
    );
    if (response.status === TOO_MANY_REQUESTS)
      return {
        ...UNAVAILABLE_THREAD,
        tooManyRequests: { retryAfterMs: retryAfterOf(response) },
      };
    if (response.status === NOT_FOUND)
      return { ...UNAVAILABLE_THREAD, missing: true };
    if (!response.ok) return UNAVAILABLE_THREAD;
    const body: unknown = await response.json();
    const stored =
      typeof body === "object" && body !== null && "messages" in body
        ? body.messages
        : null;
    if (!Array.isArray(stored)) return UNAVAILABLE_THREAD;
    const read = readableTurns(stored);
    const page = query.limit !== undefined ? pageOf(body as object) : undefined;
    const older = page?.olderThan ? { olderThan: page.olderThan } : {};
    const { anchor } = query;
    if (anchor) {
      /*
       * Only what follows the anchor: what was kept up to it goes in front, so every caller still has
       * the whole history it had, shared or not. Unless more followed it than one page: the store
       * then answers only the newest page, and what was kept no longer meets it, so the page is read
       * as the newest page of the conversation.
       */
      if (!readAfter(body as object, anchor.messageId))
        return { ...read, ...older };
      if (page?.truncated) return { ...read, ...older };
      return {
        ...read,
        messages: [...anchor.before, ...read.messages],
        ...(anchor.olderThan ? { olderThan: anchor.olderThan } : {}),
      };
    }
    if (query.before !== undefined) {
      // A store that did not find the message answers its newest page, which is not what was asked.
      if (!foundBefore(body as object, query.before))
        return { ...UNAVAILABLE_THREAD, beforeNotFound: true };
    }
    return { ...read, ...older };
  } catch {
    return UNAVAILABLE_THREAD;
  }
}

/**
 * Whether the store read what comes before `messageId`. It says so as `before: { messageId, found }`.
 * A store that does not know `before` says nothing and answers the newest messages, so nothing it
 * says otherwise is taken as an older page.
 */
function foundBefore(body: object, messageId: string): boolean {
  const before = "before" in body ? body.before : undefined;
  return (
    typeof before === "object" &&
    before !== null &&
    "found" in before &&
    before.found === true &&
    "messageId" in before &&
    before.messageId === messageId
  );
}

/**
 * The read of this thread already on its way, or a new one. It is not stopped when a caller stops
 * waiting for it: stopping it here would not stop the store building the history, only throw the
 * answer away. It is given up only at the ceiling.
 */
function sharedRead(
  share: ReadShare,
  threadId: string,
  agentId: string,
  options: { ceilingMs: number; fresh: boolean; query: ReadQuery },
): Promise<StoredThread> {
  // A paged read and a whole one answer differently, so neither joins the other.
  const key = JSON.stringify([
    currentOrganizationId(),
    threadId,
    agentId,
    options.query.limit ?? null,
  ]);
  const onItsWay = share.get(key);
  if (onItsWay && !options.fresh) return onItsWay;
  const read = (async () => {
    // Refused for too many requests: the store is not asked again before the wait it set is over.
    const wait = (refusedTooMany.get(share)?.get(key)?.until ?? 0) - Date.now();
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    const controller = new AbortController();
    const ceiling = setTimeout(() => controller.abort(), options.ceilingMs);
    try {
      // Whichever caller started it, a read answers with the whole history it covers (the newest
      // page and on, when paged), so any caller asking the same way may join it.
      const stored = await fetchThread(
        threadId,
        agentId,
        controller.signal,
        options.query,
      );
      if (controller.signal.aborted) return NO_ANSWER_THREAD;
      noteRefusal(share, key, stored);
      return stored;
    } finally {
      clearTimeout(ceiling);
    }
  })().finally(() => {
    // What it found is not kept: the next read asks again, for what is stored by then.
    if (share.get(key) === read) share.delete(key);
  });
  share.set(key, read);
  return read;
}

/**
 * The message a read asks after, and the history kept up to and including it, and where that history
 * begins when it is not the start of the conversation.
 */
type HistoryAnchor = {
  messageId: string;
  before: Message[];
  olderThan?: string;
};

/**
 * Where a read of a conversation the screen already has can start: the message before its newest
 * turn, and everything up to and including it, which is kept. Null when the newest turn is the first.
 *
 * NOT THE LAST MESSAGE. The newest turn may still have been written when it was kept, and a run's
 * snapshot can give its messages new ids, so it is read again whole. The turns before it are done.
 */
export function historyAnchor(known: readonly Message[]): HistoryAnchor | null {
  const newestTurn = known.findLastIndex((message) => message.role === "user");
  if (newestTurn < 1) return null;
  const anchor = known[newestTurn - 1];
  if (!anchor) return null;
  return { messageId: anchor.id, before: known.slice(0, newestTurn) };
}

/**
 * Whether the server read only what follows `messageId`. It says so as `after: { messageId, found }`
 * (Intelligence's `GET /api/threads/:id/messages?after=`). Anything else, including a server that
 * does not know `after` and says nothing, is the whole history.
 */
function readAfter(body: object, messageId: string): boolean {
  const after = "after" in body ? body.after : undefined;
  return (
    typeof after === "object" &&
    after !== null &&
    "found" in after &&
    after.found === true &&
    "messageId" in after &&
    after.messageId === messageId
  );
}

/** Each share's reads refused 429 in a row, by thread: how many, and when the store may be asked again. */
const refusedTooMany = new WeakMap<
  ReadShare,
  Map<string, { times: number; until: number }>
>();

/**
 * A 429 counted: the next shared read of the thread waits the Retry-After it gave (a second at the
 * soonest), doubled for each refusal in a row, a minute at the most, as a refused query is waited
 * (`busyWaitMs`). Any other answer ends the run.
 */
function noteRefusal(share: ReadShare, key: string, stored: StoredThread) {
  let refusals = refusedTooMany.get(share);
  if (!stored.tooManyRequests) {
    refusals?.delete(key);
    return;
  }
  if (!refusals) {
    refusals = new Map();
    refusedTooMany.set(share, refusals);
  }
  const times = (refusals.get(key)?.times ?? 0) + 1;
  refusals.set(key, {
    times,
    until: Date.now() + busyWaitMs(stored.tooManyRequests.retryAfterMs, times),
  });
}

/**
 * The turns that parse, kept in order, and a count of the ones that did not.
 *
 * Exported so it can be tested against real stored shapes without a server. Takes `unknown[]`
 * because that is honestly what the wire gives.
 *
 * THE ORIGINAL OBJECT IS KEPT, not `parsed.data`. Zod strips keys a schema does not name, so
 * returning the parsed copy would quietly drop anything the runtime carries and this file has not
 * heard of — turning a validation step into a silent rewrite of every message that passed. The parse
 * is asked whether the turn is well formed; it is not asked to decide what the turn contains.
 */
export function readableTurns(stored: readonly unknown[]): StoredThread {
  const { messages, unreadable } = readableStoredTurns(
    stored,
    (candidate) => MessageSchema.safeParse(candidate).success,
  );
  return { messages: messages as Message[], unreadable, availability: "ready" };
}

/**
 * The A2UI 1.83 spelling of a generated interface, in the one CopilotKit reads now
 * (`shared/stored-turns.ts`), over a transcript that reached the browser some other way than this
 * reader: the gateway's snapshot when a conversation is joined. The same array when nothing changed.
 */
export function withCurrentA2uiVersions(messages: Message[]): Message[] {
  let changed = false;
  const current = messages.map((message) => {
    const translated = withCurrentA2uiVersion(message) as Message;
    if (translated !== message) changed = true;
    return translated;
  });
  return changed ? current : messages;
}

export async function readThreadMessages(
  threadId: string,
  agentId: string,
  options: ReadThreadMessagesOptions = {},
): Promise<StoredThread> {
  const controller = new AbortController();
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const deadlineMs = options.deadlineMs ?? THREAD_MESSAGES_DEADLINE_MS;
  const ceilingMs = options.ceilingMs ?? HISTORY_READ_CEILING_MS;
  // Only what is newer than the history this screen already has, when it has any (`historyAnchor`).
  const found =
    options.known && !(options.knownUnreadable ?? 0)
      ? historyAnchor(options.known)
      : null;
  const anchor =
    found && options.knownOlderThan
      ? { ...found, olderThan: options.knownOlderThan }
      : found;
  const query: ReadQuery = {
    anchor,
    ...(options.pageSize !== undefined ? { limit: options.pageSize } : {}),
  };
  const read = options.share
    ? sharedRead(options.share, threadId, agentId, {
        ceilingMs,
        fresh: options.fresh === true,
        query,
      })
    : fetchThread(threadId, agentId, controller.signal, query);
  // A caller that waits as long as the read may run waits for the read, which ends by the ceiling.
  if (options.share && deadlineMs >= ceilingMs) return read;

  try {
    const deadline = new Promise<StoredThread>((resolve) => {
      timeout = setTimeout(() => {
        // Only a read of this caller's own is stopped; a shared one goes on for the next caller.
        if (!options.share) controller.abort();
        resolve(UNAVAILABLE_THREAD);
      }, deadlineMs);
    });

    return await Promise.race([read, deadline]);
  } finally {
    if (timeout !== undefined) clearTimeout(timeout);
  }
}

/** What a read of an older page gives back. */
export type OlderPage =
  /** The page, oldest first; `olderThan` set when there are older messages still. */
  | {
      outcome: "read";
      messages: Message[];
      unreadable: number;
      olderThan?: string;
    }
  /** The store doesn't hold the message the page was read before. */
  | { outcome: "not-found" }
  /** The read failed or was refused; asking again later may work. */
  | {
      outcome: "failed";
      tooManyRequests?: { retryAfterMs: number | undefined };
    };

/**
 * The page of a conversation's stored messages before the message `before`, as the person scrolls
 * back to it: at most {@link HISTORY_PAGE}, oldest first. One request, given up at
 * {@link HISTORY_READ_CEILING_MS}; never rejects.
 */
export async function readOlderThreadMessages(
  threadId: string,
  agentId: string,
  before: string,
  options: { pageSize?: number; ceilingMs?: number } = {},
): Promise<OlderPage> {
  const controller = new AbortController();
  const ceiling = setTimeout(
    () => controller.abort(),
    options.ceilingMs ?? HISTORY_READ_CEILING_MS,
  );
  try {
    const read = await fetchThread(threadId, agentId, controller.signal, {
      anchor: null,
      before,
      limit: options.pageSize ?? HISTORY_PAGE,
    });
    if (read.beforeNotFound) return { outcome: "not-found" };
    if (read.availability !== "ready" || controller.signal.aborted)
      return {
        outcome: "failed",
        ...(read.tooManyRequests
          ? { tooManyRequests: read.tooManyRequests }
          : {}),
      };
    return {
      outcome: "read",
      messages: read.messages,
      unreadable: read.unreadable,
      ...(read.olderThan ? { olderThan: read.olderThan } : {}),
    };
  } finally {
    clearTimeout(ceiling);
  }
}

/**
 * The most a page of {@link readEveryPage} asks for: the most the store answers in one page
 * (Intelligence caps `limit` at 1000).
 */
export const EVERY_PAGE_SIZE = 1000;

/**
 * Every stored message of a conversation, read a page at a time from the newest back to the first,
 * for the one thing that must carry all of it: a run the server could not put the older history back
 * in front of (`run-parts.ts`). Each page is a read the server answers from a window, never the whole
 * thread at once. A store that doesn't page answers the whole conversation to the first read, which
 * is then all of it, as before. Unavailable when any page fails.
 */
export async function readEveryPage(
  threadId: string,
  agentId: string,
  options: { pageSize?: number; ceilingMs?: number } = {},
): Promise<StoredThread> {
  const pageSize = options.pageSize ?? EVERY_PAGE_SIZE;
  const ceilingMs = options.ceilingMs ?? HISTORY_READ_CEILING_MS;
  const newest = await readThreadMessages(threadId, agentId, {
    pageSize,
    deadlineMs: ceilingMs,
  });
  if (newest.availability !== "ready") return newest;
  const pages: Message[][] = [newest.messages];
  let unreadable = newest.unreadable;
  let before = newest.olderThan;
  while (before !== undefined) {
    const page = await readOlderThreadMessages(threadId, agentId, before, {
      pageSize,
      ceilingMs,
    });
    if (page.outcome !== "read") return UNAVAILABLE_THREAD;
    pages.unshift(page.messages);
    unreadable += page.unreadable;
    before = page.olderThan;
  }
  return { messages: pages.flat(), unreadable, availability: "ready" };
}

/**
 * An older page put in front of the messages held. A message held already is not added again: the
 * join's replay can have brought some of the page's messages before it was read.
 */
export function withOlderPage(
  held: readonly Message[],
  older: readonly Message[],
): Message[] {
  const ids = new Set(held.map((message) => message.id));
  const missing = older.filter((message) => !ids.has(message.id));
  return missing.length === 0 ? [...held] : [...missing, ...held];
}

/**
 * The messages held, as one unbroken stretch that ends at the newest: what a paged read is merged
 * into must not keep anything older that it does not meet.
 *
 * A JOIN ENDED AT ITS DEADLINE CAN HOLD THE START OF ITS REPLAY. The gateway replays a recent window
 * of the conversation from its oldest run on, and a join that ran out of time holds only the
 * beginning of that window. The newest page then need not meet it, and merged together they read as
 * one conversation with the messages between them missing, which nothing on screen would say. So
 * where the newest page's first message was not held, what was held before it is let go: it is
 * older history, and comes back as the person scrolls back to it.
 */
export function meetingNewestPage(
  merged: Message[],
  held: readonly Message[],
  page: readonly Message[],
): Message[] {
  const first = page[0];
  if (first === undefined) return merged;
  if (held.some((message) => message.id === first.id)) return merged;
  const at = merged.findIndex((message) => message.id === first.id);
  return at > 0 ? merged.slice(at) : merged;
}
