/**
 * Account access on the phone (../src/account-access/model.ts) reads the API's answers as the web app's Settings
 * does (app/src/lib/sessions/ and app/src/lib/api-keys/, app/src/components/settings/sessions.tsx and
 * api-keys.tsx): the same codes, the same refusals read as what they say, this device first, and the same line
 * under each session and key. Each refusal is the web app's own `ClientError`, as the API sends it.
 */
import { expect, setDefaultTimeout, test } from "bun:test";
import { apiKeyDescription as webApiKeyDescription } from "../../app/src/components/settings/api-keys";
import { sessionDescription as webSessionDescription } from "../../app/src/components/settings/sessions";
import {
  API_KEY_NOT_FOUND as WEB_API_KEY_NOT_FOUND,
  alreadyRevoked,
} from "../../app/src/lib/api-keys/mutations";
import {
  apiKeysAbsent,
  apiKeysNeedBrowser,
  PERMISSION_DENIED as WEB_PERMISSION_DENIED,
  SIGN_IN_UNAVAILABLE as WEB_SIGN_IN_UNAVAILABLE,
} from "../../app/src/lib/api-keys/queries";
import { ClientError } from "../../app/src/lib/client";
import {
  alreadyEnded,
  SESSION_NOT_FOUND as WEB_SESSION_NOT_FOUND,
} from "../../app/src/lib/sessions/mutations";
import { currentFirst as webCurrentFirst } from "../../app/src/lib/sessions/queries";
import type { ApiKey, Session } from "../src/api/generated/model";
import {
  API_KEY_NOT_FOUND,
  alreadyGone,
  apiKeyDescription,
  currentFirst,
  needsBrowser,
  PERMISSION_DENIED,
  SESSION_NOT_FOUND,
  SIGN_IN_UNAVAILABLE,
  sessionDescription,
  signsNobodyIn,
} from "../src/account-access/model";

// It loads the web app's Settings screens, whose modules are many: 15 s, not bun's default 5 s.
setDefaultTimeout(15_000);

test("the API's codes are the web app's", () => {
  expect({
    SIGN_IN_UNAVAILABLE,
    PERMISSION_DENIED,
    SESSION_NOT_FOUND,
    API_KEY_NOT_FOUND,
  }).toEqual({
    SIGN_IN_UNAVAILABLE: WEB_SIGN_IN_UNAVAILABLE,
    PERMISSION_DENIED: WEB_PERMISSION_DENIED,
    SESSION_NOT_FOUND: WEB_SESSION_NOT_FOUND,
    API_KEY_NOT_FOUND: WEB_API_KEY_NOT_FOUND,
  });
});

/** Refusals as the API sends them to the lists and to ending a session or a key, and some that look like them. */
const REFUSALS = [
  new ClientError("OpenBot signs nobody in.", 503, "SIGN_IN_UNAVAILABLE"),
  new ClientError("Service Unavailable", 503),
  new ClientError("Bad gateway", 503, "UPSTREAM_UNAVAILABLE"),
  new ClientError("Only in a browser.", 403, "PERMISSION_DENIED"),
  new ClientError("Suspended.", 403, "ORGANIZATION_SUSPENDED"),
  new ClientError("Forbidden", 403),
  new ClientError("That session has ended.", 404, "SESSION_NOT_FOUND"),
  new ClientError("That key is gone.", 404, "API_KEY_NOT_FOUND"),
  new ClientError("Not Found", 404),
  new ClientError("Not found.", 404, "NOT_FOUND"),
  new ClientError("Something went wrong.", 500),
  new ClientError("Signed out.", 401, "UNAUTHORIZED"),
];

