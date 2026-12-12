import { afterEach, expect, test } from "bun:test";
import { QueryClient } from "@tanstack/react-query";
import { HISTORY_PAGE, readEveryPage } from "@/lib/copilot/thread-messages";
import { deploymentKeys } from "@/lib/deployment/queries";
import {
  readEarlierSubagentSteps,
  subagentStepsQueryOptions,
} from "@/lib/subagents/queries";
import { storedPage } from "./stored-thread";

/**
 * A SUBTASK'S STEPS ARE READ FROM ITS NEWEST, NEVER ITS WHOLE THREAD, WHERE THE SERVER PAGES.
 *
 * On OpenBot Cloud, 11 and 12 December 2026, servers ran out of memory reading and parsing whole
 * conversations, one of them 37,515 messages. The row that shows a subagent's steps read the
 * subagent's whole thread, every five seconds while it worked. Through the real reader
 * (`subagentStepsQueryOptions`), against a store that answers as the server does (`storedPage`:
 * Intelligence's window, the same rules as the backend's `platformMessagesWindow`, held there to a
 * live Intelligence), a thread of 37,515 messages is read a page at a time.
 */

const LONG = 37_515;

/** A subagent's thread in the store's own dialect: a call, its result, again and again, then the answer. */
function subagentThread(length: number): Record<string, unknown>[] {
  const thread: Record<string, unknown>[] = [
    { id: "task", role: "user", content: "Check every row of the table." },
  ];
  for (let step = 0; thread.length < length - 1; step += 1) {
    thread.push({
      id: `call-${step}`,
      role: "assistant",
      content: null,
      toolCalls: [
        { id: `tc-${step}`, name: "read_row", args: `{"row":${step}}` },
      ],
    });
    thread.push({
      id: `result-${step}`,
      role: "tool",
      toolCallId: `tc-${step}`,
      content: `{"row":${step},"cells":["${"a cell".repeat(20)}"]}`,
    });
  }
  thread.length = length - 1;
  thread.push({
    id: "answer",
    role: "assistant",
    content: "Every row is checked.",
  });
  return thread;
}

type Asked = { query: URLSearchParams; messages: number; bytes: number };

/** The store, answering each read as the server answers it, and keeping each answer's size. */
function serve(thread: readonly Record<string, unknown>[]): Asked[] {
  const asked: Asked[] = [];
  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0]) => {
      const url = new URL(String(input), "http://localhost");
      const answer = storedPage(thread, url.searchParams) as {
        messages: unknown[];
      };
      const body = JSON.stringify(answer);
      asked.push({
        query: url.searchParams,
        messages: answer.messages.length,
        bytes: body.length,
      });
      return new Response(body, {
        headers: { "content-type": "application/json" },
      });
    },
    { preconnect: original.preconnect },
  );
  return asked;
}

const original = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = original;
});

function queriesOn(capabilities: { runHistoryByReference: boolean }) {
  const queries = new QueryClient();
  queries.setQueryData(deploymentKeys.capabilities(), {
    runPartsByReference: true,
    ...capabilities,
  });
  return queries;
}

const subtask = (live: boolean) =>
  subagentStepsQueryOptions({
    toolCallId: "call-subtask",
    parentThreadId: "conversation",
    threadId: "subagent-thread",
    agentId: "default",
    live,
  });

test("a subtask of 37,515 messages is read from its newest page while it works and once it ends, and its earlier steps a page at a time", async () => {
  const thread = subagentThread(LONG);
  const asked = serve(thread);
  const queries = queriesOn({ runHistoryByReference: true });

  const working = await queries.fetchQuery(subtask(true));
  const ended = await queries.fetchQuery(subtask(false));

  for (const read of [working, ended]) {
    expect(read.availability).toBe("ready");
    expect(read.messages.map((message) => message.id)).toEqual(
      thread.slice(-HISTORY_PAGE).map((message) => message.id as string),
    );
    // The page says where its earlier steps begin.
    expect(read.olderThan).toBe(thread.at(-HISTORY_PAGE)?.id as string);
  }

  const earlier = await readEarlierSubagentSteps({
    toolCallId: "call-subtask",
    parentThreadId: "conversation",
    threadId: "subagent-thread",
    agentId: "default",
    before: ended.olderThan ?? "",
  });
  expect(earlier.outcome).toBe("read");
  if (earlier.outcome !== "read") return;
  expect(earlier.messages.map((message) => message.id)).toEqual(
    thread
      .slice(-2 * HISTORY_PAGE, -HISTORY_PAGE)
      .map((message) => message.id as string),
  );

  // Never the whole thread: every read names a page, and each answer is a small part of the thread.
  const whole = JSON.stringify({ messages: thread }).length;
  expect(asked).toHaveLength(3);
  for (const read of asked) {
    expect(read.query.get("limit")).toBe(String(HISTORY_PAGE));
    expect(read.messages).toBeLessThanOrEqual(HISTORY_PAGE);
    expect(read.bytes).toBeLessThan(whole / 50);
  }
});

test("on a server that doesn't page, a subtask's thread is read whole, as before", async () => {
  const thread = subagentThread(1_000);
  const asked = serve(thread);
  const queries = queriesOn({ runHistoryByReference: false });

  const read = await queries.fetchQuery(subtask(false));

  expect(read.messages).toHaveLength(1_000);
  expect(read.olderThan).toBeUndefined();
  expect(asked).toHaveLength(1);
  expect(asked[0]?.query.has("limit")).toBe(false);
});

test("a run that must carry a whole conversation of 37,515 messages reads it a page at a time, every message once", async () => {
  const thread = subagentThread(LONG);
  const asked = serve(thread);

  const read = await readEveryPage("conversation", "default");

  expect(read.availability).toBe("ready");
  expect(read.messages.map((message) => message.id)).toEqual(
    thread.map((message) => message.id as string),
  );
  expect(asked.every((each) => each.query.get("limit") === "1000")).toBe(true);
  expect(asked.reduce((sum, each) => sum + each.messages, 0)).toBe(LONG);
});
