import { expect, test } from "bun:test";
import type { BotOrder, BotOrderBot } from "@/lib/api/generated/model";
import {
  applyGroupMove,
  applyPlace,
  arranged,
  botMoveMessage,
  dropRequest,
  groupMoveMessage,
  groupMoveRequest,
  groupNameKey,
  groupNameTaken,
  groupStepRequest,
  moveRequest,
  railSignal,
  railSignalLabel,
  shownBots,
  stepRequest,
  withUnplaced,
} from "@/lib/sidebar-layout/rail-order";

/*
 * The Bot rail's order, per person, as the server keeps it: every gesture becomes one request naming
 * a neighbour, the rail shows the result at once, and each move is said for a screen reader.
 */

const names: Record<string, string> = {
  a: "Growth",
  b: "Sales",
  c: "Engineering",
  d: "Marketing",
  e: "Operations",
  f: "Success",
};
const nameOf = (id: string) => names[id] ?? id;
const bot = (botId: string, pinned = false): BotOrderBot => ({
  botId,
  pinned,
  placed: true,
});

// Growth pinned, then Sales, then the group Product team (Engineering, Marketing), then the rest.
const order: BotOrder = {
  entries: [
    { kind: "bot", bot: bot("a", true) },
    { kind: "bot", bot: bot("b") },
    {
      kind: "group",
      group: {
        id: "g1",
        name: "Product team",
        folded: false,
        bots: [bot("c"), bot("d")],
        createdAt: "2026-12-31T00:00:00Z",
        updatedAt: "2026-12-31T00:00:00Z",
      },
    },
    { kind: "bot", bot: bot("e") },
    { kind: "bot", bot: bot("f") },
  ],
};

test("Alt+Down names the next Bot; Alt+Up the one before; the ends ask nothing", () => {
  expect(stepRequest(order, "b", 1, true)).toEqual({
    after: { kind: "bot", id: "c" },
    groupId: "g1",
  });
  expect(stepRequest(order, "e", -1, true)).toEqual({
    before: { kind: "bot", id: "d" },
    groupId: "g1",
  });
  expect(stepRequest(order, "c", 1, true)).toEqual({
    after: { kind: "bot", id: "d" },
  });
  expect(stepRequest(order, "a", -1, true)).toBeNull();
  expect(stepRequest(order, "f", 1, true)).toBeNull();
});

test("a folded group's Bots are out of reach while names are shown, in reach while only orbs are", () => {
  const folded: BotOrder = {
    entries: order.entries.map((e) =>
      e.group ? { ...e, group: { ...e.group, folded: true } } : e,
    ),
  };
  expect(shownBots(folded, true)).toEqual(["a", "b", "e", "f"]);
  expect(shownBots(folded, false)).toEqual(arranged(folded));
});

test("a Bot already beside its target asks nothing", () => {
  expect(moveRequest(order, "a", "b", true)).toBeNull();
  expect(moveRequest(order, "b", "a", false)).toBeNull();
  expect(moveRequest(order, "a", "a", true)).toBeNull();
});

test("a move shows at once, keeps the pin seam's rule, and says where the Bot went", () => {
  // Among unpinned Bots: unpinned.
  const down = applyPlace(order, "a", { after: { kind: "bot", id: "e" } });
  expect(arranged(down)).toEqual(["b", "c", "d", "e", "a", "f"]);
  expect(down.entries[3]?.bot).toEqual({
    botId: "a",
    pinned: false,
    placed: true,
  });
  expect(botMoveMessage(order, down, "a", nameOf)).toBe(
    "Growth moved to position 5 of 6",
  );
  // On the seam (pinned above, unpinned below): keeps its pin, either way.
  const seam = applyPlace(order, "f", { after: { kind: "bot", id: "a" } });
  expect(seam.entries[1]?.bot?.pinned).toBe(false);
  // Above a pinned Bot at the top: pinned.
  const top = applyPlace(order, "f", { before: { kind: "bot", id: "a" } });
  expect(top.entries[0]?.bot?.pinned).toBe(true);
  // The request can say.
  const told = applyPlace(order, "a", {
    after: { kind: "bot", id: "b" },
    pinned: true,
  });
  expect(told.entries[1]?.bot?.pinned).toBe(true);
});

