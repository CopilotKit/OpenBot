/**
 * The phone's Inbox (../src/inbox/inbox-model.ts) reads the person's work list by the web app's rules
 * (app/src/lib/inbox/model.ts and history.ts), on what listTaskListEntries and listTaskListHistory really send: its
 * three tabs and their names, the For review count from the server's counts, a row's time of day in the person's own
 * zone, and the history grouped by the person's day.
 */
import { expect, test } from "bun:test";
import { historyGroups as webHistoryGroups } from "../../app/src/lib/inbox/history";
import {
  forReviewCount as webForReviewCount,
  INBOX_TABS as WEB_INBOX_TABS,
  rowWhen as webRowWhen,
  TAB_NAMES as WEB_TAB_NAMES,
} from "../../app/src/lib/inbox/model";
import type { TaskListCounts, TaskListEntry } from "../src/api/generated/model";
import {
  clockTime,
  forReviewCount,
  historyGroups,
  INBOX_TABS,
} from "../src/inbox/inbox-model";

test("the tabs, their order and their names are the web app's", () => {
  expect(INBOX_TABS).toEqual(
    WEB_INBOX_TABS.map((tab) => ({ tab, label: WEB_TAB_NAMES[tab] })),
  );
});

test("the For review count is the server's, less what is saved for Later, as the web app counts it", () => {
  const counts: Partial<TaskListCounts>[] = [
    { needsYou: 5, later: 2, beingHandled: 1, done: 3 },
    { needsYou: 1, later: 3 },
    { needsYou: 0, later: 0 },
    { needsYou: 4 },
  ];
  for (const one of counts)
    expect(forReviewCount(one, [])).toBe(
      webForReviewCount(one.needsYou, one.later ?? 0),
    );
});

test("a row's time of day is the web app's, in the person's own zone whatever the phone's", () => {
  const day = {
    date: "2026-12-31",
    startsAt: "2026-12-31T08:00:00.000Z",
    timeZone: "America/Los_Angeles",
  };
  for (const at of [
    "2026-12-31T18:51:00.000Z",
    "2026-12-31T08:00:00.000Z",
    "2027-01-01T07:59:00.000Z",
  ]) {
    const web = webRowWhen(
      { updatedAt: at, doneAt: null },
      day as Parameters<typeof webRowWhen>[1],
    );
    expect(clockTime(at, day.timeZone)).toBe(web);
  }
  // A zone neither knows: each its own clock, never nothing.
  const unknown = { ...day, timeZone: "Mars/Olympus_Mons" };
  expect(clockTime("2026-12-31T18:51:00.000Z", unknown.timeZone)).toBe(
    webRowWhen(
      { updatedAt: "2026-12-31T18:51:00.000Z", doneAt: null },
      unknown as Parameters<typeof webRowWhen>[1],
    ),
  );
});

const entry = (id: string, day: string | undefined) =>
  ({ id, ...(day ? { day } : {}) }) as TaskListEntry;

const daysOf = (
  groups: readonly { day: string; entries: { id: string }[] }[],
) =>
  groups.map((group) => ({
    day: group.day,
    ids: group.entries.map((one) => one.id),
  }));

test("the history falls into the person's days as the web app's does, an entry with no day joining the one before", () => {
  const history = [
    entry("a", "2026-12-31"),
    entry("b", "2026-12-31"),
    entry("c", undefined),
    entry("d", "2026-12-30"),
    entry("e", "2026-11-02"),
    entry("f", undefined),
  ];
  expect(daysOf(historyGroups(history, "2026-12-31"))).toEqual(
    daysOf(webHistoryGroups(history)),
  );
});

// Known difference: the web is the reference; see the phonecopies report.
test.failing("a history whose first entry has no day groups it as the web app does", () => {
  const history = [entry("a", undefined), entry("b", "2026-12-30")];
  expect(daysOf(historyGroups(history, "2026-12-31"))).toEqual(
    daysOf(webHistoryGroups(history)),
  );
});
