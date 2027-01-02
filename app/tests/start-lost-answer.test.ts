import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { MutationObserver } from "@tanstack/react-query";
import {
  answeredRefusal,
  failedStart,
  startGroupWith,
  startSharedWith,
} from "@/lib/channels/start";
import { ClientError } from "@/lib/client";
import { sendGroupMessageMutationOptions } from "@/lib/groups";
import { queryClient } from "@/query-client";
import {
  CONVERSATIONS_PATH,
  conversationPath,
  noContent,
  problem,
} from "./conversations-api";

/**
 * A FIRST MESSAGE WHOSE ANSWER WAS LOST NEVER TAKES ITS CONVERSATION AWAY.
 *
 * A group or shared conversation is made to hold its first message, and one whose first message
 * fails is discarded. But a send can reach the server and lose only its answer (a dropped connection,
 * a timeout): the conversation already holds the message, and with other people in it, deleting it
 * deleted it for them too. Now the conversation is read for the message's own id before anything is
 * discarded, and nothing is discarded when that read fails. The discard goes as a failed start.
 *
 * Everything below `fetch` is real: the generated client, the send, the read and the delete. The
 * server here stores the message, then drops the connection before answering. It deletes as an OpenBot
 * server released before 1.5 does: for everybody, a failed start's discard too, and never refuses one.
 * The app must not lose the message against that server either.
 */
const NativeResponse = globalThis.Response;
const CONVERSATION = "lost-answer";

/** The messages the server stored, and every discard it was asked for, as it saw them. */
let stored: string[] = [];
let discards: string[] = [];
let dropAnswer = true;
/** The read of the conversation's messages fails too. */
let readFails = false;
let originalFetch: typeof fetch;

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  originalFetch = globalThis.fetch;
  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = new URL(
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url,
        "http://localhost",
      );
      const method =
        init?.method ?? (input instanceof Request ? input.method : "GET");
      if (url.pathname === conversationPath(CONVERSATION, "/messages")) {
        if (method === "POST") {
          const body = JSON.parse(String(init?.body ?? "{}")) as { id: string };
          stored.push(body.id);
          // Stored, and the answer lost on its way back.
          if (dropAnswer) throw new TypeError("Failed to fetch");
          return NativeResponse.json({ message: { id: body.id } });
        }
        if (readFails) throw new TypeError("Failed to fetch");
        return NativeResponse.json({
          messages: stored.map((id) => ({
            id,
            role: "user",
            personId: "me",
            botId: null,
            text: "hello",
            status: "complete",
            createdAt: "2026-12-31T10:00:00.000Z",
          })),
          nextCursor: null,
        });
      }
      if (
        url.pathname === conversationPath(CONVERSATION) &&
        method === "DELETE"
      ) {
        const failed = url.searchParams.get("discardFailedStart") === "true";
        discards.push(failed ? "failed start" : "delete");
        // As a server before 1.5 does: gone for everybody in it, whatever it holds.
        stored = [];
        return noContent();
      }
      if (url.pathname.startsWith(CONVERSATIONS_PATH))
        return problem(404, "Not here.");
      return new NativeResponse(null, { status: 404 });
    },
    { preconnect: () => undefined },
  ) as typeof fetch;
});

afterEach(() => {
  stored = [];
  discards = [];
  dropAnswer = true;
  readFails = false;
  queryClient.clear();
});

afterAll(async () => {
  globalThis.fetch = originalFetch;
  await GlobalRegistrator.unregister();
});

/** The send as the start hook makes it: the group's own send, with the message's own id. */
function sendAs(messageId: string) {
  return (channelId: string, text: string) =>
    new MutationObserver(
      queryClient,
      sendGroupMessageMutationOptions(queryClient, channelId),
    )
      .mutate({ id: messageId, text, agentId: null })
      .then(() => undefined);
}

test("a group whose first send lost its answer is opened, not discarded: the message is there", async () => {
  const opened: string[] = [];
  await startGroupWith({
    agentIds: ["ada", "ben"],
    text: "hello",
    create: async () => ({ id: CONVERSATION }),
    send: sendAs("first"),
    ...failedStart(queryClient, "first"),
    open: async (id) => {
      opened.push(id);
    },
  });
  expect(stored).toEqual(["first"]);
  expect(discards).toEqual([]);
  expect(opened).toEqual([CONVERSATION]);
});

test("a shared conversation whose first send lost its answer stays for everyone in it", async () => {
  const opened: string[] = [];
  await startSharedWith({
    agentIds: ["ada"],
    people: ["ben@example.test"],
    text: "hello",
    named: [],
    create: async () => ({ id: CONVERSATION }),
    send: (channelId, message) => sendAs("first")(channelId, message.text),
    ...failedStart(queryClient, "first"),
    open: async (id) => {
      opened.push(id);
    },
  });
  expect(discards).toEqual([]);
  expect(opened).toEqual([CONVERSATION]);
});

test("a first send the server refused is discarded, and only ever as a failed start", async () => {
  const handlers = failedStart(queryClient, "first");
  await expect(
    startSharedWith({
      agentIds: ["ada"],
      people: ["ben@example.test"],
      text: "hello",
      named: [],
      create: async () => ({ id: CONVERSATION }),
      send: async () => {
        throw new ClientError("Not allowed.", 403);
      },
      ...handlers,
      open: async () => undefined,
    }),
  ).rejects.toThrow("Not allowed.");
  expect(discards).toEqual(["failed start"]);
});

test("a first send whose answer was lost and whose read failed is kept: no delete is sent, and the send's error goes back", async () => {
  readFails = true;
  const opened: string[] = [];
  await expect(
    startSharedWith({
      agentIds: ["ada"],
      people: ["ben@example.test"],
      text: "hello",
      named: [],
      create: async () => ({ id: CONVERSATION }),
      send: (channelId, message) => sendAs("first")(channelId, message.text),
      ...failedStart(queryClient, "first"),
      open: async (id) => {
        opened.push(id);
      },
    }),
  ).rejects.toThrow();
  expect(stored).toEqual(["first"]);
  expect(discards).toEqual([]);
  expect(opened).toEqual([]);
});

test("a send answered 408 is not a refusal: its outcome is unknown", () => {
  expect(answeredRefusal(new ClientError("Timed out.", 408))).toBe(false);
  expect(answeredRefusal(new ClientError("Not allowed.", 403))).toBe(true);
  expect(answeredRefusal(new TypeError("Failed to fetch"))).toBe(false);
  expect(answeredRefusal(new ClientError("Server error.", 503))).toBe(false);
});

test("a key the server says was used for another body is not a refusal: the first try may have made it", () => {
  expect(
    answeredRefusal(
      new ClientError(
        "This Idempotency-Key was used for a different request.",
        409,
        "IDEMPOTENCY_KEY_CONFLICT",
      ),
    ),
  ).toBe(false);
  expect(
    answeredRefusal(
      new ClientError("Still being answered.", 409, "IDEMPOTENCY_IN_PROGRESS"),
    ),
  ).toBe(false);
});
