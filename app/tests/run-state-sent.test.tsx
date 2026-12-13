import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { RunAgentInputSchema } from "@ag-ui/core/schemas";
import {
  fillRunParts,
  jsonHash,
  RUN_PARTS,
  RUN_PARTS_NEEDED,
  RUN_PARTS_NEEDED_TYPE,
  type StatePartReference,
  stateParts,
} from "@openbot/shared/run-parts";
import { waitFor } from "@testing-library/react";
import { forgetHeldRunParts } from "@/lib/copilot/run-parts";
import {
  answerJoinsWith,
  answerRunsWith,
  emptyJoin,
  openConversation,
  runs,
  type SentRun,
  setUpApp,
  sse,
  tearDownApp,
  largePaths,
  smallPiecesLength,
} from "./run-parts-app";

/**
 * A CONNECTED STOCK LANGGRAPH BOT'S STATE GOES UP ONCE, NOT WITH EVERY MESSAGE.
 *
 * AG-UI's own LangGraph example ends every run on a state holding the run's tools and context
 * twice (`ag-ui.tools`, `ag-ui.context`, `copilotkit.actions`, `copilotkit.context`), and the page
 * sends the state back with the next run. With the run's own parts already going by hash, the
 * state alone was about 520 KB a message, measured on a stock Bot. Where the server says
 * `runStateByReference`, the state's large pieces go by hash too: the server keeps the state each
 * run ends on as it ends, and puts every piece back before the run goes anywhere.
 *
 * The real app, through its own CopilotKit provider, every tool and component it registers and the
 * Bot with the most to offer. The Bot here answers as the stock LangGraph agent does, with a
 * STATE_SNAPSHOT of that state (keys sorted, as the page is handed it). The server puts parts back
 * with `fillRunParts` (the server's own code), keeps what it is given and the state every run ends
 * on, and refuses a hash it doesn't hold with RUN_PARTS_NEEDED; and, as a server from before this,
 * it refuses the form with 400, as AG-UI's schema does.
 */

/** What the server holds, by hash. */
const kept = new Map<string, string>();
/** The runs as the server hands them on to the runtime: whole. */
let handed: Record<string, unknown>[] = [];
/** Whether the server keeps the state each run ends on (false: a run from before it did). */
let keepsRunEndStates = true;

/** Keys sorted, all the way down: a state as the page is handed it. */
function sortedKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortedKeys);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [key, sortedKeys((value as Record<string, unknown>)[key])]),
  );
}

/** The state AG-UI's stock LangGraph example ends a run on: the run's tools and context, twice. */
function stockState(run: Record<string, unknown>) {
  return sortedKeys({
    messages: [],
    tools: [],
    "ag-ui": { tools: run.tools, context: run.context },
    copilotkit: { actions: run.tools, context: run.context },
  });
}

/** The stock LangGraph Bot's answer: its state, then a word. */
function stockReply(body: Record<string, unknown>): Response {
  const id = `reply-${String(body.runId)}`;
  return sse([
    { type: "RUN_STARTED", threadId: body.threadId, runId: body.runId },
    { type: "STATE_SNAPSHOT", snapshot: stockState(body) },
    { type: "TEXT_MESSAGE_START", messageId: id, role: "assistant" },
    { type: "TEXT_MESSAGE_CONTENT", messageId: id, delta: "Done." },
    { type: "TEXT_MESSAGE_END", messageId: id },
    { type: "RUN_FINISHED", threadId: body.threadId, runId: body.runId },
  ]);
}

function partsNeeded() {
  return new Response(
    JSON.stringify({
      type: RUN_PARTS_NEEDED_TYPE,
      title: "Send this run with all its parts.",
      status: 409,
      detail:
        "OpenBot doesn't hold every part this run named. Send it again whole.",
      code: RUN_PARTS_NEEDED,
    }),
    { status: 409, headers: { "content-type": "application/problem+json" } },
  );
}

/** A server from before this: AG-UI's schema refuses a context that isn't a list, with 400. */
async function olderOpenBot(sent: SentRun): Promise<Response> {
  try {
    RunAgentInputSchema.parse(sent.body);
  } catch {
    return Response.json({ error: "Invalid request body" }, { status: 400 });
  }
  handed.push(sent.body);
  return stockReply(sent.body);
}

/**
 * OpenBot's server: puts the parts back or asks for them, runs the Bot, and keeps the large pieces
 * of the state the run ends on, as the run ends.
 */
async function openBot(sent: SentRun): Promise<Response> {
  const filled = await fillRunParts(sent.body, async (hash) => kept.get(hash));
  if (filled.outcome === "needed") return partsNeeded();
  if (filled.outcome === "filled")
    for (const part of filled.keep) kept.set(part.hash, part.json);
  const body = filled.outcome === "filled" ? filled.body : sent.body;
  const answer = await olderOpenBot({ raw: JSON.stringify(body), body });
  if (answer.ok && keepsRunEndStates)
    for (const piece of stateParts(stockState(body)))
      kept.set(await jsonHash(piece.json), piece.json);
  return answer;
}

const partsOf = (sent: SentRun) =>
  (sent.body.context as Record<string, unknown> | undefined)?.[RUN_PARTS] as
    | { state?: StatePartReference[] }
    | undefined;

