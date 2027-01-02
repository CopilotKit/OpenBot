/**
 * Whether one of the person's connections needs reconnecting is decided on the phone (src/connect-app.ts) by the web
 * app's rule (app/src/lib/connections/rows.ts), on connections as listConnections answers them: the web app reads them
 * through its own `personalRow` first, as its Connections page does.
 */
import { expect, test } from "bun:test";
import { needsReconnecting as webNeedsReconnecting } from "../../app/src/lib/connections/rows";
import { personalRow } from "../../app/src/lib/plugins/queries";
import type { Connection } from "../src/api/generated/model";
import { needsReconnecting } from "../src/connect-app";

const connection = (overrides: Partial<Connection> = {}): Connection => ({
  appId: "composio-gmail",
  connectedAt: "2026-12-01T10:00:00.000Z",
  revoked: false,
  scope: "https://www.googleapis.com/auth/gmail.modify",
  check: null,
  canAddAccount: true,
  ...overrides,
});

test("a connection needs reconnecting on the phone exactly where it does in the web app", () => {
  const cases: [string, Connection][] = [
    ["a sign-in nothing checks", connection()],
    ["a sign-in the vendor withdrew", connection({ revoked: true })],
    [
      "a key whose check made a call and passed",
      connection({
        appId: "exa",
        scope: null,
        check: {
          verified: true,
          verifiedAt: "2026-12-02T08:00:00.000Z",
          checkedAction: "exa/search",
          checkable: true,
        },
      }),
    ],
    [
      "a key whose check made a call and failed",
      connection({
        appId: "exa",
        scope: null,
        check: {
          verified: false,
          verifiedAt: null,
          checkedAction: "exa/search",
          checkable: true,
        },
      }),
    ],
    [
      "a key not checked yet",
      connection({
        appId: "exa",
        scope: null,
        check: {
          verified: false,
          verifiedAt: null,
          checkedAction: null,
          checkable: true,
        },
      }),
    ],
    [
      "a key nothing can check",
      connection({
        appId: "firecrawl",
        scope: null,
        check: {
          verified: false,
          verifiedAt: null,
          checkedAction: null,
          checkable: false,
        },
      }),
    ],
    [
      "a second account at an app, withdrawn and failing",
      connection({
        accountName: "ada@northwind.test",
        botIds: ["bot_sales"],
        revoked: true,
        check: {
          verified: false,
          verifiedAt: null,
          checkedAction: "gmail/list",
          checkable: true,
        },
      }),
    ],
  ];
  for (const [said, one] of cases)
    expect([said, needsReconnecting(one)]).toEqual([
      said,
      webNeedsReconnecting(
        personalRow(one as Parameters<typeof personalRow>[0]),
      ),
    ]);
  expect(cases.filter(([, one]) => needsReconnecting(one)).length).toBe(3);
});
