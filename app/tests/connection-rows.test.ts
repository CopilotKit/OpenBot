import { expect, test } from "bun:test";
import type { Connection } from "@/lib/api/generated/model/connection";
import {
  connectionRows,
  isYours,
  needsReconnecting,
} from "@/lib/connections/rows";
import type { LinkedAccount } from "@/lib/identity/queries";
import {
  type CatalogueItem,
  personalConnections,
  personalRow,
} from "@/lib/plugins/queries";
import { appBody, type TodayServer } from "./apps-api";

/**
 * The one list on Connections: apps, apps on the organisation's account, and the GitHub and Slack
 * links, as rows of the same kind, with what is already in use first.
 */

const drive = {
  key: "google-drive",
  title: "Google Drive",
  summary: "Files in your Drive.",
  auth: "user-oauth",
} as CatalogueItem;

const app = (
  id: string,
  title: string,
  provenance = "composio",
  more: Partial<TodayServer> = {},
) => appBody({ id, title, summary: "", logo: null, provenance, ...more });

const link = (
  provider: "github" | "slack",
  status: LinkedAccount["status"] = "active",
): LinkedAccount => ({
  id: `link-${provider}`,
  provider,
  title: provider,
  handle: "dana",
  status,
  createdAt: "2026-10-01T00:00:00Z",
});

const none = {
  catalogue: [],
  brokered: [],
  shared: [],
  connected: new Set<string>(),
  links: [],
  providers: { github: false, slack: false },
};

test("apps, team apps and account links are one list, every app added here first", () => {
  const rows = connectionRows({
    ...none,
    catalogue: [drive],
    brokered: [app("composio-gmail", "Gmail")],
    shared: [app("composio-linear", "Linear")],
    connected: new Set(["composio-gmail"]),
    providers: { github: true, slack: false },
  });
  expect(rows.map((row) => [row.key, row.state, isYours(row)])).toEqual([
    ["google-drive", "available", true],
    ["composio-gmail", "connected", true],
    ["composio-linear", "team", true],
    ["github", "available", false],
  ]);
});

/*
 * FOUND IN DOGFOODING (Sam, Deerfield on 1.2.9): an app an admin turned on for everybody was on a
 * member's own list only once they connected it, and until then it sat in Browse apps among the apps
 * nobody had added. #3243 fixed it for servers added by their address only. Every kind an admin adds
 * is the member's: from the catalogue, from either directory, by its address, and a shared account.
 */
test("every app an admin added is under the member's Your apps before they connect it, Not connected", () => {
  const rows = connectionRows({
    ...none,
    catalogue: [drive],
    brokered: [
      app("composio-gmail", "Gmail"),
      app("arcade-github", "GitHub", "arcade"),
      app("composio-posthog", "PostHog", "composio", {
        authScheme: "API_KEY",
      }),
    ],
    shared: [app("composio-linear", "Linear")],
    byUrl: [
      app("crm", "crm", "custom", {
        url: "https://crm.example.com/mcp",
        signIn: true,
      }),
    ],
  });
  expect(
    rows.map((row) => [
      row.key,
      isYours(row),
      row.state === "team" || row.notConnected === true,
    ]),
  ).toEqual([
    ["google-drive", true, true],
    ["composio-gmail", true, true],
    ["arcade-github", true, true],
    ["composio-posthog", true, true],
    ["composio-linear", true, true],
    ["crm", true, true],
  ]);
});

test("a link this deployment cannot make is not offered", () => {
  const rows = connectionRows({ ...none });
  expect(rows).toEqual([]);
});

test("a server added by its address is its own tile, named by where it lives", () => {
  const server = (id: string, signIn: boolean, url: string) =>
    app(id, id, "custom", { url, signIn });
  const rows = connectionRows({
    ...none,
    byUrl: [
      server("deepwiki", false, "https://mcp.deepwiki.com/mcp"),
      server("fireflies", true, "https://api.fireflies.ai/mcp"),
      server("notes", true, "https://notes.example.com/mcp"),
    ],
    connected: new Set(["notes"]),
  });
  expect(
    rows.map((row) => [
      row.key,
      row.state,
      row.summary,
      row.noAccount ?? false,
      row.notConnected ?? false,
      row.added ?? false,
      isYours(row),
    ]),
  ).toEqual([
    // Needs no account: on as soon as it is added.
    ["deepwiki", "connected", "mcp.deepwiki.com", true, false, true, true],
    // Signs each person in, and this person hasn't: still one of their apps, with Connect, never
    // left to Browse apps (which is the directory wherever there is one, and never lists it).
    ["fireflies", "available", "api.fireflies.ai", false, true, true, true],
    ["notes", "connected", "notes.example.com", false, false, true, true],
  ]);
});

