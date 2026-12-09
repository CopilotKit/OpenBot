import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { RunAgentInputSchema } from "@ag-ui/core/schemas";
import {
  fillRunParts,
  RUN_PARTS,
  RUN_PARTS_NEEDED,
  RUN_PARTS_NEEDED_TYPE,
} from "@openbot/shared/run-parts";
import { waitFor } from "@testing-library/react";
import { forgetHeldRunParts } from "@/lib/copilot/run-parts";
import {
  answerJoinsWith,
  answerRunsWith,
  emptyJoin,
  joins,
  openConversation,
  reply,
  runs,
  type SentRun,
  setUpApp,
  tearDownApp,
} from "./run-parts-app";

/**
 * THE APP SENDS A RUN'S PARTS ONCE, THEN BY THEIR HASHES, AND EVERY BOT STILL GETS THE WHOLE RUN.
 *
 * A run carried its tools, context and generative UI catalog whole, about 145 KB, on every message
 * and every step, and so did joining a conversation. Where the server says it takes them by
 * reference, the first request of a page carries each part with its hash and every one after it
 * the hashes alone.
 *
 * The real app, through its own CopilotKit provider, every tool and component it registers and the
 * Bot with the most to offer. The server here answers as OpenBot's does: it puts the parts back
 * with `fillRunParts` (shared/run-parts.ts, the server's own code), keeps what it is given, and
 * refuses a hash it doesn't hold with RUN_PARTS_NEEDED; and, as a server from before this, it
 * refuses the form with 400, as AG-UI's schema does.
 */

/** What the server holds, by hash. */
const kept = new Map<string, string>();
/** The runs and joins as the server hands them on to the runtime: whole. */
let handed: Record<string, unknown>[] = [];
/** The whole run this app sends a server that doesn't take parts by reference. */
let whole: SentRun;

function partsNeeded() {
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
}

/** OpenBot's server: puts the parts back, or asks for them, then answers as the runtime does. */
function openBot(answer: (body: Record<string, unknown>) => Response) {
  return async (sent: SentRun): Promise<Response> => {
    const filled = await fillRunParts(sent.body, async (hash) =>
      kept.get(hash),
    );
    if (filled.outcome === "needed") return partsNeeded();
    if (filled.outcome === "filled")
      for (const part of filled.keep) kept.set(part.hash, part.json);
    const body = filled.outcome === "filled" ? filled.body : sent.body;
    return olderOpenBot(answer)({ raw: JSON.stringify(body), body });
  };
}

/** A server from before this: AG-UI's schema refuses a context that isn't a list, with 400. */
function olderOpenBot(answer: (body: Record<string, unknown>) => Response) {
  return (sent: SentRun): Response => {
    try {
      RunAgentInputSchema.parse(sent.body);
    } catch {
      return Response.json({ error: "Invalid request body" }, { status: 400 });
    }
    handed.push(sent.body);
    return answer(sent.body);
  };
}

const join = (body: Record<string, unknown>) => emptyJoin({ raw: "", body });

/**
 * The whole run, with this run's own ids and messages: what every Bot must get. Only what differs
 * from one run to the next is taken from the run (its ids, its messages and the SDK's request id);
 * everything else is the whole run's, byte for byte.
 */
function asWhole(input: Record<string, unknown>): string {
  const props = whole.body.forwardedProps as Record<string, unknown>;
  const its = input.forwardedProps as Record<string, unknown>;
  return JSON.stringify({
    ...whole.body,
    threadId: input.threadId,
    runId: input.runId,
    messages: input.messages,
    forwardedProps: {
      ...props,
      __copilotkitRequestId: its.__copilotkitRequestId,
    },
  });
}

const partsOf = (sent: SentRun) =>
  (sent.body.context as Record<string, unknown> | undefined)?.[RUN_PARTS] as
    | Record<string, { hash: string; value?: unknown }>
    | undefined;

beforeAll(async () => {
  setUpApp();
  answerRunsWith(olderOpenBot(reply));
  answerJoinsWith(olderOpenBot(join));
  const { send, view } = await openConversation({
    runPartsByReference: undefined,
  });
  whole = await send("What is on my calendar today?");
  await view.findByText("Done.", {}, { timeout: 5000 });
}, 30_000);

beforeEach(() => {
  kept.clear();
  handed = [];
  forgetHeldRunParts();
  answerRunsWith(openBot(reply));
  answerJoinsWith(openBot(join));
});

afterAll(tearDownApp);

