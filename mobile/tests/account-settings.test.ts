/**
 * Account lists everything a person sets (app/(tabs)/(account)/account.tsx), and Notifications is a tab. The
 * screens need a phone, so their source is read.
 */

import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const app = (...parts: string[]) =>
  join(import.meta.dir, "..", "app", ...parts);
const account = readFileSync(app("(tabs)", "(account)", "account.tsx"), "utf8");

test("every row on Account opens a screen the app has", () => {
  const routes = [...account.matchAll(/(?:href: |push\()"(\/[a-z/-]+)"/g)].map(
    (match) => match[1] as string,
  );
  expect(routes).toEqual(
    expect.arrayContaining([
      "/general",
      "/notification-settings",
      "/organizations",
      "/setup/ai",
      "/rules",
      "/routines",
      "/memory",
      "/skills",
      "/connections",
      "/delete-account",
    ]),
  );
  for (const route of routes)
    expect(existsSync(app(`${route.slice(1)}.tsx`))).toBe(true);
});

test("Notifications is a tab, and the tab bar has no More", () => {
  const tabs = readFileSync(app("(tabs)", "_layout.tsx"), "utf8");
  expect(tabs).toContain('name="(notifications)"');
  expect(tabs).not.toContain("(more)");
  expect(
    existsSync(app("(tabs)", "(notifications)", "notifications.tsx")),
  ).toBe(true);
});

test("the switch on Notifications shows only while this phone isn't told", () => {
  const screen = readFileSync(app("approvals.tsx"), "utf8");
  expect(screen).toContain("{pushOn === false ? (");
});
