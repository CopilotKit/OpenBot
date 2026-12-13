import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { MessageSchema, RunAgentInputSchema } from "@ag-ui/core/schemas";
import {
  fillRunParts,
  RUN_PARTS,
  RUN_PARTS_NEEDED,
  RUN_PARTS_NEEDED_TYPE,
} from "@openbot/shared/run-parts";
import { readableStoredTurns } from "@openbot/shared/stored-turns";
import { waitFor } from "@testing-library/react";
import { forgetAgents } from "@/lib/copilot/kept-agents";
import { forgetTranscripts } from "@/lib/copilot/kept-transcripts";
import { forgetHeldRunParts } from "@/lib/copilot/run-parts";
import {
  answerJoinsWith,
  answerRunsWith,
  emptyJoin,
  openConversation,
  reply,
  type SentRun,
  setUpApp,
  storedPage,
  storedThread,
  tearDownApp,
  threadReads,
} from "./run-parts-app";

/**
 * A LONG CONVERSATION OPENS AT ITS NEWEST MESSAGES, AND EVERY BOT STILL GETS THE WHOLE OF IT.
 *
 * The web app read a conversation's whole history every time it opened one, and drew every message:
 * a conversation of thousands opened slowly, and every message sent in it carried all of them. Where
 * the server puts a run's left-out history back (`runHistoryByReference`), it reads the newest page
 * and holds only that, and its runs carry what is held and name the first message.
 *
 * The real app, through its own CopilotKit provider, on a conversation of 1,000 stored messages in
 * the store's own dialect. The store here pages as Intelligence pages (`storedPage`); the server
 * puts the history back with `fillRunParts` and `readableStoredTurns`, the server's own code.
 */

const TURNS = 1_000;

/**
 * A thousand messages as the store keeps them: questions and answers, and now and then an answer that
 * called a tool (`{id, name, args}`, no content) and the tool's result.
 */
function longThread(): Record<string, unknown>[] {
  return Array.from({ length: TURNS }, (_, index) =>
    index % 10 === 1
      ? {
          id: `a${index}`,
          role: "assistant",
          content: null,
          toolCalls: [
            { id: `call-${index}`, name: "search_notes", args: { n: index } },
          ],
        }
      : index % 10 === 2
        ? {
            id: `t${index}`,
            role: "tool",
            content: "Found it.",
            toolCallId: `call-${index - 1}`,
          }
        : index % 2 === 0
          ? { id: `u${index}`, role: "user", content: `Question ${index}` }
          : { id: `a${index}`, role: "assistant", content: `Answer ${index}` },
  );
}

/** The stored messages before `before`, as OpenBot's server reads them for a run. */
async function serverHistory(_threadId: string, before: string) {
  const answer = storedPage(
    storedThread,
    new URLSearchParams({ before, userId: "person" }),
  ) as { messages: unknown[]; before?: { found: boolean } };
  if (!answer.before?.found) return undefined;
  return readableStoredTurns(
    answer.messages,
    (candidate) => MessageSchema.safeParse(candidate).success,
  ).messages;
}

/** OpenBot's server: puts the parts and the history back, then answers as the runtime does. */
async function openBot(
  sent: SentRun,
  answer: (body: Record<string, unknown>) => Response,
  history = serverHistory,
): Promise<Response> {
  const filled = await fillRunParts(sent.body, async (hash) => kept.get(hash), {
    history,
  });
  if (filled.outcome === "filled")
    for (const part of filled.keep) kept.set(part.hash, part.json);
  if (filled.outcome === "needed")
    return new Response(
      JSON.stringify({
        type: RUN_PARTS_NEEDED_TYPE,
        title: "Some of this run's parts aren't here.",
        status: 409,
        detail:
          "OpenBot doesn't hold every part this run named. Send it again whole.",
        code: RUN_PARTS_NEEDED,
      }),
      { status: 409, headers: { "content-type": "application/problem+json" } },
    );
  const body = filled.outcome === "filled" ? filled.body : sent.body;
  try {
    RunAgentInputSchema.parse(body);
  } catch {
    return Response.json({ error: "Invalid request body" }, { status: 400 });
  }
  return answer(body);
}

/** What each Bot was sent, as the runtime hands the runs on. */
let handed: Record<string, unknown>[] = [];
/** The parts the server holds, by hash, as OpenBot's keeps them. */
const kept = new Map<string, string>();

/** The ids of a run's messages that are the conversation (not instructions the app adds). */
const conversationIds = (body: Record<string, unknown>) =>
  (body.messages as { id: string; role: string }[])
    .filter((message) => message.role !== "system")
    .map((message) => message.id);

beforeAll(setUpApp);
afterAll(tearDownApp);
beforeEach(() => {
  forgetHeldRunParts();
  // A conversation opened afresh, with nothing kept of it (its picture or its agent) from another test.
  forgetTranscripts();
  forgetAgents();
  kept.clear();
  handed = [];
  storedThread.length = 0;
  storedThread.push(...longThread());
  // A join's parts are kept as a run's are, so the runs after it name them by hash.
  answerJoinsWith(async (join) => {
    const filled = await fillRunParts(join.body, async (hash) =>
      kept.get(hash),
    );
    if (filled.outcome === "filled")
      for (const part of filled.keep) kept.set(part.hash, part.json);
    return emptyJoin(join);
  });
});

