/**
 * Connect an app on the phone's Connections (src/connect-app.ts `appsToAdd`, `addsApps`): the same catalogue apps,
 * and the same people, as the web app's Connect an app (app/src/lib/connections/rows.ts `catalogueToAddRows`).
 */
import { expect, test } from "bun:test";
import { addsApps, appsToAdd, type CatalogueToAdd } from "../src/connect-app";

const entry = (key: string, more: Partial<CatalogueToAdd> = {}) => ({
  id: `catalogue:${key}`,
  source: "catalogue",
  title: key,
  summary: `${key}'s summary`,
  auth: "user-oauth",
  appId: null,
  perInstance: false,
  oneStep: true,
  ...more,
});

test("offers the catalogue's one-press apps nobody has added", () => {
  const offered = appsToAdd(
    [
      entry("notion"),
      entry("weather", { auth: "none" }),
      entry("routines", { auth: "none" }),
      entry("slack", { appId: "slack" }),
      entry("linear"),
      entry("drive", { oneStep: false }),
      entry("jira", { perInstance: true }),
      entry("stripe", { auth: "org-key" }),
      { ...entry("elsewhere"), source: "directory" },
    ],
    new Set(["linear"]),
  );
  expect(offered.map((app) => app.title)).toEqual(["notion", "weather"]);
  expect(offered[0]).toEqual({
    entryId: "catalogue:notion",
    title: "notion",
    summary: "notion's summary",
    signIn: true,
  });
  expect(offered[1]?.signIn).toBe(false);
});

test("anybody adds on a personal OpenBot; in an organization, only while apps are open", () => {
  expect(addsApps("personal", undefined)).toBe(true);
  expect(addsApps("team", false)).toBe(true);
  expect(addsApps("team", true)).toBe(false);
  // Unread, nobody is offered what the server might refuse.
  expect(addsApps("team", undefined)).toBe(false);
  expect(addsApps(undefined, undefined)).toBe(false);
});
