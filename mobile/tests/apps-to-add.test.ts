/**
 * Connect an app on the phone's Connections (src/connect-app.ts `appsToAdd`, `addsApps`): the same catalogue apps,
 * and the same people, as the web app's Connect an app (app/src/lib/connections/rows.ts `catalogueToAddRows`).
 */
import { expect, test } from "bun:test";
import {
  addsApps,
  appsToAdd,
  type CatalogueToAdd,
  removableApps,
} from "../src/connect-app";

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

test("who may remove an app: a personal OpenBot's person, an admin, and while apps are open the one who added it", () => {
  const apps = [
    { id: "notion", addedBy: "me@example.com" },
    { id: "linear", addedBy: "someone@example.com" },
    { id: "slack", addedBy: null },
  ];
  const ids = (who: Parameters<typeof removableApps>[1]) => [
    ...removableApps(apps, who),
  ];
  expect(ids({ personal: true, admin: false, open: false })).toEqual([
    "notion",
    "linear",
    "slack",
  ]);
  expect(ids({ personal: false, admin: true, open: false })).toEqual([
    "notion",
    "linear",
    "slack",
  ]);
  expect(
    ids({ personal: false, admin: false, open: true, email: "Me@Example.com" }),
  ).toEqual(["notion"]);
  expect(
    ids({
      personal: false,
      admin: false,
      open: false,
      email: "me@example.com",
    }),
  ).toEqual([]);
});

test("a server just for the person is always theirs to delete, apps locked down or not", () => {
  // Listed to its person alone (the server's rule), so whoever sees it is who it is for.
  const mine = [
    { id: "wiki", addedBy: "me@example.com", visibility: "private" as const },
    { id: "team", addedBy: "me@example.com", visibility: "public" as const },
  ];
  expect([
    ...removableApps(mine, {
      personal: false,
      admin: false,
      open: false,
      email: "me@example.com",
    }),
  ]).toEqual(["wiki"]);
});
