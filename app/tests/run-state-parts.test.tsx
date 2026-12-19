import { afterAll, beforeAll, expect, test } from "bun:test";
import {
  byReference,
  fillRunParts,
  jsonHash,
  RUN_PARTS,
  STATE_PART_MIN_CHARS,
  type StatePartReference,
  stateParts,
} from "@openbot/shared/run-parts";
import {
  largePaths,
  openConversation,
  smallPiecesLength,
  type SentRun,
  setUpApp,
  tearDownApp,
} from "./run-parts-app";

/**
 * A RUN'S STATE GOES BY REFERENCE TOO, AND THE BOT IS SENT IT BYTE FOR BYTE.
 *
 * A connected stock LangGraph Bot (AG-UI's own `agentic_chat` example) keeps the run's tools and
 * context in its state twice, as `ag-ui.tools` and `ag-ui.context` (its adapter) and as
 * `copilotkit.actions` and `copilotkit.context` (CopilotKit's middleware), and the page sends the
 * state back whole with every run. So every message after a conversation's first uploaded the run
 * again inside its state: about 520 KB a message, measured, where the run itself had gone by hash.
 *
 * Here the state is that shape, built from the very run the real app sends for the Bot with the
 * most to offer (captured as it leaves the browser), keys in the order the page holds them. With
 * the parts and the state's large pieces held by the server, the next run is a few KB, and made
 * whole again it is exactly the run the page would have sent whole.
 */

let whole: SentRun;
/** The run's next message, as the page sends it whole: the state a stock LangGraph run left. */
let next: Record<string, unknown>;
let nextRaw: string;

/** Keys in code point order, all the way down, as the page holds a state it was streamed. */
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
function stockLangGraphState(run: Record<string, unknown>) {
  return sortedKeys({
    messages: [],
    "ag-ui": { tools: run.tools, context: run.context },
    copilotkit: { actions: run.tools, context: run.context },
    tools: [],
  });
}

beforeAll(async () => {
  setUpApp();
  const { send, view } = await openConversation({
    runPartsByReference: undefined,
  });
  whole = await send("What is on my calendar today?");
  await view.findByText("Done.", {}, { timeout: 5000 });
  next = { ...whole.body, state: stockLangGraphState(whole.body) };
  nextRaw = JSON.stringify(next);
}, 30_000);

afterAll(tearDownApp);

/** The server's store, as `fillRunParts` asks it. */
const storeOf = (kept: Map<string, string>) => async (hash: string) =>
  kept.get(hash);

/** What the server keeps of the state a run ended on: each large piece, by the hash of its JSON. */
async function keptFromRunEnd(state: unknown, kept: Map<string, string>) {
  for (const piece of stateParts(state))
    kept.set(await jsonHash(piece.json), piece.json);
}

const statePartsOf = (body: Record<string, unknown>) =>
  (
    (body.context as Record<string, unknown>)[RUN_PARTS] as {
      state?: StatePartReference[];
    }
  ).state;

test("the stock LangGraph state comes apart into its large pieces, and the rest stays where it is", () => {
  expect(nextRaw.length - whole.raw.length).toBeGreaterThan(80_000);
  const pieces = stateParts(next.state);
  expect(pieces.map((piece) => piece.path)).toEqual(largePaths(next.state));
  expect(pieces.map((piece) => piece.path)).toEqual(
    expect.arrayContaining([
      ["ag-ui", "tools"],
      ["copilotkit", "actions"],
    ]),
  );
  for (const piece of pieces) {
    expect(piece.json).toBe(JSON.stringify(piece.value));
    expect(piece.json.length).toBeGreaterThanOrEqual(STATE_PART_MIN_CHARS);
  }
});