test("drops join a group, leave it to the end, or sort beside a Bot", () => {
  expect(dropRequest(order, "f", { kind: "join", group: "g1" })).toEqual({
    groupId: "g1",
  });
  expect(dropRequest(order, "c", { kind: "join", group: "g1" })).toBeNull();
  expect(dropRequest(order, "d", { kind: "exit" })).toEqual({
    groupId: null,
    before: null,
  });
  expect(dropRequest(order, "b", { kind: "exit" })).toBeNull();
  const joined = applyPlace(order, "f", { groupId: "g1" });
  expect(joined.entries[2]?.group?.bots.map((b) => b.botId)).toEqual([
    "c",
    "d",
    "f",
  ]);
  expect(botMoveMessage(order, joined, "f", nameOf)).toBe(
    "Success moved to Product team",
  );
  const left = applyPlace(order, "d", { groupId: null, before: null });
  expect(arranged(left).at(-1)).toBe("d");
  expect(botMoveMessage(order, left, "d", nameOf)).toBe(
    "Marketing removed from group",
  );
  // A group left empty goes.
  const empty = applyPlace(applyPlace(order, "c", { groupId: null }), "d", {
    groupId: null,
  });
  expect(empty.entries.some((e) => e.group)).toBe(false);
});

test("a group moves as one block among the top-level places, and says its new place", () => {
  const up = groupStepRequest(order, "g1", -1);
  expect(up).toEqual({ before: { kind: "bot", id: "b" } });
  if (!up) throw new Error("A group below a Bot can move up.");
  const moved = applyGroupMove(order, "g1", up);
  expect(moved.entries.map((e) => e.bot?.botId ?? e.group?.id)).toEqual([
    "a",
    "g1",
    "b",
    "e",
    "f",
  ]);
  expect(groupMoveMessage(moved, "g1")).toBe(
    "Product team moved to position 2 of 5",
  );
  expect(groupStepRequest(moved, "g1", 1)).toEqual({
    after: { kind: "bot", id: "b" },
  });
  const folded = applyGroupMove(order, "g1", { folded: true });
  expect(folded.entries[2]?.group?.folded).toBe(true);
});

test("a dropped group asks nothing when it lands where it already is", () => {
  expect(groupMoveRequest(order, "g1", { kind: "bot", id: "e" }, true)).toBe(
    null,
  );
  expect(groupMoveRequest(order, "g1", { kind: "bot", id: "b" }, false)).toBe(
    null,
  );
  expect(groupMoveRequest(order, "g1", { kind: "bot", id: "a" }, true)).toEqual(
    { before: { kind: "bot", id: "a" } },
  );
});

test("group names are unique as a person reads them", () => {
  expect(groupNameKey("  Product   Team ")).toBe("product team");
  expect(groupNameTaken(order, "product   TEAM")).toBe(true);
  expect(groupNameTaken(order, "product team", "g1")).toBe(false);
  expect(groupNameTaken(order, "Design")).toBe(false);
});

test("rail signals: something to answer beats unread; nothing is idle", () => {
  expect(railSignal(1, 3)).toBe("input");
  expect(railSignal(0, 2)).toBe("unread");
  expect(railSignal(0, 0)).toBe("idle");
  expect(railSignalLabel("input")).toBe("Needs your input");
  expect(railSignalLabel("unread")).toBe("Unread messages");
});

test("a Bot the order doesn't name yet goes where the server puts one nobody placed", () => {
  const unplaced = (botId: string, pinned = false): BotOrderBot => ({
    botId,
    pinned,
    placed: false,
  });
  // Growth pinned and placed, Old pinned and never placed; Sales and the group placed; Dusty never.
  const read: BotOrder = {
    entries: [
      { kind: "bot", bot: bot("a", true) },
      { kind: "bot", bot: unplaced("old", true) },
      ...order.entries.slice(1, 3),
      { kind: "bot", bot: unplaced("dusty") },
    ],
  };
  // Nothing new: the order as read.
  expect(withUnplaced(read, [{ botId: "b", pinned: false }])).toBe(read);
  // Two made, newest first, after what the person placed and ahead of Dusty; one assigned, pinned.
  const drawn = withUnplaced(read, [
    { botId: "n1", pinned: false, createdAt: "2026-12-31T10:00:00Z" },
    { botId: "n2", pinned: false, createdAt: "2026-12-31T11:00:00Z" },
    { botId: "given", pinned: true, createdAt: "2026-12-31T09:00:00Z" },
  ]);
  expect(arranged(drawn)).toEqual([
    "a",
    "given",
    "old",
    "b",
    "c",
    "d",
    "n2",
    "n1",
    "dusty",
  ]);
  // With every Bot placed: at the end, and at the end of the pinned run.
  expect(
    arranged(
      withUnplaced(order, [
        { botId: "n1", pinned: false },
        { botId: "p1", pinned: true },
      ]),
    ),
  ).toEqual(["a", "p1", "b", "c", "d", "e", "f", "n1"]);
});
