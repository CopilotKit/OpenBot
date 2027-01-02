import { idempotencyKey } from "@/lib/api/request";
import { ClientError } from "@/lib/client";
import { newId } from "@/lib/new-id";
import { personalMemory } from "@/lib/personal-memory";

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
 * ONLY A SEND THAT HAS COME BACK IS TRIED AGAIN. A Send pressed while the first is still on its way
 * (the person went back to Home while the conversation was still being made, and sent the same words
 * again) is a second message, not a try again of the first: it went under the first's key and id, and
 * the server answered it with the first's conversation, so the second message was never anywhere,
 * with nothing said. Words that match are not the same message; a press is, until it has come back.
 * ChatGPT, Claude and Gemini each show the same words sent twice as two messages.
 *
 * THE SAME KEY NEVER GOES WITH ANOTHER BODY. What the body holds is decided once, when it is first
 * built (`body`), and kept with the key: whether the first run goes with the request, and that run.
 * That choice follows things that can change between two presses (the model picked, skip approvals,
 * whether the deployment's capabilities had loaded), and decided again on Try again it sent the same
 * key with a different body, which the server refuses (409 IDEMPOTENCY_KEY_CONFLICT). What changed
 * since is not dropped: a pick or a choice about approvals is saved on the conversation once it is
 * there, as a start without its run saves them, and where the first run already went without them,
 * the start says so (`sayFirstRunWithoutPicks` in start.ts).
 *
 * A PERSON'S OWN. The try holds their words and the run built for them, with its context, so it is
 * kept under the organization and the person (`personalMemory`, as their drafts are), and nothing is
 * kept while either is not known. Somebody else signed in on this tab, or the same person in another
 * organization, never reads it back or sends it. And it goes with everything else the page keeps when
 * they sign out.
 */
type Try = {
  /** What was sent: the same again is the same try. */
  readonly of: string;
  readonly key: string;
  /** The first message's id, under which it goes every time. */
  readonly messageId: string;
  /** The body the first try sent, so a try again sends the same. */
  body?: { readonly value: unknown };
  /** Still on its way: a Send pressed now is a new message, never this one again. */
  going: boolean;
};

/** By box, the person's tries the server may hold something of: the oldest first. */
const tries = personalMemory<Try[]>("openbot:start-try:");

export type StartTry = {
  /** The request's `Idempotency-Key`. */
  readonly key: string;
  /** The first message's id. */
  readonly messageId: string;
  /**
   * The body this try sends: built the first time, the same on every try again. Everything the body
   * depends on is decided inside `build`, so a try again never decides it differently.
   */
  body<T>(build: () => Promise<T>): Promise<T>;
  /** The request that makes the conversation failed: let go unless the server may have made it. */
  failed(error: unknown): void;
  /** The server holds nothing of it any more (taken away), or it opened: the next try is new. */
  done(): void;
  /** This send has come back, however it ended: a Send pressed from now on may be its try again. */
  settled(): void;
};

/**
 * The try a first message from `box` goes as: one before that has come back, when the same person in
 * the same organization sent it with the same `of` and the server may hold what it made; else a new
 * one. One still on its way is never reused: a Send pressed meanwhile is a message of its own.
 */
export function startTry(box: string, of: unknown): StartTry {
  const said = JSON.stringify(of);
  // Whose it is: nobody known, nothing kept, and every press is a try of its own.
  const kept = tries.get(box) ?? [];
  const again = kept.find((one) => one.of === said && !one.going);
  const current: Try = again ?? {
    of: said,
    key: idempotencyKey(),
    messageId: newId(),
    going: true,
  };
  current.going = true;
  if (!again) tries.set(box, [...kept, current]);
  const done = () => {
    const left = (tries.get(box) ?? []).filter((one) => one !== current);
    if (left.length > 0) tries.set(box, left);
    else tries.delete(box);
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
    settled: () => {
      current.going = false;
    },
  };
}

/**
 * Whether a request that failed may have been carried out: no answer came (a dropped connection, a
 * timeout, a 408), the server failed part way (5xx), the first request with the key is still being
 * answered, or the key was already used with another body (409 `IDEMPOTENCY_KEY_CONFLICT`). That last
 * is not a refusal of the write: a request under the key got there first, and may have made what this
 * one asks for, so whatever it made is read before anything is let go or made again. A refusal it
 * answered (any other 4xx) was not carried out.
 */
export function outcomeUnknown(error: unknown): boolean {
  if (!(error instanceof ClientError)) return true;
  return (
    error.status >= 500 ||
    error.status === 408 ||
    error.code === "IDEMPOTENCY_IN_PROGRESS" ||
    error.code === "IDEMPOTENCY_KEY_CONFLICT"
  );
}
