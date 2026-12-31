/**
 * Inbox's rules (src/inbox/inbox-model.ts) on entries shaped as the server sends them: where each goes, the count For
 * review shows, which row a link names (every kind, not only approvals and items: Tasks missed a task's row), how the
 * search for it ends, and days read in the person's zone, never the phone's.
 */
import { describe, expect, test } from "bun:test";
import {
  bySpeed,
  canDismiss,
  dayLabel,
  entriesIn,
  forReviewCount,
  historyGroups,
  type InboxEntry,
  isTarget,
  placeOf,
  requestFor,
  reviewVerb,
  rowMeta,
  searchTarget,
  tabTotal,
} from "../src/inbox/inbox-model";
import { unbreakable } from "../src/shared-copy/tool-name";

const entry = (over: Partial<InboxEntry> & { id: string }): InboxEntry => ({
  kind: "item",
  sourceId: over.id.split(":")[1] ?? over.id,
  state: "needs_you",
  speed: "today",
  rank: 1,
  title: "Something",
  detail: null,
  ask: "",
  bots: [{ id: "ada", name: "Ada", avatarSeed: null, role: "holder" }],
  taskId: null,
  conversationId: null,
  raisedAt: "2026-12-31T15:51:00.000Z",
  updatedAt: "2026-12-31T15:51:00.000Z",
  doneAt: null,
  ...over,
});

describe("where an entry goes", () => {
  test("by its state, Later under For review, dismissed nowhere, an unknown state for review", () => {
    expect(placeOf(entry({ id: "item:a" }))).toBe("review");
    expect(
      placeOf(entry({ id: "item:a", later: { at: "2026-12-31T16:00:00Z" } })),
    ).toBe("later");
    expect(placeOf(entry({ id: "task:a", state: "being_handled" }))).toBe(
      "progress",
    );
    expect(placeOf(entry({ id: "task:a", state: "done" }))).toBe("done");
    expect(placeOf(entry({ id: "item:a", state: "dismissed" }))).toBeNull();
    expect(placeOf(entry({ id: "x:a", state: "something_new" }))).toBe(
      "review",
    );
  });

  test("in the server's rank, ties in the order it sent them; Now first under For review", () => {
    const list = [
      entry({ id: "item:c", rank: 3 }),
      entry({ id: "item:a", rank: 1, speed: "now" }),
      entry({ id: "item:b1", rank: 2 }),
      entry({ id: "item:b2", rank: 2 }),
    ];
    expect(entriesIn(list, "review").map((one) => one.id)).toEqual([
      "item:a",
      "item:b1",
      "item:b2",
      "item:c",
    ]);
    expect(
      bySpeed(entriesIn(list, "review")).map((group) => group.speed),
    ).toEqual(["now", "today"]);
  });
});

describe("the count For review shows", () => {
  test("the server's whole-list count less Later, past the pages read", () => {
    expect(forReviewCount({ needsYou: 250, later: 4 }, [])).toBe(246);
    expect(
      tabTotal("progress", { needsYou: 1, beingHandled: 3, done: 2 }),
    ).toBe(3);
  });
  test("what the phone holds, where the server gives no count", () => {
    expect(
      forReviewCount(undefined, [
        entry({ id: "item:a" }),
        entry({ id: "task:b", state: "done" }),
      ]),
    ).toBe(1);
    expect(tabTotal("done", null)).toBeNull();
  });
});

describe("the row a link names", () => {
  const rows = [
    entry({ id: "approval:ap1", kind: "approval", sourceId: "ap1" }),
    entry({ id: "question:q1", kind: "question", sourceId: "q1" }),
    entry({ id: "item:i1" }),
    entry({ id: "task:t1", kind: "task", sourceId: "t1", taskId: "t1" }),
    entry({ id: "card:thread:call", kind: "card", sourceId: "thread:call" }),
  ];
  test("every kind: approval and question by requestId, item, task and card by itemId, any by its entry id", () => {
    expect(
      rows
        .filter((one) => isTarget(one, { requestId: "ap1" }))
        .map((one) => one.id),
    ).toEqual(["approval:ap1"]);
    expect(
      rows
        .filter((one) => isTarget(one, { requestId: "q1" }))
        .map((one) => one.id),
    ).toEqual(["question:q1"]);
    expect(
      rows
        .filter((one) => isTarget(one, { itemId: "i1" }))
        .map((one) => one.id),
    ).toEqual(["item:i1"]);
    expect(
      rows
        .filter((one) => isTarget(one, { itemId: "t1" }))
        .map((one) => one.id),
    ).toEqual(["task:t1"]);
    expect(
      rows
        .filter((one) => isTarget(one, { itemId: "thread:call" }))
        .map((one) => one.id),
    ).toEqual(["card:thread:call"]);
    expect(
      rows
        .filter((one) => isTarget(one, { entryId: "task:t1" }))
        .map((one) => one.id),
    ).toEqual(["task:t1"]);
    expect(rows.filter((one) => isTarget(one, {}))).toEqual([]);
  });

  test("missing from the first page while more remain: still looking, never gone", () => {
    expect(
      searchTarget(rows, { itemId: "far" }, { more: true, failed: false }),
    ).toEqual({ state: "searching" });
    expect(
      searchTarget(rows, { itemId: "far" }, { more: false, failed: false }),
    ).toEqual({
      state: "unavailable",
      reason: "gone",
    });
    expect(
      searchTarget(rows, { itemId: "far" }, { more: true, failed: true }),
    ).toEqual({
      state: "unavailable",
      reason: "failed",
    });
    expect(
      searchTarget(rows, { itemId: "t1" }, { more: true, failed: false }).state,
    ).toBe("found");
    expect(searchTarget(rows, {}, { more: true, failed: false })).toEqual({
      state: "none",
    });
  });
});

