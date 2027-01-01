/**
 * Account access on the phone says what the web app says: a session's device is named as the web app names it
 * (app/src/lib/sessions/device.ts, which reads the agent with Bowser, a library the phone doesn't carry), on agents
 * from real browsers and OpenBot's own apps; and the API's refusals are read as the web app reads them.
 */
import { expect, test } from "bun:test";
import { sessionDevice as webSessionDevice } from "../../app/src/lib/sessions/device";
import {
  accessCount,
  accessList,
  alreadyGone,
  apiKeyDescription,
  currentFirst,
  needsBrowser,
  SESSION_NOT_FOUND,
  sessionDevice,
  signsNobodyIn,
  webPage,
} from "../src/account-access/model";

/** User agents as browsers and OpenBot's apps send them. */
const AGENTS = [
  // Chrome on a Mac, Windows, Linux and Chrome OS.
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36",
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36",
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36",
  "Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36",
  // Safari on a Mac, an iPhone and an iPad.
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Safari/605.1.15",
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1",
  "Mozilla/5.0 (iPad; CPU OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1",
  // Firefox and Edge on the computer, Chrome and Firefox on phones.
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 14.7; rv:133.0) Gecko/20100101 Firefox/133.0",
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36 Edg/138.0.0.0",
  "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Mobile Safari/537.36",
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/138.0.0.0 Mobile/15E148 Safari/604.1",
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/133.0 Mobile/15E148 Safari/605.1.15",
  // OpenBot's own apps, and what says nothing.
  "OpenBot/1.5.0 (iPhone; iOS 26.1)",
  "OpenBot/1.5.0 (Pixel 8; Android 15)",
  "OpenBot/desktop",
  "Mozilla/5.0",
  "",
];

test("every session's device is named and marked as the web app names and marks it", () => {
  for (const agent of [...AGENTS, null]) {
    expect({ agent, ...sessionDevice(agent) }).toEqual({
      agent,
      ...webSessionDevice(agent),
    });
  }
});

/** A refusal as the phone's client throws it. */
const refused = (status: number, code?: string) =>
  Object.assign(new Error("refused"), { status, code });

test("the API's two answers that aren't failures read as what they say; anything else is a failure", async () => {
  expect(signsNobodyIn(refused(503, "SIGN_IN_UNAVAILABLE"))).toBe(true);
  expect(signsNobodyIn(refused(503))).toBe(false);
  // The phone signs in as an app, which the API keeps out of sessions and keys: only in a browser.
  expect(needsBrowser(refused(403, "PERMISSION_DENIED"))).toBe(true);
  expect(needsBrowser(refused(403, "ORGANIZATION_SUSPENDED"))).toBe(false);
  expect(
    await accessList(() => Promise.reject(refused(403, "PERMISSION_DENIED"))),
  ).toEqual({
    state: "browser-only",
  });
  expect(
    await accessList(() => Promise.reject(refused(503, "SIGN_IN_UNAVAILABLE"))),
  ).toEqual({
    state: "unavailable",
  });
  await expect(accessList(() => Promise.reject(refused(500)))).rejects.toThrow(
    "refused",
  );
  // Ended already is what was asked; a proxy's 404 says nothing about the session.
  expect(alreadyGone(refused(404, SESSION_NOT_FOUND), SESSION_NOT_FOUND)).toBe(
    true,
  );
  expect(alreadyGone(refused(404), SESSION_NOT_FOUND)).toBe(false);
});

test("a count is said only for a list the phone may read; a missing count is not zero", () => {
  expect(accessCount({ state: "ready", items: [1, 2, 3] })).toBe("3");
  expect(accessCount({ state: "ready", items: [] })).toBe("0");
  expect(accessCount({ state: "browser-only" })).toBeUndefined();
  expect(accessCount({ state: "unavailable" })).toBeUndefined();
  expect(accessCount(undefined)).toBeUndefined();
});

test("this phone is listed first, a key's row never holds more than its start, and the browser opens the web app's page", () => {
  const at = "2026-12-01T10:00:00.000Z";
  const session = (id: string, current: boolean) => ({
    id,
    createdAt: at,
    lastActiveAt: at,
    expiresAt: at,
    ipAddress: null,
    userAgent: null,
    current,
  });
  expect(
    currentFirst([
      session("a", false),
      session("me", true),
      session("b", false),
    ]).map((one) => one.id),
  ).toEqual(["me", "a", "b"]);
  const line = apiKeyDescription(
    {
      id: "k",
      name: "Nightly",
      start: "ob_7Qx",
      createdAt: at,
      expiresAt: null,
      lastUsedAt: null,
    },
    new Date("2026-12-31T10:00:00.000Z"),
  );
  expect(line.startsWith("ob_7Qx… · Created ")).toBe(true);
  expect(line.endsWith(" · Never used")).toBe(true);
  expect(webPage("https://openbot.example.com/", "/settings/sessions")).toBe(
    "https://openbot.example.com/settings/sessions",
  );
});
