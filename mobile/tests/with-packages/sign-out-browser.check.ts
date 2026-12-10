/**
 * Signing out of the phone app signs the phone's browser out too, so Sign in can be somebody else (src/auth.ts).
 *
 * Heidi's report (Android, 2026-12-07): she signed out to sign in with her other account, and Sign in opened a black
 * tab that closed by itself and put her straight back in as the account she had left. Android's sign-in tab is a
 * Chrome Custom Tab, which keeps Chrome's cookies: the app's sign-out revoked its tokens, and OpenBot's session in
 * Chrome (and OpenBot by CopilotKit's) stayed signed in, so the authorization request was answered at once for the
 * same person.
 *
 * The sign-in and sign-out run as on the phone, against a stand-in OpenBot (its metadata, token, revocation and
 * `GET /api/me`) and a stand-in for the browser as each phone's is. Android's: one session shared by every tab, that
 * answers an authorization request straight away for whoever it is signed in as unless asked `prompt=login`, asks the
 * person otherwise, and is signed out by the end-session address. iOS's (`preferEphemeralSession`): private, starting
 * with nobody and keeping nobody. The back end's own test of those two addresses, against the real server, is
 * server/tests/hosted-sign-out.integration.test.ts.
 */

import { afterAll, beforeEach, expect, mock, test } from "bun:test";
import { createHash, randomBytes } from "node:crypto";
import appConfig from "../../app.config";

/** Who signed in with each code, and whose each token is. */
const codes = new Map<string, string>();
const tokens = new Map<string, string>();
const revoked = new Set<string>();

/**
 * Whether the stand-in OpenBot publishes an end-session address, as a hosted one (OpenBot Cloud) does. One on a
 * company's own servers publishes none: sign-out-browser-self-hosted.check.ts runs this file that way, since the app
 * reads the metadata once.
 */
const publishEndSession = process.env.OPENBOT_TEST_NO_END_SESSION !== "1";
const hosted = publishEndSession;

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/.well-known/oauth-authorization-server/api/auth")
      return Response.json({
        issuer: `${origin}/api/auth`,
        authorization_endpoint: `${origin}/api/auth/oauth2/authorize`,
        token_endpoint: `${origin}/api/auth/oauth2/token`,
        revocation_endpoint: `${origin}/api/auth/oauth2/revoke`,
        ...(publishEndSession
          ? { end_session_endpoint: `${origin}/api/auth/hosted/sign-out` }
          : {}),
        scopes_supported: ["openbot", "offline_access"],
        code_challenge_methods_supported: ["S256"],
      });
    if (url.pathname === "/api/auth/oauth2/token") {
      const form = new URLSearchParams(await request.text());
      const given =
        form.get("grant_type") === "authorization_code"
          ? form.get("code")
          : form.get("refresh_token");
      const person =
        form.get("grant_type") === "authorization_code"
          ? codes.get(given ?? "")
          : revoked.has(given ?? "")
            ? undefined
            : tokens.get(given ?? "");
      if (!person) return Response.json({}, { status: 400 });
      const access = `oba_${crypto.randomUUID()}`;
      const refresh = `obr_${crypto.randomUUID()}`;
      tokens.set(access, person);
      tokens.set(refresh, person);
      return Response.json({
        access_token: access,
        refresh_token: refresh,
        expires_in: 3600,
      });
    }
    if (url.pathname === "/api/auth/oauth2/revoke") {
      revoked.add(new URLSearchParams(await request.text()).get("token") ?? "");
      return new Response(null, { status: 200 });
    }
    if (url.pathname === "/api/me") {
      const bearer = (request.headers.get("authorization") ?? "").replace(
        "Bearer ",
        "",
      );
      const person = revoked.has(bearer) ? undefined : tokens.get(bearer);
      if (!person) return new Response(null, { status: 401 });
      return Response.json({ user: { id: person, name: person } });
    }
    return new Response(null, { status: 404 });
  },
});
const origin = `http://127.0.0.1:${server.port}`;
afterAll(() => {
  server.stop(true);
});

const browser = {
  /** Who Android's browser is signed in to OpenBot as, in every tab. */
  signedInAs: null as string | null,
  /** Who types their account in when the browser shows OpenBot's sign-in page. */
  nextPerson: "ada",
  /** The person closes the sign-out tab before the end-session address has finished. */
  closesSignOutTab: false,
  /** Every address opened, in order. */
  opened: [] as string[],
};
const platform = { OS: "android" as "android" | "ios" };