test("the next message, with the run's parts and the state the last run ended on held, is under 5 KB and is made whole byte for byte", async () => {
  const kept = new Map<string, string>();
  // The page's first request carried the run's parts, and the server kept them.
  const first = await byReference(whole.body, () => false);
  const firstFilled = await fillRunParts(
    JSON.parse(JSON.stringify(first.body)),
    storeOf(kept),
  );
  if (firstFilled.outcome !== "filled") throw new Error(firstFilled.outcome);
  for (const part of firstFilled.keep) kept.set(part.hash, part.json);
  // The run ended on the stock LangGraph state, and the server kept its pieces as the run ended.
  await keptFromRunEnd(next.state, kept);

  const sent = await byReference(next, (hash) => kept.has(hash), {
    stateHeld: () => true,
  });
  const raw = JSON.stringify(sent.body);
  expect(sent.carried).toEqual([]);
  expect(statePartsOf(sent.body)).toHaveLength(largePaths(next.state).length);
  for (const piece of statePartsOf(sent.body) ?? [])
    expect(piece.value).toBeUndefined();
  expect(nextRaw.length).toBeGreaterThan(200_000);
  // A few KB, and whatever of the state is too small to go by reference rides as it is.
  expect(raw.length).toBeLessThan(5_000 + smallPiecesLength(next.state));
  console.log(
    `sizes: the next message whole ${nextRaw.length} B, its state ${JSON.stringify(next.state).length} B; by reference ${raw.length} B`,
  );

  const filled = await fillRunParts(JSON.parse(raw), storeOf(kept));
  if (filled.outcome !== "filled") throw new Error(filled.outcome);
  expect(JSON.stringify(filled.body)).toBe(nextRaw);
  expect(filled.keep).toEqual([]);
});

test("a piece of the state the server doesn't hold is asked for, nothing is made up, and the run sent whole is kept", async () => {
  const kept = new Map<string, string>();
  const first = await byReference(whole.body, () => false);
  const firstFilled = await fillRunParts(first.body, storeOf(kept));
  if (firstFilled.outcome !== "filled") throw new Error(firstFilled.outcome);
  for (const part of firstFilled.keep) kept.set(part.hash, part.json);

  // The server kept nothing of the state (a run before this server, a piece gone after 30 days).
  const named = await byReference(next, (hash) => kept.has(hash), {
    stateHeld: () => true,
  });
  expect(await fillRunParts(named.body, storeOf(kept))).toEqual({
    outcome: "needed",
    parts: ["state"],
  });

  // Sent again whole: every piece carried, the Bot is sent the whole run, and the pieces are kept.
  const again = await byReference(next, (hash) => kept.has(hash), {
    stateHeld: () => true,
    whole: true,
  });
  const filled = await fillRunParts(
    JSON.parse(JSON.stringify(again.body)),
    storeOf(kept),
  );
  if (filled.outcome !== "filled") throw new Error(filled.outcome);
  expect(JSON.stringify(filled.body)).toBe(nextRaw);
  for (const part of filled.keep) kept.set(part.hash, part.json);
  const pieces = stateParts(next.state);
  for (const piece of pieces)
    expect(kept.get(await jsonHash(piece.json))).toBe(piece.json);

  // So the run after it names them alone.
  const after = await byReference(next, (hash) => kept.has(hash));
  const afterState = await byReference(next, (hash) => kept.has(hash), {
    stateHeld: () => false,
  });
  expect(after.body.state).toEqual(next.state);
  expect(afterState.carried).toEqual([]);
});

test("a state piece kept in another key order is not this one: it is asked for, never put back reordered", async () => {
  const kept = new Map<string, string>();
  const first = await fillRunParts(
    (await byReference(whole.body, () => false)).body,
    storeOf(kept),
  );
  if (first.outcome !== "filled") throw new Error(first.outcome);
  for (const part of first.keep) kept.set(part.hash, part.json);
  // The same state, its keys as the agent wrote them rather than as the page holds them.
  await keptFromRunEnd(
    {
      "ag-ui": { tools: whole.body.tools, context: whole.body.context },
      copilotkit: { actions: whole.body.tools, context: whole.body.context },
    },
    kept,
  );
  const named = await byReference(next, (hash) => kept.has(hash), {
    stateHeld: () => true,
  });
  const filled = await fillRunParts(named.body, storeOf(kept));
  // The two lists are the same in either order; the objects inside them are not.
  expect(filled).toEqual({ outcome: "needed", parts: ["state"] });
});

