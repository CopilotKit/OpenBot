import { afterEach, expect, test } from "bun:test";
import { type InfiniteData, QueryClient } from "@tanstack/react-query";
import {
  deleteChannelMutationOptions,
  markChannelReadMutationOptions,
  setChannelPinnedMutationOptions,
} from "../src/lib/channels/mutations";
import { type ChannelPage, channelKeys } from "../src/lib/channels/queries";
import {
  CONVERSATIONS_PATH,
  conversationPage,
  conversationPath,
  ORGANIZATION_PATH,
  problemBody,
} from "./conversations-api";

/** Where the person's waiting questions are listed, and one of them is put down. */
const QUESTIONS_PATH = `${ORGANIZATION_PATH}/people/me/questions`;
const dismissPath = (questionId: string) =>
  `${QUESTIONS_PATH}/${questionId}/dismiss`;

const realFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = realFetch;
});

type SeenRequest = { url: string; init: RequestInit | undefined };

/**
 * A fetch that answers every write with `status` and `body`, and a read of the roster's first page
 * with `roster` (what the server lists after the write), recording every request.
 */
function capturingFetch(
  status: number,
  body: unknown,
  roster: Record<string, unknown>[] = [],
  questions: { id: string; channelId: string }[] = [],
) {
  const seen: SeenRequest[] = [];
  globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
    seen.push({ url: String(url), init });
    if (
      new URL(String(url), "http://openbot.invalid").pathname ===
        QUESTIONS_PATH &&
      (init?.method ?? "GET").toUpperCase() === "GET"
    )
      return Response.json({ questions, nextCursor: null });
    if (
      new URL(String(url), "http://openbot.invalid").pathname ===
        CONVERSATIONS_PATH &&
      (init?.method ?? "GET").toUpperCase() === "GET"
    )
      return Response.json(
        conversationPage(
          roster as unknown as Parameters<typeof conversationPage>[0],
        ),
      );
    return new Response(body === undefined ? null : JSON.stringify(body), {
      status,
      headers: {
        // A refusal is a problem document; everything else is plain JSON.
        "content-type":
          status >= 400 ? "application/problem+json" : "application/json",
      },
    });
  }) as unknown as typeof fetch;
  return seen;
}

/** The key a write carries so a retry of it is recognised as the same write. */
function idempotencyKeyOf(request: SeenRequest | undefined) {
  return new Headers(request?.init?.headers).get("Idempotency-Key");
}

/** A real query client whose invalidations are recorded instead of refetched. */
function invalidationRecorder() {
  const invalidated: unknown[] = [];
  const queryClient = new QueryClient();
  queryClient.invalidateQueries = (async (filter: unknown) => {
    invalidated.push(filter);
  }) as QueryClient["invalidateQueries"];
  return { queryClient, invalidated };
}

/** The roster as the server listed it: one conversation, unpinned. */
function rosterWithOne(queryClient: QueryClient) {
  queryClient.setQueryData(channelKeys.list(), {
    pages: [
      {
        channels: [
          {
            id: "channel-1",
            name: "Assistant channel",
            agentIds: ["agent-1"],
            threadId: "thread-1",
            active: true,
            summary: null,
            lastMessage: "hello",
            lastMessageAt: "2026-08-25T12:00:00.000Z",
            lastMessageAgentId: "agent-1",
            createdAt: "2026-08-25T11:00:00.000Z",
            pinned: false,
            lastReadAt: null,
          },
        ],
        nextCursor: null,
      },
    ],
    pageParams: [""],
  } satisfies InfiniteData<ChannelPage>);
}

const rosterRows = (queryClient: QueryClient) =>
  queryClient.getQueryData<InfiniteData<ChannelPage>>(channelKeys.list())
    ?.pages[0]?.channels ?? [];

