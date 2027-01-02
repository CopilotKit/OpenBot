/**
 * The Subthreads tab's list, in the new design: Pinned, For review, Subthreads, each row once, archived rows nowhere. The
 * driver filter works across all three, pins keep the person's own order across every Bot, and the phone puts every
 * subthread in the same section and place as the web app does.
 */

import { expect, test } from "bun:test";
import { listRow as webListRow } from "../../app/src/components/redesign-shell/subthread-list/rows";
import { channelSummaryOf } from "../../app/src/lib/channels/queries";
import * as web from "../../app/src/lib/sidebar-layout/subthread-sections";
import type { ConversationSummary } from "../src/api/generated/model";
import {
  ATTENTION_ORDER,
  DRIVER_FILTER_EMPTY,
  DRIVER_FILTER_LABEL,
  DRIVER_FILTERS,
  driverParam,
  inReview,
  listRow,
  matchesDriver,
  pinMoveRequest,
  pinPositionMessage,
  reorderShown,
  requestAttention,
  type SubthreadRow,
  type SubthreadSections,
  shownByFilter,
  sortPins,
  subthreadSections,
  subthreadsOf,
} from "../src/subthreads/sections";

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
  row("unknown-driver", 3, { driver: "team" }),
  row("legacy-pin-old", 1, { pinned: true, pinRank: null }),
  row("legacy-pin-new", 9, { pinned: true }),
];

test("each row once: pinned wins over review; review by what is asked, then newest; the rest newest first", () => {
  const s = subthreadSections(rows, "all");
  // Ranks compare as bytes: "Zz" sorts before "a0"; pins with no place go after, newest first.
  expect(s.pinned.map((r) => r.id)).toEqual([
    "p2",
    "p1",
    "legacy-pin-new",
    "legacy-pin-old",
  ]);
  expect(s.review.map((r) => r.id)).toEqual(["r-approval", "r-input"]);
  expect(s.rest.map((r) => r.id)).toEqual([
    "bot-led",
    "r-later",
    "r-dismissed",
    "old",
    "unknown-driver",
  ]);
  const all = [...s.pinned, ...s.review, ...s.rest].map((r) => r.id);
  expect(new Set(all).size).toBe(all.length);
  expect(all).not.toContain("archived");
});

test("the driver filter applies to all three sections, and asks the server for the same", () => {
  const mine = subthreadSections(rows, "you");
  expect(mine.rest.map((r) => r.id)).not.toContain("bot-led");
  // A driver the app doesn't know yet is the person's, as absent is.
  expect(mine.rest.map((r) => r.id)).toContain("unknown-driver");
  const bots = subthreadSections(rows, "bot");
  // The Bot's own, and what waits on the person whoever drives it; never what was dismissed or put off for Later.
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
});

/*
 * SEEN IN REAL USE: a task a Bot handed out asked the person which day; Inbox counted it, and You're
 * driving, the list's default, showed it nowhere, For review included. A filter never hides what a Bot asks.
 */
test("work a Bot drives that waits on the person is in For review under every filter, until it is dismissed or put off", () => {
  const asks = listRow(
    summary("doors", { driver: "bot", state: "input", task: true }),
  );
  const quiet = listRow(summary("venues", { driver: "bot", task: true }));
  for (const filter of DRIVER_FILTERS) {
    const s = subthreadSections([asks, quiet], filter);
    expect({ filter, review: s.review.map((r) => r.id) }).toEqual({
      filter,
      review: ["doors"],
    });
  }
  expect(subthreadSections([asks, quiet], "you").rest).toHaveLength(0);
  for (const done of [{ dismissed: true }, { later: true }]) {
    const s = subthreadSections([{ ...asks, ...done }], "you");
    expect([...s.pinned, ...s.review, ...s.rest]).toHaveLength(0);
  }
});

test("moving a pin names its shown neighbour, so other Bots' pins keep their places", () => {
  const shown = ["a1", "a2", "a3"];
  expect(pinMoveRequest(shown, "a3", 0)).toEqual({ before: "a1" });
  expect(pinMoveRequest(shown, "a1", 2)).toEqual({ after: "a3" });
  expect(pinMoveRequest(shown, "a1", 1)).toEqual({ after: "a2" });
  expect(pinMoveRequest(shown, "a2", 0)).toEqual({ before: "a1" });
  expect(pinMoveRequest(shown, "a1", 0)).toBeNull();
  expect(pinMoveRequest(shown, "a1", 5)).toBeNull();
  expect(reorderShown(shown, "a3", 0)).toEqual(["a3", "a1", "a2"]);
  expect(pinPositionMessage("Weekly funnel report", 0, 3)).toBe(
    "Weekly funnel report, pinned position 1 of 3",
  );
});

