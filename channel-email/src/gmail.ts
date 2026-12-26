/**
 * First-party Gmail API surface used by the email front.
 *
 * Real calls go to Google; tests inject a stub. Scopes expected:
 * gmail.send, gmail.readonly (or gmail.modify for labels).
 */

import type { AttachmentHandoff } from "./attachments";
import { attachmentHandoff } from "./attachments";
import type { ThreadHeaders } from "./threading";

export type FetchLike = (
  input: RequestInfo | URL,
  init?: RequestInit,
) => Promise<Response>;

export type GmailTokens = {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
};

export type GmailMessage = {
  id: string;
  threadId: string;
  from: string;
  to: string;
  subject: string;
  text: string;
  headers: ThreadHeaders;
  attachments: AttachmentHandoff[];
  labelIds: string[];
};

export type GmailApi = {
  getProfile(): Promise<{ emailAddress: string; historyId: string }>;
  watch(
    topicName: string,
    labelIds?: string[],
  ): Promise<{ historyId: string; expiration: string }>;
  listHistory(
    startHistoryId: string,
  ): Promise<{ messageIds: string[]; historyId: string }>;
  getMessage(id: string): Promise<GmailMessage | null>;
  send(input: {
    rawMime: string;
    threadId?: string;
  }): Promise<{ id: string; threadId: string }>;
  createDraft(input: {
    rawMime: string;
    threadId?: string;
  }): Promise<{ id: string }>;
  refreshIfNeeded(): Promise<string>;
};

