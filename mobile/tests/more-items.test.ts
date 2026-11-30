/**
 * What has no tab of its own (src/more-items.ts): the one list the More menu on iOS and the More screen on Android
 * both draw, and the button that opens the menu.
 */

import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { MORE_ITEMS, waitingLabel } from "../src/more-items";

const app = (...parts: string[]) =>
  join(import.meta.dir, "..", "app", ...parts);

test("every part opens a screen the app has", () => {
  for (const item of MORE_ITEMS)
    expect(existsSync(app(`${item.route.slice(1)}.tsx`))).toBe(true);
});

test("no part is listed twice, and each has its words and its glyph", () => {
  expect(new Set(MORE_ITEMS.map((item) => item.key)).size).toBe(
    MORE_ITEMS.length,
  );
  expect(new Set(MORE_ITEMS.map((item) => item.route)).size).toBe(
    MORE_ITEMS.length,
  );
  for (const item of MORE_ITEMS) {
    expect(item.title.length).toBeGreaterThan(0);
    expect(item.description.length).toBeGreaterThan(0);
    expect(item.sf).toMatch(/^[a-z0-9.]+$/);
  }
});

test("the parts that are about every Bot come last, together", () => {
  // The menu draws one line before the first of them, and the screen puts them under one heading.
  const groups = MORE_ITEMS.map((item) => item.yourBots);
  expect(groups).toEqual([...groups].sort((a, b) => Number(a) - Number(b)));
  expect(groups.includes(true)).toBe(true);
  expect(groups.includes(false)).toBe(true);
});

test("how many wait is said only when some do, and in no more than two digits", () => {
  expect(waitingLabel(0)).toBeUndefined();
  expect(waitingLabel(-1)).toBeUndefined();
  expect(waitingLabel(1)).toBe("1");
  expect(waitingLabel(99)).toBe("99");
  expect(waitingLabel(100)).toBe("99+");
});

test("everything that waits on the person, and this phone's switch, are one part called Notifications", () => {
  const notifications = MORE_ITEMS.find((item) => item.key === "notifications");
  expect(notifications?.title).toBe("Notifications");
  // The screen keeps its address, which a notification opens.
  expect(notifications?.route).toBe("/approvals");
  expect(MORE_ITEMS.some((item) => /approval/i.test(item.title))).toBe(false);
  const screen = readFileSync(app("approvals.tsx"), "utf8");
  expect(screen).toContain('title="Allow notifications"');
  expect(screen).toContain("onValueChange={setNotifications}");
  // What the Needs you tab listed is here too: what check-ins found, and the tasks that wait.
  expect(screen).toContain("<ItemRow");
  expect(screen).toContain("<TaskRow");
  // Account no longer has the switch.
  expect(
    readFileSync(app("(tabs)", "(account)", "account.tsx"), "utf8"),
  ).not.toContain("Toggle");
});

test("Needs you is no tab any more, and its address still opens what it listed", () => {
  const tabs = readFileSync(app("(tabs)", "_layout.tsx"), "utf8");
  expect(tabs).not.toContain("needs-you");
  expect(existsSync(app("(tabs)", "(needs-you)"))).toBe(false);
  // A ping's notification opens openbotmobile://needs-you (src/links.ts): it goes to Notifications.
  expect(readFileSync(app("needs-you.tsx"), "utf8")).toContain(
    '<Redirect href="/approvals" />',
  );
  // More's badge counts what waits there, with the bar's buttons counted right for the press over More.
  expect(tabs).toContain("useWaitingCount(true, usePathname())");
  expect(tabs).toContain("const TABS = 4;");
  expect(
    (
      tabs.match(
        /<NativeTabs\.Trigger\n?\s+name=|<NativeTabs\.Trigger name=/g,
      ) ?? []
    ).length,
  ).toBe(4);
});

test("the More tab opens a menu and not its own screen, on both platforms", () => {
  // The tab bar needs a phone, so its source is read: the tab is told not to open, and its press opens the menu.
  const tabs = readFileSync(app("(tabs)", "_layout.tsx"), "utf8");
  expect(tabs).toMatch(/name="\(more\)"[\s\S]{0,400}?\n\s+disabled\n/);
  expect(tabs).toContain('event.target?.startsWith("(more)")');
  expect(tabs).toContain("<MoreMenu");
  // Android's menu is Material's own, on one surface: its grouped menu's parts cast shadows onto each other.
  const android = readFileSync(
    join(import.meta.dir, "..", "src", "more-menu.android.tsx"),
    "utf8",
  );
  expect(android).toContain('from "@expo/ui/jetpack-compose"');
  expect(android).toContain("<DropdownMenu");
  expect(android).toContain("MORE_ITEMS.map(");
  expect(android).not.toContain("DropdownMenuGroup");
});

test("the menus and the screen draw the one list", () => {
  const read = (...parts: string[]) =>
    readFileSync(join(import.meta.dir, "..", ...parts), "utf8");
  expect(read("src", "more-menu.tsx")).toContain("MORE_ITEMS.map(");
  expect(read("app", "(tabs)", "(more)", "more.tsx")).toContain(
    "MORE_ITEMS.filter(",
  );
});
