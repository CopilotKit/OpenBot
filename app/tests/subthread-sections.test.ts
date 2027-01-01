import { expect, test } from "bun:test";
import {
  driverParam,
  pinMoveRequest,
  pinPositionMessage,
  reorderShown,
  type SubthreadRow,
  sortPins,
  subthreadSections,
} from "@/lib/sidebar-layout/subthread-sections";

/*
 * A Bot's list: Pinned, For review, Subthreads, each row once, archived rows nowhere. The driver
 * filter works across all three, and pins keep the person's own order across every Bot.
 */

const row = (
  id: string,
  updatedAt: number,
  extra: Partial<SubthreadRow> = {},
): SubthreadRow => ({
  id,
  updatedAt,
  pinned: false,
  archived: false,
  driver: "person",
  ...extra,
});

const rows: SubthreadRow[] = [
  row("p1", 10, { pinned: true, pinRank: "a0" }),
  row("p2", 50, { pinned: true, pinRank: "Zz", attention: "approval" }),
  row("r-input", 40, { attention: "input" }),
  row("r-approval", 20, { attention: "approval" }),
  row("r-dismissed", 60, { attention: "input", dismissed: true }),
  row("r-later", 70, { attention: "approval", later: true }),
  row("bot-led", 80, { driver: "bot" }),
  row("old", 5),
  row("archived", 99, { archived: true, pinned: true, pinRank: "A" }),
];

test("each row once: pinned wins over review; review by what is asked, then newest; the rest newest first", () => {
  const s = subthreadSections(rows, "all");
  // Ranks compare as bytes: "Zz" sorts before "a0".
  expect(s.pinned.map((r) => r.id)).toEqual(["p2", "p1"]);
  expect(s.review.map((r) => r.id)).toEqual(["r-approval", "r-input"]);
  expect(s.rest.map((r) => r.id)).toEqual([
    "bot-led",
    "r-later",
    "r-dismissed",
    "old",
  ]);
});

test("the driver filter applies to all three sections, and asks the server for the same", () => {
  const mine = subthreadSections(rows, "you");
  expect(mine.rest.map((r) => r.id)).not.toContain("bot-led");
  const bots = subthreadSections(rows, "bot");
  expect(
    [...bots.pinned, ...bots.review, ...bots.rest].map((r) => r.id),
  ).toEqual(["bot-led"]);
  expect(driverParam("you")).toBe("person");
  expect(driverParam("bot")).toBe("bot");
  expect(driverParam("all")).toBeUndefined();
  // A driver the app doesn't know yet is the person's, as absent is.
  expect(
    subthreadSections([row("x", 1, { driver: "team" })], "you").rest,
  ).toHaveLength(1);
  // A shared conversation is the people's in it: under "You're driving", whatever its driver says.
  const shared = [row("shared", 1, { shared: true, driver: "bot" })];
  expect(subthreadSections(shared, "you").rest).toHaveLength(1);
  expect(subthreadSections(shared, "bot").rest).toHaveLength(0);
});

test("a pin with no place yet goes after the placed ones, newest first", () => {
  expect(
    sortPins([
      row("new-a", 5, { pinned: true, pinRank: null }),
      row("p1", 1, { pinned: true, pinRank: "m" }),
      row("new-b", 9, { pinned: true }),
    ]).map((r) => r.id),
  ).toEqual(["p1", "new-b", "new-a"]);
});

test("moving a pin names its shown neighbour, so other Bots' pins keep their places", () => {
  const shown = ["a1", "a2", "a3"];
  expect(pinMoveRequest(shown, "a3", 0)).toEqual({ before: "a1" });
  expect(pinMoveRequest(shown, "a1", 2)).toEqual({ after: "a3" });
  expect(pinMoveRequest(shown, "a1", 1)).toEqual({ after: "a2" });
  expect(pinMoveRequest(shown, "a1", 0)).toBeNull();
  expect(pinMoveRequest(shown, "a1", 5)).toBeNull();
  expect(reorderShown(shown, "a3", 0)).toEqual(["a3", "a1", "a2"]);
  expect(pinPositionMessage("Weekly funnel report", 0, 3)).toBe(
    "Weekly funnel report, pinned position 1 of 3",
  );
});
