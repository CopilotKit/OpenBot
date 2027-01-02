/**
 * Written by scripts/generate-mobile-shared.ts from shared/held-for.ts, word for word. Do not edit: change shared/
 * and run `bun run mobile:shared`.
 */
/**
 * A MESSAGE THE SERVER HELD FOR A REQUEST, NOT SENT, read by one rule in the web app and the phone.
 *
 * While a Bot waits on the person (a question, an approval, a connected Bot's own interrupt), a
 * message that only agrees ("yes", "ok": shared/affirmation-words.ts) is held by the server, which
 * answers the send with the request it waits on (`heldFor`). Both apps read that answer here, so a
 * send held on one is held on the other: the words stay in the box and the request comes forward. The
 * phone reads a copy of this file (`bun run mobile:shared`); it imports nothing.
 */

/** The request a message was held for: its id and its kind (BotRequestKind). */
export type HeldFor = { requestId: string; kind: string };

/**
 * The request the server's answer to a send says the message was held for, or null when it went. An
 * answer with no request id isn't a hold; a kind this app doesn't know is read as a question.
 */
export function heldForSent(
  answer:
    | { heldFor?: { requestId?: unknown; kind?: unknown } | null }
    | null
    | undefined,
): HeldFor | null {
  const held = answer?.heldFor;
  if (!held || typeof held.requestId !== "string" || !held.requestId)
    return null;
  return {
    requestId: held.requestId,
    kind: typeof held.kind === "string" ? held.kind : "question",
  };
}
