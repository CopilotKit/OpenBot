import { expect, test } from "bun:test";
import {
  driverParam,
  listEmptyState,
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
  // The Bot's own, and what waits on the person whoever drives it; never what was dismissed or
  // put off for Later.
  expect({
    pinned: bots.pinned.map((r) => r.id),
    review: bots.review.map((r) => r.id),
    rest: bots.rest.map((r) => r.id),
  }).toEqual({
    pinned: ["p2"],
    review: ["r-approval", "r-input"],
    rest: ["bot-led"],
  });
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

/*
 * FOUND ON STAGING (1.5, 258): a task a Bot handed out asked the person which day; Inbox counted it,
 * and You're driving, the list's default, showed it nowhere, For review included. "A filter controls
 * discovery. It ... cannot suppress a Bot's explicit requests."
 */
test("work a Bot drives that waits on the person is in For review under every filter, until it is dismissed or put off", () => {
  const asks = row("doors", 30, { driver: "bot", attention: "input" });
  const quiet = row("venues", 20, { driver: "bot" });
  for (const filter of ["you", "bot", "all"] as const) {
    const s = subthreadSections([asks, quiet], filter);
    expect({ filter, review: s.review.map((r) => r.id) }).toEqual({
      filter,
      review: ["doors"],
    });
  }
  expect(subthreadSections([asks, quiet], "you").rest).toHaveLength(0);
  // Pinned, it stays in Pinned under every filter while it waits.
  const pinned = { ...asks, pinned: true };
  expect(subthreadSections([pinned], "you").pinned).toHaveLength(1);
  // Dismissed from review, or saved for Later, it waits no longer: the driver decides again.
  for (const done of [{ dismissed: true }, { later: true }]) {
    const s = subthreadSections([{ ...asks, ...done }], "you");
    expect([...s.pinned, ...s.review, ...s.rest]).toHaveLength(0);
    expect(subthreadSections([{ ...asks, ...done }], "bot").rest).toHaveLength(
      1,
    );
  }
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

/*
 * FOUND ON STAGING (1.5, 293): one account's list of subthreads, as the server sent it to both a phone
 * and a computer (13 rows under You're driving: 8 asking for a reply, 4 of those driven by a Bot,
 * and 5 the person drives). The computer listed 8 for review and 5 subthreads; the phone drew the 8
 * and nothing under Subthreads. Both draw from this one rule, so what it gives is what each shows.
 */
const staging293: SubthreadRow[] = [
  ...["person", "bot", "person", "bot", "person", "bot", "person", "bot"].map(
    (driver, i) =>
      row(`ask-${i}`, 100 - i, {
        driver: driver as "person" | "bot",
        attention: "input",
      }),
  ),
  ...[0, 1, 2, 3, 4].map((i) => row(`mine-${i}`, 50 - i)),
];

test("the list of subthreads the server sent gives the same sections to a phone and a computer", () => {
  const sections = subthreadSections(staging293, "you");
  expect(sections.review).toHaveLength(8);
  expect(sections.rest.map((r) => r.id)).toEqual([
    "mine-0",
    "mine-1",
    "mine-2",
    "mine-3",
    "mine-4",
  ]);
  // Drawn: no empty state, whatever the surface.
  const shown =
    sections.pinned.length + sections.review.length + sections.rest.length;
  expect(
    listEmptyState({
      shown,
      filter: "you",
      counts: { you: 13, bot: 6, all: 13 },
      home: true,
    }),
  ).toEqual({ kind: "none" });
});

test("a filter that leaves nothing says so, with a way to what it hides; a list with nothing says so", () => {
  // Bots drive every subthread, and none waits on the person: You're driving shows nothing.
  const botsOnly = [
    row("b1", 3, { driver: "bot" }),
    row("b2", 2, { driver: "bot" }),
  ];
  const mine = subthreadSections(botsOnly, "you");
  const drawn = mine.pinned.length + mine.review.length + mine.rest.length;
  expect(drawn).toBe(0);
  expect(
    listEmptyState({
      shown: drawn,
      filter: "you",
      counts: { you: 0, bot: 2, all: 2 },
      home: true,
    }),
  ).toEqual({
    kind: "filtered",
    words: "Subthreads you start or take over appear here.",
    show: { filter: "bot", count: 2, label: "Show 2 driven by Bots" },
  });
  expect(
    listEmptyState({
      shown: 0,
      filter: "bot",
      counts: { you: 5, bot: 0, all: 5 },
      home: false,
    }),
  ).toEqual({
    kind: "filtered",
    words: "No Bot is driving a subthread here.",
    show: { filter: "you", count: 5, label: "Show 5 you're driving" },
  });
  // Counts not known yet: the words, and no count made up.
  expect(
    listEmptyState({ shown: 0, filter: "you", counts: null, home: true }),
  ).toEqual({
    kind: "filtered",
    words: "Subthreads you start or take over appear here.",
    show: null,
  });
  // Nothing at all, whoever drives it: the scope's empty list.
  expect(
    listEmptyState({
      shown: 0,
      filter: "you",
      counts: { you: 0, bot: 0, all: 0 },
      home: true,
    }),
  ).toEqual({ kind: "empty", words: "No subthreads yet." });
  expect(
    listEmptyState({
      shown: 0,
      filter: "bot",
      counts: { you: 0, bot: 0, all: 0 },
      home: false,
    }),
  ).toEqual({
    kind: "empty",
    words: "Subthreads you start or take over appear here.",
  });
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
