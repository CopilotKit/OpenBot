import type { Message } from "@ag-ui/core";
import { MessageSchema } from "@ag-ui/core/schemas";
import { retryAfterOf, tryClient } from "@/lib/client";
import { TOO_MANY_REQUESTS } from "@/lib/load-failure";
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
 * spells it another way.
 */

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
   * Set when the store refused the read because this person asked too much of OpenBot at once (429),
   * with the `Retry-After` it gave. Nothing is lost: the history is there to read a little later.
   * A shared read waits that long, doubled for each refusal in a row, before it asks again
   * ({@link sharedRead}), and a conversation asks again rather than saying its history is gone.
   */
  tooManyRequests?: { retryAfterMs: number | undefined };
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
};

/** One request for a thread's stored messages. Never rejects: a failure is unavailable history. */
async function fetchThread(
  threadId: string,
  agentId: string,
  signal: AbortSignal,
  anchor: HistoryAnchor | null = null,
): Promise<StoredThread> {
  try {
    const response = await tryClient(
      `/api/copilotkit/threads/${encodeURIComponent(threadId)}/messages?agentId=${encodeURIComponent(agentId)}${anchor ? `&after=${encodeURIComponent(anchor.messageId)}` : ""}`,
      {
        signal,
        // Read in the organization this tab works in, as its runs are (copilot/provider.tsx).
        headers: organizationHeaders(currentOrganizationId()),
      },
    );
    if (response.status === TOO_MANY_REQUESTS)
      return {
        ...UNAVAILABLE_THREAD,
        tooManyRequests: { retryAfterMs: retryAfterOf(response) },
      };
    if (!response.ok) return UNAVAILABLE_THREAD;
    const body: unknown = await response.json();
    const stored =
      typeof body === "object" && body !== null && "messages" in body
        ? body.messages
        : null;
    if (!Array.isArray(stored)) return UNAVAILABLE_THREAD;
    const read = readableTurns(stored);
    // Only what follows the anchor: what was kept up to it goes in front, so every caller still has
    // the whole history, shared or not.
    return anchor && readAfter(body as object, anchor.messageId)
      ? { ...read, messages: [...anchor.before, ...read.messages] }
      : read;
  } catch {
    return UNAVAILABLE_THREAD;
  }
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
  options: { ceilingMs: number; fresh: boolean; anchor: HistoryAnchor | null },
): Promise<StoredThread> {
  const key = JSON.stringify([currentOrganizationId(), threadId, agentId]);
  const onItsWay = share.get(key);
  if (onItsWay && !options.fresh) return onItsWay;
  const read = (async () => {
    // Refused for too many requests: the store is not asked again before the wait it set is over.
    const wait = (refusedTooMany.get(share)?.get(key)?.until ?? 0) - Date.now();
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    const controller = new AbortController();
    const ceiling = setTimeout(() => controller.abort(), options.ceilingMs);
    try {
      // Whichever caller started it, a read answers with the whole history, so any caller may join it.
      const stored = await fetchThread(
        threadId,
        agentId,
        controller.signal,
        options.anchor,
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

/** The message a read asks after, and the history kept up to and including it. */
type HistoryAnchor = { messageId: string; before: Message[] };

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
  const messages: Message[] = [];
  let unreadable = 0;

  for (const turn of stored) {
    const candidate = withCurrentA2uiVersion(
      withNormalisedToolCalls(withoutNullAssistantContent(turn)),
    );
    if (MessageSchema.safeParse(candidate).success) {
      messages.push(candidate as Message);
    } else {
      unreadable += 1;
    }
  }

  return { messages, unreadable, availability: "ready" };
}

/**
 * An assistant turn whose content is `null`, read as one that simply has no content.
 *
 * The schema makes an assistant's content optional and does not allow it to be null, so the two say
 * the same thing and only one parses. A turn that called a tool and said nothing alongside it is
 * written exactly that way, so this dropped the browsing and kept nothing in its place: the same
 * loss the tool-call dialect caused, arriving by a different route.
 *
 * ASSISTANT ONLY. A user turn's content is required, and `content: null` there is not a message
 * somebody sent; it used to reach a projection and draw as a blank line, which is why it is refused
 * and counted rather than quietly shown. That decision stands.
 */
function withoutNullAssistantContent(turn: unknown): unknown {
  if (typeof turn !== "object" || turn === null) return turn;
  const record = turn as Record<string, unknown>;
  if (record.role !== "assistant" || record.content !== null) return turn;
  const { content: _dropped, ...rest } = record;
  return rest;
}

/**
 * The A2UI version CopilotKit reads, and the spelling of the same version that CopilotKit 1.83 wrote.
 *
 * 1.84 spells A2UI 1.0 `"1.0"`, as Google's A2UI SDKs do, and refuses an operation that says
 * `"v1.0"` (CopilotKit #8155, which migrates nothing). Every interface a Bot drew on 1.83 is stored
 * with `"v1.0"`, so a conversation from before the upgrade drew none of them when it was reopened.
 */
const A2UI_VERSION = "1.0";
const STORED_A2UI_VERSION = "v1.0";

/**
 * A generated interface written in 1.83's spelling, in the one CopilotKit reads now.
 *
 * Only a surface activity's operations that say `"v1.0"` change, and only their `version`: both
 * spellings name the same version, so nothing else about the interface does. Any other turn, and a
 * surface already in `"1.0"`, is returned as it came.
 */
function withCurrentA2uiVersion(turn: unknown): unknown {
  if (typeof turn !== "object" || turn === null) return turn;
  const record = turn as Record<string, unknown>;
  if (
    record.role !== "activity" ||
    record.activityType !== "generative-ui-surface" ||
    typeof record.content !== "object" ||
    record.content === null
  )
    return turn;
  const content = record.content as Record<string, unknown>;
  const operations = content.operations;
  if (!Array.isArray(operations) || !operations.some(isStoredA2uiVersion))
    return turn;
  return {
    ...record,
    content: {
      ...content,
      operations: operations.map((operation) =>
        isStoredA2uiVersion(operation)
          ? { ...operation, version: A2UI_VERSION }
          : operation,
      ),
    },
  };
}

function isStoredA2uiVersion(
  operation: unknown,
): operation is Record<string, unknown> {
  return (
    typeof operation === "object" &&
    operation !== null &&
    (operation as { version?: unknown }).version === STORED_A2UI_VERSION
  );
}

/**
 * {@link withCurrentA2uiVersion} over a transcript that reached the browser some other way than this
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

/** A tool call as the history store writes one. */
type StoredToolCall = { id?: unknown; name?: unknown; args?: unknown };

/**
 * The store's dialect for a tool call, in the shape AG-UI describes.
 *
 * `{id, name, args}` becomes `{id, type: "function", function: {name, arguments}}`. Only the array is
 * rebuilt and only when every entry is in that dialect: a turn already in AG-UI's shape is returned
 * untouched, and a mixed or unrecognised array is left exactly as it came so the parse below still
 * refuses it rather than this quietly inventing something.
 *
 * The rest of the message is spread through unchanged, for the same reason `parsed.data` is not used
 * anywhere here: a reader that rewrites what it does not recognise is worse than one that refuses it.
 */
function withNormalisedToolCalls(turn: unknown): unknown {
  if (typeof turn !== "object" || turn === null) return turn;
  const calls = (turn as { toolCalls?: unknown }).toolCalls;
  if (!Array.isArray(calls) || calls.length === 0) return turn;

  const isStoredDialect = (call: unknown): call is StoredToolCall =>
    typeof call === "object" &&
    call !== null &&
    "name" in call &&
    "args" in call &&
    !("function" in call);
  if (!calls.every(isStoredDialect)) return turn;

  return {
    ...(turn as Record<string, unknown>),
    toolCalls: calls.map((call) => ({
      id: call.id,
      type: "function",
      function: { name: call.name, arguments: argumentsOf(call.args) },
    })),
  };
}

/**
 * The arguments, as a string, because that is what the protocol says they are.
 *
 * AG-UI types `arguments` as a string and the store is under no such obligation: it holds whatever
 * the run put there, which for a tool called with structured input is an object. Passing that through
 * produced a call that looked translated and still failed validation, so the turn was dropped anyway.
 * That is this whole function's bug one layer down, which is a good reason to be explicit here rather
 * than to trust the shapes to line up.
 *
 * A string is already right and is left exactly as it is, down to its whitespace: it may be a
 * fragment of a stream that was never valid JSON, and re-encoding it would change what the model
 * actually said. Anything else is encoded. `undefined` becomes `"{}"`, which is what a call with no
 * arguments means and what every reader of this field expects to parse.
 */
function argumentsOf(args: unknown): string {
  if (typeof args === "string") return args;
  if (args === undefined || args === null) return "{}";
  try {
    return JSON.stringify(args);
  } catch {
    // Circular, or something else that cannot be encoded. An empty object is a call the reader can
    // parse; a throw here would lose the whole conversation over one malformed argument list.
    return "{}";
  }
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
  const anchor =
    options.known && !(options.knownUnreadable ?? 0)
      ? historyAnchor(options.known)
      : null;
  const read = options.share
    ? sharedRead(options.share, threadId, agentId, {
        ceilingMs,
        fresh: options.fresh === true,
        anchor,
      })
    : fetchThread(threadId, agentId, controller.signal, anchor);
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