test("without the server's word the state goes as it is", async () => {
  const sent = await byReference(next, () => true);
  expect(sent.body.state).toBe(next.state);
  expect(statePartsOf(sent.body)).toBeUndefined();
  const filled = await fillRunParts(
    JSON.parse(JSON.stringify(sent.body)),
    async () => JSON.stringify([]),
  );
  if (filled.outcome !== "filled") throw new Error(filled.outcome);
  expect(JSON.stringify((filled.body as { state: unknown }).state)).toBe(
    JSON.stringify(next.state),
  );
});

test("a small state goes as it is; a large one with nothing large inside goes as one piece", async () => {
  const small = { ...whole.body, state: { count: 3, topic: "calendar" } };
  const sentSmall = await byReference(small, () => true, {
    stateHeld: () => true,
  });
  expect(sentSmall.body.state).toEqual(small.state);
  expect(statePartsOf(sentSmall.body)).toBeUndefined();

  // Three hundred notes of 40 characters: no one of them large, all of them together 15 KB.
  const notes = Object.fromEntries(
    Array.from({ length: 300 }, (_, at) => [
      `note-${at}`,
      `Note ${at}: ${"x".repeat(30)}`,
    ]),
  );
  const flat = { ...whole.body, state: { notes } };
  expect(stateParts(flat.state).map((piece) => piece.path)).toEqual([
    ["notes"],
  ]);
  const kept = new Map<string, string>();
  for (const piece of stateParts(flat.state))
    kept.set(await jsonHash(piece.json), piece.json);
  const sent = await byReference(flat, () => true, { stateHeld: () => true });
  expect(sent.body.state).toEqual({ notes: null });
  const filled = await fillRunParts(sent.body, async (hash) =>
    kept.has(hash) ? kept.get(hash) : JSON.stringify([]),
  );
  if (filled.outcome !== "filled") throw new Error(filled.outcome);
  expect(JSON.stringify((filled.body as { state: unknown }).state)).toBe(
    JSON.stringify(flat.state),
  );

  // A state that is itself one large list goes whole, as `null`.
  const list = { ...whole.body, state: Object.values(notes) };
  const sentList = await byReference(list, () => true, {
    stateHeld: () => true,
  });
  expect(sentList.body.state).toBeNull();
  expect(statePartsOf(sentList.body)?.map((piece) => piece.path)).toEqual([[]]);
});

test("state references that don't fit the state that came are refused as the form is, and nothing runs", async () => {
  const sent = await byReference(next, () => true, { stateHeld: () => true });
  const held = async () => JSON.stringify(["held"]);
  const variants: ((body: Record<string, unknown>) => void)[] = [
    // A place that isn't null.
    (body) => {
      (
        (body.state as Record<string, Record<string, unknown>>)["ag-ui"] ?? {}
      ).tools = [];
    },
    // A path that isn't there.
    (body) => {
      (statePartsOf(body) ?? [])[0]!.path = ["nowhere", "tools"];
    },
    // Two pieces in one place.
    (body) => {
      (statePartsOf(body) ?? [])[1]!.path = ["ag-ui"];
    },
    // A key no path may name.
    (body) => {
      (statePartsOf(body) ?? [])[0]!.path = ["__proto__"];
    },
    // Not a hash.
    (body) => {
      (statePartsOf(body) ?? [])[0]!.hash = "not a hash";
    },
    // No state at all.
    (body) => {
      delete body.state;
    },
    // Not a list.
    (body) => {
      (
        (body.context as Record<string, unknown>)[RUN_PARTS] as Record<
          string,
          unknown
        >
      ).state = { path: [], hash: "a".repeat(64) };
    },
  ];
  for (const change of variants) {
    const body = JSON.parse(JSON.stringify(sent.body)) as Record<
      string,
      unknown
    >;
    change(body);
    expect(await fillRunParts(body, held)).toEqual({ outcome: "as-sent" });
  }
});
