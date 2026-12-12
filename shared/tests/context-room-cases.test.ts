/**
 * The cross-language cases still say what the TypeScript room does. The Python twin is held to the
 * same file (agent-langgraph-agui/tests/test_context_room_cases.py), so the two can never drift: a
 * change to either rule fails one of the two until both agree and the file is built again
 * (`bun shared/tests/context-room-cases.ts`).
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  forwardedRoom,
  type HeldRoom,
  heldAfter,
  leftOutNote,
  planRoom,
  previewNote,
} from "../context-room";
import { clearTriggerFor } from "../context-window";
import {
  buildCases,
  entriesOf,
  FIXTURE,
  planView,
  ruleOf,
} from "./context-room-cases";

const fixture = JSON.parse(readFileSync(FIXTURE, "utf8"));

describe("the cross-language context room cases", () => {
  test("the file is what the cases build today", () => {
    expect(fixture).toEqual(JSON.parse(JSON.stringify(buildCases())));
  });

  test("the cases cover what the Python twin must match", () => {
    const names: string[] = fixture.cases.map(
      (each: { name: string }) => each.name,
    );
    for (const word of [
      "under the trigger",
      "first clearing",
      "held boundary",
      "estimate",
      "usage",
      "tier 2",
      "search_tools",
      "res_ handle",
      "non-ASCII",
      "native clearing",
      "harder try",
      "no recall",
    ])
      expect(names.some((name) => name.includes(word))).toBe(true);
    const plans = fixture.cases.map(
      (each: { expected: { added: unknown[]; leftOutAdded: unknown[] } }) =>
        each.expected,
    );
    expect(
      plans.some((each: { added: unknown[] }) => each.added.length > 0),
    ).toBe(true);
    expect(
      plans.some(
        (each: { leftOutAdded: unknown[] }) => each.leftOutAdded.length > 0,
      ),
    ).toBe(true);
  });

  for (const each of fixture.cases)
    test(`plan: ${each.name}`, () => {
      const plan = planRoom(
        entriesOf(each.entries),
        each.held,
        ruleOf(each.rule),
        each.extraChars ?? 0,
      );
      expect({
        ...planView(plan),
        heldAfter: heldAfter(each.held as HeldRoom | undefined, plan),
      }).toEqual(each.expected);
    });

  test("previews, left-out notes, forwarded rooms, triggers and rules", () => {
    for (const each of fixture.previews)
      expect(previewNote(each.entry, each.previewChars, each.recall)).toBe(
        each.note,
      );
    for (const each of fixture.leftOutNotes)
      expect(leftOutNote(each.steps, each.recall)).toBe(each.note);
    for (const each of fixture.forwarded)
      expect(forwardedRoom(each.held, each.native ?? undefined)).toEqual(
        each.forwarded,
      );
    for (const each of fixture.triggers)
      expect(clearTriggerFor(each.window)).toBe(each.trigger);
    for (const each of fixture.rules)
      expect(ruleOf(each.spec)).toEqual(each.rule);
  });
});