/** Two messages in one conversation, and the runs the second sent. */
async function twoMessages(capabilities: {
  runPartsByReference: boolean;
  runStateByReference: boolean;
}) {
  const { send, view } = await openConversation(capabilities);
  await send("What is on my calendar today?");
  await view.findByText("Done.", {}, { timeout: 5000 });
  const before = runs.length;
  await send("And tomorrow?");
  await waitFor(() => expect(view.getAllByText("Done.")).toHaveLength(2), {
    timeout: 5000,
  });
  return runs.slice(before);
}

/** The second message as the page sends it whole, to a server that takes nothing by reference. */
let wholeSecond: SentRun;

/** The run whole, with this run's own ids, messages and request id: what the Bot must be sent. */
function asWhole(input: Record<string, unknown>): string {
  const props = wholeSecond.body.forwardedProps as Record<string, unknown>;
  const its = input.forwardedProps as Record<string, unknown>;
  return JSON.stringify({
    ...wholeSecond.body,
    threadId: input.threadId,
    runId: input.runId,
    messages: input.messages,
    forwardedProps: {
      ...props,
      __copilotkitRequestId: its.__copilotkitRequestId,
    },
  });
}

beforeAll(async () => {
  setUpApp();
  answerRunsWith(olderOpenBot);
  answerJoinsWith((join) => emptyJoin(join));
  const [second] = await twoMessages({
    runPartsByReference: false,
    runStateByReference: false,
  });
  wholeSecond = second as SentRun;
}, 30_000);

beforeEach(() => {
  kept.clear();
  handed = [];
  keepsRunEndStates = true;
  forgetHeldRunParts();
  answerRunsWith(openBot);
});

afterAll(tearDownApp);

test("the page sends a stock LangGraph Bot's state back whole with every message to a server that doesn't take it by reference", () => {
  expect(JSON.stringify(wholeSecond.body.state).length).toBeGreaterThan(80_000);
  expect(wholeSecond.raw.length).toBeGreaterThan(200_000);
});

test("the next message names the state the last run ended on by hash: a few KB, and the Bot is sent that state byte for byte", async () => {
  const sent = await twoMessages({
    runPartsByReference: true,
    runStateByReference: true,
  });
  expect(sent).toHaveLength(1);
  const second = sent[0] as SentRun;
  const named = partsOf(second)?.state ?? [];
  expect(named.map((piece) => piece.path)).toEqual(
    largePaths(wholeSecond.body.state),
  );
  // The tools, twice, always; the context too while it is large.
  expect(named.map((piece) => piece.path)).toEqual(
    expect.arrayContaining([
      ["ag-ui", "tools"],
      ["copilotkit", "actions"],
    ]),
  );
  for (const piece of named) expect(piece.value).toBeUndefined();
  // A few KB, and whatever of the state is too small to go by reference rides as it is.
  expect(second.raw.length).toBeLessThan(
    5_000 + smallPiecesLength(wholeSecond.body.state),
  );
  console.log(
    `sizes: the second message whole ${wholeSecond.raw.length} B (state ${JSON.stringify(wholeSecond.body.state).length} B); by reference ${second.raw.length} B`,
  );

  const input = handed.find((entry) => entry.runId === second.body.runId);
  if (!input) throw new Error("The second run was never handed on");
  expect(JSON.stringify(input)).toBe(asWhole(input));
  expect(() => RunAgentInputSchema.parse(input)).not.toThrow();
}, 30_000);

test("a state the server doesn't hold is asked for, and the run goes again once, carrying it", async () => {
  // The server holds the run's parts but none of the state (a run before it kept states).
  keepsRunEndStates = false;
  const sent = await twoMessages({
    runPartsByReference: true,
    runStateByReference: true,
  });
  expect(sent).toHaveLength(2);
  const [refused, again] = sent as [SentRun, SentRun];
  for (const piece of partsOf(refused)?.state ?? [])
    expect(piece.value).toBeUndefined();
  expect(partsOf(again)?.state).toHaveLength(
    largePaths(wholeSecond.body.state).length,
  );
  for (const piece of partsOf(again)?.state ?? [])
    expect(piece.value).toBeDefined();
  expect(again.body.runId).toBe(refused.body.runId);
  const input = handed.find((entry) => entry.runId === again.body.runId);
  if (!input) throw new Error("The run sent again was never handed on");
  expect(
    handed.filter((entry) => entry.runId === again.body.runId),
  ).toHaveLength(1);
  expect(JSON.stringify(input)).toBe(asWhole(input));
}, 30_000);

test("a server that takes a run's parts but not its state's is sent the state whole", async () => {
  const sent = await twoMessages({
    runPartsByReference: true,
    runStateByReference: false,
  });
  expect(sent).toHaveLength(1);
  const second = sent[0] as SentRun;
  expect(partsOf(second)?.state).toBeUndefined();
  expect(JSON.stringify(second.body.state)).toBe(
    JSON.stringify(wholeSecond.body.state),
  );
  const input = handed.find((entry) => entry.runId === second.body.runId);
  if (!input) throw new Error("The second run was never handed on");
  expect(JSON.stringify(input)).toBe(asWhole(input));
}, 30_000);
