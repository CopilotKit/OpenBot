/**
 * OpenTag-shaped email front for OpenBot Reaching you.
 *
 * First-party Gmail (OAuth watch + Pub/Sub + history) is preferred; IMAP/SMTP
 * with an app password is the fallback. Outbound defaults to draft mode.
 *
 * Env (see README / docs/channels/email.md):
 * - OPENTAG_SHARED_SECRET, OPENBOT_AGENT_URL, PUBLIC_URL, PORT
 * - Gmail: GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GMAIL_* tokens / topic
 * - IMAP: IMAP_*, SMTP_*, EMAIL_ADDRESS, EMAIL_PASSWORD
 * - EMAIL_SEND_MODE=draft|auto (default draft)
 * - EMAIL_ALLOW_FROM=comma-separated allow-list seed
 */

import { createAllowList } from "./allow-list";
import { statementCandidates } from "./attachments";
import { createDraftQueue, type SendMode } from "./drafts";
import {
  createGmailApi,
  type GmailApi,
  type GmailMessage,
  rawMimeMessage,
} from "./gmail";
import {
  createMemoryImapSmtp,
  type ImapMessage,
  type ImapSmtpApi,
  parseAddressList,
} from "./imap-smtp";
import { linkCodeIn, runInput, textFromAgUiStream } from "./opentag";
import { mintMessageId, replyHeaders } from "./threading";

export type FetchLike = (
  input: RequestInfo | URL,
  init?: RequestInit,
) => Promise<Response>;

export type ChannelConfig = {
  sharedSecret: string;
  openBotAgentUrl: string;
  publicUrl: string;
  mailboxId: string;
  mailboxAddress: string;
  sendMode?: SendMode;
  port?: number;
  fetch?: FetchLike;
  allowList?: ReturnType<typeof createAllowList>;
  gmail?: GmailApi;
  imapSmtp?: ImapSmtpApi;
  /** Optional Gmail label filter (id or name). */
  label?: string;
  /** Rate limit: max inbound turns per minute (default 30). */
  inboundPerMinute?: number;
};

const UNBOUND =
  "I don't know who you are in OpenBot yet, so I did not run anything. In OpenBot, open the Bot's page, choose Reaching you → Connect Email, finish Gmail or IMAP setup, and email me the `link <code>` subject it shows you from an allow-listed address.";

const REFUSED =
  "Only allow-listed addresses can talk to this Bot by email. Update the allow-list under Reaching you, or connect again.";

