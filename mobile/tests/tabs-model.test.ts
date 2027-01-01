/**
 * The tab bar in both designs: off, exactly today's tabs; on, Subthreads, Bots, Inbox and Account, named under their
 * icons. Either way every tab keeps its route group, and every address a released app, a push or a link opens still
 * has its screen, so nothing a person was sent stops opening when the new design arrives.
 */
import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { notificationDestination } from "../src/links";
import {
  HOME_HREF,
  tabOf,
  tabSpoken,
  tabsOf,
  waitingBadge,
} from "../src/tabs-model";
import { TASKS_TITLE } from "../src/task-list";

const app = (...parts: string[]) =>
  join(import.meta.dir, "..", "app", ...parts);

test("off, the tabs are today's: Chats, Bots, Tasks and Account, icons with no words", () => {
  const tabs = tabsOf(false);
  expect(tabs.map((tab) => [tab.route, tab.label, tab.labelShown])).toEqual([
    ["(conversations)", "Chats", false],
    ["(bots)", "Bots", false],
    ["(notifications)", "Tasks", false],
    ["(account)", "Account", false],
  ]);
  expect(tabOf(false, "(notifications)").label).toBe(TASKS_TITLE);
  // Today's Bots tab is OpenBot's orb.
  expect(tabOf(false, "(bots)").glyph.kind).toBe("orb");
});

test("on, the tabs are Subthreads, Bots, Inbox and Account, each named under its icon", () => {
  expect(
    tabsOf(true).map((tab) => [tab.route, tab.label, tab.labelShown]),
  ).toEqual([
    ["(conversations)", "Subthreads", true],
    ["(bots)", "Bots", true],
    ["(notifications)", "Inbox", true],
    ["(account)", "Account", true],
  ]);
});

test("both designs keep the same route groups, in the same order, and each has its folder", () => {
  const routes = (on: boolean) => tabsOf(on).map((tab) => tab.route);
  expect(routes(true)).toEqual(routes(false));
  for (const route of routes(true))
    expect(existsSync(app("(tabs)", route, "_layout.tsx"))).toBe(true);
});

test("the counting tab keeps its spoken count and its 99+ badge in both designs", () => {
  for (const on of [false, true]) {
    const counting = tabsOf(on).filter((tab) => tab.counts);
    expect(counting.map((tab) => tab.route)).toEqual(["(notifications)"]);
    const tab = counting[0];
    if (!tab) throw new Error("no counting tab");
    expect(tabSpoken(tab, 0)).toBe(tab.label);
    expect(tabSpoken(tab, 3)).toBe(`${tab.label}, 3 for review`);
    // Only the counting tab says a count.
    expect(tabSpoken(tabOf(on, "(bots)"), 3)).toBe("Bots");
  }
  expect(waitingBadge(0)).toBeNull();
  expect(waitingBadge(-1)).toBeNull();
  expect(waitingBadge(Number.NaN)).toBeNull();
  expect(waitingBadge(7)).toBe("7");
  expect(waitingBadge(99)).toBe("99");
  expect(waitingBadge(100)).toBe("99+");
  expect(waitingBadge(4321)).toBe("99+");
});

test("every address a released app's notification opens still resolves, to a screen that exists", () => {
  const links = [
    "openbotmobile://tasks",
    "openbotmobile://tasks?itemId=item_123",
    "openbotmobile://needs-you",
    "openbotmobile://chief-of-staff",
    "openbotmobile://check-in-item?itemId=item_9",
    "openbotmobile://bot-proactivity?botId=agent_1",
    "openbotmobile://conversation?channelId=c_1",
    "openbotmobile://conversation?channelId=c_1&requestId=r_2",
    "openbotmobile://approvals?channelId=c_1&requestId=r_2",
  ];
  const expected = [
    "/approvals",
    "/approvals",
    "/needs-you",
    "/chief-of-staff-chat",
    "/check-in-item",
    "/bot-proactivity",
    "/conversation",
    "/conversation",
    "/approvals",
  ];
  const opened = links.map(
    (url) => notificationDestination({ url })?.pathname ?? null,
  );
  expect(opened).toEqual(expected);
  for (const pathname of new Set(expected))
    expect(existsSync(app(`${pathname.slice(1)}.tsx`))).toBe(true);
  // The Tasks address keeps the item it names, for Inbox to find.
  expect(
    notificationDestination({ url: "openbotmobile://tasks?itemId=item_123" }),
  ).toEqual({ pathname: "/approvals", params: { itemId: "item_123" } });
});

test("the header's Home opens a screen that exists, on the app's stack", () => {
  expect(existsSync(app(`${HOME_HREF.slice(1)}.tsx`))).toBe(true);
});
