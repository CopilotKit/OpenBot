import { describe, expect, test } from "bun:test";
import { createAllowList } from "./allow-list";
import { createChannelTelegram } from "./server";

describe("channel-telegram deliver", () => {
  test("refuses a missing bearer", async () => {
    const channel = createChannelTelegram({
      botToken: "1:token",
      sharedSecret: "s".repeat(32),
      openBotAgentUrl: "https://openbot.example/agent",
      publicUrl: "https://telegram.example",
      allowList: createAllowList(["42"]),
      fetch: async () => new Response("unused"),
    });
    const response = await channel.onDeliver(
      new Request("https://telegram.example/openbot/deliver", {
        method: "POST",
        body: JSON.stringify({
          id: "d1",
          platform: "telegram",
          address: "42",
          text: "hi",
        }),
      }),
    );
    expect(response.status).toBe(401);
  });

  test("posts to an allow-listed chat", async () => {
    const calls: { url: string; body: unknown }[] = [];
    const channel = createChannelTelegram({
      botToken: "1:token",
      sharedSecret: "s".repeat(32),
      openBotAgentUrl: "https://openbot.example/agent",
      publicUrl: "https://telegram.example",
      allowList: createAllowList(["42"]),
      fetch: async (input, init) => {
        const url = String(input);
        const body =
          typeof init?.body === "string" ? JSON.parse(init.body) : null;
        calls.push({ url, body });
        if (url.includes("sendMessage"))
          return Response.json({ ok: true, result: { message_id: 9 } });
        return Response.json({ ok: true, result: {} });
      },
    });
    const response = await channel.onDeliver(
      new Request("https://telegram.example/openbot/deliver", {
        method: "POST",
        headers: { authorization: `Bearer ${"s".repeat(32)}` },
        body: JSON.stringify({
          id: "d1",
          platform: "telegram",
          address: "42",
          text: "hello from OpenBot",
        }),
      }),
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      ok: true,
      id: "9",
      channel: "42",
    });
    expect(calls.some((call) => call.url.includes("sendMessage"))).toBe(true);
  });

  test("refuses a chat that was never allow-listed", async () => {
    const channel = createChannelTelegram({
      botToken: "1:token",
      sharedSecret: "s".repeat(32),
      openBotAgentUrl: "https://openbot.example/agent",
      publicUrl: "https://telegram.example",
      allowList: createAllowList(),
      fetch: async () => new Response("unused"),
    });
    const response = await channel.onDeliver(
      new Request("https://telegram.example/openbot/deliver", {
        method: "POST",
        headers: { authorization: `Bearer ${"s".repeat(32)}` },
        body: JSON.stringify({
          id: "d1",
          platform: "telegram",
          address: "99",
          text: "nope",
        }),
      }),
    );
    expect(response.status).toBe(404);
  });
});

describe("Telegram replies", () => {
  async function sendTurn(events: unknown[], linking = false) {
    const replies: string[] = [];
    const channel = createChannelTelegram({
      botToken: "1:token",
      sharedSecret: "s".repeat(32),
      openBotAgentUrl: "https://openbot.example/agent",
      publicUrl: "https://telegram.example",
      allowList: createAllowList(linking ? [] : ["42"]),
      fetch: async (input, init) => {
        const url = String(input);
        if (url.endsWith("/getMe"))
          return Response.json({
            ok: true,
            result: { id: 1, username: "bot" },
          });
        if (url.endsWith("/agent"))
          return new Response(
            events
              .map((event) => `data: ${JSON.stringify(event)}\n\n`)
              .join(""),
            { headers: { "content-type": "text/event-stream" } },
          );
        if (!url.endsWith("/sendMessage"))
          throw new Error("Unexpected request");
        replies.push(JSON.parse(String(init?.body)).text);
        return Response.json({
          ok: true,
          result: { message_id: replies.length },
        });
      },
    });
    await channel.onTelegramUpdate({
      update_id: 1,
      message: {
        message_id: 2,
        chat: { id: 42, type: "private" },
        text: linking ? "link 6f2b9d4e-1a3c-4e5f-8b7a-0c9d2e1f3a4b" : "Hello",
      },
    });
    return { replies, allow: channel.allow };
  }

  test("only sends visible message text, including the end of long replies", async () => {
    const text = `${"a".repeat(4095)}😀 and the rest`;
    const { replies } = await sendTurn([
      { type: "TOOL_CALL_ARGS", delta: "tool arguments" },
      { type: "REASONING_MESSAGE_CONTENT", delta: "internal" },
      { type: "TEXT_MESSAGE_CONTENT", delta: text },
      { type: "RUN_FINISHED" },
    ]);
    expect(replies).toEqual(["a".repeat(4095), "😀 and the rest"]);
  });

  test("only a completed link run allows the chat", async () => {
    const linked = await sendTurn([{ type: "RUN_FINISHED" }], true);
    expect(linked.allow.has("42")).toBe(true);
    const interrupted = await sendTurn([], true);
    expect(interrupted.allow.has("42")).toBe(false);
  });

  test("a failed link run over HTTP 200 never authorizes the chat", async () => {
    const { replies, allow } = await sendTurn(
      [{ type: "RUN_ERROR", message: "internal error details" }],
      true,
    );
    expect(allow.has("42")).toBe(false);
    expect(replies).toHaveLength(1);
    expect(replies[0]).not.toContain("internal error details");
  });
});