mock.module("react-native", () => ({ Platform: platform }));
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
  openAuthSessionAsync: async (
    address: string,
    returnTo: string,
    options: { preferEphemeralSession?: boolean } = {},
  ) => {
    browser.opened.push(address);
    const url = new URL(address);
    // iOS's private sign-in session starts with nobody signed in and keeps nobody once it closes.
    const remembers =
      platform.OS === "android" || !options.preferEphemeralSession;
    if (url.pathname === "/api/auth/hosted/sign-out") {
      if (browser.closesSignOutTab) return { type: "dismiss" };
      if (remembers) browser.signedInAs = null;
      // OpenBot's signed-out page sends the browser back to the app when asked to (`?app=1`).
      const back = new URL(
        url.searchParams.get("post_logout_redirect_uri") ?? "",
      );
      return back.pathname === "/api/auth/signed-out" &&
        back.searchParams.get("app") === "1"
        ? { type: "success", url: returnTo }
        : { type: "dismiss" };
    }
    // The authorization request: straight back for whoever the browser is signed in as, as the server answers one
    // with a session and an earlier consent, unless asked to sign them in again; otherwise OpenBot's sign-in page.
    const current = remembers ? browser.signedInAs : null;
    const person =
      current && url.searchParams.get("prompt") !== "login"
        ? current
        : browser.nextPerson;
    if (remembers) browser.signedInAs = person;
    const code = crypto.randomUUID();
    codes.set(code, person);
    return {
      type: "success",
      url: `openbotmobile://oauth/callback?code=${code}&state=${url.searchParams.get("state")}`,
    };
  },
}));
mock.module("expo-constants", () => ({
  default: { expoConfig: appConfig },
}));

process.env.EXPO_PUBLIC_SERVER_URL = origin;
(globalThis as { __DEV__?: boolean }).__DEV__ = true;
const { authClient, signIn } = await import("../../src/auth");

/** Who the app is signed in as: whose its access token is, as OpenBot answers `GET /api/me`. */
async function appSignedInAs(): Promise<string | null> {
  const token = await authClient.getAccessToken();
  if (!token) return null;
  const response = await fetch(`${origin}/api/me`, {
    headers: { authorization: `Bearer ${token}` },
  });
  if (!response.ok) return null;
  return ((await response.json()) as { user: { id: string } }).user.id;
}

/** The `prompt` the last authorization request asked for. */
const lastPrompt = () =>
  new URL(browser.opened.at(-1) ?? "").searchParams.get("prompt");

beforeEach(async () => {
  await authClient.signOut().catch(() => undefined);
  secure.clear();
  browser.signedInAs = null;
  browser.nextPerson = "ada";
  browser.closesSignOutTab = false;
  browser.opened.length = 0;
  platform.OS = "android";
});

test.if(hosted)(
  "on Android, signing out signs the browser out too, so Sign in can be somebody else",
  async () => {
    expect(await signIn()).toBe(true);
    expect(await appSignedInAs()).toBe("ada");
    expect(browser.signedInAs).toBe("ada");

    await authClient.signOut();
    expect(await appSignedInAs()).toBeNull();
    // The end-session address, opened in the same browser, naming the app and the way back to it.
    const out = new URL(browser.opened.at(-1) ?? "");
    expect(`${out.origin}${out.pathname}`).toBe(
      `${origin}/api/auth/hosted/sign-out`,
    );
    expect(out.searchParams.get("client_id")).toBe("openbot-mobile");
    expect(out.searchParams.get("post_logout_redirect_uri")).toBe(
      `${origin}/api/auth/signed-out?app=1`,
    );
    expect(browser.signedInAs).toBeNull();

    // Bea signs in on the same phone: the browser asks who, and the app is signed in as her.
    browser.nextPerson = "bea";
    expect(await signIn()).toBe(true);
    expect(await appSignedInAs()).toBe("bea");
  },
);

{
  const why = hosted
    ? "a sign-out tab closed before it finished"
    : "a sign-out on an OpenBot that publishes no end-session address";
  test(`on Android, after ${why}, the browser still remembers the last person, and the next Sign in asks for prompt=login rather than being handed their sign-in`, async () => {
    browser.closesSignOutTab = hosted;
    expect(await signIn()).toBe(true);
    await authClient.signOut();
    expect(browser.signedInAs).toBe("ada");

    browser.nextPerson = "bea";
    expect(await signIn()).toBe(true);
    expect(lastPrompt()).toBe("login");
    expect(await appSignedInAs()).toBe("bea");

    // Only the first sign-in after a sign-out asks: one after that, with no sign-out between, is as before.
    expect(await signIn()).toBe(true);
    expect(lastPrompt()).toBeNull();
  });
}

test.if(hosted)(
  "on iOS, whose sign-in session is private, signing out opens no browser, and Sign in asks as it always did",
  async () => {
    platform.OS = "ios";
    expect(await signIn()).toBe(true);
    const before = browser.opened.length;
    await authClient.signOut();
    expect(browser.opened.length).toBe(before);

    browser.nextPerson = "bea";
    expect(await signIn()).toBe(true);
    expect(lastPrompt()).toBeNull();
    expect(await appSignedInAs()).toBe("bea");
  },
);
