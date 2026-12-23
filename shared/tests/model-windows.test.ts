import { describe, expect, test } from "bun:test";
import {
  clearTriggerFor,
  contextWindowFor,
  MOST_TRIGGER_TOKENS,
} from "../context-window";
import cases from "../fixtures/model-windows.json";
import {
  familyOf,
  MODEL_CALL_ROUTES,
  MODEL_WINDOWS,
  ROUTE_IDS,
  tableWindow,
  windowEntry,
} from "../model-call-policy";
import policy from "../model-call-policy.json";

/*
 * EVERY MODEL'S WINDOW, WHERE ITS LISTING NAMES NONE. FOUND ON STAGING, 12 DEC 2026: a ChatGPT-plan
 * Bot on gpt-6.1-sol cleared at the unknown window's 100,000, because OpenAI's model listing names no
 * window; its real one is 922,000 input tokens, so 150,000. The shared table answers for every
 * family, and Python is held to the same real ids (fixtures/model-windows.json, read by
 * agent-langgraph-agui/tests/test_model_call_policy.py too).
 */
describe("a model's window, read from its listing, else the shared table", () => {
  test.each(cases.cases.map((one) => [one.name, one] as const))(
    "%s",
    (_name, one) => {
      const listed = "listed" in one ? one.listed : undefined;
      const window = contextWindowFor(one.model, listed);
      expect(window ?? null).toBe(one.window);
      expect(clearTriggerFor(window)).toBe(
        one.trigger === "most" ? MOST_TRIGGER_TOKENS : one.trigger,
      );
    },
  );

  test("gpt-6.1-sol, a Claude 5.5 model, a Gemini model and a Bedrock Claude profile have a known window, so they clear at the most a run sends, not as unknown", () => {
    for (const model of [
      "gpt-6.1-sol",
      "claude-opus-5-5",
      "gemini-4-neon",
      "global.anthropic.claude-sonnet-5-5",
    ]) {
      expect(contextWindowFor(model)).toBeGreaterThan(MOST_TRIGGER_TOKENS);
      expect(clearTriggerFor(contextWindowFor(model))).toBe(
        MOST_TRIGGER_TOKENS,
      );
    }
  });
});

/*
 * WHAT CATCHES IT IF IT COMES BACK: a family the table has no window for. Every family the routes are
 * picked by (`families`), every route's family, and every family Bedrock serves (`model_families`)
 * has at least one window entry, so a family added to the table without its window fails here, not
 * on a usage bill.
 */
describe("every family has a window in the table", () => {
  const named = new Set(MODEL_WINDOWS.map((entry) => entry.family));

  test("every family a route is picked by, and every route's family, has a verified window", () => {
    const verified = new Set(
      MODEL_WINDOWS.filter((entry) => entry.verified !== false).map(
        (entry) => entry.family,
      ),
    );
    const families = Object.keys(policy.families).filter(
      (name) => !name.startsWith("_"),
    );
    expect(families.length).toBeGreaterThanOrEqual(4);
    for (const family of families) expect(verified).toContain(family);
    for (const id of ROUTE_IDS) {
      const family = MODEL_CALL_ROUTES[id].family;
      if (family) expect(verified).toContain(family);
    }
  });

  test("every family Bedrock serves has an entry, verified or said not to be", () => {
    const bedrock = MODEL_CALL_ROUTES["bedrock-other"].model_families ?? [];
    expect(bedrock.length).toBeGreaterThan(0);
    for (const family of bedrock) expect(named).toContain(family.family);
  });

  test("every entry answers for a family that exists, and cites where it was read", () => {
    const bedrock = (
      MODEL_CALL_ROUTES["bedrock-other"].model_families ?? []
    ).map((family) => family.family);
    const families = new Set([...Object.keys(policy.families), ...bedrock]);
    for (const entry of MODEL_WINDOWS) {
      expect(families).toContain(entry.family);
      expect(entry.source).toMatch(/read 2026-\d\d-\d\d/);
    }
  });

  test("an entry for a main family matches ids of that family only", () => {
    for (const entry of MODEL_WINDOWS) {
      if (!["gpt", "claude", "gemini", "grok"].includes(entry.family)) continue;
      // Each entry's pattern is found by an id of its own family, read through the family rule.
      const id = SAMPLE[entry.model];
      expect(id, `a sample id for ${entry.model}`).toBeDefined();
      expect(windowEntry(id)).toBe(entry);
      expect(familyOf(id)).toBe(entry.family);
    }
  });

  test("an entry not verified is read as unknown", () => {
    const unverified = MODEL_WINDOWS.find((entry) => entry.verified === false);
    expect(unverified).toBeDefined();
    expect(tableWindow("google/gemini-3.7-flash")).toBeUndefined();
    expect(windowEntry("google/gemini-3.7-flash")?.verified).toBe(false);
  });
});

/** One real id each main-family entry is the first match for, so a reordered table is caught. */
const SAMPLE: Record<string, string> = Object.fromEntries(
  MODEL_WINDOWS.filter((entry) =>
    ["gpt", "claude", "gemini", "grok"].includes(entry.family),
  ).map((entry) => [entry.model, sampleFor(entry.model)]),
);

function sampleFor(pattern: string): string {
  const ids = [
    "gpt-oss-20b",
    "gpt-5.4-mini",
    "gpt-6.1-sol",
    "gpt-5.2",
    "gpt-4.1",
    "gpt-4o",
    "gpt-4-turbo",
    "gpt-4",
    "gpt-3.5-turbo",
    "o4-mini",
    "codex-mini-latest",
    "claude-haiku-4-5",
    "claude-opus-4-1",
    "claude-opus-5-5",
    "gemini-4-neon",
    "gemini-3.8-flash",
    "gemini-3.6-flash",
    "gemini-3.7-flash",
    "grok-4.7",
    "grok-4.3",
  ];
  return (
    ids.find((id) => windowEntry(id)?.model === pattern) ??
    `no id for ${pattern}`
  );
}
