/**
 * The Bots tab's own order in the new design: what the person drags, picks from a row's menu or types in the group
 * sheet turns into the move the server is asked for, and the list drawn while it answers is the one the server's rules
 * give. Held on orders shaped like real ones: starter Bots and generated ids, pinned and assigned Bots, groups named
 * the way people name them, folded and not.
 */
import { describe, expect, test } from "bun:test";
import type {
  BotGroup,
  BotOrder,
  BotOrderBot,
} from "../src/api/generated/model";
import {
  gapAt,
  gapShift,
  type RailSlot,
  railEdgeScroll,
  railLocate,
  settleShift,
  slot,
  type UnitSlot,
  unitShift,
  unitTarget,
} from "../src/personal-order/drag-maths";
import {
  applyGroupRemove,
  applyPlace,
  arranged,
  dropRequest,
  groupNameProblem,
  groupOf,
  membershipNote,
  membershipRequests,
  orderFromBots,
  orderRows,
  pinRequest,
  readOrder,
  stepRequest,
  TOP,
} from "../src/personal-order/rail-order";

const RESEARCH = "agent_0c5f1f8e-6c2a-4a2b-9d7e-1f2a3b4c5d6e";
const WRITER = "agent_9b0e2d44-11aa-4c3b-8e7f-abcdefabcdef";
const SALES = "agent_5d1c7e20-3f4b-4c8a-9e21-0a1b2c3d4e5f";
const SUPPORT = "agent_77aa0b13-9c2d-4e5f-8a6b-7c8d9e0f1a2b";
const LEGAL = "agent_3e9f4a51-2b6c-4d7e-8f90-a1b2c3d4e5f6";

const bot = (botId: string, pinned = false): BotOrderBot => ({
  botId,
  pinned,
  placed: true,
});

/** A person's order: two pinned Bots, a group of two, a folded group of one, a loose Bot. */
function sample(): BotOrder {
  return {
    entries: [
      { kind: "bot", bot: bot("general-assistant", true) },
      { kind: "bot", bot: bot(RESEARCH, true) },
      {
        kind: "group",
        group: {
          id: "grp_product",
          name: "Product team",
          folded: false,
          bots: [bot(WRITER), bot(SALES)],
          createdAt: "2026-12-20T09:00:00Z",
          updatedAt: "2026-12-20T09:00:00Z",
        },
      },
      {
        kind: "group",
        group: {
          id: "grp_legal",
          name: "Légal & compliance",
          folded: true,
          bots: [bot(LEGAL)],
          createdAt: "2026-12-21T09:00:00Z",
          updatedAt: "2026-12-21T09:00:00Z",
        },
      },
      { kind: "bot", bot: bot(SUPPORT) },
    ],
  };
}
const EVERY = ["general-assistant", RESEARCH, WRITER, SALES, LEGAL, SUPPORT];
/** The sample's group at entry `i`. */
function groupAt(i: number): BotGroup {
  const group = sample().entries[i]?.group;
  if (!group) throw new Error(`no group at ${i}`);
  return group;
}

describe("reading the server's order", () => {
  test("a newer or muddled answer never draws a Bot twice, a blank or doubled group, or an empty heading", () => {
    const read = readOrder({
      entries: [
        { kind: "bot", bot: { botId: RESEARCH } as BotOrderBot },
        { kind: "folder", bot: bot("agent_from-the-future") },
        {
          kind: "group",
          group: {
            ...groupAt(2),
            bots: [bot(WRITER), bot(RESEARCH)],
          },
        },
        {
          kind: "group",
          group: {
            ...groupAt(2),
            id: "grp_again",
            name: " product   TEAM ",
            bots: [bot(SALES)],
          },
        },
        {
          kind: "group",
          group: {
            ...groupAt(3),
            name: "   ",
            bots: [bot(LEGAL)],
          },
        },
        {
          kind: "group",
          group: {
            ...groupAt(3),
            id: "grp_empty",
            name: "Empty",
            bots: [],
          },
        },
      ],
    });
    expect(arranged(read)).toEqual([RESEARCH, WRITER, SALES, LEGAL]);
    expect(read.entries.map((e) => e.kind)).toEqual([
      "bot",
      "group",
      "bot",
      "bot",
    ]);
    expect(read.entries[0]?.bot).toEqual({
      botId: RESEARCH,
      pinned: false,
      placed: false,
    });
    expect(read.entries[1]?.group?.folded).toBe(false);
  });

  test("an older server's order is today's: pinned and assigned first, then newest, nothing grouped", () => {
    const order = orderFromBots([
      {
        id: "old",
        pinned: false,
        assignedToMe: false,
        createdAt: "2026-01-01T00:00:00Z",
      },
      {
        id: "assigned",
        pinned: false,
        assignedToMe: true,
        createdAt: "2025-01-01T00:00:00Z",
      },
      {
        id: "new",
        pinned: false,
        assignedToMe: false,
        createdAt: "2026-12-30T00:00:00Z",
      },
    ] as never);
    expect(arranged(order)[0]).toBe("assigned");
    expect(order.entries.every((e) => e.kind === "bot")).toBe(true);
    expect(order.entries[0]?.bot?.pinned).toBe(true);
  });
});