/*
 * The context TanStack Query hands a mutation callback alongside its variables. These tests drive
 * the callbacks directly rather than through a MutationObserver, so they have to supply it. Both
 * fields are the real thing rather than a stand-in: `meta` is undefined exactly as it is for a
 * mutation declared without one, and `mutationKey` is optional and genuinely absent, because none
 * of these options factories sets one.
 */
function mutationContext(queryClient: QueryClient) {
  return { client: queryClient, meta: undefined };
}

/** The one conversation `rosterWithOne` holds, as the server lists it after a write. */
const listedOne = {
  id: "channel-1",
  name: "Assistant channel",
  agentIds: ["agent-1"],
  threadId: "thread-1",
  active: true,
  summary: null,
  lastMessage: "hello",
  lastMessageAt: "2026-08-25T12:00:00.000Z",
  lastMessageAgentId: "agent-1",
  createdAt: "2026-08-25T11:00:00.000Z",
  pinned: true,
  lastReadAt: null,
};

test("pinning PATCHes the flag to the conversation, pins its row at once and reads the roster's first page again", async () => {
  const seen = capturingFetch(200, { pinned: true }, [listedOne]);
  const { queryClient, invalidated } = invalidationRecorder();
  rosterWithOne(queryClient);
  const options = setChannelPinnedMutationOptions(queryClient);

  await options.mutationFn?.(
    { channelId: "channel-1", pinned: true },
    mutationContext(queryClient),
  );
  await options.onSuccess?.(
    undefined as never,
    { channelId: "channel-1", pinned: true },
    undefined as never,
    undefined as never,
  );

  expect(seen[0]?.url).toBe(conversationPath("channel-1"));
  expect(seen[0]?.init?.method).toBe("PATCH");
  expect(idempotencyKeyOf(seen[0])).toBeTruthy();
  expect(JSON.parse(String(seen[0]?.init?.body))).toEqual({ pinned: true });
  expect(rosterRows(queryClient).map((row) => row.pinned)).toEqual([true]);
  // The roster's first page, once, with no cursor: not every page it holds, one after another.
  await waitForRequests(seen, 2);
  expect(seen[1]?.url).toBe(CONVERSATIONS_PATH);
  // Every other read of conversations is marked stale, the roster aside.
  expect(invalidated).toHaveLength(1);
  const [others] = invalidated as {
    queryKey: unknown[];
    predicate: (query: { queryKey: unknown[] }) => boolean;
  }[];
  expect(others?.queryKey).toEqual(["channels"]);
  expect(others?.predicate({ queryKey: ["channels", "list"] })).toBe(false);
  expect(others?.predicate({ queryKey: ["channels", "search"] })).toBe(true);
  expect(others?.predicate({ queryKey: ["channels", "detail", "x"] })).toBe(
    true,
  );
});

/** Until `count` requests have been made (the roster's read follows the write's callback). */
async function waitForRequests(seen: SeenRequest[], count: number) {
  for (let tries = 0; seen.length < count && tries < 50; tries++)
    await new Promise((resolve) => setTimeout(resolve, 5));
  expect(seen).toHaveLength(count);
}

test("deleting sends DELETE to the conversation, takes its row off at once and reads the roster's first page, its searches, the Bots panel's lists and the Bots again", async () => {
  const seen = capturingFetch(204, undefined);
  const { queryClient, invalidated } = invalidationRecorder();
  rosterWithOne(queryClient);
  const options = deleteChannelMutationOptions(queryClient);

  await options.mutationFn?.("channel-1", mutationContext(queryClient));
  await options.onSuccess?.(
    undefined as never,
    "channel-1",
    undefined as never,
    undefined as never,
  );

  expect(seen[0]?.url).toBe(conversationPath("channel-1"));
  expect(seen[0]?.init?.method).toBe("DELETE");
  expect(idempotencyKeyOf(seen[0])).toBeTruthy();
  expect(rosterRows(queryClient)).toEqual([]);
  // The waiting questions are read, so the ones this conversation asked can go down with it.
  expect(seen[1]?.url).toBe(`${QUESTIONS_PATH}?limit=100`);
  // The roster's first page is read again, on its own.
  await waitForRequests(seen, 3);
  expect(seen[2]?.url).toBe(CONVERSATIONS_PATH);
  expect(rosterRows(queryClient)).toEqual([]);
  // A search that found it must not offer it again either, nor the Bots panel under its Bot; and
  // the Bots list, whose lastConversationAt orders that panel, is read again. What counted the
  // questions put down with it is read again too: the inbox, the badge and the tasks.
  expect(invalidated).toEqual([
    { queryKey: ["channels", "search"] },
    { queryKey: ["channels", "bot"] },
    { queryKey: ["agents", "list"] },
    { queryKey: ["approvals"] },
    { queryKey: ["bot-lifecycle", "attention"] },
    { queryKey: ["tasks"] },
  ]);
});

