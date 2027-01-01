import { idempotencyKey } from "@/lib/api/request";
import { ClientError } from "@/lib/client";
import { newId } from "@/lib/new-id";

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
 */
type Try = {
  /** What was sent: the same again is the same try. */
  readonly of: string;
  readonly key: string;
  /** The first message's id, under which it goes every time. */
  readonly messageId: string;
  /** The body the first try sent, so a try again sends the same. */
  body?: { readonly value: unknown };
};

const tries = new Map<string, Try>();

export type StartTry = {
  /** The request's `Idempotency-Key`. */
  readonly key: string;
  /** The first message's id. */
  readonly messageId: string;
  /** The body this try sends: built the first time, the same on every try again. */
  body<T>(build: () => Promise<T>): Promise<T>;
  /** The request that makes the conversation failed: let go unless the server may have made it. */
  failed(error: unknown): void;
  /** The server holds nothing of it any more (taken away), or it opened: the next try is new. */
  done(): void;
};

/**
 * The try a first message from `box` goes as: the one before, when it went with the same `of` and the
 * server may hold what it made; else a new one.
 */
export function startTry(box: string, of: unknown): StartTry {
  const said = JSON.stringify(of);
  const kept = tries.get(box);
  const current: Try =
    kept && kept.of === said
      ? kept
      : { of: said, key: idempotencyKey(), messageId: newId() };
  tries.set(box, current);
  const done = () => {
    if (tries.get(box) === current) tries.delete(box);
  };
  return {
    key: current.key,
    messageId: current.messageId,
    body: async <T>(build: () => Promise<T>) => {
      if (!current.body) current.body = { value: await build() };
      return current.body.value as T;
    },
    failed: (error) => {
      if (!outcomeUnknown(error)) done();
    },
    done,
  };
}

/**
 * Whether a request that failed may have been carried out: no answer came (a dropped connection, a
 * timeout, a 408), the server failed part way (5xx), or the first request with the key is still being
 * answered. A refusal it answered (any other 4xx) was not.
 */
export function outcomeUnknown(error: unknown): boolean {
  if (!(error instanceof ClientError)) return true;
  return (
    error.status >= 500 ||
    error.status === 408 ||
    error.code === "IDEMPOTENCY_IN_PROGRESS"
  );
}