describe("the rows the tab draws", () => {
  test("headings, their Bots unless folded, a rule after a group, and a Bot just made at the end", () => {
    const rows = orderRows(sample(), [
      ...EVERY.filter((id) => id !== SALES),
      "agent_just-made",
    ]);
    expect(
      rows.map((r) =>
        r.kind === "heading" ? `#${r.group.name}:${r.count}` : r.botId,
      ),
    ).toEqual([
      "general-assistant",
      RESEARCH,
      "#Product team:1",
      WRITER,
      "#Légal & compliance:1",
      SUPPORT,
      "agent_just-made",
    ]);
    const support = rows.find((r) => r.kind === "bot" && r.botId === SUPPORT);
    expect(support?.kind === "bot" && support.afterGroup).toBe(true);
    const heading = rows.find((r) => r.kind === "heading");
    expect(heading?.kind === "heading" && heading.first).toBe(false);
  });
});

describe("the row menu", () => {
  test("Pin puts the Bot right after the last pinned one; an assigned Bot can't be unpinned", () => {
    expect(pinRequest(sample(), SUPPORT, true)).toEqual({
      pinned: true,
      after: { kind: "bot", id: RESEARCH },
    });
    expect(pinRequest(sample(), RESEARCH, false, true)).toBeNull();
    expect(pinRequest(sample(), RESEARCH, true)).toBeNull();
    const shown = applyPlace(
      sample(),
      SUPPORT,
      pinRequest(sample(), SUPPORT, true)!,
    );
    expect(arranged(shown).slice(0, 3)).toEqual([
      "general-assistant",
      RESEARCH,
      SUPPORT,
    ]);
  });

  test("Move up and down step over a folded group's Bots, which are out of sight", () => {
    const down = stepRequest(sample(), SALES, 1, true);
    expect(down).toEqual({
      after: { kind: "bot", id: SUPPORT },
      groupId: null,
    });
    const shown = applyPlace(sample(), SALES, down!);
    expect(groupOf(shown, SALES)).toBeUndefined();
    expect(arranged(shown).at(-1)).toBe(SALES);
  });
});

describe("the group sheet", () => {
  test("a name is refused when blank, too long, or one the person already has however it is typed", () => {
    expect(groupNameProblem(sample(), "   ")).toBe("");
    expect(groupNameProblem(sample(), "Ｐroduct  team")).toBe(
      "You already have a group with this name.",
    );
    expect(
      groupNameProblem(sample(), "PRODUCT TEAM", "grp_product"),
    ).toBeNull();
    expect(groupNameProblem(sample(), "🚀".repeat(48))).toBeNull();
    expect(groupNameProblem(sample(), "🚀".repeat(49))).toBe(
      "Use 48 characters or fewer.",
    );
  });

  test("saving members moves the chosen in and frees the rest right after the group", () => {
    let order = sample();
    for (const move of membershipRequests(order, "grp_product", [
      SALES,
      SUPPORT,
    ]))
      order = applyPlace(order, move.botId, move.request);
    expect(groupOf(order, WRITER)).toBeUndefined();
    expect(groupOf(order, SUPPORT)?.id).toBe("grp_product");
    const flat = arranged(order);
    expect(flat.indexOf(WRITER)).toBe(flat.indexOf(SUPPORT) + 1);
    expect(membershipNote(sample(), LEGAL, "grp_product", true)).toBe(
      "Moves from Légal & compliance",
    );
  });

  test("removing a group keeps every Bot where the group stood, pins and all", () => {
    const order = applyGroupRemove(sample(), "grp_product");
    expect(arranged(order)).toEqual(arranged(sample()));
    expect(order.entries.filter((e) => e.kind === "group")).toHaveLength(1);
  });
});

