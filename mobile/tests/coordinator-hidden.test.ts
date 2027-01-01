/**
 * In the new design the Chief of Staff is Checks across Bots, a background check whose findings land in the Inbox, so
 * its Bot is in none of the person's lists: the Bots tab (the phone's rail), Home's recipient. It is hidden, never
 * deleted, and today's design lists it as before. Setup is offered only inside the setting, never on Home or in the
 * Inbox. Held on what the server really answers: getChiefOfStaff's record beside listBots' Bots and the person's order.
 */
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { BotOrder, ChiefOfStaff } from "../src/api/generated/model";
import { checksPart } from "../src/checks-words";
import { coordinatorBotIds, listedBots } from "../src/coordinator";
import { orderRows } from "../src/personal-order/rail-order";

// It reads a directory tree: 5x its slowest test, at least 15 s, not bun's default 5 s (scripts/test-timeouts.ts).
setDefaultTimeout(15_000);

const CHIEF = "agent_1f0c9a7e-5b2d-4e8f-9a1b-2c3d4e5f6a7b";
const RESEARCH = "agent_0c5f1f8e-6c2a-4a2b-9d7e-1f2a3b4c5d6e";
const WRITER = "agent_9b0e2d44-11aa-4c3b-8e7f-abcdefabcdef";
const ARCHIVED = "agent_77aa0b13-9c2d-4e5f-8a6b-7c8d9e0f1a2b";

/** getChiefOfStaff's record for a person whose coordinator is OpenBot's own Bot. */
function chief(over: Partial<ChiefOfStaff> = {}): ChiefOfStaff {
  return {
    botId: CHIEF,
    name: "Chief of Staff",
    conversationId: "conv_3a1b",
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
    builtInBotId: CHIEF,
    ...over,
  };
}

/** listBots' answer: the coordinator's Bot beside the person's own, one of them hidden by the person. */
const BOTS = [
  { id: "general-assistant", name: "General Assistant", hidden: false },
  { id: CHIEF, name: "Chief of Staff", hidden: false },
  { id: RESEARCH, name: "Research", hidden: false },
  { id: WRITER, name: "Writer", hidden: false },
  { id: ARCHIVED, name: "Old helper", hidden: true },
];

/** The person's order as the server keeps it: the coordinator pinned at the top, from before the new design. */
const ORDER: BotOrder = {
  entries: [
    { kind: "bot", bot: { botId: CHIEF, pinned: true, placed: true } },
    {
      kind: "bot",
      bot: { botId: "general-assistant", pinned: true, placed: true },
    },
    {
      kind: "group",
      group: {
        id: "grp_work",
        name: "Work",
        folded: false,
        bots: [
          { botId: RESEARCH, pinned: false, placed: true },
          { botId: WRITER, pinned: false, placed: true },
        ],
        createdAt: "2026-12-20T09:00:00Z",
        updatedAt: "2026-12-20T09:00:00Z",
      },
    },
  ],
};

/** The Bot ids the Bots tab draws, as its screen builds them. */
function railIds(redesign: boolean, record: ChiefOfStaff | null): string[] {
  const listed = listedBots(BOTS, redesign, coordinatorBotIds(record));
  return orderRows(
    ORDER,
    listed.map((bot) => bot.id),
  ).flatMap((row) => (row.kind === "bot" ? [row.botId] : []));
}

describe("the coordinator's Bot in the person's lists", () => {
  test("the new design's rail and lists leave it out, pinned or not", () => {
    expect(railIds(true, chief())).toEqual([
      "general-assistant",
      RESEARCH,
      WRITER,
    ]);
    expect(
      listedBots(BOTS, true, coordinatorBotIds(chief())).map((b) => b.id),
    ).not.toContain(CHIEF);
  });

  test("today's design lists it as before", () => {
    expect(railIds(false, chief())).toEqual([
      CHIEF,
      "general-assistant",
      RESEARCH,
      WRITER,
    ]);
  });

  test("a Bot of the person's own that runs the checks stays theirs; OpenBot's own kept Bot stays out", () => {
    const record = chief({ botId: RESEARCH, builtIn: false });
    expect(railIds(true, record)).toEqual([
      "general-assistant",
      RESEARCH,
      WRITER,
    ]);
  });

  test("a person with no coordinator, or an OpenBot from before it, loses nothing", () => {
    expect(railIds(true, null)).toEqual([
      CHIEF,
      "general-assistant",
      RESEARCH,
      WRITER,
    ]);
    const older = chief();
    delete older.builtIn;
    delete older.builtInBotId;
    expect(railIds(true, older)).not.toContain(CHIEF);
  });
});

const MOBILE = join(import.meta.dir, "..");
const read = (path: string) => readFileSync(join(MOBILE, path), "utf8");

function sources(dir: string): string[] {
  return readdirSync(join(MOBILE, dir)).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(join(MOBILE, path)).isDirectory()) return sources(path);
    return /\.tsx?$/.test(name) ? [path] : [];
  });
}

describe("one rule every new-design list reads", () => {
  // The new design's lists of the person's Bots. A new one joins here, and reads the rule too.
  const LISTS = ["src/personal-order/bots-screen.tsx", "app/home.tsx"];

  test.each(LISTS)(
    "%s reads the one rule, and filters no Bots itself",
    (path) => {
      const source = read(path);
      // Directly, or through every picker's rule, which reads it (src/use-pickable-bots.ts).
      expect(source).toMatch(/\buse(Listed|Pickable)Bots\(/);
      expect(source).not.toMatch(/\.filter\(\s*\(bot\)\s*=>\s*!bot\.hidden/);
    },
  );

  test("every picker's rule reads the one list rule", () => {
    expect(read("src/use-pickable-bots.ts")).toContain("useListedBots(");
  });
});

describe("Checks across Bots opens each part from its summary row", () => {
  test("a link opens the part it names, and anything else the summary", () => {
    expect(checksPart("bots")).toBe("bots");
    expect(checksPart("held")).toBe("held");
    expect(checksPart(undefined)).toBeNull();
    expect(checksPart("which-bot")).toBeNull();
    expect(checksPart("toString")).toBeNull();
  });
});

describe("setup is offered only inside Checks across Bots", () => {
  const PLACES = [
    ...sources("src/inbox"),
    ...sources("src/home"),
    "app/home.tsx",
  ];

  test.each(PLACES)(
    "%s offers no setup and no way to the coordinator",
    (path) => {
      const source = read(path);
      expect(source).not.toMatch(
        /setUpChiefOfStaff|chief-of-staff|chiefOfStaff\(\)|\.setUp\b/,
      );
    },
  );
});
