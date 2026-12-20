import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
} from "bun:test";
import {
  createSharedConversationMutationOptions,
  sendGroupMessageMutationOptions,
  stopTurnMutationOptions,
  streamingReply,
} from "@/lib/groups";
import { queryClient } from "@/query-client";
import { problem } from "./conversations-api";

let originalFetch: typeof fetch;
const requests: { method: string; path: string; body: unknown }[] = [];
let respond: () => Response = () => new Response(null, { status: 204 });

beforeAll(() => {
  originalFetch = globalThis.fetch;
  globalThis.fetch = (async (
    input: Parameters<typeof fetch>[0],
    init?: RequestInit,
  ) => {
    const url = new URL(String(input), "http://localhost");
    requests.push({
      method: init?.method ?? "GET",
      path: url.pathname,
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    });
    return respond();
  }) as typeof fetch;
});
afterEach(() => {
  requests.length = 0;
  respond = () => new Response(null, { status: 204 });
  queryClient.clear();
});
afterAll(() => {
  globalThis.fetch = originalFetch;
});

const last = () => requests.at(-1);
const run = <I, O>(
  options: { mutationFn?: (input: I, context: never) => Promise<O> },
  input: I,
) =>
  (options.mutationFn as (input: I, context: never) => Promise<O>)(
    input,
    undefined as never,
  );

describe("reads and writes for a shared conversation", () => {
  test("several named Bots are sent as botIds", async () => {
    respond = () => Response.json({ id: "m1", queued: true }, { status: 202 });
    await run(sendGroupMessageMutationOptions(queryClient, "c1"), {
      id: "m1",
      text: "@Ada @Grace go",
      agentId: null,
      agentIds: ["ada", "grace"],
    });
    expect(last()?.body).toEqual({
      id: "m1",
      text: "@Ada @Grace go",
      botIds: ["ada", "grace"],
    });
  });

  test("a shared conversation is started with its people", async () => {
    respond = () =>
      Response.json(
        {
          conversation: {
            id: "c1",
            name: "Ada",
            botIds: ["ada"],
            threadId: "t",
            active: true,
            lastMessageAt: null,
            shared: true,
          },
        },
        { status: 201 },
      );
    const made = await run(
      createSharedConversationMutationOptions(queryClient),
      {
        agentIds: ["ada"],
        people: ["ben@example.test"],
      },
    );
    expect(last()?.body).toEqual({
      botIds: ["ada"],
      shared: true,
      people: ["ben@example.test"],
    });
    expect(made.shared).toBe(true);
  });

  test("stopping a turn that has just finished is not an error", async () => {
    respond = () =>
      problem(
        409,
        "That reply has already finished.",
        "CONVERSATION_TURN_OVER",
      );
    await expect(
      run(stopTurnMutationOptions(queryClient, "c1"), "m1:ada"),
    ).resolves.toBeUndefined();
    expect(last()?.path).toEndWith("/conversations/c1/messages/m1%3Aada/stop");
  });

  test("stopping a turn somebody else must cancel is an error", async () => {
    respond = () =>
      problem(
        403,
        "Only the person who asked can cancel this.",
        "PERMISSION_DENIED",
      );
    await expect(
      run(stopTurnMutationOptions(queryClient, "c1"), "m1:ada"),
    ).rejects.toThrow();
  });
});

describe("a person's line nobody was asked to answer", () => {
  const now = Date.parse("2026-12-02T12:00:00Z");
  const data = {
    bots: [{ id: "ada", name: "Ada" }],
    people: [],
    messages: [
      {
        id: "m1",
        channelId: "c1",
        ownerUserId: "ana",
        agentId: null,
        text: "hello all",
        status: "completed",
        createdAt: new Date(now - 1_000).toISOString(),
      },
    ],
  } as unknown as Parameters<typeof streamingReply>[0];
  test("is read again in a group, where every Bot answers in turn", () => {
    expect(streamingReply(data, now)).toBe(true);
  });
  test("is not read again in a shared conversation, where only a named Bot answers", () => {
    expect(streamingReply(data, now, true)).toBe(false);
  });
});
