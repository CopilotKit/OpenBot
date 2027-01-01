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

test("Account and Bot settings open their Connectors screens at the existing addresses", () => {
  const bot = readFileSync(app("bot.tsx"), "utf8");
  const stack = readFileSync(app("_layout.tsx"), "utf8");
  const botConnectors = readFileSync(app("plugins.tsx"), "utf8");

  expect(account).toMatch(/title: "Connectors", href: "\/connections"/);
  expect(bot).toMatch(
    /title="Connectors"[^>]+onPress=\{\(\) =>\s*router\.push\(\{ pathname: "\/plugins", params: \{ botId \} \}\)/,
  );
  expect(stack).toMatch(
    /name="connections"\s+options=\{\{ title: "Connectors"/,
  );
  expect(stack).toMatch(/name="plugins"\s+options=\{\{ title: "Connectors"/);
  expect(botConnectors).toContain('<Section title="Skills">');
  expect(botConnectors).toContain('<Section title="Connected tools">');
});

test("Connectors opens the catalogue and custom MCP form at their existing addresses", () => {
  const connectors = readFileSync(app("connections.tsx"), "utf8");
  const stack = readFileSync(app("_layout.tsx"), "utf8");
  const addServer = readFileSync(app("add-server.tsx"), "utf8");

  expect(connectors).toMatch(
    /title="Browse connectors"[\s\S]+?router\.push\("\/browse-apps"\)/,
  );
  expect(stack).toMatch(
    /name="browse-apps"\s+options=\{\{ title: "Browse connectors"/,
  );
  expect(connectors).toMatch(
    /label: "Add custom MCP connector"[^}]+router\.push\("\/add-server"\)/,
  );
  expect(addServer).toContain('const TITLE = "Add custom MCP connector"');
});

test("Report a problem is offered unless this OpenBot has bug reporting switched off", async () => {
  const { offersBugReports } = await import("../src/bug-reports");
  // The answers a server gives: switched off, on, and one older than the switch that doesn't say.
  expect(offersBugReports({ bugReports: false })).toBe(false);
  expect(offersBugReports({ bugReports: true })).toBe(true);
  expect(offersBugReports({})).toBe(true);
  expect(offersBugReports(undefined)).toBe(true);
  // The row is drawn only where it is offered.
  expect(account).toMatch(
    /const reportable = offersBugReports\(\s*useLoad\(queries\.deployment\(\)/,
  );
  expect(account).toMatch(
    /\{reportable \? \(\s*<SettingRow\s+icon=\{IconBug\}\s+title="Report a problem"/,
  );
});

test("Notifications is a tab, and the tab bar has no More", async () => {
  // The tab bar draws the tabs model's list, in either design (src/tabs-model.ts).
  const { tabsOf } = await import("../src/tabs-model");
  const tabs = readFileSync(app("(tabs)", "_layout.tsx"), "utf8");
  expect(tabs).toContain("tabsOf(on).map(");
  for (const on of [false, true]) {
    const routes: string[] = tabsOf(on).map((tab) => tab.route);
    expect(routes).toContain("(notifications)");
    expect(routes).not.toContain("(more)");
  }
  expect(tabs).not.toContain("(more)");
  expect(
    existsSync(app("(tabs)", "(notifications)", "notifications.tsx")),
  ).toBe(true);
});

test("the switch on Notifications shows only while this phone isn't told", () => {
  const screen = readFileSync(app("approvals.tsx"), "utf8");
  expect(screen).toContain("{push.on === false ? (");
});
