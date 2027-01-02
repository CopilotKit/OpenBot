/**
 * An answer to a request that got no verdict is read as lost on the way on the phone exactly where the web app reads
 * it so (../../src/dock/request-writes.ts against app/src/lib/requests/mutations.ts): only a refusal from OpenBot ends a
 * write; a dropped connection or a request given up keeps its key, so "Check again" sends the same write, never a
 * second one. Each app is given what its own client throws for the same thing happening.
 *
 * Here, not in the root's tests: the phone's writes load Expo's modules, which only its own install has.
 *
 *   cd mobile && bun test ./tests/with-packages/lost-on-the-way.check.ts
 */
import { expect, mock, test } from "bun:test";
import appConfig from "../../app.config";

// What the phone's request module reads at load: no request is sent here.
mock.module("../../src/auth", () => ({
  serverUrl: "http://127.0.0.1:9",
  authClient: {
    getAccessToken: async () => "oba_signed-in",
    refreshAfterRefusal: async () => null,
  },
  renewHostedSignIn: async () => {},
  organizationStore: {
    read: async () => null,
    write: async () => {},
    forget: async () => {},
  },
}));
mock.module("expo-crypto", () => ({ randomUUID: () => crypto.randomUUID() }));
mock.module("expo-constants", () => ({ default: { expoConfig: appConfig } }));

const { ApiError } = await import("../../src/api");
const { lostOnTheWay } = await import("../../src/dock/request-writes");
const web = await import("../../../app/src/lib/requests/mutations");
const { ClientError, NoAnswerError } = await import(
  "../../../app/src/lib/client"
);

/** The same thing happening, as each app's client throws it. */
const CASES: [string, unknown, unknown][] = [
  [
    "refused as changed since the person saw it",
    new ApiError("This request changed.", 409, "REQUEST_CHANGED"),
    new ClientError("This request changed.", 409, "REQUEST_CHANGED"),
  ],
  [
    "refused as no longer waiting",
    new ApiError("This request was answered.", 409, "REQUEST_CLOSED"),
    new ClientError("This request was answered.", 409, "REQUEST_CLOSED"),
  ],
  [
    "a page answered in OpenBot's place",
    new ApiError(
      "Request failed (503).",
      503,
      undefined,
      false,
      undefined,
      undefined,
      false,
    ),
    new ClientError("Your answer couldn't be sent. Try again.", 503),
  ],
  [
    "the connection dropped",
    new TypeError("Network request failed"),
    new NoAnswerError(new TypeError("Failed to fetch")),
  ],
  [
    "the request was given up",
    new DOMException("The operation was aborted.", "AbortError"),
    new DOMException("The operation was aborted.", "AbortError"),
  ],
];

test("an answer is lost on the way where the web app says it is", () => {
  for (const [, phone, browser] of CASES)
    expect(lostOnTheWay(phone)).toBe(web.lostOnTheWay(browser));
  expect(CASES.map(([, phone]) => lostOnTheWay(phone))).toEqual([
    false,
    false,
    false,
    true,
    true,
  ]);
});
