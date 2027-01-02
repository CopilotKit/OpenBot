/**
 * Connecting an app from an iPhone ends connected, with no second sign-in to OpenBot in the browser that opens
 * (src/connect-browser.ts): 75 of 96 people who were asked for one and never finished were on iPhones (December 2026).
 * The other half, OpenBot's own page and what the ticket opens, is tested with the server.
 */
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { BROWSER_TICKET as SERVERS_TOKEN } from "../../shared/client-capabilities";
import type { ConnectionStart } from "../src/api/generated/model";
import {
  type ConnectSteps,
  connectAccount,
  RETURN_ADDRESS,
} from "../src/connect-app";
import {
  BROWSER_TICKET,
  BROWSER_TICKET_HEADER,
  openingOf,
  opensWithHeaders,
} from "../src/connect-browser";

const SIGN_IN = "https://accounts.example.com/consent?state=1";
const TICKET = {
  url: "https://openbot.example.com/api/plugins/connect/open",
  ticket: "one-time",
  expiresAt: "2026-12-22T10:02:00.000Z",
};

/** One press of Connect, answered `start`: what the browser was opened with. */
async function opened(start: ConnectionStart) {
  const calls: unknown[][] = [];
  const steps: ConnectSteps = {
    start: async () => start,
    open: async (...call) => {
      calls.push(call);
      return { type: "success", url: `${RETURN_ADDRESS}?appId=gmail` };
    },
    confirm: async () => ({ connected: true }),
  };
  expect(await connectAccount("gmail", {}, steps)).toEqual({
    kind: "connected",
  });
  return calls;
}

test("a ticket opens OpenBot's page, in a header and never in the address", async () => {
  const calls = await opened({
    next: "consent",
    authorizationUrl: SIGN_IN,
    browserTicket: TICKET,
  });
  expect(calls).toEqual([
    [TICKET.url, RETURN_ADDRESS, { [BROWSER_TICKET_HEADER]: TICKET.ticket }],
  ]);
});

test("an OpenBot that answers no ticket is opened as before: the app's sign-in page, with no header", async () => {
  expect(await opened({ next: "consent", authorizationUrl: SIGN_IN })).toEqual([
    [SIGN_IN, RETURN_ADDRESS, undefined],
  ]);
  // Half a ticket is none.
  for (const half of [null, {}, { url: TICKET.url }, { ticket: "x" }])
    expect(
      openingOf({ authorizationUrl: SIGN_IN, browserTicket: half }),
    ).toEqual({ url: SIGN_IN });
});

test("only iOS 17.4 and later asks for one: an older iPhone refuses to open a browser with a header", () => {
  for (const version of ["17.4", "17.4.1", "17.10", "18.0", "26.1", "27"])
    expect(opensWithHeaders("ios", version)).toBe(true);
  for (const version of ["15.1", "16.7.10", "17", "17.0.3", "17.3.1"])
    expect(opensWithHeaders("ios", version)).toBe(false);
  // Android's Version is its API level, a number.
  expect(opensWithHeaders("android", 36)).toBe(false);
});

test("a phone that can says so to the server, and the header is the one the API names", () => {
  expect(BROWSER_TICKET).toBe(SERVERS_TOKEN);
  // The module needs a phone: its source is read.
  const browser = readFileSync(
    join(import.meta.dir, "..", "src", "sign-in-browser.ts"),
    "utf8",
  );
  expect(browser.replace(/\s+/g, " ")).toContain(
    "if (opensWithHeaders(Platform.OS, Platform.Version)) CAPABILITIES.push(BROWSER_TICKET);",
  );
  const api = readFileSync(
    join(import.meta.dir, "..", "..", "api", "openapi.yaml"),
    "utf8",
  );
  expect(api).toContain(BROWSER_TICKET_HEADER);
});

test("giving an app one more action opens the browser the same way as connecting it", () => {
  const screen = readFileSync(
    join(import.meta.dir, "..", "app", "connection.tsx"),
    "utf8",
  );
  expect(screen).toContain("openingOf(started)");
  expect(screen).not.toContain("openSignIn(");
});