describe("a drag", () => {
  /** The rows as laid out on a phone: Bots 70 tall, headings 44 with 6 above, a loose Bot after a group 13 lower. */
  function laidOut(): RailSlot[] {
    const rows = orderRows(sample(), EVERY);
    let y = 0;
    return rows.map((row, i) => {
      if (row.kind === "heading") {
        y += row.first ? 0 : 6;
        const s = { ...slot(y, 44), i, group: row.group.id, section: "other" };
        y += 44;
        return s;
      }
      y += row.afterGroup ? 13 : 0;
      const s = {
        ...slot(y, 70),
        i,
        bot: row.botId,
        section: row.section === TOP ? "other" : row.section,
      };
      y += 70;
      return s;
    });
  }

  test("held over a Bot it sorts, over a heading it joins, below the last row it leaves its group", () => {
    const slots = laidOut();
    const start = slots[0] as RailSlot;
    const endY = (slots.at(-1) as RailSlot).bottom;
    const options = { phone: true, sortOnly: true, endY };
    const intoGroup = railLocate(
      slots,
      start,
      (slots[3] as RailSlot).mid + 20,
      options,
    );
    expect(intoGroup).toMatchObject({ kind: "sort", before: false });
    expect(
      dropRequest(sample(), "general-assistant", {
        kind: "sort",
        target: (intoGroup as { item: RailSlot }).item.bot as string,
        before: false,
      }),
    ).toEqual({ after: { kind: "bot", id: WRITER }, groupId: "grp_product" });
    expect(
      railLocate(slots, start, (slots[5] as RailSlot).mid, options),
    ).toMatchObject({
      kind: "join",
      group: "grp_legal",
    });
    // Below the last row, a Bot from a group goes after it, at the top level: out of its group.
    const writer = slots[3] as RailSlot;
    const below = railLocate(slots, writer, endY + 30, options);
    expect(below).toMatchObject({
      kind: "sort",
      before: false,
      item: { bot: SUPPORT },
    });
    expect(
      dropRequest(sample(), WRITER, {
        kind: "sort",
        target: SUPPORT,
        before: false,
      }),
    ).toEqual({
      after: { kind: "bot", id: SUPPORT },
      groupId: null,
    });
    // Where the list ends in a group, below it is the end of the list, outside every group.
    const endsInGroup = slots.slice(0, 6);
    const groupEnd = (endsInGroup.at(-1) as RailSlot).bottom;
    expect(
      railLocate(endsInGroup, writer, groupEnd + 30, {
        ...options,
        endY: groupEnd,
      }),
    ).toMatchObject({ kind: "sort", outside: true });
    expect(railLocate(slots, start, start.mid + 3, options)).toBeUndefined();
  });

  test("the neighbours part around one gap, and on release each row lands on its new slot", () => {
    const slots = laidOut();
    const gap = gapAt(
      { kind: "sort", item: slots[3] as RailSlot, before: false },
      slots.length,
    );
    expect(gap).toBe(4);
    expect([1, 2, 3, 4, 5, 6].map((i) => gapShift(i, 0, gap))).toEqual([
      -17 * 0.19,
      -17 * 0.52,
      -17,
      17,
      17 * 0.52,
      17 * 0.19,
    ]);
    expect(gapShift(0, 0, gap)).toBe(0);
    const lifted = settleShift(0, 0, gap, slots);
    expect((slots[0] as RailSlot).y + lifted + 70).toBe(
      (slots[3] as RailSlot).bottom,
    );
    expect(settleShift(1, 0, gap, slots)).toBe(-70);
    expect(settleShift(4, 0, gap, slots)).toBe(0);
  });

  test("a group moves past whole places, and lands where they made room", () => {
    const units: UnitSlot[] = [
      { ...slot(0, 70), i: 0, first: 0, last: 0 },
      { ...slot(70, 184), i: 1, first: 1, last: 3 },
      { ...slot(260, 70), i: 2, first: 4, last: 4 },
    ];
    expect(unitTarget(units, 1, 120)).toBeNull();
    expect(unitTarget(units, 1, 330)).toBe(3);
    expect(unitShift(1, 1, 3, units)).toBe(330 - 254);
    expect(unitShift(2, 1, 3, units)).toBe(-184);
    expect(unitTarget(units, 1, 10)).toBe(0);
    expect(unitShift(0, 1, 0, units)).toBe(184);
  });

  test("near an edge the list scrolls at least a whole point, faster the deeper in", () => {
    const view = { top: 100, bottom: 800 };
    expect(railEdgeScroll(400, view, 16)).toBe(0);
    expect(railEdgeScroll(110, view, 16)).toBeLessThan(0);
    expect(railEdgeScroll(790, view, 16)).toBeGreaterThanOrEqual(1);
    expect(Math.abs(railEdgeScroll(102, view, 16))).toBeGreaterThan(
      Math.abs(railEdgeScroll(130, view, 16)),
    );
  });
});