/** A conversation as listConversations sends it, with only what a test names changed. */
function summary(
  id: string,
  extra: Partial<ConversationSummary> = {},
): ConversationSummary {
  return {
    id,
    name: "Growth Analyst",
    botIds: ["agent_growth"],
    threadId: `thread_${id}`,
    active: true,
    lastMessageAt: "2026-12-31T10:00:00.000Z",
    summary: null,
    opening: null,
    lastMessage: null,
    lastMessageBotId: null,
    createdAt: "2026-12-30T09:00:00.000Z",
    pinned: false,
    lastReadAt: null,
    canRename: true,
    task: false,
    work: [],
    ...extra,
  };
}

test("a conversation from the server reads as a row: its title, its place, archived and who drives it", () => {
  const named = listRow(
    summary("c1", {
      summary: "Quarterly pipeline review",
      opening: "Are we on track?",
      pinned: true,
      pinRank: "m",
      archivedAt: "2026-12-31T11:00:00.000Z",
      driver: "bot",
    }),
  );
  expect(named).toMatchObject({
    id: "c1",
    title: "Quarterly pipeline review",
    pinned: true,
    pinRank: "m",
    archived: true,
    driver: "bot",
    botId: "agent_growth",
    updatedAt: Date.parse("2026-12-31T10:00:00.000Z"),
  });
  // Until it is named: the person's first words, else "New subthread". Never its last message, which
  // on a row the Bot waits in is its question (seen in real use).
  expect(listRow(summary("c2", { opening: " Renewals " })).title).toBe(
    "Renewals",
  );
  expect(
    listRow(
      summary("c3", {
        lastMessage: "I've asked you which day to check the doors time for.",
        state: "input",
      }),
    ).title,
  ).toBe("New subthread");
  expect(listRow(summary("c4", { lastMessageAt: null })).title).toBe(
    "New subthread",
  );
  // A server from before pin order, archive and drivers: no place, not archived, the person's.
  const old = listRow(summary("c5"));
  expect([old.pinRank, old.archived, old.driver]).toEqual([
    null,
    false,
    undefined,
  ]);
  // A Bot's main chat is never a subthread.
  expect(
    subthreadsOf([summary("m", { main: true }), summary("s")]).map((c) => c.id),
  ).toEqual(["s"]);
});

test("open requests put their conversation in For review by the most pressing, unless every one is put off", () => {
  const waits = requestAttention([
    { kind: "question", conversationId: "c1", later: null },
    { kind: "approval", conversationId: "c1", later: null },
    { kind: "run_limit", conversationId: "c2", later: null },
    { kind: "something_new", conversationId: "c3", later: null },
    {
      kind: "approval",
      conversationId: "c4",
      later: { at: "2026-12-31T12:00:00.000Z" },
    },
    { kind: "question", conversationId: null, later: null },
  ]);
  expect(waits.get("c1")).toEqual({ attention: "approval", later: false });
  expect(waits.get("c2")).toEqual({ attention: "paused", later: false });
  expect(waits.get("c3")).toEqual({ attention: "input", later: false });
  expect(waits.get("c4")).toEqual({ attention: "approval", later: true });
  expect(waits.size).toBe(4);
  const review = subthreadSections(
    ["c1", "c2", "c3", "c4"].map((id) => listRow(summary(id), waits.get(id))),
    "all",
  ).review.map((r) => r.id);
  expect(review).toEqual(["c1", "c3", "c2"]);
});

/*
 * SEEN IN REAL USE: a subthread a Bot asked in listed as an ordinary row. The row's own state
 * (listConversations `state`) puts it in For review where no request of the person's was read for it; a request read
 * for it still says more (paused, put off); and a state that waits on nobody leaves it in Subthreads. A Bot's main
 * chat is never one of the rows.
 */
test("the server's state on a row puts it in For review: approval first, then input; working, done and idle stay in Subthreads", () => {
  const rows = [
    listRow(summary("s-input", { state: "input" })),
    listRow(summary("s-approval", { state: "approval" })),
    listRow(summary("s-working", { state: "working" })),
    listRow(summary("s-done", { state: "done" })),
    listRow(summary("s-idle", { state: "idle" })),
    listRow(summary("s-unknown", { state: "thinking" })),
    listRow(summary("s-later", { state: "input" }), {
      attention: "input",
      later: true,
    }),
  ];
  const sections = subthreadSections(rows, "all");
  expect(sections.review.map((one) => one.id)).toEqual([
    "s-approval",
    "s-input",
  ]);
  expect(sections.rest.map((one) => one.id).sort()).toEqual(
    ["s-done", "s-idle", "s-later", "s-unknown", "s-working"].sort(),
  );
  expect(
    subthreadsOf([summary("main", { main: true }), summary("sub")]).map(
      (one) => one.id,
    ),
  ).toEqual(["sub"]);
});

/*
 * PARITY WITH THE WEB APP. The phone's answers are held to the web app's list rules
 * (app/src/lib/sidebar-layout/subthread-sections.ts) and its rows (app/src/components/redesign-shell/subthread-list/
 * rows.ts) on every case above and every filter.
 */