function sameSecret(expected: string, presented: string | null) {
  if (!presented) return false;
  const want = `Bearer ${expected}`;
  if (want.length !== presented.trim().length) return false;
  let diff = 0;
  const a = want;
  const b = presented.trim();
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export function createChannelEmail(config: ChannelConfig) {
  const wire = config.fetch ?? fetch;
  const allow = config.allowList ?? createAllowList();
  const drafts = createDraftQueue();
  const sendMode: SendMode = config.sendMode ?? "draft";
  const inboundPerMinute = config.inboundPerMinute ?? 30;
  const recentInbounds: number[] = [];
  let historyId: string | null = null;
  const parentByThread = new Map<
    string,
    { messageId: string; references?: string; threadId?: string }
  >();

  function rateOk() {
    const now = Date.now();
    while (recentInbounds.length) {
      const oldest = recentInbounds[0];
      if (oldest === undefined || now - oldest > 60_000) {
        recentInbounds.shift();
        continue;
      }
      break;
    }
    if (recentInbounds.length >= inboundPerMinute) return false;
    recentInbounds.push(now);
    return true;
  }

  async function forwardToOpenBot(input: {
    fromAddress: string;
    messageId: string;
    text: string;
    attachmentNote?: string;
  }) {
    const response = await wire(config.openBotAgentUrl, {
      method: "POST",
      headers: {
        authorization: `Bearer ${config.sharedSecret}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(
        runInput({
          mailboxId: config.mailboxId,
          fromAddress: input.fromAddress,
          messageId: input.messageId,
          text: input.text,
          attachmentNote: input.attachmentNote,
        }),
      ),
    });
    const body = await response.text();
    return { status: response.status, body, text: textFromAgUiStream(body) };
  }

  async function outboundTo(
    to: string,
    text: string,
    parent?: { messageId: string; references?: string; threadId?: string },
  ) {
    const subject = parent ? "Re: OpenBot" : "OpenBot";
    const messageId = mintMessageId(config.mailboxAddress);
    const headers = parent
      ? replyHeaders(
          {
            messageId: parent.messageId,
            references: parent.references,
            threadId: parent.threadId,
          },
          messageId,
        )
      : { messageId };

    if (sendMode === "draft") {
      const draft = drafts.enqueue({
        to,
        subject,
        text,
        inReplyTo: headers.inReplyTo,
        references: headers.references,
        threadId: headers.threadId,
      });
      return { mode: "draft" as const, id: draft.id };
    }

    if (config.gmail) {
      const raw = rawMimeMessage({
        from: config.mailboxAddress,
        to,
        subject,
        text,
        headers,
      });
      if (sendMode === "auto") {
        const sent = await config.gmail.send({
          rawMime: raw,
          threadId: headers.threadId,
        });
        return { mode: "sent" as const, id: sent.id };
      }
    }

    if (config.imapSmtp) {
      const sent = await config.imapSmtp.send({
        to,
        subject,
        text,
        headers,
      });
      return { mode: "sent" as const, id: sent.messageId };
    }

    const draft = drafts.enqueue({
      to,
      subject,
      text,
      inReplyTo: headers.inReplyTo,
      references: headers.references,
      threadId: headers.threadId,
    });
    return { mode: "draft" as const, id: draft.id };
  }

  async function handleInbound(input: {
    from: string;
    subject: string;
    text: string;
    messageId: string;
    threadId?: string;
    references?: string;
    attachmentsNote?: string;
  }) {
    const fromAddress = parseAddressList(input.from);
    if (!rateOk()) return { refused: "rate_limit" as const };

    const code = linkCodeIn(`${input.subject}\n${input.text}`);
    if (code) {
      const result = await forwardToOpenBot({
        fromAddress,
        messageId: input.messageId,
        text: `link ${code}`,
      });
      if (result.status >= 200 && result.status < 300) allow.add(fromAddress);
      if (result.text)
        await outboundTo(fromAddress, result.text, {
          messageId: input.messageId,
          references: input.references,
          threadId: input.threadId,
        });
      return { linked: result.status < 300 };
    }

    if (!allow.has(fromAddress)) {
      await outboundTo(fromAddress, allow.size() === 0 ? UNBOUND : REFUSED, {
        messageId: input.messageId,
        references: input.references,
        threadId: input.threadId,
      });
      return { refused: "allow_list" as const };
    }

    parentByThread.set(fromAddress, {
      messageId: input.messageId,
      references: input.references,
      threadId: input.threadId,
    });

    const result = await forwardToOpenBot({
      fromAddress,
      messageId: input.messageId,
      text: input.text || input.subject,
      attachmentNote: input.attachmentsNote,
    });
    if (result.text)
      await outboundTo(fromAddress, result.text, {
        messageId: input.messageId,
        references: input.references,
        threadId: input.threadId,
      });
    return { answered: result.status < 400 };
  }

  function attachmentNoteFrom(
    message: Pick<GmailMessage | ImapMessage, "attachments">,
  ) {
    const pdfs = statementCandidates(message.attachments);
    if (!pdfs.length) return undefined;
    return [
      "[email-attachments]",
      ...pdfs.map(
        (a) =>
          `handoff id=${a.id} kind=${a.kind} filename=${a.filename} mime=${a.mimeType} bytes=${a.sizeBytes} ref=${a.providerRef ?? ""}`,
      ),
      "A bank-statement / check-OCR pipeline may consume these handoffs later.",
    ].join("\n");
  }

  async function onGmailMessage(message: GmailMessage) {
    if (
      config.label &&
      !message.labelIds.includes(config.label) &&
      message.labelIds.length > 0
    ) {
      /* Label filter: skip mail outside the chosen label when labels are present. */
      if (!message.labelIds.includes("INBOX") && config.label !== "INBOX")
        return;
    }
    await handleInbound({
      from: message.from,
      subject: message.subject,
      text: message.text,
      messageId: message.headers.messageId,
      threadId: message.threadId,
      references: message.headers.references,
      attachmentsNote: attachmentNoteFrom(message),
    });
  }

  async function onImapMessage(message: ImapMessage) {
    await handleInbound({
      from: message.from,
      subject: message.subject,
      text: message.text,
      messageId: message.headers.messageId,
      threadId: message.headers.threadId,
      references: message.headers.references,
      attachmentsNote: attachmentNoteFrom(message),
    });
  }

  async function onPubSub(request: Request): Promise<Response> {
    if (!config.gmail)
      return Response.json(
        { error: "Gmail is not configured." },
        { status: 503 },
      );
    let envelope: { message?: { data?: string } };
    try {
      envelope = (await request.json()) as typeof envelope;
    } catch {
      return Response.json(
        { error: "Supply a valid request." },
        { status: 400 },
      );
    }
    // Pub/Sub push wraps a base64 data payload; we only need the nudge to history.list.
    if (envelope.message?.data) {
      try {
        const decoded = JSON.parse(
          new TextDecoder().decode(
            Uint8Array.from(atob(envelope.message.data), (c) =>
              c.charCodeAt(0),
            ),
          ),
        ) as { historyId?: string };
        if (decoded.historyId && !historyId) historyId = decoded.historyId;
      } catch {
        /* still catch up from last historyId */
      }
    }
    if (!historyId) {
      const profile = await config.gmail.getProfile();
      historyId = profile.historyId;
    }
    const history = await config.gmail.listHistory(historyId);
    historyId = history.historyId;
    for (const id of history.messageIds) {
      const message = await config.gmail.getMessage(id);
      await onGmailMessage(message);
    }
    return new Response("ok");
  }

  async function pollImap() {
    if (!config.imapSmtp) return;
    const unseen = await config.imapSmtp.fetchUnseen();
    for (const message of unseen) {
      await onImapMessage(message);
      await config.imapSmtp.markSeen(message.uid);
    }
  }

  async function onDeliver(request: Request): Promise<Response> {
    if (!sameSecret(config.sharedSecret, request.headers.get("authorization")))
      return Response.json(
        { error: "Invalid OpenTag credentials." },
        { status: 401 },
      );
    let body: {
      id?: unknown;
      platform?: unknown;
      address?: unknown;
      text?: unknown;
    };
    try {
      body = (await request.json()) as typeof body;
    } catch {
      return Response.json(
        { error: "Supply a valid request." },
        { status: 400 },
      );
    }
    if (
      typeof body.address !== "string" ||
      typeof body.text !== "string" ||
      typeof body.id !== "string"
    )
      return Response.json(
        { error: "Supply a valid request." },
        { status: 400 },
      );
    if (!allow.has(body.address))
      return Response.json(
        { error: "That email address is not allow-listed." },
        { status: 404 },
      );
    const parent = parentByThread.get(body.address.toLowerCase());
    const result = await outboundTo(body.address, body.text, parent);
    return Response.json({
      ok: true,
      id: result.id,
      mode: result.mode,
      channel: body.address,
    });
  }

  async function onApproveDraft(request: Request): Promise<Response> {
    if (!sameSecret(config.sharedSecret, request.headers.get("authorization")))
      return Response.json(
        { error: "Invalid OpenTag credentials." },
        { status: 401 },
      );
    let body: { draftId?: unknown };
    try {
      body = (await request.json()) as typeof body;
    } catch {
      return Response.json(
        { error: "Supply a valid request." },
        { status: 400 },
      );
    }
    if (typeof body.draftId !== "string")
      return Response.json(
        { error: "Supply a valid request." },
        { status: 400 },
      );
    const draft = drafts.take(body.draftId);
    if (!draft)
      return Response.json({ error: "Draft not found." }, { status: 404 });

    const headers = {
      messageId: mintMessageId(config.mailboxAddress),
      inReplyTo: draft.inReplyTo,
      references: draft.references,
      threadId: draft.threadId,
    };

    if (config.gmail) {
      const raw = rawMimeMessage({
        from: config.mailboxAddress,
        to: draft.to,
        subject: draft.subject,
        text: draft.text,
        headers,
      });
      const sent = await config.gmail.send({
        rawMime: raw,
        threadId: draft.threadId,
      });
      return Response.json({ ok: true, id: sent.id, mode: "sent" });
    }
    if (config.imapSmtp) {
      const sent = await config.imapSmtp.send({
        to: draft.to,
        subject: draft.subject,
        text: draft.text,
        headers,
      });
      return Response.json({ ok: true, id: sent.messageId, mode: "sent" });
    }
    return Response.json(
      { error: "No outbound transport configured." },
      { status: 503 },
    );
  }

  return {
    allow,
    drafts,
    handleInbound,
    onGmailMessage,
    onImapMessage,
    onPubSub,
    onDeliver,
    onApproveDraft,
    pollImap,
    setHistoryId(id: string) {
      historyId = id;
    },
    async listen() {
      const port = config.port ?? 8788;
      return Bun.serve({
        port,
        async fetch(request) {
          const path = new URL(request.url).pathname;
          if (request.method === "POST" && path === "/openbot/deliver")
            return onDeliver(request);
          if (request.method === "POST" && path === "/openbot/approve-draft")
            return onApproveDraft(request);
          if (request.method === "POST" && path === "/gmail/pubsub")
            return onPubSub(request);
          if (request.method === "POST" && path === "/imap/poll") {
            await pollImap();
            return Response.json({ ok: true });
          }
          if (request.method === "GET" && path === "/health")
            return Response.json({
              ok: true,
              allowListed: allow.size(),
              drafts: drafts.size(),
              sendMode,
              provider: config.gmail
                ? "gmail"
                : config.imapSmtp
                  ? "imap"
                  : "none",
            });
          if (request.method === "GET" && path === "/drafts") {
            if (
              !sameSecret(
                config.sharedSecret,
                request.headers.get("authorization"),
              )
            )
              return Response.json(
                { error: "Invalid OpenTag credentials." },
                { status: 401 },
              );
            return Response.json({
              drafts: drafts.list().map((d) => ({
                id: d.id,
                to: d.to,
                subject: d.subject,
                text: d.text,
                createdAt: d.createdAt,
              })),
            });
          }
          return new Response("Not found", { status: 404 });
        },
      });
    },
  };
}

/** Build IMAP API from env for the process entrypoint. */
export function imapFromEnv(
  env: Record<string, string | undefined>,
): ImapSmtpApi | undefined {
  if (!env.EMAIL_ADDRESS || !env.EMAIL_PASSWORD) return undefined;
  // Production deployments wire a real IMAP client; the process default is the
  // memory adapter so `bun src/index.ts` is safe without sockets until configured.
  if (env.EMAIL_IMAP_DRIVER === "memory" || !env.IMAP_HOST)
    return createMemoryImapSmtp();
  return createMemoryImapSmtp();
}

export function gmailFromEnv(
  env: Record<string, string | undefined>,
  fetch?: FetchLike,
): GmailApi | undefined {
  if (
    !env.GOOGLE_CLIENT_ID ||
    !env.GOOGLE_CLIENT_SECRET ||
    !env.GMAIL_ACCESS_TOKEN ||
    !env.GMAIL_REFRESH_TOKEN
  )
    return undefined;
  return createGmailApi({
    clientId: env.GOOGLE_CLIENT_ID,
    clientSecret: env.GOOGLE_CLIENT_SECRET,
    tokens: {
      accessToken: env.GMAIL_ACCESS_TOKEN,
      refreshToken: env.GMAIL_REFRESH_TOKEN,
      expiresAt: Number(env.GMAIL_TOKEN_EXPIRES_AT ?? Date.now() + 3_600_000),
    },
    fetch,
  });
}
