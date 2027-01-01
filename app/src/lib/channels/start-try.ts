import { sessionStore } from "@openbot/shared/browser-storage";
import { personalKey } from "@/components/channels/composer/saved-draft";
import { idempotencyKey } from "@/lib/api/request";
import { ClientError } from "@/lib/client";
import { newId } from "@/lib/new-id";
import { keptByThePage } from "@/lib/page-memory";

/**
 * A FIRST MESSAGE'S TRY AGAIN MAKES ITS CONVERSATION ONCE.
 *
 * A message sent in a conversation goes under its own id, and Try again sends it under that id again,
 * so a lost answer never makes a second copy (lib/channels/unsent.ts). A first message makes its
 * conversation first, and there the once-only key is the request's `Idempotency-Key`: the server
 * answers a second request with the same key and body with the first one's result, the conversation it
 * made, and starts no second run (createConversation, api/openapi/conversations.yaml).
 *
 * Each press of Send used to make a new key. So when the answer to the request that made the
 * conversation was lost on the way back, the message came back to the box as not sent, and Try again
 * made a second conversation with the same first message.
 *
 * So a first message's try is kept, per box, with the same words to the same Bots: its key, its first
 * message's id, and the body it sent. Try again (the box's Send pressed again with them) sends the
 * same request under the same key, and gets the conversation the first try made. The try is let go
 * only where the server holds nothing of it: it refused to make the conversation, or the conversation
 * it made was taken away again. Words or Bots changed make a new try.
 *
 * AND ACROSS A RELOAD. A reload while the request is on its way cuts off its answer, not the request:
 * the server makes the conversation (and starts its first run), and the page comes back with the words
 * still in the box, because nothing told the box the server had them. Send pressed again then made a
 * second conversation with the same first message. So the try is kept in the tab's session storage as
 * well as here, and read back after a reload: the same Send goes under the same key with the same body,
 * and opens the conversation the first try made.
 *
 * SOMEBODY'S, AND ONLY THEIRS. A try holds the person's words and the body of the run it sent, with
 * its context. So it is kept under the person and the organization (`personalKey`, as a draft is), in
 * the tab and in memory alike, and never kept while either is unknown. Kept under the box alone, the
 * next person signed in on the tab read the last one's words and body back for as long as the try was
 * kept, and the same words to the same Bot went with the first person's body.
 *
 * THE SAME KEY NEVER GOES WITH ANOTHER BODY. The body depends on more than what the try is of: a
 * model or approvals picked since, or a reload before the deployment's capabilities are read, change
 * whether the first run goes with it. Built again, it went under the first key with a different body;
 * the server refused that (409 IDEMPOTENCY_KEY_CONFLICT), the refusal let the try go, and the next
 * press made a second conversation. So the body is built once, with or without a run, and every try
 * again sends that one (`body`). A pick or approvals chosen since are still saved for the conversation
 * as it opens, as any start saves them; where the first run already went without them, the start says
 * so (`ranWithoutPicks` in start.ts).
 */
type Try = {
  /** What was sent: the same again is the same try. */
  readonly of: string;
  readonly key: string;
  /** The first message's id, under which it goes every time. */
  readonly messageId: string;
  /** The body the first try sent, so a try again sends the same. */
  body?: { readonly value: unknown };
  /** When it was first sent, so a try kept in the tab is only read back soon after. */
  readonly at: number;
};

/** The tries this page keeps, by where each is kept (`whereKept`): the person's, the organization's, the box's. */
const tries = new Map<string, Try>();
keptByThePage(() => tries.clear());

/**
 * How long a try kept in the tab is read back after a reload. The reload it is kept for comes right
 * after Send; a try older than this is a new message with the same words, and goes under a new key.
 */
const KEPT_FOR_MS = 15 * 60_000;

/** Where a box's try is kept: under the person and the organization, or nowhere while either is unknown. */
const whereKept = (box: string) => personalKey("openbot:start-try:", box);

function readKept(where: string): Try | undefined {
  try {
    const raw = sessionStore().getItem(where);
    if (!raw) return undefined;
    const kept = JSON.parse(raw) as Try;
    if (
      typeof kept.of !== "string" ||
      typeof kept.key !== "string" ||
      typeof kept.messageId !== "string" ||
      typeof kept.at !== "number" ||
      Date.now() - kept.at > KEPT_FOR_MS
    )
      return undefined;
    return kept;
  } catch {
    return undefined;
  }
}

function keep(where: string, attempt: Try) {
  try {
    sessionStore().setItem(where, JSON.stringify(attempt));
  } catch {
    // Storage full: the try is still kept in memory for this page.
  }
}

function forget(where: string) {
  sessionStore().removeItem(where);
}

export type StartTry = {
  /** The request's `Idempotency-Key`. */
  readonly key: string;
  /** The first message's id. */
  readonly messageId: string;
  /** The body this try sends: built the first time, the same on every try again. */
  body<T>(build: () => Promise<T>): Promise<T>;
  /** The body an earlier try of this one decided on, if one did: sent again as it was. */
  decided<T>(): { readonly value: T } | undefined;
  /** Decide the body now, with nothing to build (`value`), and keep it for every try after. */
  decide<T>(value: T): T;
  /** The request that makes the conversation failed: let go unless the server may have made it. */
  failed(error: unknown): void;
  /** The server holds nothing of it any more (taken away), or it opened: the next try is new. */
  done(): void;
};

/**
 * The try a first message from `box` goes as: the one before, when it went with the same `of` and the
 * server may hold what it made (in this page, or kept in the tab across a reload); else a new one.
 */
export function startTry(box: string, of: unknown): StartTry {
  const said = JSON.stringify(of);
  const where = whereKept(box);
  const kept = where ? (tries.get(where) ?? readKept(where)) : undefined;
  const current: Try =
    kept && kept.of === said
      ? kept
      : {
          of: said,
          key: idempotencyKey(),
          messageId: newId(),
          at: Date.now(),
        };
  // Nobody known to keep it for: a try of its own, kept nowhere.
  if (where) {
    tries.set(where, current);
    keep(where, current);
  }
  const done = () => {
    if (!where || tries.get(where) !== current) return;
    tries.delete(where);
    forget(where);
  };
  const decide = <T>(value: T): T => {
    if (!current.body) {
      current.body = { value };
      // Kept before the request leaves, so a reload while it is on its way sends the same body.
      if (where && tries.get(where) === current) keep(where, current);
    }
    return current.body.value as T;
  };
  return {
    key: current.key,
    messageId: current.messageId,
    body: async <T>(build: () => Promise<T>) =>
      current.body ? (current.body.value as T) : decide(await build()),
    decided: <T>() => current.body as { readonly value: T } | undefined,
    decide,
    failed: (error) => {
      if (!outcomeUnknown(error)) done();
    },
    done,
  };
}

/**
 * Whether a request that failed may have been carried out: no answer came (a dropped connection, a
 * timeout, a 408), the server failed part way (5xx), the first request with the key is still being
 * answered, or the key was used already for another body (409 IDEMPOTENCY_KEY_CONFLICT: a request
 * under it reached the server, so the first try may have made what it asked for). A refusal it answered
 * (any other 4xx) was not. The one rule for both the start's key and whether its conversation may be
 * discarded (`answeredRefusal` in start.ts).
 */
export function outcomeUnknown(error: unknown): boolean {
  return !(
    error instanceof ClientError &&
    error.status >= 400 &&
    error.status < 500 &&
    error.status !== 408 &&
    error.code !== "IDEMPOTENCY_IN_PROGRESS" &&
    error.code !== "IDEMPOTENCY_KEY_CONFLICT"
  );
}