test("every refusal is read as the web app reads it", () => {
  for (const error of REFUSALS) {
    const said = { status: error.status, code: error.code };
    expect({
      ...said,
      signsNobodyIn: signsNobodyIn(error),
      needsBrowser: needsBrowser(error),
      sessionEnded: alreadyGone(error, SESSION_NOT_FOUND),
      keyRevoked: alreadyGone(error, API_KEY_NOT_FOUND),
    }).toEqual({
      ...said,
      signsNobodyIn: apiKeysAbsent(error),
      needsBrowser: apiKeysNeedBrowser(error),
      sessionEnded: alreadyEnded(error),
      keyRevoked: alreadyRevoked(error),
    });
  }
});

const session = (
  id: string,
  current: boolean,
  extra: Partial<Session> = {},
): Session => ({
  id,
  createdAt: "2026-11-02T09:15:00.000Z",
  lastActiveAt: "2026-12-30T17:40:00.000Z",
  expiresAt: "2027-01-30T17:40:00.000Z",
  ipAddress: null,
  userAgent: null,
  current,
  ...extra,
});

test("this device is listed first, the rest in the API's order, as the web app lists them", () => {
  const lists = [
    [session("a", false), session("me", true), session("b", false)],
    [session("me", true)],
    [session("a", false), session("b", false)],
    [],
  ];
  for (const sessions of lists) {
    expect(currentFirst(sessions).map((one) => one.id)).toEqual(
      webCurrentFirst(sessions).map((one) => one.id),
    );
  }
});

const THIS_DEVICE = [
  session("me", true),
  session("me", true, { ipAddress: "203.0.113.24" }),
  session("me", true, {
    ipAddress: "2001:db8::1",
    createdAt: "2026-02-28T23:59:00.000Z",
  }),
];

/**
 * A session's line with each separator as the phone writes it. The web app's keeps each dot on the line of the words
 * before it (a no-break space before the dot), which the phone's doesn't: that is held apart, below, so the words are
 * compared here.
 */
const loose = (line: string) => line.replaceAll(" · ", " · ");

test("this device's line says what the web app's says: Active now, when it signed in, where from", () => {
  for (const one of THIS_DEVICE) {
    expect(sessionDescription(one)).toBe(loose(webSessionDescription(one)));
  }
});

// Known difference: the web is the reference; see the phonecopies report.
test.failing("a session's line keeps each dot with the words before it, as the web app's does", () => {
  for (const one of THIS_DEVICE) {
    expect(sessionDescription(one)).toBe(webSessionDescription(one));
  }
});

// Known difference: the web is the reference; see the phonecopies report.
test.failing("another device's line says when it was last active as the web app does", () => {
  const now = new Date();
  const earlier = new Date(now.getTime() - 3 * 60 * 60_000).toISOString();
  const other = session("a", false, {
    lastActiveAt: earlier,
    ipAddress: "198.51.100.7",
  });
  expect(sessionDescription(other, now)).toBe(
    loose(webSessionDescription(other)),
  );
});

const NOW = new Date("2026-12-31T10:00:00.000Z");

const key = (extra: Partial<ApiKey> = {}): ApiKey => ({
  id: "k",
  name: "Nightly export",
  start: "ob_7Qx",
  createdAt: "2026-12-01T10:00:00.000Z",
  expiresAt: null,
  lastUsedAt: null,
  ...extra,
});

test("a key's line reads as the web app's: its start, when it was made, never used, when it ends", () => {
  for (const one of [
    key(),
    key({ start: null }),
    key({ expiresAt: "2027-03-01T00:00:00.000Z" }),
    key({ expiresAt: "2026-12-15T00:00:00.000Z" }),
    key({ expiresAt: NOW.toISOString() }),
  ]) {
    expect(apiKeyDescription(one, NOW)).toBe(
      webApiKeyDescription(one, NOW.getTime()),
    );
  }
});

// Known difference: the web is the reference; see the phonecopies report.
test.failing("a used key's line says when it was last used as the web app does", () => {
  const now = new Date();
  const used = key({
    lastUsedAt: new Date(now.getTime() - 2 * 24 * 60 * 60_000).toISOString(),
  });
  expect(apiKeyDescription(used, now)).toBe(
    webApiKeyDescription(used, now.getTime()),
  );
});