test("deleting a conversation puts down the questions still waiting in it, and only those", async () => {
  const seen = capturingFetch(204, undefined, [], [
    { id: "question-1", channelId: "channel-1" },
    { id: "question-2", channelId: "channel-1" },
    { id: "question-3", channelId: "channel-2" },
  ]);
  const { queryClient } = invalidationRecorder();
  const options = deleteChannelMutationOptions(queryClient);

  await options.mutationFn?.("channel-1", mutationContext(queryClient));

  // Each question the deleted conversation asked is dismissed, so none is left listing under
  // Needs you with an Answer button into a conversation that no longer exists. The other
  // conversation's question is still waiting, untouched.
  const dismissed = seen.filter((request) => request.init?.method === "POST");
  expect(dismissed.map((request) => request.url)).toEqual([
    dismissPath("question-1"),
    dismissPath("question-2"),
  ]);
  for (const request of dismissed)
    expect(idempotencyKeyOf(request)).toBeTruthy();
});

test("a questions read that fails does not report the delete as failed", async () => {
  globalThis.fetch = (async (url: unknown) => {
    if (
      new URL(String(url), "http://openbot.invalid").pathname ===
      QUESTIONS_PATH
    )
      return new Response(JSON.stringify(problemBody(500, "It broke.")), {
        status: 500,
        headers: { "content-type": "application/problem+json" },
      });
    return new Response(null, { status: 204 });
  }) as unknown as typeof fetch;
  const { queryClient } = invalidationRecorder();
  const options = deleteChannelMutationOptions(queryClient);

  // The conversation is deleted; a question that could not be put down stays in the inbox,
  // where it can still be dismissed, rather than the delete reading as refused.
  await expect(
    options.mutationFn?.("channel-1", mutationContext(queryClient)),
  ).resolves.toBeUndefined();
});

test("a refused delete surfaces the server's sentence", async () => {
  capturingFetch(
    409,
    problemBody(
      409,
      "This channel is defined by the deployment package, so it cannot be deleted here.",
    ),
  );
  const { queryClient } = invalidationRecorder();
  const options = deleteChannelMutationOptions(queryClient);

  await expect(
    options.mutationFn?.("channel-1", mutationContext(queryClient)),
  ).rejects.toThrow(
    "This channel is defined by the deployment package, so it cannot be deleted here.",
  );
});

test("marking read POSTs mark-read and patches lastReadAt in place", async () => {
  const seen = capturingFetch(204, undefined);
  const queryClient = new QueryClient();
  queryClient.setQueryData(channelKeys.list(), {
    pages: [
      {
        channels: [
          {
            id: "channel-1",
            name: "Assistant channel",
            agentIds: ["agent-1"],
            threadId: "thread-1",
            active: true,
            summary: null,
            lastMessage: "hello",
            lastMessageAt: "2026-08-25T12:00:00.000Z",
            lastMessageAgentId: "agent-1",
            createdAt: "2026-08-25T11:00:00.000Z",
            pinned: false,
            lastReadAt: null,
          },
        ],
        nextCursor: null,
      },
    ],
    pageParams: [""],
  } satisfies InfiniteData<ChannelPage>);
  const options = markChannelReadMutationOptions(queryClient);

  options.onMutate?.("channel-1", mutationContext(queryClient));
  await options.mutationFn?.("channel-1", mutationContext(queryClient));

  expect(seen).toHaveLength(1);
  expect(seen[0]?.url).toBe(conversationPath("channel-1", "/mark-read"));
  expect(seen[0]?.init?.method).toBe("POST");
  expect(idempotencyKeyOf(seen[0])).toBeTruthy();
  const patched = queryClient.getQueryData<InfiniteData<ChannelPage>>(
    channelKeys.list(),
  );
  // The dot clears from the cache before the wire answered.
  expect(patched?.pages[0]?.channels[0]?.lastReadAt).not.toBeNull();
});

