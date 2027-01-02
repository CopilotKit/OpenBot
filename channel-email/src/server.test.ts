import { describe, expect, test } from "bun:test";
import { createAllowList } from "./allow-list";
import { createGmailApi, type GmailMessage } from "./gmail";
import { createMemoryImapSmtp, samplePdfAttachment } from "./imap-smtp";
import { createChannelEmail } from "./server";

function gmailMessage(over: Partial<GmailMessage> = {}): GmailMessage {
  return {
    id: "m1",
    threadId: "t1",
    from: "Owner <owner@example.com>",
    to: "bot@example.com",
    subject: "hello",
    text: "hi bot",
    headers: { messageId: "<m1@example.com>", threadId: "t1" },
    attachments: [],
    labelIds: ["INBOX"],
    ...over,
  };
}

describe("channel-email", () => {
  test("link code allow-lists the sender and drafts the reply by default", async () => {
    const calls: { url: string; body: string }[] = [];
    const channel = createChannelEmail({
      sharedSecret: "s".repeat(32),
      openBotAgentUrl: "https://openbot.example/agent",
      publicUrl: "https://email-front.example",
      mailboxId: "me",
      mailboxAddress: "bot@example.com",
      sendMode: "draft",
      fetch: async (input, init) => {
        calls.push({
          url: String(input),
          body: String(init?.body ?? ""),
        });
        return new Response('data: {"delta":"Linked."}\n\n', { status: 200 });
      },
    });

    const result = await channel.handleInbound({
      from: "owner@example.com",
      subject: "link abcdefghijkl",
      text: "",
      messageId: "<link@example.com>",
    });
    expect(result).toEqual({ linked: true });
    expect(channel.allow.has("owner@example.com")).toBe(true);
    expect(channel.drafts.size()).toBe(1);
    expect(calls[0]?.url).toContain("/agent");
    expect(calls[0]?.body).toContain("link abcdefghijkl");
  });

  test("unknown sender is refused after someone is linked", async () => {
    const channel = createChannelEmail({
      sharedSecret: "s".repeat(32),
      openBotAgentUrl: "https://openbot.example/agent",
      publicUrl: "https://email-front.example",
      mailboxId: "me",
      mailboxAddress: "bot@example.com",
      allowList: createAllowList(["owner@example.com"]),
      fetch: async () => new Response("", { status: 200 }),
    });

    const result = await channel.handleInbound({
      from: "stranger@example.com",
      subject: "hi",
      text: "please run",
      messageId: "<x@example.com>",
    });
    expect(result).toEqual({ refused: "allow_list" });
    expect(channel.drafts.list()[0]?.text).toContain("allow-listed");
  });

  test("/openbot/deliver drafts by default for allow-listed address", async () => {
    const channel = createChannelEmail({
      sharedSecret: "s".repeat(32),
      openBotAgentUrl: "https://openbot.example/agent",
      publicUrl: "https://email-front.example",
      mailboxId: "me",
      mailboxAddress: "bot@example.com",
      allowList: createAllowList(["owner@example.com"]),
      sendMode: "draft",
    });

    const response = await channel.onDeliver(
      new Request("https://email-front.example/openbot/deliver", {
        method: "POST",
        headers: {
          authorization: `Bearer ${"s".repeat(32)}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          id: "d1",
          platform: "email",
          address: "owner@example.com",
          text: "Bot reply",
        }),
      }),
    );
    expect(response.status).toBe(200);
    const json = (await response.json()) as { mode: string };
    expect(json.mode).toBe("draft");
    expect(channel.drafts.size()).toBe(1);
  });

  test("approving a draft sends through Gmail stub", async () => {
    let sent = 0;
    const gmail = createGmailApi({
      clientId: "id",
      clientSecret: "secret",
      tokens: {
        accessToken: "a",
        refreshToken: "r",
        expiresAt: Date.now() + 60_000,
      },
      stub: {
        send: async () => {
          sent += 1;
          return { id: "msg1", threadId: "t1" };
        },
        createDraft: async () => ({ id: "dr1" }),
        getProfile: async () => ({
          emailAddress: "bot@example.com",
          historyId: "1",
        }),
        watch: async () => ({ historyId: "1", expiration: "0" }),
        listHistory: async () => ({ messageIds: [], historyId: "1" }),
        getMessage: async () => gmailMessage(),
      },
    });
    const channel = createChannelEmail({
      sharedSecret: "s".repeat(32),
      openBotAgentUrl: "https://openbot.example/agent",
      publicUrl: "https://email-front.example",
      mailboxId: "me",
      mailboxAddress: "bot@example.com",
      allowList: createAllowList(["owner@example.com"]),
      gmail,
      sendMode: "draft",
    });
    const draft = channel.drafts.enqueue({
      to: "owner@example.com",
      subject: "Re: OpenBot",
      text: "approved body",
    });
    const response = await channel.onApproveDraft(
      new Request("https://email-front.example/openbot/approve-draft", {
        method: "POST",
        headers: {
          authorization: `Bearer ${"s".repeat(32)}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ draftId: draft.id }),
      }),
    );
    expect(response.status).toBe(200);
    expect(sent).toBe(1);
    expect(channel.drafts.size()).toBe(0);
  });

  test("Gmail inbound with PDF attachment notes handoff for OCR pipelines", async () => {
    const bodies: string[] = [];
    const channel = createChannelEmail({
      sharedSecret: "s".repeat(32),
      openBotAgentUrl: "https://openbot.example/agent",
      publicUrl: "https://email-front.example",
      mailboxId: "me",
      mailboxAddress: "bot@example.com",
      allowList: createAllowList(["owner@example.com"]),
      sendMode: "draft",
      fetch: async (_url, init) => {
        bodies.push(String(init?.body ?? ""));
        return new Response('data: {"delta":"Got the PDF."}\n\n', {
          status: 200,
        });
      },
    });

    await channel.onGmailMessage(
      gmailMessage({
        attachments: [samplePdfAttachment("bank-statement.pdf")],
      }),
    );
    expect(bodies[0]).toContain("email-attachments");
    expect(bodies[0]).toContain("bank-statement.pdf");
    expect(bodies[0]).toContain("kind=pdf");
  });

  test("IMAP poll processes unseen mail", async () => {
    const imap = createMemoryImapSmtp([
      {
        uid: "1",
        from: "owner@example.com",
        to: "bot@example.com",
        subject: "ping",
        text: "hello",
        headers: { messageId: "<imap1@example.com>" },
        attachments: [],
      },
    ]);
    const bodies: string[] = [];
    const channel = createChannelEmail({
      sharedSecret: "s".repeat(32),
      openBotAgentUrl: "https://openbot.example/agent",
      publicUrl: "https://email-front.example",
      mailboxId: "bot@example.com",
      mailboxAddress: "bot@example.com",
      allowList: createAllowList(["owner@example.com"]),
      imapSmtp: imap,
      sendMode: "draft",
      fetch: async (_url, init) => {
        bodies.push(String(init?.body ?? ""));
        return new Response('data: {"delta":"pong"}\n\n', { status: 200 });
      },
    });
    await channel.pollImap();
    expect(bodies[0]).toContain("hello");
    expect(await imap.fetchUnseen()).toEqual([]);
  });

  test("Pub/Sub nudge runs history catch-up on Gmail stub", async () => {
    const seen: string[] = [];
    const gmail = createGmailApi({
      clientId: "id",
      clientSecret: "secret",
      tokens: {
        accessToken: "a",
        refreshToken: "r",
        expiresAt: Date.now() + 60_000,
      },
      stub: {
        getProfile: async () => ({
          emailAddress: "bot@example.com",
          historyId: "10",
        }),
        watch: async () => ({ historyId: "10", expiration: "0" }),
        listHistory: async () => ({
          messageIds: ["m9"],
          historyId: "11",
        }),
        getMessage: async (id) => {
          seen.push(id);
          return gmailMessage({
            id,
            from: "owner@example.com",
            text: "from history",
          });
        },
        send: async () => ({ id: "s", threadId: "t" }),
        createDraft: async () => ({ id: "d" }),
      },
    });
    const channel = createChannelEmail({
      sharedSecret: "s".repeat(32),
      openBotAgentUrl: "https://openbot.example/agent",
      publicUrl: "https://email-front.example",
      mailboxId: "me",
      mailboxAddress: "bot@example.com",
      allowList: createAllowList(["owner@example.com"]),
      gmail,
      sendMode: "draft",
      fetch: async () =>
        new Response('data: {"delta":"ok"}\n\n', { status: 200 }),
    });
    channel.setHistoryId("10");
    const response = await channel.onPubSub(
      new Request("https://email-front.example/gmail/pubsub", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          message: {
            data: btoa(JSON.stringify({ emailAddress: "bot@example.com" })),
          },
        }),
      }),
    );
    expect(response.status).toBe(200);
    expect(seen).toEqual(["m9"]);
  });
});