test("a server added by its address that couldn't be reached stays one of your apps, to try again", () => {
  const rows = connectionRows({
    ...none,
    byUrl: [
      app("bi-data", "bi-data", "custom", {
        url: "https://trading-published-selections-gourmet.trycloudflare.com/mcp",
        signIn: false,
        lastError: "The server didn't answer.",
      }),
    ],
  });
  expect(rows).toEqual([
    expect.objectContaining({
      key: "bi-data",
      state: "needs_reconnect",
      added: true,
      failing: true,
      noAccount: true,
      summary: "trading-published-selections-gourmet.trycloudflare.com",
    }),
  ]);
  expect(rows.every(isYours)).toBe(true);
});

test("a link already made is listed even where it can no longer be made, by its handle", () => {
  const rows = connectionRows({ ...none, links: [link("slack")] });
  expect(rows).toEqual([
    expect.objectContaining({
      key: "slack",
      state: "connected",
      summary: "@dana",
    }),
  ]);
});

test("a link the provider stopped accepting asks to be reconnected", () => {
  const rows = connectionRows({
    ...none,
    links: [link("github", "needs_reconnect")],
  });
  expect(rows[0]?.state).toBe("needs_reconnect");
});

test("GitHub is listed once: the Composio GitHub app goes behind GitHub's own page", () => {
  const brokered = [
    app("composio-github", "GitHub"),
    app("composio-gmail", "Gmail"),
  ];
  expect(
    connectionRows({
      ...none,
      brokered,
      providers: { github: true, slack: false },
    }).map((row) => row.key),
  ).toEqual(["composio-gmail", "github"]);
  // Without the GitHub link on offer, the Composio app is the only GitHub there is, so it stays.
  expect(connectionRows({ ...none, brokered }).map((row) => row.key)).toEqual([
    "composio-github",
    "composio-gmail",
  ]);
});

test("and the same for Arcade's GitHub app, which is the same vendor through the other broker", () => {
  expect(
    connectionRows({
      ...none,
      brokered: [
        app("arcade-github", "GitHub", "arcade"),
        app("arcade-gmail", "Gmail", "arcade"),
      ],
      providers: { github: true, slack: false },
    }).map((row) => row.key),
  ).toEqual(["arcade-gmail", "github"]);
});

/**
 * AN APP ACCOUNT THE VENDOR CALLS EXPIRED READS RECONNECT, NOT CONNECTED. Reported in dogfooding:
 * a Bot's Google Sheets call found the account expired, and Apps said Connected. The server says so
 * on the person's connection (`revoked: true` on a brokered row, beside what its last check found);
 * read here exactly as the Apps page reads it, the server's own answer through `personalRow`,
 * `personalConnections` and `needsReconnecting`, the tile says Reconnect.
 */
test("a brokered app whose account the vendor lost asks to be reconnected", () => {
  // The connections API's answer, as the server sent it for the expired Google Sheets account.
  const answered: Connection[] = [
    {
      appId: "composio-googlesheets",
      connectedAt: "2026-12-03T20:08:56.178Z",
      revoked: true,
      scope: null,
      check: {
        verified: true,
        verifiedAt: "2026-12-03T20:08:56.177Z",
        checkedAction: null,
        checkable: true,
      },
      canAddAccount: true,
    },
    {
      appId: "composio-gmail",
      connectedAt: "2026-12-01T09:00:00.000Z",
      revoked: false,
      scope: null,
      check: {
        verified: true,
        verifiedAt: "2026-12-01T09:00:00.000Z",
        checkedAction: null,
        checkable: true,
      },
      canAddAccount: true,
    },
  ];
  const mine = personalConnections(answered.map(personalRow));
  const rows = connectionRows({
    ...none,
    brokered: [
      app("composio-googlesheets", "Google Sheets"),
      app("composio-gmail", "Gmail"),
    ],
    connected: new Set(mine.map((row) => row.serverId)),
    reconnect: new Set(
      mine.filter(needsReconnecting).map((row) => row.serverId),
    ),
  });
  expect(rows.map((row) => [row.key, row.state])).toEqual([
    ["composio-googlesheets", "needs_reconnect"],
    ["composio-gmail", "connected"],
  ]);
});

/**
 * A key app's tile says it takes a key before anybody opens it, so the form on its page is no
 * surprise. Reported from OpenBot Desktop 0.3.3, where every key app read as one more sign-in.
 * Once it is connected the tile goes back to the app's own line.
 */
test("a key app nobody has connected says it needs a key; a sign-in app does not", () => {
  const keyed = (id: string, title: string, authScheme: string) =>
    app(id, title, "composio", { authScheme });
  const rows = connectionRows({
    ...none,
    brokered: [
      keyed("composio-_1password", "1Password", "API_KEY"),
      keyed("composio-mixpanel", "Mixpanel", "BASIC"),
      keyed("composio-gmail", "Gmail", "OAUTH2"),
      keyed("composio-posthog", "PostHog", "API_KEY"),
    ],
    connected: new Set(["composio-posthog"]),
  });
  expect(rows.map((row) => [row.key, row.summary])).toEqual([
    ["composio-_1password", "Needs a key from 1Password"],
    ["composio-mixpanel", "Needs a key from Mixpanel"],
    ["composio-gmail", ""],
    ["composio-posthog", ""],
  ]);
});
