/**
 * THE COORDINATOR IS IN NO LIST OF THE NEW DESIGN, ON THE PHONE. Its Bot ("Chief of Staff") and its conversation are
 * seeded beside the person's own, in the server's own shapes (getChiefOfStaff, listConversations, the Inbox's list),
 * and every list of the phone's new design is walked: each shows what is the person's, never the coordinator's Bot,
 * name or conversation. What the coordinator found still reaches the Inbox, from "Checks across Bots".
 *
 * A new list of Bots or conversations joins LISTS, in this one file: it names the file and the rule it reads.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type {
  ChiefOfStaff,
  ConversationSummary,
} from "../src/api/generated/model";
import {
  coordinatorBotIds,
  coordinatorConversationId,
  listedBots,
  listedConversations,
  showsConversation,
} from "../src/coordinator";
import { fromChecks, type InboxEntry } from "../src/inbox/inbox-model";

const COS = "agent_1f0c9a7e-5b2d-4e8f-9a1b-2c3d4e5f6a7b";
const SALES = "agent_0c5f1f8e-6c2a-4a2b-9d7e-1f2a3b4c5d6e";
const COS_CONVERSATION = "conv_3a1b";

function chief(over: Partial<ChiefOfStaff> = {}): ChiefOfStaff {
  return {
    botId: COS,
    name: "Chief of Staff",
    conversationId: COS_CONVERSATION,
    checkInId: "chk_9f2e",
    createdAt: "2026-12-02T08:00:00Z",
    lastRun: null,
    nextSweepAt: "2026-12-31T12:00:00Z",
    intervalMinutes: 240,
    covered: 3,
    apps: 2,
    paused: false,
    hasLooked: true,
    builtIn: true,
    builtInBotId: COS,
    ...over,
  };
}

function conversation(
  id: string,
  botIds: string[],
  summary: string,
  over: Partial<ConversationSummary> = {},
): ConversationSummary {
  return {
    id,
    name: botIds.join(", "),
    botIds,
    threadId: `${id}_t`,
    active: true,
    lastMessageAt: "2026-12-31T11:00:00Z",
    summary,
    opening: null,
    lastMessage: "Done.",
    lastMessageBotId: botIds[0] ?? null,
    createdAt: "2026-12-31T10:00:00Z",
    pinned: false,
    lastReadAt: null,
    canRename: true,
    task: false,
    work: [],
    ...over,
  };
}

/** listConversations' answer: the coordinator's morning run newest, as Riley's staging list had it. */
const CONVERSATIONS = [
  conversation(COS_CONVERSATION, [COS], "Chief of Staff morning check"),
  conversation("conv_cos_older", [COS], "An older check"),
  conversation("conv_news", [SALES], "Research the latest news in my industry"),
  conversation("conv_group", [SALES, COS], "Pipeline, with the checks", {
    shared: true,
  }),
];

const BOTS = [
  { id: COS, name: "Chief of Staff", hidden: false },
  { id: SALES, name: "Sales", hidden: false },
];

/** The Inbox's list: one entry the coordinator found, one Sales holds. */
function entry(id: string, bot: { id: string; name: string }): InboxEntry {
  return {
    id: `item:${id}`,
    kind: "item",
    sourceId: id,
    state: "being_handled",
    title: id,
    bots: [{ ...bot, avatarSeed: bot.id, role: "holder" }],
  } as unknown as InboxEntry;
}

/** What each list of the phone's new design shows, as its screen builds it from the rule. */
type Drawn = { ids: string[]; names: string[] };

function subthreads(record: ChiefOfStaff | null, redesign = true): Drawn {
  const shown = listedConversations(
    CONVERSATIONS,
    redesign,
    record,
    (one) => one.botIds,
  );
  return {
    ids: shown.map((one) => one.id),
    names: shown.map((one) => one.summary ?? ""),
  };
}

function bots(record: ChiefOfStaff | null, redesign = true): Drawn {
  const shown = listedBots(BOTS, redesign, coordinatorBotIds(record));
  return {
    ids: shown.map((one) => one.id),
    names: shown.map((one) => one.name),
  };
}

function inbox(record: ChiefOfStaff | null, redesign = true): Drawn {
  const ids = coordinatorBotIds(record);
  const from = (botId: string, name: string) =>
    redesign && ids.has(botId) ? "Checks across Bots" : name;
  const shown = [
    entry("find_cos", { id: COS, name: "Chief of Staff" }),
    entry("find_sales", { id: SALES, name: "Sales" }),
  ].map((one) => fromChecks(one, from));
  return {
    ids: shown.flatMap((one) => one.bots.map((bot) => bot.avatarSeed ?? "")),
    names: shown.flatMap((one) => one.bots.map((bot) => bot.name)),
  };
}

