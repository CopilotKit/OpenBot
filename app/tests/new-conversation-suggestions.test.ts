import { expect, test } from "bun:test";
import type { AgentProfile } from "@/lib/agents/queries";
import type { ChannelSummary } from "@/lib/channels/queries";
import {
  type SuggestedPerson,
  suggestionKey,
  suggestionRows,
} from "@/lib/channels/new-conversation-suggestions";

/**
 * The card on a new conversation offers who to start with: three Bots in the sidebar's order, then
 * two people, five rows at most, and nothing when there is nothing to choose.
 */

const bot = (id: string, lastConversationAt: string | null = null) =>
  ({ id, name: id, lastConversationAt }) as unknown as AgentProfile;
const person = (name: string): SuggestedPerson => ({
  userId: name.toLowerCase(),
  name,
  email: `${name.toLowerCase()}@example.test`,
});
const keys = (rows: ReturnType<typeof suggestionRows>) =>
  rows.map(suggestionKey);

const FOUR = [
  bot("ada", "2026-12-01T10:00:00.000Z"),
  bot("grace", "2026-12-03T10:00:00.000Z"),
  bot("hopper", null),
  bot("linus", "2026-12-02T10:00:00.000Z"),
];

test("three Bots in the sidebar's order, then two people", () => {
  const rows = suggestionRows({
    bots: FOUR,
    roster: [],
    people: [person("Marcus"), person("Sam"), person("Ana")],
    peopleOffered: true,
  });
  expect(keys(rows)).toEqual([
    "bot:grace",
    "bot:linus",
    "bot:ada",
    "person:marcus@example.test",
    "person:sam@example.test",
  ]);
});

test("without people offered, Bots fill the rows", () => {
  const rows = suggestionRows({
    bots: FOUR,
    roster: [],
    people: [person("Marcus")],
    peopleOffered: false,
  });
  expect(keys(rows)).toEqual([
    "bot:grace",
    "bot:linus",
    "bot:ada",
    "bot:hopper",
  ]);
});

test("never more than five rows", () => {
  const seven = ["a", "b", "c", "d", "e", "f", "g"].map((id) => bot(id));
  expect(
    suggestionRows({
      bots: seven,
      roster: [],
      people: [],
      peopleOffered: true,
    }),
  ).toHaveLength(5);
});

test("one Bot and nobody else is nothing to choose", () => {
  expect(
    suggestionRows({
      bots: [bot("ada")],
      roster: [],
      people: [],
      peopleOffered: true,
    }),
  ).toEqual([]);
});

test("one Bot and one person are two rows", () => {
  const rows = suggestionRows({
    bots: [bot("ada")],
    roster: [],
    people: [person("Marcus")],
    peopleOffered: true,
  });
  expect(keys(rows)).toEqual(["bot:ada", "person:marcus@example.test"]);
});

test("a conversation the roster heard of since moves its Bot up, as in the sidebar", () => {
  const rows = suggestionRows({
    bots: FOUR,
    roster: [
      {
        agentIds: ["hopper"],
        lastMessageAt: "2026-12-04T09:00:00.000Z",
        createdAt: "2026-12-04T09:00:00.000Z",
      } as unknown as ChannelSummary,
    ],
    people: [],
    peopleOffered: true,
  });
  expect(keys(rows)[0]).toBe("bot:hopper");
});