test("it opens at the newest page, its run carries only what is held, and the Bot is sent the whole conversation", async () => {
  answerRunsWith((run) =>
    openBot(run, (body) => {
      handed.push(body);
      return reply(body);
    }),
  );
  const { view, send } = await openConversation({
    runPartsByReference: true,
    runStateByReference: true,
    runHistoryByReference: true,
  });

  // The newest hundred are read, not the thousand.
  await waitFor(() => expect(threadReads.length).toBeGreaterThan(0));
  expect(threadReads.every((read) => read.get("limit") === "100")).toBe(true);
  await view.findByText(`Answer ${TURNS - 1}`);
  expect(view.queryByText("Question 0")).toBeNull();

  const run = await send("And the next one?");

  // The run carries the newest hundred and the message sent, and names the first of them.
  const references = (run.body.context as Record<string, unknown>)[
    RUN_PARTS
  ] as {
    history?: { before: string };
  };
  expect(references.history).toEqual({ before: `u${TURNS - 100}` });
  expect(conversationIds(run.body)).toHaveLength(101);
  // The Bot was sent every message: the thousand stored, then the one sent.
  await waitFor(() => expect(handed).toHaveLength(1));
  const ids = conversationIds(handed[0] as Record<string, unknown>);
  expect(ids).toHaveLength(TURNS + 1);
  expect(ids.slice(0, TURNS)).toEqual(
    storedThread.map((message) => message.id as string),
  );
});

test("on a server that doesn't take the history by reference, the whole conversation is read and carried, as before", async () => {
  answerRunsWith((run) =>
    openBot(run, (body) => {
      handed.push(body);
      return reply(body);
    }),
  );
  const { view, send } = await openConversation({
    runPartsByReference: true,
    runStateByReference: true,
    runHistoryByReference: false,
  });

  await view.findByText(`Answer ${TURNS - 1}`);
  expect(threadReads.some((read) => read.has("limit"))).toBe(false);

  const run = await send("And the next one?");

  const references = (run.body.context as Record<string, unknown>)[
    RUN_PARTS
  ] as {
    history?: unknown;
  };
  expect(references.history).toBeUndefined();
  expect(conversationIds(run.body)).toHaveLength(TURNS + 1);
});

test("a server that can't put the history back is sent the run again with every message, read first", async () => {
  // Its store has lost the message the run starts at, so it asks for the run whole.
  answerRunsWith((run) =>
    openBot(
      run,
      (body) => {
        handed.push(body);
        return reply(body);
      },
      async () => undefined,
    ),
  );
  const { view, send } = await openConversation({
    runPartsByReference: true,
    runStateByReference: true,
    runHistoryByReference: true,
  });
  await view.findByText(`Answer ${TURNS - 1}`);

  await send("And the next one?");

  // The Bot was sent every message, from the run sent again with the whole history read first.
  await waitFor(() => expect(handed.length).toBeGreaterThan(0));
  for (const body of handed) {
    const ids = conversationIds(body);
    expect(ids.slice(0, TURNS)).toEqual(
      storedThread.map((message) => message.id as string),
    );
  }
  expect(conversationIds(handed[0] as Record<string, unknown>)).toHaveLength(
    TURNS + 1,
  );
  // The whole history was read for it, a page at a time: the server never reads it whole at once.
  expect(threadReads.some((read) => read.get("limit") === "1000")).toBe(true);
  expect(threadReads.filter((read) => !read.has("limit"))).toEqual([]);
});

test("a run refused for a part the server let go goes again with every part, its history still by reference, and nothing reads the whole conversation", async () => {
  answerRunsWith((run) =>
    openBot(run, (body) => {
      handed.push(body);
      return reply(body);
    }),
  );
  const { view, send } = await openConversation({
    runPartsByReference: true,
    runStateByReference: true,
    runHistoryByReference: true,
  });
  await view.findByText(`Answer ${TURNS - 1}`);
  await send("And the next one?");
  await waitFor(() => expect(handed).toHaveLength(1));
  const readsBefore = threadReads.length;

  // The server lets every part go (a restart, 30 days unused): the next run names parts it lacks.
  kept.clear();
  await send("And after that?");

  await waitFor(() => expect(handed).toHaveLength(2));
  // The Bot was sent every message all the same, put back by the server from its own history.
  const ids = conversationIds(handed[1] as Record<string, unknown>);
  expect(ids.slice(0, TURNS)).toEqual(
    storedThread.map((message) => message.id as string),
  );
  // And the browser read no history for it: never the whole of it, nor every page of it.
  expect(
    threadReads
      .slice(readsBefore)
      .filter((read) => !read.has("limit") || read.get("limit") === "1000")
      .map(String),
  ).toEqual([]);
});
