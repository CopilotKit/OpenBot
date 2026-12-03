import { afterAll, beforeAll, expect, test } from "bun:test";
import { RunAgentInputSchema } from "@ag-ui/core/schemas";
import {
  byReference,
  fillRunParts,
  RUN_PARTS,
  runPartHash,
} from "@openbot/shared/run-parts";
import {
  openConversation,
  type SentRun,
  setUpApp,
  tearDownApp,
} from "./run-parts-app";

/**
 * A RUN'S PARTS GO BY REFERENCE, AND COME BACK WHOLE, BYTE FOR BYTE.
 *
 * Every run the app sent carried the same tools, context and generative UI catalog, about 145 KB,
 * for a few hundred bytes of conversation, and again on every step of a turn. `shared/run-parts.ts`
 * names each part by its hash, carries it only until the server holds it, and has the server put it
 * back before the run goes anywhere.
 *
 * Proven on the run the real app sends for the Bot with the most to offer (every component, its
 * computer, both authoring skills, generative UI on), captured as it leaves the browser: sent by
 * reference it is a few KB, and made whole again it is exactly the run that left, so every Bot,
 * built-in or connected over AG-UI, is sent what it was sent before.
 */

let whole: SentRun;

beforeAll(async () => {
  setUpApp();
  const { send, view } = await openConversation({
    runPartsByReference: undefined,
  });
  whole = await send("What is on my calendar today?");
  await view.findByText("Done.", {}, { timeout: 5000 });
}, 30_000);

afterAll(tearDownApp);

/** The server's store, as `fillRunParts` asks it. */
function storeOf(kept: Map<string, string>) {
  return async (hash: string) => kept.get(hash);
}

test("the run the app sends whole is production-sized", () => {
  // The size this exists to cut. If the parts shrink a lot, this test's sizes need a look.
  expect(whole.raw.length).toBeGreaterThan(100_000);
  expect((whole.body.tools as unknown[]).length).toBeGreaterThan(30);
});

test("sent by reference, a run held by the server is under 5 KB and is made whole byte for byte", async () => {
  const kept = new Map<string, string>();

  // The first: every part carried, with its hash, for the server to keep.
  const first = await byReference(whole.body, () => false);
  const firstFilled = await fillRunParts(
    JSON.parse(JSON.stringify(first.body)),
    storeOf(kept),
  );
  if (firstFilled.outcome !== "filled") throw new Error(firstFilled.outcome);
  expect(JSON.stringify(firstFilled.body)).toBe(whole.raw);
  expect(firstFilled.keep.map((part) => part.hash).sort()).toEqual(
    [...first.carried].sort(),
  );
  for (const part of firstFilled.keep) kept.set(part.hash, part.json);

  // Every one after: the hashes alone.
  const next = await byReference(whole.body, (hash) => kept.has(hash));
  const sent = JSON.stringify(next.body);
  expect(next.carried).toEqual([]);
  expect(sent.length).toBeLessThan(5_000);
  const filled = await fillRunParts(JSON.parse(sent), storeOf(kept));
  if (filled.outcome !== "filled") throw new Error(filled.outcome);
  expect(JSON.stringify(filled.body)).toBe(whole.raw);
  expect(filled.keep).toEqual([]);
});

test("a part the server doesn't hold is asked for, and nothing is made up", async () => {
  const next = await byReference(whole.body, () => true);
  const filled = await fillRunParts(
    JSON.parse(JSON.stringify(next.body)),
    async () => undefined,
  );
  expect(filled).toEqual({
    outcome: "needed",
    parts: ["tools", "context", "catalog"],
  });
});

test("a part carried under another part's hash is used as sent, and never kept", async () => {
  const sent = await byReference(whole.body, () => false);
  const references = (sent.body.context as Record<string, unknown>)[
    RUN_PARTS
  ] as Record<string, { hash: string; value?: unknown }>;
  const tools = references.tools as { hash: string; value?: unknown };
  const other = references.context as { hash: string };
  tools.hash = other.hash;
  const filled = await fillRunParts(sent.body, async () => undefined);
  if (filled.outcome !== "filled") throw new Error(filled.outcome);
  expect(JSON.stringify(filled.body)).toBe(whole.raw);
  expect(filled.keep.map((part) => part.hash)).not.toContain(
    await runPartHash(tools.value),
  );
  expect(filled.keep).toHaveLength(2);
});

test("an OpenBot from before this refuses a run in the by-reference form, so it never runs without its parts", async () => {
  const sent = await byReference(whole.body, () => true);
  // AG-UI's own schema, which the runtime parses every run with: context must be a list.
  expect(() =>
    RunAgentInputSchema.parse(JSON.parse(JSON.stringify(sent.body))),
  ).toThrow();
  // And the whole run is one it takes.
  expect(() => RunAgentInputSchema.parse(JSON.parse(whole.raw))).not.toThrow();
});

test("a run that isn't in the by-reference form is run as it came", async () => {
  expect(
    await fillRunParts(JSON.parse(whole.raw), async () => undefined),
  ).toEqual({ outcome: "as-sent" });
});
