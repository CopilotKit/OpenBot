/**
 * IMAP poll + SMTP send fallback for non-Gmail mailboxes (app password).
 *
 * The real wire protocol is injected so tests never open sockets. Production
 * can pass adapters built on any IMAP/SMTP library the deployment prefers.
 */

import type { AttachmentHandoff } from "./attachments";
import { attachmentHandoff } from "./attachments";
import type { ThreadHeaders } from "./threading";

export type ImapMessage = {
  uid: string;
  from: string;
  to: string;
  subject: string;
  text: string;
  headers: ThreadHeaders;
  attachments: AttachmentHandoff[];
};

export type ImapSmtpApi = {
  fetchUnseen(): Promise<ImapMessage[]>;
  markSeen(uid: string): Promise<void>;
  send(input: {
    to: string;
    subject: string;
    text: string;
    headers?: Partial<ThreadHeaders>;
  }): Promise<{ messageId: string }>;
};

export type ImapSmtpConfig = {
  emailAddress: string;
  imapHost: string;
  imapPort: number;
  imapSecure?: boolean;
  smtpHost: string;
  smtpPort: number;
  smtpSecure?: boolean;
  password: string;
};

/** In-memory stub for tests and dry-runs. */
export function createMemoryImapSmtp(seed: ImapMessage[] = []): ImapSmtpApi & {
  mailbox: ImapMessage[];
  sent: {
    to: string;
    subject: string;
    text: string;
    headers?: Partial<ThreadHeaders>;
  }[];
} {
  const mailbox = [...seed];
  const sent: {
    to: string;
    subject: string;
    text: string;
    headers?: Partial<ThreadHeaders>;
  }[] = [];
  const seen = new Set<string>();

  return {
    mailbox,
    sent,
    async fetchUnseen() {
      return mailbox.filter((m) => !seen.has(m.uid));
    },
    async markSeen(uid) {
      seen.add(uid);
    },
    async send(input) {
      const messageId =
        input.headers?.messageId ?? `<${crypto.randomUUID()}@test.local>`;
      sent.push({ ...input, headers: { ...input.headers, messageId } });
      return { messageId };
    },
  };
}

export function parseAddressList(fromHeader: string): string {
  const match = /<([^>]+)>/.exec(fromHeader);
  if (match) return match[1].trim().toLowerCase();
  return fromHeader.trim().toLowerCase();
}

export function samplePdfAttachment(
  filename = "statement.pdf",
): AttachmentHandoff {
  const bytes = new TextEncoder().encode("%PDF-1.4 sample statement");
  return attachmentHandoff({
    id: "att-sample",
    filename,
    mimeType: "application/pdf",
    sizeBytes: bytes.byteLength,
    bytes,
  });
}