/**
 * Every list of the phone's new design that draws Bots or conversations: the file, the rule it reads, and what the
 * list draws from the server's answers.
 */
const LISTS: {
  list: string;
  file: string;
  reads: RegExp;
  draw?: (record: ChiefOfStaff | null, redesign?: boolean) => Drawn;
}[] = [
  {
    list: "Subthreads, search and Archived",
    file: "src/subthreads/list.tsx",
    reads: /useListedConversation\(/,
    draw: subthreads,
  },
  {
    list: "the Inbox's rows and their review",
    file: "src/inbox/use-inbox.ts",
    reads: /fromChecks\(/,
    draw: inbox,
  },
  {
    list: "the Bots tab",
    file: "src/personal-order/bots-screen.tsx",
    reads: /useListedBots\(/,
    draw: bots,
  },
  {
    list: "the Subthreads tab's title: whose subthreads",
    file: "app/(tabs)/(conversations)/index.tsx",
    // Its chooser is a Bot picker: every picker's rule, which reads the one rule.
    reads: /usePickableBots\(/,
    draw: bots,
  },
  {
    list: "Move to…",
    file: "app/move-subthread.tsx",
    reads: /useListedBots\(/,
  },
  {
    list: "Home's recipient",
    file: "app/home.tsx",
    reads: /usePickableBots\(/,
  },
  {
    list: "New chat's Bots",
    file: "app/new-conversation.tsx",
    reads: /usePickableBots\(/,
  },
  {
    list: "a chat's @ and Bot switcher",
    file: "app/conversation.tsx",
    reads: /usePickableBots\(/,
  },
  {
    list: "Add people and Bots",
    file: "src/shared-conversation/people-sheet.tsx",
    reads: /usePickableBots\(/,
  },
  {
    list: "every picker's rule",
    file: "src/use-pickable-bots.ts",
    reads: /useListedBots\(/,
  },
  {
    // Seen in real use: a finding's screen said "Raised by Chief of Staff", with its orb.
    list: "a finding's Raised by",
    file: "app/check-in-item.tsx",
    reads: /useListedConversation\(/,
  },
  {
    list: "the Bots a finding came from, and a Next step card's Bot",
    file: "src/check-ins.tsx",
    reads: /useListedConversation\(/,
  },
];

const MOBILE = join(import.meta.dir, "..");

describe("every list of the phone's new design leaves the coordinator out", () => {
  test.each(LISTS)("$list reads the one rule", ({ file, reads }) => {
    expect(readFileSync(join(MOBILE, file), "utf8")).toMatch(reads);
  });

  test.each(LISTS.filter((one) => one.draw))(
    "$list never draws the coordinator's Bot, name or conversation",
    ({ draw }) => {
      const drawn = draw?.(chief());
      expect(drawn?.names.join(" ")).not.toContain("Chief of Staff");
      expect(drawn?.ids).not.toContain(COS);
      expect(drawn?.ids).not.toContain(COS_CONVERSATION);
      expect(drawn?.ids.length).toBeGreaterThan(0);
    },
  );

  test("a finding's screen names no Bot until the design and the coordinator are in, so Chief of Staff never shows for a moment", () => {
    const screen = readFileSync(join(MOBILE, "app/check-in-item.tsx"), "utf8");
    expect(screen).toMatch(/names\.settled/);
    expect(screen).toMatch(/queries\.deployment\(\)/);
    // What it raised under the checks' name, with no Bot's orb.
    expect(screen).toMatch(/said\?\.checks/);
  });

  test("the subthreads keep what is the person's: their own, and one the coordinator shares with others", () => {
    expect(subthreads(chief()).ids).toEqual(["conv_news", "conv_group"]);
  });

  test("what the coordinator found is from Checks across Bots, with no orb of its Bot", () => {
    expect(inbox(chief()).names).toEqual(["Checks across Bots", "Sales"]);
    expect(inbox(chief()).ids).toEqual(["", SALES]);
  });

  test("today's design, a Bot the person chose, or no coordinator: nothing is left out", () => {
    expect(subthreads(chief(), false).ids).toHaveLength(4);
    expect(subthreads(null).ids).toHaveLength(4);
    const chosen = chief({
      botId: SALES,
      builtIn: false,
      conversationId: "conv_news",
    });
    // The Bot the person chose to run the checks stays theirs, with its conversation; OpenBot's kept Bot stays out.
    expect(coordinatorConversationId(chosen)).toBeNull();
    expect(subthreads(chosen).ids).toEqual(["conv_news", "conv_group"]);
    expect(
      showsConversation(
        { id: "conv_news", botIds: [SALES] },
        true,
        coordinatorBotIds(chosen),
        coordinatorConversationId(chosen),
      ),
    ).toBe(true);
  });
});
