/**
 * The OpenTag pairing contract this email front speaks toward OpenBot.
 *
 * OpenBot's delivery agent at `/api/delivery/webhooks/opentag/agent` expects:
 * - `Authorization: Bearer <shared secret>`
 * - AG-UI RunAgentInput with one `openbot.sender` context entry
 * - user id shaped `provider:realm:identity`
 *
 * Today the published OpenBot image only accepts `slack` and `teams` as
 * provider. This front sends `email:<mailboxId>:<fromAddress>` so a server that
 * has added email to that allow-list can bind and run turns. Until then,
 * inbound calls are refused by OpenBot with an unbound / unknown-sender
 * outcome.
 *
 * Proactive replies come the other way: OpenBot POSTs `/openbot/deliver` here
 * with the same bearer, and this front drafts or sends mail to the allow-listed
 * address.
 */

export const OPENTAG_SENDER_CONTEXT = "openbot.sender";

export type EmailSender = {
  /** Connected mailbox id (Gmail user id or normalised address). */
  mailboxId: string;
  /** Allow-listed From address for this turn. */
  fromAddress: string;
};

/** `email:<mailboxId>:<fromAddress>` — realm is the mailbox, identity is the sender. */
export function channelUserId(sender: EmailSender): string {
  return `email:${sender.mailboxId}:${sender.fromAddress}`;
}

export function senderContext(input: {
  mailboxId: string;
  fromAddress: string;
  messageId: string;
}): { description: string; value: string } {
  return {
    description: OPENTAG_SENDER_CONTEXT,
    value: JSON.stringify({
      user: channelUserId({
        mailboxId: input.mailboxId,
        fromAddress: input.fromAddress,
      }),
      event: input.messageId,
      private: true,
    }),
  };
}

/** Minimal AG-UI RunAgentInput body OpenBot's OpenTag agent accepts. */
export function runInput(input: {
  mailboxId: string;
  fromAddress: string;
  messageId: string;
  text: string;
  /** Attachment handoff JSON for downstream pipelines (optional). */
  attachmentNote?: string;
}) {
  const text = input.attachmentNote
    ? `${input.text}\n\n${input.attachmentNote}`
    : input.text;
  return {
    threadId: `email:${input.mailboxId}:${input.fromAddress}`,
    runId: crypto.randomUUID(),
    messages: [{ id: input.messageId, role: "user", content: text }],
    tools: [],
    context: [
      senderContext({
        mailboxId: input.mailboxId,
        fromAddress: input.fromAddress,
        messageId: input.messageId,
      }),
    ],
    forwardedProps: {},
  };
}

/** Pull plain assistant text out of an AG-UI SSE / JSON stream body. */
export function textFromAgUiStream(body: string): string {
  const chunks: string[] = [];
  for (const line of body.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("data:")) continue;
    const raw = trimmed.slice(5).trim();
    if (!raw || raw === "[DONE]") continue;
    try {
      const event = JSON.parse(raw) as {
        type?: string;
        delta?: string;
        message?: { content?: string };
      };
      if (typeof event.delta === "string") chunks.push(event.delta);
      else if (typeof event.message?.content === "string")
        chunks.push(event.message.content);
    } catch {
      /* ignore non-JSON data lines */
    }
  }
  if (chunks.length) return chunks.join("");
  try {
    const parsed = JSON.parse(body) as { text?: string };
    if (typeof parsed.text === "string") return parsed.text;
  } catch {
    /* plain body */
  }
  return "";
}

/** Detect `link <code>` in a subject or body. */
export function linkCodeIn(text: string): string | null {
  const match = /\blink\s+([A-Za-z0-9_-]{8,64})\b/i.exec(text.trim());
  return match?.[1] ?? null;
}