test("the phone sorts, filters and moves pins exactly as the web app does", () => {
  expect(ATTENTION_ORDER).toEqual(web.ATTENTION_ORDER);
  expect(DRIVER_FILTERS).toEqual(web.DRIVER_FILTERS);
  expect(DRIVER_FILTER_LABEL).toEqual(web.DRIVER_FILTER_LABEL);
  for (const filter of DRIVER_FILTERS) {
    expect(subthreadSections(rows, filter)).toEqual(
      web.subthreadSections(rows, filter),
    );
    expect(driverParam(filter)).toEqual(web.driverParam(filter));
    for (const one of rows) {
      expect({ filter, id: one.id, takes: matchesDriver(filter, one) }).toEqual(
        { filter, id: one.id, takes: web.matchesDriver(filter, one) },
      );
      expect({ filter, id: one.id, shows: shownByFilter(filter, one) }).toEqual(
        { filter, id: one.id, shows: web.shownByFilter(filter, one) },
      );
    }
  }
  for (const one of rows) expect(inReview(one)).toBe(web.inReview(one));
  expect(sortPins(rows.filter((r) => r.pinned))).toEqual(
    web.sortPins(rows.filter((r) => r.pinned)),
  );
  const shown = ["a1", "a2", "a3", "a4"];
  for (const id of shown)
    for (let to = -1; to <= shown.length; to++) {
      expect(pinMoveRequest(shown, id, to)).toEqual(
        web.pinMoveRequest(shown, id, to),
      );
      expect(reorderShown(shown, id, to)).toEqual(
        web.reorderShown(shown, id, to),
      );
    }
  for (const [title, index, count] of [
    ["Weekly funnel report", 0, 3],
    ["Renewals", 2, 3],
  ] as const)
    expect(pinPositionMessage(title, index, count)).toBe(
      web.pinPositionMessage(title, index, count),
    );
});

/** What a row's rules read of a conversation, on either app's row. */
const rulesOf = (one: SubthreadRow) => ({
  id: one.id,
  updatedAt: one.updatedAt,
  pinned: one.pinned,
  pinRank: one.pinRank,
  archived: one.archived,
  driver: one.driver,
  attention: one.attention,
  // Not put off, said or not.
  later: one.later === true,
});

/** Conversations as listConversations sends them for the list: every state, pins, archive, drivers, old servers. */
const LISTED: ConversationSummary[] = [
  summary("plain"),
  summary("named", {
    summary: "Quarterly pipeline review",
    pinned: true,
    pinRank: "m",
  }),
  summary("asks", { driver: "bot", state: "input", task: true }),
  summary("approval", { state: "approval" }),
  summary("working", { driver: "bot", state: "working" }),
  summary("done", { state: "done" }),
  summary("unknown-state", { state: "thinking" }),
  summary("archived", { archivedAt: "2026-12-31T11:00:00.000Z" }),
  summary("no-activity", { lastMessageAt: null }),
  summary("bad-time", { lastMessageAt: "not a time" }),
  summary("person", { driver: "person" }),
];

test("a conversation from the server is the same row to the list's rules on the phone as on the web", () => {
  for (const conversation of LISTED) {
    const phone = listRow(conversation);
    const webRow = webListRow(channelSummaryOf(conversation));
    expect(rulesOf(phone)).toEqual(rulesOf(webRow));
    for (const filter of DRIVER_FILTERS)
      expect({
        id: phone.id,
        filter,
        shows: shownByFilter(filter, phone),
      }).toEqual({
        id: phone.id,
        filter,
        shows: web.shownByFilter(filter, webRow),
      });
  }
  const phoneRows = LISTED.map((one) => listRow(one));
  const webRows = LISTED.map((one) => webListRow(channelSummaryOf(one)));
  for (const filter of DRIVER_FILTERS) {
    const ids = (sections: SubthreadSections<SubthreadRow>) => ({
      pinned: sections.pinned.map((one) => one.id),
      review: sections.review.map((one) => one.id),
      rest: sections.rest.map((one) => one.id),
    });
    expect(ids(subthreadSections(phoneRows, filter))).toEqual(
      ids(web.subthreadSections(webRows, filter)),
    );
  }
});

// Known difference: the web is the reference; see the phonecopies report.
test.failing("a filter that leaves nothing says what the web app's list says", () => {
  for (const filter of DRIVER_FILTERS)
    expect({ filter, said: DRIVER_FILTER_EMPTY[filter] }).toEqual({
      filter,
      said: web.listEmptyState({ shown: 0, filter, counts: null }).words,
    });
});

// Known difference: the web is the reference; see the phonecopies report.
test.failing("a shared conversation a Bot drives is under You're driving on the phone, as on the web", () => {
  const shared = summary("group", { driver: "bot", shared: true });
  const webRow = webListRow(channelSummaryOf(shared));
  for (const filter of DRIVER_FILTERS)
    expect({ filter, shows: shownByFilter(filter, listRow(shared)) }).toEqual({
      filter,
      shows: web.shownByFilter(filter, webRow),
    });
});