function encodeBase64Url(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function rawMimeMessage(input: {
  from: string;
  to: string;
  subject: string;
  text: string;
  headers?: Partial<ThreadHeaders>;
}): string {
  const lines = [
    `From: ${input.from}`,
    `To: ${input.to}`,
    `Subject: ${input.subject}`,
    `MIME-Version: 1.0`,
    `Content-Type: text/plain; charset=utf-8`,
  ];
  if (input.headers?.messageId)
    lines.push(`Message-ID: ${input.headers.messageId}`);
  if (input.headers?.inReplyTo)
    lines.push(`In-Reply-To: ${input.headers.inReplyTo}`);
  if (input.headers?.references)
    lines.push(`References: ${input.headers.references}`);
  lines.push("", input.text);
  return lines.join("\r\n");
}

export function createGmailApi(config: {
  tokens: GmailTokens;
  clientId: string;
  clientSecret: string;
  fetch?: FetchLike;
  /** Test stub overrides. */
  stub?: Partial<GmailApi>;
}): GmailApi {
  if (config.stub) {
    const missing = (name: string) => () => {
      throw new Error(`Gmail stub missing ${name}`);
    };
    return {
      getProfile: config.stub.getProfile ?? missing("getProfile"),
      watch: config.stub.watch ?? missing("watch"),
      listHistory: config.stub.listHistory ?? missing("listHistory"),
      getMessage: config.stub.getMessage ?? missing("getMessage"),
      send: config.stub.send ?? missing("send"),
      createDraft: config.stub.createDraft ?? missing("createDraft"),
      refreshIfNeeded:
        config.stub.refreshIfNeeded ?? (async () => config.tokens.accessToken),
    };
  }

  const wire = config.fetch ?? fetch;
  const tokens = { ...config.tokens };

  async function refreshIfNeeded() {
    if (Date.now() < tokens.expiresAt - 60_000) return tokens.accessToken;
    const body = new URLSearchParams({
      client_id: config.clientId,
      client_secret: config.clientSecret,
      refresh_token: tokens.refreshToken,
      grant_type: "refresh_token",
    });
    const response = await wire("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body,
    });
    if (!response.ok)
      throw new Error(`Gmail token refresh failed (${response.status})`);
    const json = (await response.json()) as {
      access_token: string;
      expires_in: number;
    };
    tokens.accessToken = json.access_token;
    tokens.expiresAt = Date.now() + json.expires_in * 1000;
    return tokens.accessToken;
  }

  async function gmailFetch(path: string, init: RequestInit = {}) {
    const token = await refreshIfNeeded();
    const response = await wire(
      `https://gmail.googleapis.com/gmail/v1${path}`,
      {
        ...init,
        headers: {
          authorization: `Bearer ${token}`,
          ...(init.headers ?? {}),
        },
      },
    );
    return response;
  }

  return {
    refreshIfNeeded,
    async getProfile() {
      const response = await gmailFetch("/users/me/profile");
      if (!response.ok)
        throw new Error(`Gmail profile failed (${response.status})`);
      return (await response.json()) as {
        emailAddress: string;
        historyId: string;
      };
    },
    async watch(topicName, labelIds = ["INBOX"]) {
      const response = await gmailFetch("/users/me/watch", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ topicName, labelIds }),
      });
      if (!response.ok)
        throw new Error(`Gmail watch failed (${response.status})`);
      return (await response.json()) as {
        historyId: string;
        expiration: string;
      };
    },
    async listHistory(startHistoryId) {
      const query = new URLSearchParams({
        startHistoryId,
        historyTypes: "messageAdded",
      });
      const messageIds = new Set<string>();
      // https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.history/list
      // Only the final page gives us a safe checkpoint.
      for (;;) {
        const response = await gmailFetch(`/users/me/history?${query}`);
        if (!response.ok)
          throw new Error(`Gmail history failed (${response.status})`);
        const page = (await response.json()) as {
          history?: { messagesAdded?: { message: { id: string } }[] }[];
          nextPageToken?: string;
          historyId: string;
        };
        for (const row of page.history ?? []) {
          for (const added of row.messagesAdded ?? []) {
            if (added.message?.id) messageIds.add(added.message.id);
          }
        }
        if (!page.nextPageToken)
          return { messageIds: [...messageIds], historyId: page.historyId };
        query.set("pageToken", page.nextPageToken);
      }
    },
    async getMessage(id) {
      const response = await gmailFetch(
        `/users/me/messages/${encodeURIComponent(id)}?format=full`,
      );
      // Mail can be deleted between history.list and messages.get.
      if (response.status === 404) return null;
      if (!response.ok)
        throw new Error(`Gmail getMessage failed (${response.status})`);
      const json = (await response.json()) as {
        id: string;
        threadId: string;
        labelIds?: string[];
        payload?: {
          headers?: { name: string; value: string }[];
          body?: { data?: string };
          parts?: {
            filename?: string;
            mimeType?: string;
            body?: { size?: number; attachmentId?: string; data?: string };
            parts?: unknown[];
          }[];
        };
      };
      const headers = Object.fromEntries(
        (json.payload?.headers ?? []).map((h) => [
          h.name.toLowerCase(),
          h.value,
        ]),
      );
      const text = decodeBody(json.payload);
      const attachments: AttachmentHandoff[] = [];
      collectParts(json.payload?.parts ?? [], attachments);
      return {
        id: json.id,
        threadId: json.threadId,
        from: headers.from ?? "",
        to: headers.to ?? "",
        subject: headers.subject ?? "",
        text,
        headers: {
          messageId: headers["message-id"] ?? `<${json.id}@gmail>`,
          inReplyTo: headers["in-reply-to"],
          references: headers.references,
          threadId: json.threadId,
        },
        attachments,
        labelIds: json.labelIds ?? [],
      };
    },
    async send(input) {
      const raw = encodeBase64Url(new TextEncoder().encode(input.rawMime));
      const response = await gmailFetch("/users/me/messages/send", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ raw, threadId: input.threadId }),
      });
      if (!response.ok)
        throw new Error(`Gmail send failed (${response.status})`);
      return (await response.json()) as { id: string; threadId: string };
    },
    async createDraft(input) {
      const raw = encodeBase64Url(new TextEncoder().encode(input.rawMime));
      const response = await gmailFetch("/users/me/drafts", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          message: { raw, threadId: input.threadId },
        }),
      });
      if (!response.ok)
        throw new Error(`Gmail createDraft failed (${response.status})`);
      const json = (await response.json()) as { id: string };
      return { id: json.id };
    },
  };
}

function decodeBody(
  payload:
    | {
        body?: { data?: string };
        parts?: {
          mimeType?: string;
          body?: { data?: string };
          parts?: unknown[];
        }[];
      }
    | undefined,
): string {
  if (!payload) return "";
  if (payload.body?.data) return decodeBase64Url(payload.body.data);
  for (const part of payload.parts ?? []) {
    if (part.mimeType === "text/plain" && part.body?.data)
      return decodeBase64Url(part.body.data);
  }
  for (const part of payload.parts ?? []) {
    const nested = decodeBody(part as typeof payload);
    if (nested) return nested;
  }
  return "";
}

function decodeBase64Url(data: string): string {
  const padded = data.replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(padded);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

function collectParts(
  parts: {
    filename?: string;
    mimeType?: string;
    body?: { size?: number; attachmentId?: string; data?: string };
    parts?: unknown[];
  }[],
  out: AttachmentHandoff[],
) {
  for (const part of parts) {
    if (part.filename && part.body?.attachmentId) {
      out.push(
        attachmentHandoff({
          id: part.body.attachmentId,
          filename: part.filename,
          mimeType: part.mimeType ?? "application/octet-stream",
          sizeBytes: part.body.size ?? 0,
          providerRef: part.body.attachmentId,
        }),
      );
    }
    if (part.parts) collectParts(part.parts as typeof parts, out);
  }
}
