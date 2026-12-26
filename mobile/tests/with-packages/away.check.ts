/**
 * Coming back to the app (src/away.ts) with the phone's own sign-in (src/auth.ts), against a stand-in OpenBot: the
 * chats stay covered until OpenBot has said whether this phone is still signed in, and a phone signed out from another
 * device meanwhile is signed out here before the cover lifts.
 */

import { afterAll, beforeEach, expect, mock, test } from "bun:test";
import { createHash, randomBytes } from "node:crypto";
import { waitUntil } from "../../../tests/support/wait-until";
import appConfig from "../../app.config";
import { type AwayCover, watchAway } from "../../src/away";

/** Whether OpenBot still honours this phone's sign-in, and whether it can be reached. */
let ended = false;
let reachable = true;
let asked = 0;

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(request) {
    const url = new URL(request.url);
    if (!reachable) return new Response(null, { status: 503 });
    if (url.pathname === "/.well-known/oauth-authorization-server/api/auth")
      return Response.json({
        authorization_endpoint: `${origin}/api/auth/oauth2/authorize`,
        token_endpoint: `${origin}/api/auth/oauth2/token`,
        scopes_supported: ["offline_access"],
        code_challenge_methods_supported: ["S256"],
      });
    if (url.pathname === "/api/auth/oauth2/token")
      return ended
        ? Response.json({ error: "invalid_grant" }, { status: 400 })
        : Response.json({
            access_token: "access",
            refresh_token: "refresh",
            expires_in: 3600,
          });
    if (url.pathname === "/api/me") {
      asked += 1;
      return ended
        ? new Response(null, { status: 401 })
        : Response.json({ user: { id: "ada", name: "Ada" } });
    }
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
  openAuthSessionAsync: async (address: string) => {
    const state = new URL(address).searchParams.get("state");
    return {
      type: "success",
      url: `openbotmobile://oauth/callback?code=code&state=${state}`,
    };
  },
}));
mock.module("react-native", () => ({ Platform: { OS: "ios" } }));
mock.module("expo-constants", () => ({
  default: { expoConfig: appConfig },
}));

process.env.EXPO_PUBLIC_SERVER_URL = origin;
(globalThis as { __DEV__?: boolean }).__DEV__ = true;
const { authClient, signIn } = await import("../../src/auth");

/** The app with somebody signed in, and each cover it showed with whether the phone still held a sign-in then. */
async function opened() {
  expect(await signIn()).toBe(true);
  asked = 0;
  const shown: { cover: AwayCover; signedIn: boolean }[] = [];
  const away = watchAway({
    askSignIn: authClient.askWhoIsSignedIn,
    show: (cover) => shown.push({ cover, signedIn: secure.size > 0 }),
  });
  return { away, shown, covers: () => shown.map((one) => one.cover) };
}

beforeEach(() => {
  secure.clear();
  ended = false;
  reachable = true;
});

test("a phone signed out while it was away is signed out before the cover lifts", async () => {
  const { away, shown, covers } = await opened();
  away.moved("inactive");
  expect(covers()).toEqual(["away"]);
  away.moved("background");
  ended = true;
  away.moved("active");
  expect(shown.at(-1)).toEqual({ cover: "checking", signedIn: true });
  await waitUntil(
    async () => covers().at(-1) === "none",
    () => `the cover to lift: ${covers()}`,
  );
  expect(shown.at(-1)).toEqual({ cover: "none", signedIn: false });
  away.stop();
});

test("a phone that can't reach OpenBot stays covered until the network is back and OpenBot has answered", async () => {
  const { away, shown, covers } = await opened();
  away.moved("inactive");
  away.moved("background");
  reachable = false;
  away.moved("active");
  await waitUntil(
    async () => covers().at(-1) === "unreachable",
    () => `the cover to say so: ${covers()}`,
  );
  // An alert closing over it lifts nothing.
  away.moved("inactive");
  away.moved("active");
  await waitUntil(
    async () => covers().at(-1) === "unreachable",
    () => `the cover to say so again: ${covers()}`,
  );
  expect(covers()).not.toContain("none");
  reachable = true;
  away.online();
  await waitUntil(
    async () => covers().at(-1) === "none",
    () => `the cover to lift: ${covers()}`,
  );
  expect(shown.at(-1)).toEqual({ cover: "none", signedIn: true });
  away.stop();
});

test("something of the phone's in front for a moment covers the app and asks nothing", async () => {
  const { away, covers } = await opened();
  away.moved("inactive");
  away.moved("active");
  expect(covers()).toEqual(["away", "none"]);
  expect(asked).toBe(0);
  away.stop();
});