test("Gmail catch-up retries the unfinished page without repeating completed turns", async () => {
  const requests: string[] = [];
  let failed = false;
  const gmail = createGmailApi({
    clientId: "id",
    clientSecret: "secret",
    tokens: { accessToken: "a", refreshToken: "r", expiresAt: Infinity },
    fetch: async (input) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/history")) {
        const next = url.searchParams.get("pageToken");
        const start = url.searchParams.get("startHistoryId");
        requests.push(start + "/" + next);
        const ids = start === "12" ? [] : next ? ["a", "deleted", "b"] : ["a"];
        return Response.json({
          history: [{ messagesAdded: ids.map((id) => ({ message: { id } })) }],
          nextPageToken: !next && ids.length ? "page+2" : undefined,
          historyId: "12",
        });
      }
      const id = url.pathname.split("/").pop();
      if (id === "deleted") return new Response(null, { status: 404 });
      if (id === "b" && !failed) {
        failed = true;
        return new Response(null, { status: 503 });
      }
      return Response.json({
        id,
        threadId: id,
        labelIds: ["INBOX"],
        payload: { headers: [{ name: "From", value: "owner@example.com" }] },
      });
    },
  });
  const channel = createChannelEmail({
    sharedSecret: "s".repeat(32),
    openBotAgentUrl: "https://openbot.example/agent",
    publicUrl: "https://email-front.example",
    mailboxId: "me",
    mailboxAddress: "bot@example.com",
    allowList: createAllowList(["owner@example.com"]),
    gmail,
    fetch: async () => new Response('data: {"delta":"ok"}\n\n'),
  });
  channel.setHistoryId("10");
  const push = () =>
    channel.onPubSub(
      new Request("https://email-front.example/gmail/pubsub", {
        method: "POST",
        body: JSON.stringify({ message: { data: btoa('{"historyId":"12"}') } }),
      }),
    );
  await expect(push()).rejects.toThrow("503");
  await Promise.all([push(), push()]);
  expect(requests).toEqual([
    "10/null",
    "10/page+2",
    "10/null",
    "10/page+2",
    "12/null",
  ]);
  expect(channel.drafts.size()).toBe(2);
});