test("the first request carries every part with its hash, every one after it the hashes alone, and the server hands on the whole run", async () => {
  const { send, view } = await openConversation({ runPartsByReference: true });
  const first = await send("What is on my calendar today?");
  await view.findByText("Done.", {}, { timeout: 5000 });
  const second = await send("And tomorrow?");
  await waitFor(() => expect(view.getAllByText("Done.")).toHaveLength(2), {
    timeout: 5000,
  });

  // Each part is carried once, by whichever request went first, for the server to keep.
  const sent = [...joins, ...runs];
  const carried = new Set(
    sent.flatMap((request) =>
      Object.entries(partsOf(request) ?? {})
        .filter(([, part]) => part.value !== undefined)
        .map(([name]) => name),
    ),
  );
  expect([...carried].sort()).toEqual(["catalog", "context", "tools"]);

  // The run after it names them, and is a few KB where the whole run is about 145.
  const named = partsOf(second);
  expect(Object.keys(named ?? {}).sort()).toEqual([
    "catalog",
    "context",
    "tools",
  ]);
  for (const part of Object.values(named ?? {}))
    expect(part.value).toBeUndefined();
  expect(second.raw.length).toBeLessThan(5_000);
  expect(whole.raw.length).toBeGreaterThan(100_000);
  console.log(
    `sizes: a run whole ${whole.raw.length} B; by reference, joins ${joins.map((request) => request.raw.length).join(", ")} B, runs ${first.raw.length} B then ${second.raw.length} B`,
  );

  // And what the server hands on is each run whole, byte for byte, and every join takes AG-UI's form.
  const handedRuns = handed.filter((input) => input.runId !== undefined);
  expect(handedRuns.map((input) => input.runId)).toEqual(
    expect.arrayContaining([first.body.runId, second.body.runId]),
  );
  for (const input of [first, second].map(
    (run) => handed.find((entry) => entry.runId === run.body.runId) ?? {},
  ))
    expect(JSON.stringify(input)).toBe(asWhole(input));
  for (const input of handed)
    expect(() => RunAgentInputSchema.parse(input)).not.toThrow();
}, 30_000);

test("a part the server no longer holds is asked for, and the run goes again once, carrying every part", async () => {
  const { send, view } = await openConversation({ runPartsByReference: true });
  await send("What is on my calendar today?");
  await view.findByText("Done.", {}, { timeout: 5000 });

  // The server forgets (a new store, a part expired): the next run names what it no longer has.
  kept.clear();
  handed = [];
  const before = runs.length;
  await send("And tomorrow?");
  await waitFor(() => expect(view.getAllByText("Done.")).toHaveLength(2), {
    timeout: 5000,
  });
  const sent = runs.slice(before);
  expect(sent).toHaveLength(2);
  const [refused, again] = sent as [SentRun, SentRun];
  for (const part of Object.values(partsOf(refused) ?? {}))
    expect(part.value).toBeUndefined();
  expect(Object.keys(partsOf(again) ?? {}).sort()).toEqual([
    "catalog",
    "context",
    "tools",
  ]);
  for (const part of Object.values(partsOf(again) ?? {}))
    expect(part.value).toBeDefined();
  // The same run, sent again: nothing ran the first time.
  expect(again.body.runId).toBe(refused.body.runId);
  expect(handed).toHaveLength(1);
  expect(JSON.stringify(handed[0])).toBe(asWhole(handed[0] as never));
}, 30_000);

test("a server that doesn't take parts by reference is sent every run whole", async () => {
  answerRunsWith(olderOpenBot(reply));
  answerJoinsWith(olderOpenBot(join));
  const { send, view } = await openConversation({
    runPartsByReference: false,
  });
  const first = await send("What is on my calendar today?");
  await view.findByText("Done.", {}, { timeout: 5000 });
  const second = await send("And tomorrow?");
  await waitFor(() => expect(view.getAllByText("Done.")).toHaveLength(2), {
    timeout: 5000,
  });
  for (const request of [first, second, ...joins]) {
    expect(partsOf(request)).toBeUndefined();
    expect(Array.isArray(request.body.context)).toBe(true);
  }
  for (const run of [first, second])
    expect(run.raw.length).toBeGreaterThan(100_000);
  expect(runs).toHaveLength(2);
}, 30_000);

test("a server from before this behind a newer answer refuses the form, and is sent that request and every one after it whole", async () => {
  answerRunsWith(olderOpenBot(reply));
  answerJoinsWith(olderOpenBot(join));
  const { send, view } = await openConversation({ runPartsByReference: true });
  const first = await send("What is on my calendar today?");
  await view.findByText("Done.", {}, { timeout: 5000 });
  const sent = [...joins, ...runs];
  // The first request to go out was refused and sent again whole; nothing after it tried again.
  const refused = sent.filter((request) => partsOf(request) !== undefined);
  expect(refused).toHaveLength(1);
  expect(Array.isArray(first.body.context)).toBe(true);

  const next = await send("And tomorrow?");
  await waitFor(() => expect(view.getAllByText("Done.")).toHaveLength(2), {
    timeout: 5000,
  });
  expect(Array.isArray(next.body.context)).toBe(true);
  expect(handed.filter((input) => input.runId !== "join")).not.toHaveLength(0);
}, 30_000);
