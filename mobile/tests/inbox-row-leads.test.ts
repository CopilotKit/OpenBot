/**
 * EVERY INBOX ROW ON THE PHONE HAS A MARK WHERE ITS BOT'S ORB GOES, never an empty slot or a neutral orb standing in
 * (staging, 1.5 build 351: the checks across Bots' rows had none). The Inbox's entries go through the phone's own
 * pipeline (`fromChecks`, as ./use-inbox.ts reads them) and the rule every row reads (`rowLead`, shared with the web):
 * each kind the checks across Bots raise leads with their mark, each kind with no Bot named leads with the mark of
 * what it is, and the person's own Bot's leads with its orb. Every row the phone draws leads through `RowLead`.
 */
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  fromChecks,
  holderOf,
  type InboxEntry,
} from "../src/inbox/inbox-model";
import { rowLead } from "../src/shared-copy/coordinator";

const COS = "agent_1f0c9a7e-5b2d-4e8f-9a1b-2c3d4e5f6a7b";
const SALES = "agent_0c5f1f8e-6c2a-4a2b-9d7e-1f2a3b4c5d6e";
const KINDS = ["item", "approval", "question", "task", "card", "handoff"];

function entry(kind: string, bots: { id: string; name: string }[]): InboxEntry {
  return {
    id: `${kind}:${bots[0]?.id ?? "none"}`,
    kind,
    sourceId: kind,
    state: "needs_you",
    title: kind,
    bots: bots.map((bot) => ({ ...bot, avatarSeed: bot.id, role: "holder" })),
  } as unknown as InboxEntry;
}

/** Who a row is from, by the one rule (../src/use-listed-bots.ts): the checks across Bots for the coordinator's. */
const from = (botId: string, name: string) =>
  botId === COS ? "Checks across Bots" : name;

function leadOf(one: InboxEntry) {
  const shown = fromChecks(one, from);
  return rowLead(shown, holderOf(shown), shown.checks === true);
}

test.each(KINDS)(
  "a %s the checks across Bots raised leads with their mark, not a Bot's orb",
  (kind) => {
    expect(leadOf(entry(kind, [{ id: COS, name: "Chief of Staff" }]))).toEqual({
      lead: "checks",
    });
  },
);

test.each(KINDS)("a %s with no Bot named leads with what it is", (kind) => {
  expect(leadOf(entry(kind, [])).lead).toBe("kind");
});

test("the person's own Bot's row leads with its orb", () => {
  expect(leadOf(entry("item", [{ id: SALES, name: "Sales" }]))).toEqual({
    lead: "orb",
  });
});

test.each(["src/inbox/inbox-row.tsx", "src/inbox/inbox-search.tsx"])(
  "%s leads every row through RowLead, never an orb of its own",
  (file) => {
    const source = readFileSync(join(import.meta.dir, "..", file), "utf8");
    expect(source).toMatch(/<RowLead entry=/);
    // The only orb a row draws is RowLead's own.
    const orbs = source.match(/<BotOrb\b/g) ?? [];
    expect(orbs.length).toBe(file.endsWith("inbox-row.tsx") ? 1 : 0);
  },
);