test("marking read clears the dot in a search that holds the row, without creating a roster", () => {
  capturingFetch(204, undefined);
  const queryClient = new QueryClient();
  const searchKey = channelKeys.search("hello", 20);
  queryClient.setQueryData(searchKey, {
    pages: [
      {
        channels: [
          {
            id: "channel-1",
            name: "Assistant channel",
            agentIds: ["agent-1"],
            threadId: "thread-1",
            active: true,
            summary: null,
            lastMessage: "hello",
            lastMessageAt: "2026-08-25T12:00:00.000Z",
            lastMessageAgentId: "agent-1",
            createdAt: "2026-08-25T11:00:00.000Z",
            pinned: false,
            lastReadAt: null,
          },
        ],
        nextCursor: null,
      },
    ],
    pageParams: [""],
  } satisfies InfiniteData<ChannelPage>);

  markChannelReadMutationOptions(queryClient).onMutate?.(
    "channel-1",
    mutationContext(queryClient),
  );

  const patched =
    queryClient.getQueryData<InfiniteData<ChannelPage>>(searchKey);
  expect(patched?.pages[0]?.channels[0]?.lastReadAt).not.toBeNull();
  expect(queryClient.getQueryData(channelKeys.list())).toBeUndefined();
});

test("a landed mark-read refreshes the Bots badge, and never the roster the socket patches", async () => {
  capturingFetch(204, undefined);
  const { queryClient, invalidated } = invalidationRecorder();
  const options = markChannelReadMutationOptions(queryClient);
  await options.onSuccess?.(
    undefined,
    "channel-1",
    undefined,
    mutationContext(queryClient),
  );
  expect(invalidated).toEqual([{ queryKey: ["bot-lifecycle", "attention"] }]);
});

test("a message stamped by a clock ahead of ours still reads as seen after marking", async () => {
  capturingFetch(204, undefined);
  const queryClient = new QueryClient();
  const futureLastMessageAt = new Date(Date.now() + 60_000).toISOString();
  queryClient.setQueryData(channelKeys.list(), {
    pages: [
      {
        channels: [
          {
            id: "channel-1",
            name: "Assistant channel",
            agentIds: ["agent-1"],
            threadId: "thread-1",
            active: true,
            summary: null,
            lastMessage: "hello",
            lastMessageAt: futureLastMessageAt,
            lastMessageAgentId: "agent-1",
            createdAt: "2026-08-25T11:00:00.000Z",
            pinned: false,
            lastReadAt: null,
          },
        ],
        nextCursor: null,
      },
    ],
    pageParams: [""],
  } satisfies InfiniteData<ChannelPage>);
  const options = markChannelReadMutationOptions(queryClient);

  options.onMutate?.("channel-1", mutationContext(queryClient));

  const patched = queryClient.getQueryData<InfiniteData<ChannelPage>>(
    channelKeys.list(),
  );
  const row = patched?.pages[0]?.channels[0];
  // A reader's clock running behind the writer's must not leave the row still reading as unseen:
  // the patched lastReadAt has to catch up to (or pass) lastMessageAt, not just "now".
  expect(row?.lastReadAt).not.toBeNull();
  expect((row?.lastReadAt as string) >= futureLastMessageAt).toBe(true);
});
