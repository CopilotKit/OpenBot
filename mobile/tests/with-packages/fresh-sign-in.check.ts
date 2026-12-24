/**
 * A fresh sign-in lands the person in the organization they picked as they signed in (src/auth.ts): the organization
 * they last picked on this phone is let go, so the server's answer (the one their token was signed in to) stands.
 *
 * The sign-in runs as on the phone, against a stand-in OpenBot: its metadata, the system browser's sign-in session
 * coming back with a code, the token exchange and `GET /api/me`.
 */

import { afterAll, beforeEach, expect, mock, test } from "bun:test";
import { createHash, randomBytes } from "node:crypto";
import appConfig from "../../app.config";
import { workingIn } from "../../src/organization";

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/.well-known/oauth-authorization-server/api/auth")
      return Response.json({
        authorization_endpoint: `${origin}/api/auth/oauth2/authorize`,
        token_endpoint: `${origin}/api/auth/oauth2/token`,
        scopes_supported: ["offline_access"],
        code_challenge_methods_supported: ["S256"],
      });
    if (url.pathname === "/api/auth/oauth2/token")
      return Response.json({
        access_token: "access",
        refresh_token: "refresh",
        expires_in: 3600,
      });
    if (url.pathname === "/api/me")
      return Response.json({ user: { id: "ada", name: "Ada" } });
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
// The person signs in at OpenBot and picks an organization there; the browser comes back with this sign-in's code.
mock.module("expo-web-browser", () => ({
  openAuthSessionAsync: async (address: string) => {
    const state = new URL(address).searchParams.get("state");
    return {
      type: "success",
      url: `openbotmobile://oauth/callback?code=code&state=${state}`,
    };
  },
}));
// The phone's platform: iOS, whose sign-in session is private (sign-out-browser.check.ts covers Android's).
mock.module("react-native", () => ({ Platform: { OS: "ios" } }));
mock.module("expo-constants", () => ({
  default: { expoConfig: appConfig },
}));

process.env.EXPO_PUBLIC_SERVER_URL = origin;
(globalThis as { __DEV__?: boolean }).__DEV__ = true;
const { organizationStore, signIn } = await import("../../src/auth");

/** The organizations ada is in, as the server lists them for her new token: signed in to `second`. */
const LISTED = [{ id: "first" }, { id: "second", active: true }];

beforeEach(() => {
  secure.clear();
});

test("a fresh sign-in lets go of the organization last picked on the phone, so the person works in the one they signed in to", async () => {
  await organizationStore.write("ada", "first");
  expect(await organizationStore.read("ada")).toBe("first");

  expect(await signIn()).toBe(true);

  const picked = await organizationStore.read("ada");
  expect(picked).toBeNull();
  expect(workingIn(LISTED, picked)).toBe("second");
});
