import { expect, test } from "bun:test";
import { appsSentence, MOST_USED, onboardingApps } from "@/lib/onboarding/apps";
import { appBody, catalogueItems, type TodayServer } from "./apps-api";

/**
 * Which apps Your apps offers: the ones this person can connect now with their own sign-in, the
 * most used first, ten at most. And the sentence above them says only what this OpenBot does.
 */

const brokered = (
  slug: string,
  title: string,
  more: Partial<TodayServer> = {},
): TodayServer => ({
  id: `composio-${slug}`,
  title,
  provenance: "composio",
  accountMode: "personal",
  ...more,
});

test("the most used come first, in their own order, then the rest", () => {
  const apps = [
    brokered("asana", "Asana"),
    brokered("github", "GitHub"),
    brokered("gmail", "Gmail"),
    brokered("slack", "Slack"),
  ].map(appBody);
  const offered = onboardingApps({ apps, catalogue: [], canAdd: false });
  expect(offered.map((app) => app.title)).toEqual([
    "Gmail",
    "Slack",
    "GitHub",
    "Asana",
  ]);
  expect(offered[0]).toEqual({
    key: "composio-gmail",
    serverId: "composio-gmail",
    directoryEntryId: "directory:gmail",
    title: "Gmail",
    logo: null,
    reportAs: "composio-gmail",
  });
});

test("ten at most", () => {
  const apps = Array.from({ length: 14 }, (_, index) =>
    appBody(brokered(`app${index}`, `App ${index}`)),
  );
  expect(onboardingApps({ apps, catalogue: [], canAdd: false })).toHaveLength(
    10,
  );
});

test("an app that needs its client typed in first is left out", () => {
  const apps = [
    { id: "notion", title: "Notion", provenance: "first-party" },
    {
      id: "google-drive",
      title: "Google Drive",
      provenance: "first-party",
      hasCredential: true,
    },
  ].map((server) => appBody(server as TodayServer));
  const catalogue = catalogueItems({
    catalogue: [
      { key: "notion", title: "Notion", auth: "user-oauth" },
      { key: "google-drive", title: "Google Drive", auth: "user-oauth" },
    ],
  });
  expect(
    onboardingApps({ apps, catalogue, canAdd: true }).map((app) => app.key),
  ).toEqual(["google-drive"]);
});

test("an app every person shares one account of, or one reached with a key, is left out", () => {
  const apps = [
    brokered("slack", "Slack", { accountMode: "shared" }),
    {
      id: "search",
      title: "Search",
      provenance: "custom",
      hasCredential: true,
    },
    {
      id: "wiki",
      title: "Wiki",
      provenance: "custom",
      signIn: true,
      dynamicClient: true,
    },
  ].map((server) => appBody(server as TodayServer));
  expect(
    onboardingApps({ apps, catalogue: [], canAdd: false }).map(
      (app) => app.key,
    ),
  ).toEqual(["wiki"]);
});

test("catalogue entries not added yet are offered only to whoever may add them", () => {
  const catalogue = catalogueItems({
    catalogue: [
      { key: "notion", title: "Notion", auth: "user-oauth", oneStep: true },
      { key: "exa", title: "Exa", auth: "none", oneStep: true },
      { key: "jira", title: "Jira", auth: "user-oauth", oneStep: false },
    ],
  });
  expect(onboardingApps({ apps: [], catalogue, canAdd: false })).toEqual([]);
  expect(onboardingApps({ apps: [], catalogue, canAdd: true })).toEqual([
    {
      key: "notion",
      serverId: null,
      directoryEntryId: "catalogue:notion",
      title: "Notion",
      logo: null,
      reportAs: "notion",
    },
  ]);
});

test("an added app is not offered twice from the catalogue", () => {
  const apps = [
    appBody({
      id: "notion",
      title: "Notion",
      provenance: "first-party",
      dynamicClient: true,
    }),
  ];
  const catalogue = catalogueItems({
    catalogue: [
      { key: "notion", title: "Notion", auth: "user-oauth", oneStep: true },
    ],
  });
  expect(onboardingApps({ apps, catalogue, canAdd: true })).toEqual([
    {
      key: "notion",
      serverId: "notion",
      directoryEntryId: "catalogue:notion",
      title: "Notion",
      logo: null,
      reportAs: "notion",
    },
  ]);
});

test("the most used list names ten apps", () => {
  expect(MOST_USED).toHaveLength(10);
});

test("the sentence names memory only where there is memory, and proactive work only where it is on", () => {
  const full = appsSentence({ memory: true, proactive: true });
  expect(full).toContain("learn from past work");
  expect(full).toContain("watch your connected accounts for updates");
  const desktop = appsSentence({ memory: false, proactive: true });
  expect(desktop).not.toContain("learn from past work");
  expect(desktop).toContain("routines");
  const plain = appsSentence({ memory: false, proactive: false });
  expect(plain).not.toContain("for updates");
  expect(plain).toContain("run routines");
});
