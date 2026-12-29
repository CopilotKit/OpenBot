import { expect, test } from "bun:test";
import {
  MAX_PEOPLE,
  MAX_RECIPIENTS,
} from "@/components/channels/compose-state";
import { type ToPick, toFieldPicks } from "@/components/channels/to-field";
import type { AgentProfile } from "@/lib/agents/queries";

/**
 * To: holds Bots and people in one field, but each kind has its own limit: 20 Bots, 50 people. A
 * pick of one kind never pushes out somebody of the other.
 */

const bot = (id: string): ToPick => ({
  kind: "bot",
  bot: { id, name: id } as AgentProfile,
});
const person = (n: number): ToPick => ({
  kind: "person",
  person: { email: `p${n}@example.test`, name: null },
});
const people = (count: number) =>
  Array.from({ length: count }, (_, index) => person(index));

test("a twentieth person keeps the Bot already in To:", () => {
  const current = [bot("ada"), ...people(19)];
  const picks = toFieldPicks(current, [...current, person(19)], "item-press");
  expect(picks.bots.map((one) => one.id)).toEqual(["ada"]);
  expect(picks.people).toHaveLength(20);
});

test("people go past twenty, up to fifty", () => {
  const current = [bot("ada"), ...people(MAX_PEOPLE - 1)];
  const picks = toFieldPicks(
    current,
    [...current, person(MAX_PEOPLE - 1), person(MAX_PEOPLE)],
    "item-press",
  );
  expect(picks.bots).toHaveLength(1);
  expect(picks.people).toHaveLength(MAX_PEOPLE);
  expect(picks.people.at(-1)?.email).toBe(`p${MAX_PEOPLE - 1}@example.test`);
});

test("a twenty-first Bot replaces the oldest Bot, not a person", () => {
  const bots = Array.from({ length: MAX_RECIPIENTS }, (_, index) =>
    bot(`b${index}`),
  );
  const current = [...bots, person(0)];
  const picks = toFieldPicks(current, [...current, bot("new")], "item-press");
  expect(picks.bots).toHaveLength(MAX_RECIPIENTS);
  expect(picks.bots[0]?.id).toBe("b1");
  expect(picks.bots.at(-1)?.id).toBe("new");
  expect(picks.people).toHaveLength(1);
});

test("Escape with the list closed keeps everybody", () => {
  const current = [bot("ada"), person(0)];
  const picks = toFieldPicks(current, [], "escape-key");
  expect(picks.bots.map((one) => one.id)).toEqual(["ada"]);
  expect(picks.people).toHaveLength(1);
});
