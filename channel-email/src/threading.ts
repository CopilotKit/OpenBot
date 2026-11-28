/**
 * RFC 5322 reply threading: Message-ID, In-Reply-To, References.
 */

export type ThreadHeaders = {
  messageId: string;
  inReplyTo?: string;
  references?: string;
  /** Gmail thread id when the provider is Gmail. */
  threadId?: string;
};

/** Build References for a reply: prior chain plus the parent Message-ID. */
export function referencesForReply(
  parent: Pick<ThreadHeaders, "messageId" | "references">,
): string {
  const prior = (parent.references ?? "").trim();
  if (!prior) return parent.messageId;
  if (prior.split(/\s+/).includes(parent.messageId)) return prior;
  return `${prior} ${parent.messageId}`;
}

/** Headers to set on an outbound reply. */
export function replyHeaders(
  parent: ThreadHeaders,
  newMessageId: string,
): ThreadHeaders {
  return {
    messageId: newMessageId,
    inReplyTo: parent.messageId,
    references: referencesForReply(parent),
    threadId: parent.threadId,
  };
}

/** Mint a Message-ID for a mailbox. */
export function mintMessageId(mailbox: string): string {
  const local = crypto.randomUUID();
  const domain = mailbox.includes("@")
    ? mailbox.slice(mailbox.lastIndexOf("@") + 1)
    : "openbot.local";
  return `<${local}@${domain}>`;
}