test("Gmail startup checkpoints before installing a watch and filters by label ID", async () => {
  const gmail = createGmailApi({
    clientId: "id",
    clientSecret: "secret",
    tokens: { accessToken: "a", refreshToken: "r", expiresAt: Infinity },
    stub: {
      getProfile: async () => ({
        emailAddress: "bot@example.com",
        historyId: "10",
      }),
      watch: async (topic, labels) => {
        expect(topic).toBe("projects/demo/topics/mail");
        expect(labels).toEqual(["Label_1"]);
        return { historyId: "11", expiration: "100" };
      },
      listHistory: async (cursor) => {
        expect(cursor).toBe("10");
        return { messageIds: ["normal", "selected"], historyId: "11" };
      },
      getMessage: async (id) =>
        gmailMessage({
          id,
          labelIds: [id === "normal" ? "INBOX" : "Label_1"],
        }),
    },
  });
  const channel = createChannelEmail({
    sharedSecret: "s".repeat(32),
    openBotAgentUrl: "https://openbot.example/agent",
    publicUrl: "https://email-front.example",
    mailboxId: "me",
    mailboxAddress: "bot@example.com",
    allowList: createAllowList(["owner@example.com"]),
    label: "Label_1",
    gmail,
    fetch: async () => new Response('data: {"delta":"ok"}\n\n'),
  });
  await channel.startGmail("projects/demo/topics/mail");
  await channel.pollGmail();
  expect(channel.drafts.size()).toBe(1);
});
