/**
 * What has no tab of its own (src/more-items.ts): the one list the More menu on iOS and the More screen on Android
 * both draw, and the button that opens the menu.
 */

import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { MORE_ITEMS, waitingLabel, waitingLine } from "../src/more-items";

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
  // Under Notifications in the menu.
  expect(waitingLine(0)).toBeUndefined();
  expect(waitingLine(3)).toBe("3 waiting");
  expect(waitingLine(250)).toBe("99+ waiting");
});

test("what Bots ask and this phone's switch are one part, called Notifications", () => {
  const notifications = MORE_ITEMS.find((item) => item.key === "notifications");
  expect(notifications?.title).toBe("Notifications");
  // The screen keeps its address, which a notification opens.
  expect(notifications?.route).toBe("/approvals");
  expect(MORE_ITEMS.some((item) => /approval/i.test(item.title))).toBe(false);
  const screen = readFileSync(app("approvals.tsx"), "utf8");
  expect(screen).toContain('title="Allow notifications"');
  expect(screen).toContain("onValueChange={setNotifications}");
  // Account no longer has the switch.
  expect(
    readFileSync(app("(tabs)", "(account)", "account.tsx"), "utf8"),
  ).not.toContain("Toggle");
});

test("on iOS the More tab's button opens the system's menu", () => {
  // The tab bar needs a phone, so the source is read: the menu's own button lies over the tab's, on iOS only.
  const tabs = readFileSync(app("(tabs)", "_layout.tsx"), "utf8");
  expect(tabs).toContain('const MORE_IS_A_MENU = Platform.OS === "ios";');
  expect(tabs).toContain("{MORE_IS_A_MENU ? (");
  expect(tabs).toContain("<MoreMenu");
  // The phone's own menu, not one drawn here: no glass or blur of the app's.
  const menu = readFileSync(
    join(import.meta.dir, "..", "src", "more-menu.tsx"),
    "utf8",
  );
  expect(menu).toContain('from "@expo/ui/swift-ui"');
  expect(menu).toContain("<Menu");
  expect(menu).not.toMatch(/GlassView|BlurView/);
});

test("both the menu and the screen draw the one list", () => {
  const read = (...parts: string[]) =>
    readFileSync(join(import.meta.dir, "..", ...parts), "utf8");
  expect(read("src", "more-menu.tsx")).toContain("MORE_ITEMS.filter(");
  expect(read("app", "(tabs)", "(more)", "more.tsx")).toContain(
    "MORE_ITEMS.filter(",
  );
});