describe("days and times, in the person's zone", () => {
  const day = { date: "2026-12-31", timeZone: "America/New_York" };
  test("a row says its Bot and the time in the person's zone, whatever the phone's", () => {
    // 15:51 UTC is 10:51 AM in New York, held together so it never breaks before AM.
    expect(rowMeta(entry({ id: "item:a" }), day)).toBe(
      `Ada · ${unbreakable("10:51 AM")}`,
    );
  });
  test("one raised on another day says the day", () => {
    expect(
      rowMeta(
        entry({ id: "item:a", raisedAt: "2026-12-30T15:51:00.000Z" }),
        day,
      ),
    ).toBe("Ada · Yesterday");
    // 02:00 UTC on the 31st is still the 30th in New York.
    expect(
      rowMeta(
        entry({ id: "item:a", raisedAt: "2026-12-31T02:00:00.000Z" }),
        day,
      ),
    ).toBe("Ada · Yesterday");
  });
  test("Today, Yesterday, then the date, the year only when another", () => {
    expect(dayLabel("2026-12-31", "2026-12-31")).toBe("Today");
    expect(dayLabel("2026-12-30", "2026-12-31")).toBe("Yesterday");
    expect(dayLabel("2026-12-20", "2026-12-31")).toBe(unbreakable("Dec 20"));
    expect(dayLabel("2025-12-20", "2026-01-02")).toBe(
      unbreakable("Dec 20, 2025"),
    );
    expect(dayLabel("2025-12-31", "2026-01-01")).toBe("Yesterday");
  });
  test("history groups by the server's day for each entry, newest first", () => {
    const groups = historyGroups(
      [
        entry({ id: "task:a", day: "2026-12-31" }),
        entry({ id: "task:b", day: "2026-12-30" }),
        entry({ id: "task:c", day: "2026-12-30" }),
        entry({ id: "task:d", day: "2026-11-02" }),
      ],
      "2026-12-31",
    );
    expect(groups.map((group) => [group.label, group.entries.length])).toEqual([
      ["Today", 1],
      ["Yesterday", 2],
      [unbreakable("Nov 2"), 1],
    ]);
  });
});

describe("what a row offers", () => {
  test("Answer for a question, Review for the rest", () => {
    expect(reviewVerb({ kind: "question", ask: "" })).toBe("Answer");
    expect(reviewVerb({ kind: "card", ask: "answer" })).toBe("Answer");
    expect(reviewVerb({ kind: "approval", ask: "approve" })).toBe("Review");
  });
  test("dismissal: anything waiting where the server serves Inbox; only an item where it doesn't", () => {
    expect(
      canDismiss(entry({ id: "approval:a", kind: "approval" }), true),
    ).toBe(true);
    expect(
      canDismiss(entry({ id: "approval:a", kind: "approval" }), false),
    ).toBe(false);
    expect(canDismiss(entry({ id: "item:a" }), false)).toBe(true);
    expect(
      canDismiss(entry({ id: "task:a", state: "being_handled" }), true),
    ).toBe(false);
  });
  test("Later finds the request an entry stands for by its source", () => {
    const requests = [
      { id: "r1", source: { kind: "approval", id: "ap1" }, state: "open" },
      {
        id: "r2",
        source: { kind: "paused_run", id: "thread:call" },
        state: "open",
      },
    ];
    expect(
      requestFor({ kind: "approval", sourceId: "ap1" }, requests)?.id,
    ).toBe("r1");
    expect(
      requestFor({ kind: "card", sourceId: "thread:call" }, requests)?.id,
    ).toBe("r2");
    expect(
      requestFor({ kind: "item", sourceId: "ap1" }, requests),
    ).toBeUndefined();
  });
});
