/**
 * Refused as too many requests (429), sign-in says it couldn't reach OpenBot, and keeps the sign-in it has (src/auth.ts).
 * A rate limit is not a server too old to sign the app in: build 7, shut out by the deployment's rate limit, told the
 * person to ask an admin to update OpenBot. And a refresh refused as too many is not the sign-in being over: the
 * refresh token is kept, and tried again later.
 *
 * Sign-in runs as on the phone, against a stand-in OpenBot that answers 429 the way the deployment's rate limit does:
 * its own page, not the API's problem.
 */

import { afterAll, beforeEach, expect, mock, test } from "bun:test";
import { createHash, randomBytes } from "node:crypto";
import appConfig from "../../app.config";

/** Whether the stand-in OpenBot is refusing everything as too many. */
let limited = true;

const tooMany = () =>
  new Response("<html>Too many requests</html>", {
    status: 429,
    headers: { "content-type": "text/html", "retry-after": "60" },
  });
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(request) {
    if (limited) return tooMany();
    const url = new URL(request.url);
    if (url.pathname === "/.well-known/oauth-authorization-server/api/auth")
      return Response.json({
        authorization_endpoint: `${origin}/api/auth/oauth2/authorize`,
        token_endpoint: `${origin}/api/auth/oauth2/token`,
        scopes_supported: ["offline_access"],
        code_challenge_methods_supported: ["S256"],
      });
    // The token endpoint alone is limited: the refresh below is refused as too many.
    if (url.pathname === "/api/auth/oauth2/token") return tooMany();
    return new Response(null, { status: 404 });
  },
});
const origin = `http://127.0.0.1:${server.port}`;
afterAll(() => {
  server.stop(true);
});

/** The phone's secure store. */
const secure = new Map<string, string>();

mock.module("expo-secure-store", () => ({
  getItemAsync: async (key: string) => secure.get(key) ?? null,
  setItemAsync: async (key: string, value: string) => {
    secure.set(key, value);
  },
  deleteItemAsync: async (key: string) => {
    secure.delete(key);
  },
}));
mock.module("expo-crypto", () => ({
  getRandomBytes: (size: number) => new Uint8Array(randomBytes(size)),
  digestStringAsync: async (_algorithm: string, value: string) =>
    createHash("sha256").update(value).digest("base64"),
  CryptoDigestAlgorithm: { SHA256: "SHA-256" },
  CryptoEncoding: { BASE64: "base64" },
  randomUUID: () => crypto.randomUUID(),
}));
mock.module("expo-web-browser", () => ({
  openAuthSessionAsync: async () => ({ type: "cancel" }),
}));
// The phone's platform: iOS, whose sign-in session is private (sign-out-browser.check.ts covers Android's).
mock.module("react-native", () => ({ Platform: { OS: "ios" } }));
mock.module("expo-constants", () => ({
  default: { expoConfig: appConfig },
}));

process.env.EXPO_PUBLIC_SERVER_URL = origin;
(globalThis as { __DEV__?: boolean }).__DEV__ = true;
const { authClient, signIn } = await import("../../src/auth");
const { SERVER_TOO_OLD } = await import("../../src/oauth");

/** Where auth.ts keeps this OpenBot's refresh token. */
const REFRESH_TOKEN_KEY = `openbot-127.0.0.1-${server.port}-refresh-token`;

beforeEach(() => {
  secure.clear();
  limited = true;
});

test("refused as too many, signing in says it couldn't reach OpenBot, never that OpenBot needs updating", async () => {
  const failure = await signIn().then(
    () => undefined,
    (error: unknown) => error,
  );
  expect(failure).toBeInstanceOf(Error);
  expect((failure as Error).message).toBe(
    "Couldn't reach OpenBot. Try again in a moment.",
  );
  expect((failure as Error).message).not.toBe(SERVER_TOO_OLD);
});

test("a refresh refused as too many keeps the sign-in", async () => {
  limited = false;
  secure.set(REFRESH_TOKEN_KEY, "refresh_kept");
  await expect(authClient.getAccessToken()).rejects.toThrow(
    "Couldn't reach OpenBot. Try again in a moment.",
  );
  expect(secure.get(REFRESH_TOKEN_KEY)).toBe("refresh_kept");
});
