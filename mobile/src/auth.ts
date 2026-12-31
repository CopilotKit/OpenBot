/**
 * Who is signed in on this phone, and the token every request to OpenBot is sent with.
 *
 * The app signs in with OAuth (./oauth.ts): the system browser's sign-in session opens OpenBot's authorization page,
 * and comes back with a code the app exchanges for tokens. The access token lives in memory for its hour; the refresh
 * token is kept in the phone's secure store, one for each OpenBot, and rotates on every use. So one refresh runs at a
 * time, and the new refresh token is kept before the old one is let go.
 *
 * `authClient` keeps the shape the screens already read (`useSession`, `signOut`), so a screen doesn't know how the
 * person signed in. The person is who `GET /api/me` says the token belongs to.
 */
import * as Crypto from "expo-crypto";
import * as SecureStore from "expo-secure-store";
import * as WebBrowser from "expo-web-browser";
import { useSyncExternalStore } from "react";
import { Platform } from "react-native";
import { chosenUrl, serverUrl } from "./chosen-server";
import { BROWSER_OPTIONS, openWith } from "./link-company";
import {
  authorizationUrl,
  base64ToBase64Url,
  base64Url,
  CLIENT_ID,
  codeExchange,
  endSessionUrl,
  type Grant,
  METADATA_PATH,
  type Metadata,
  REDIRECT_URI,
  readCallback,
  readGrant,
  readMetadata,
  refreshExchange,
  SERVER_TOO_OLD,
  SIGNED_OUT_URI,
  SignInError,
  signInEnded,
} from "./oauth";
import type { OrganizationStore } from "./organization";
import { clientHeaders } from "./release";
import { ownMetadata } from "./server-address";
import { openSignIn } from "./sign-in-browser";

/** The OpenBot this app talks to, for as long as it runs (./chosen-server.ts). */
export { serverUrl };
const endpoint = new URL(serverUrl);

/** What the phone keeps, named for this OpenBot, so an app pointed at another never reads it. */
const kept = (name: string) =>
  `openbot-${endpoint.host}-${name}`.replace(/[^a-zA-Z0-9._-]/g, "-");
const REFRESH_TOKEN_KEY = kept("refresh-token");

/** An access token this close to its end is replaced before it is used. */
const REFRESH_BEFORE_END_MS = 60_000;
/**
 * An access token OpenBot refused is replaced at most this often. Without it, an address that answers 401 whatever the
 * token would use up a refresh token on every request.
 */
const REFUSED_REFRESH_EVERY_MS = 30_000;

const UNREACHABLE = "Couldn't reach OpenBot. Try again in a moment.";
const NOT_FINISHED = "Sign-in didn't finish. Try again.";

/** The person signed in, as `GET /api/me` names them. */
export type SignedInPerson = { id: string; email?: string; name?: string };

/** What `useSession` answers, in the shape the screens read. */
export type Session = { user: SignedInPerson };
type SessionState = {
  data: Session | null;
  isPending: boolean;
  error: Error | null;
};

let state: SessionState = { data: null, isPending: true, error: null };
const listeners = new Set<() => void>();
function publish(next: SessionState) {
  state = next;
  for (const listener of [...listeners]) listener();
}

let live: { access: string; expires: number } | undefined;
/** Undefined until read from the secure store; null when there is none. */
let refreshToken: string | null | undefined;
let refreshing: Promise<string | null> | undefined;
let lastRefusalRefresh = 0;
/** Whether the sign-in held was made since the app started, rather than kept from before. */
let signedInSinceStart = false;

let metadata: Promise<Metadata> | undefined;
function loadMetadata(): Promise<Metadata> {
  metadata ??= (async () => {
    let response: Response;
    try {
      response = await fetch(`${serverUrl}${METADATA_PATH}`, {
        headers: { ...clientHeaders(), accept: "application/json" },
        credentials: "omit",
      });
    } catch {
      throw new SignInError(UNREACHABLE);
    }
    // Refused as too many (the deployment's rate limit) is not a server too old: it is one to try again in a moment.
    if (response.status >= 500 || response.status === 429)
      throw new SignInError(UNREACHABLE);
    if (!response.ok) throw new SignInError(SERVER_TOO_OLD);
    const found = readMetadata(
      await response.json().catch(() => null),
      __DEV__,
    );
    if (!chosenUrl) return found;
    // An OpenBot the person chose by its address gets their tokens at that address only, whatever it names since.
    const own = ownMetadata(found, chosenUrl);
    if (!own) throw new SignInError(SERVER_TOO_OLD);
    return own;
  })();
  // A failed read is asked again next time.
  metadata.catch(() => {
    metadata = undefined;
  });
  return metadata;
}

type TokenAnswer = { ok: true; grant: Grant } | { ok: false; status: number };
async function tokenRequest(
  address: string,
  form: URLSearchParams,
): Promise<TokenAnswer> {
  let response: Response;
  try {
    response = await fetch(address, {
      method: "POST",
      headers: {
        ...clientHeaders(),
        "content-type": "application/x-www-form-urlencoded",
        accept: "application/json",
      },
      body: form.toString(),
      credentials: "omit",
    });
  } catch {
    throw new SignInError(UNREACHABLE);
  }
  if (!response.ok) return { ok: false, status: response.status };
  return {
    ok: true,
    grant: readGrant(await response.json().catch(() => null)),
  };
}

async function storedRefreshToken(): Promise<string | null> {
  if (refreshToken === undefined)
    refreshToken = await SecureStore.getItemAsync(REFRESH_TOKEN_KEY).catch(
      () => null,
    );
  return refreshToken;
}

async function keep(grant: Grant): Promise<string> {
  if (grant.refreshToken && grant.refreshToken !== refreshToken) {
    refreshToken = grant.refreshToken;
    // Kept before anything else: the old one is already dead at OpenBot. A phone that can't keep it stays signed in
    // while the app runs, and asks again next time.
    await SecureStore.setItemAsync(REFRESH_TOKEN_KEY, grant.refreshToken).catch(
      () => undefined,
    );
  }
  live = {
    access: grant.accessToken,
    expires: Date.now() + grant.expiresIn * 1000 - REFRESH_BEFORE_END_MS,
  };
  return grant.accessToken;
}

async function forget(): Promise<void> {
  signedInSinceStart = false;
  live = undefined;
  refreshToken = null;
  await SecureStore.deleteItemAsync(REFRESH_TOKEN_KEY).catch(() => undefined);
}

/** A new access token from the refresh token, one refresh at a time. Null when the sign-in is over. */
function refresh(): Promise<string | null> {
  refreshing ??= (async () => {
    const old = await storedRefreshToken();
    if (!old) return null;
    const { tokenEndpoint } = await loadMetadata();
    const answer = await tokenRequest(tokenEndpoint, refreshExchange(old));
    if (answer.ok) return keep(answer.grant);
    // Revoked, used twice, or its owner removed: this sign-in is over. Anything else, and it may still be good.
    if (signInEnded(answer.status)) {
      await forget();
      return null;
    }
    throw new SignInError(UNREACHABLE);
  })().finally(() => {
    refreshing = undefined;
  });
  return refreshing;
}

/** The access token to send, refreshed when it is about to end. Null when nobody is signed in. */
async function getAccessToken(): Promise<string | null> {
  if (live && Date.now() < live.expires) return live.access;
  return refresh();
}

/**
 * OpenBot refused `used` as signed out: a new token, when one can be had, to send the request again with. Null when it
 * can't, and the request's refusal stands.
 */
async function refreshAfterRefusal(used: string): Promise<string | null> {
  // Somebody else already replaced it.
  if (live && live.access !== used && Date.now() < live.expires)
    return live.access;
  if (Date.now() - lastRefusalRefresh < REFUSED_REFRESH_EVERY_MS) return null;
  lastRefusalRefresh = Date.now();
  live = undefined;
  return refresh().catch(() => null);
}

/** Who the token belongs to, or null when OpenBot says nobody. */
async function whoIsSignedIn(token: string): Promise<SignedInPerson | null> {
  const ask = (bearer: string) =>
    fetch(`${serverUrl}/api/me`, {
      headers: {
        ...clientHeaders(),
        accept: "application/json",
        authorization: `Bearer ${bearer}`,
      },
      credentials: "omit",
    });
  let response = await ask(token).catch(() => {
    throw new SignInError(UNREACHABLE);
  });
  if (response.status === 401) {
    const again = await refreshAfterRefusal(token);
    if (!again) return null;
    response = await ask(again).catch(() => {
      throw new SignInError(UNREACHABLE);
    });
    if (response.status === 401) return null;
  }
  if (!response.ok) throw new SignInError(UNREACHABLE);
  const body = (await response.json().catch(() => null)) as {
    user?: { id?: unknown; email?: unknown; name?: unknown };
  } | null;
  const user = body?.user;
  if (!user || typeof user.id !== "string") throw new SignInError(UNREACHABLE);
  return {
    id: user.id,
    ...(typeof user.email === "string" ? { email: user.email } : {}),
    ...(typeof user.name === "string" && user.name ? { name: user.name } : {}),
  };
}

/**
 * Read again who is signed in. Unreachable, the person stays as they were, and the error says why. After a fresh
 * sign-in (`fresh`), the organization the person last picked on this phone is let go before anybody reads it: they work
 * in the one they picked as they signed in, which their new token is in.
 */
async function readSession({ fresh = false } = {}): Promise<void> {
  try {
    const token = await getAccessToken();
    const person = token ? await whoIsSignedIn(token) : null;
    if (!person) await forget();
    else if (fresh) await organizationStore.forget(person.id).catch(() => {});
    publish({
      data: person ? { user: person } : null,
      isPending: false,
      error: null,
    });
  } catch (failure) {
    publish({
      data: state.data,
      isPending: false,
      error: failure instanceof Error ? failure : new Error(UNREACHABLE),
    });
  }
}

let started = false;
function subscribe(listener: () => void) {
  listeners.add(listener);
  if (!started) {
    started = true;
    void readSession();
  }
  return () => {
    listeners.delete(listener);
  };
}
const snapshot = () => state;

/**
 * Sign in to OpenBot in the system browser's sign-in session. Resolves false when the person closed the browser, and
 * throws a {@link SignInError} in the person's words when the sign-in was refused or didn't finish.
 */
/**
 * The browser sign-in opens in: on iOS a private one (`preferEphemeralSession`), which keeps no cookies from Safari
 * and none after it closes. So signing in always asks who is signing in, at CopilotKit's sign-in page, and signing
 * out of the app is signing out: a browser that remembered the last person handed their sign-in straight back, so
 * Sign in after Sign out signed the same person in again without asking.
 *
 * Android's browser has no private session to ask for: expo-web-browser's option is iOS's, and Chrome's own
 * (Ephemeral Custom Tabs) is only in an alpha of AndroidX Browser. A Custom Tab keeps Chrome's cookies, OpenBot's
 * session and OpenBot by CopilotKit's with them. So on Android, signing out also signs that browser out
 * ({@link endBrowserSession}), as OpenBot Desktop does in the person's own browser, and the next sign-in asks OpenBot
 * to show its sign-in page whatever the browser remembers ({@link SIGNED_OUT_HERE}).
 */
const SIGN_IN_BROWSER = {
  ...BROWSER_OPTIONS,
  preferEphemeralSession: true,
} as const;

/** Whether the phone's browser keeps the cookies of what it signs in to: Android's Custom Tabs, not iOS's session. */
const browserRemembers = () => Platform.OS === "android";

/**
 * Kept from a sign-out on Android until the next sign-in finishes: that sign-in asks for `prompt=login`, so a browser
 * that still remembers the last person (an OpenBot with no end-session address, or a sign-out tab closed before it
 * finished) shows OpenBot's sign-in page instead of handing their sign-in straight back.
 */
const SIGNED_OUT_HERE = kept("signed-out");

export async function signIn(
  options: { fresh?: boolean } = {},
): Promise<boolean> {
  const found = await loadMetadata();
  // Signing in again replaces the sign-in this phone holds: the old one is ended at OpenBot once the new one is kept.
  const replaced = options.fresh ? await storedRefreshToken() : null;
  const askWho =
    options.fresh ||
    (browserRemembers() &&
      (await SecureStore.getItemAsync(SIGNED_OUT_HERE).catch(() => null)) !==
        null);
  const verifier = base64Url(Crypto.getRandomBytes(32));
  const nonce = base64Url(Crypto.getRandomBytes(16));
  const challenge = base64ToBase64Url(
    await Crypto.digestStringAsync(
      Crypto.CryptoDigestAlgorithm.SHA256,
      verifier,
      { encoding: Crypto.CryptoEncoding.BASE64 },
    ),
  );
  const result = await WebBrowser.openAuthSessionAsync(
    authorizationUrl(found, {
      state: nonce,
      challenge,
      ...(askWho ? { fresh: true } : {}),
    }),
    REDIRECT_URI,
    SIGN_IN_BROWSER,
  );
  if (result.type !== "success") return false;
  const code = readCallback(result.url, {
    state: nonce,
    ...(found.issuer ? { issuer: found.issuer } : {}),
  });
  const answer = await tokenRequest(
    found.tokenEndpoint,
    codeExchange(code, verifier),
  );
  if (!answer.ok) throw new SignInError(NOT_FINISHED);
  // Without a refresh token the person would be asked again within the hour.
  if (!answer.grant.refreshToken) throw new SignInError(SERVER_TOO_OLD);
  await keep(answer.grant);
  signedInSinceStart = true;
  if (replaced && replaced !== answer.grant.refreshToken)
    void revoke(found.revocationEndpoint, [[replaced, "refresh_token"]]);
  publish({ ...state, isPending: true });
  await readSession({ fresh: true });
  if (!state.data) throw state.error ?? new SignInError(NOT_FINISHED);
  await SecureStore.deleteItemAsync(SIGNED_OUT_HERE).catch(() => undefined);
  return true;
}

/**
 * End this phone's sign-in: both tokens revoked at OpenBot where it can be reached, and forgotten here either way. On
 * Android, the browser's own sign-in is ended too ({@link endBrowserSession}).
 */
async function signOut(): Promise<void> {
  const tokens: [string, string][] = [];
  const token = await storedRefreshToken();
  if (token) tokens.push([token, "refresh_token"]);
  if (live) tokens.push([live.access, "access_token"]);
  await forget();
  publish({ data: null, isPending: false, error: null });
  if (browserRemembers())
    await SecureStore.setItemAsync(SIGNED_OUT_HERE, "1").catch(() => undefined);
  const found = await loadMetadata().catch(() => undefined);
  await revoke(found?.revocationEndpoint, tokens);
  if (browserRemembers() && found) await endBrowserSession(found);
}

/** How long leaving an OpenBot waits for it to end the sign-in: it may be one that no longer answers. */
const LEAVE_WITHIN_MS = 4_000;

/**
 * Leave this OpenBot for another (./change-server.ts), from the sign-in screen. Nobody is signed in there, but a
 * sign-in this OpenBot couldn't be asked about (it didn't answer) is still kept: it is forgotten here, and ended at
 * OpenBot if it answers in time. Opens no browser.
 */
async function leave(): Promise<void> {
  const token = await storedRefreshToken();
  await forget();
  if (!token) return;
  await Promise.race([
    loadMetadata()
      .then((found) =>
        revoke(found.revocationEndpoint, [[token, "refresh_token"]]),
      )
      .catch(() => undefined),
    new Promise<void>((done) => setTimeout(done, LEAVE_WITHIN_MS)),
  ]);
}

/**
 * Sign the phone's browser out of OpenBot, in the Custom Tab sign-in used: its end-session address ends OpenBot's
 * session there and, on a hosted OpenBot, the person's OpenBot by CopilotKit session, and comes back to the app
 * ({@link SIGNED_OUT_URI}). Revoking the app's tokens leaves both alive in Chrome, and the next Sign in went straight
 * back as the person who had signed out: a black tab for a moment, and no way to type another address. The way the
 * leaders' Android sign-in libraries sign out (Auth0's `WebAuthProvider.logout`, AppAuth's end-session request).
 *
 * The person is already signed out of the app whatever the browser does: a tab they close, or one that can't open,
 * leaves the next sign-in to ask for `prompt=login` instead.
 */
async function endBrowserSession(found: Metadata): Promise<void> {
  const address = endSessionUrl(found);
  if (!address) return;
  await WebBrowser.openAuthSessionAsync(
    address,
    SIGNED_OUT_URI,
    BROWSER_OPTIONS,
  ).catch(() => undefined);
}

/** End tokens at OpenBot, where it can be reached. A token it can't be told about ends by itself. */
async function revoke(
  revocation: string | undefined,
  tokens: [string, string][],
): Promise<void> {
  if (!revocation) return;
  await Promise.all(
    tokens.map(([value, hint]) =>
      fetch(revocation, {
        method: "POST",
        headers: {
          ...clientHeaders(),
          "content-type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams({
          token: value,
          token_type_hint: hint,
          client_id: CLIENT_ID,
        }).toString(),
        credentials: "omit",
      }).catch(() => undefined),
    ),
  );
}

export const authClient = {
  /** Who is signed in. Pending until the phone has asked OpenBot once. */
  useSession() {
    const current = useSyncExternalStore(subscribe, snapshot, snapshot);
    return { ...current, refetch: () => readSession() };
  },
  getAccessToken,
  refreshAfterRefusal,
  signOut,
  leave,
  /** Whether the person signed in since the app started. */
  signedInSinceStart: () => signedInSinceStart,
  /**
   * Ask OpenBot again who is signed in on this phone, as the app comes back to the front (./away.ts). True once it has
   * answered: a sign-in ended elsewhere is over here by then. False when it couldn't be reached.
   */
  async askWhoIsSignedIn(): Promise<boolean> {
    await readSession();
    return state.error === null;
  },
  /**
   * Forget this phone's sign-in without telling OpenBot, which has already ended it: what follows a request to
   * delete the account, which signs the person out everywhere.
   */
  async signedOutByOpenBot(): Promise<void> {
    await forget();
    publish({ data: null, isPending: false, error: null });
  },
};

/**
 * Open an address in the system browser's sign-in session (./sign-in-browser.ts), never a web view: a company's
 * sign-in is entered where the person can see whose page it is. Resolves when it comes back to `returnTo` or is
 * closed. Linking the company account opens its single-use ticket here (../link-company.ts).
 */
export const openInSystemBrowser = openWith(openSignIn);

/**
 * Where each person's pick of organization is kept on this phone (../organization.ts): beside the sign-in, one place
 * for each OpenBot and each person on it, so a phone people share opens in each one's own pick. A fresh sign-in lets
 * the person's pick go (`readSession`), so they land in the organization they picked as they signed in.
 */
const pickedOrganization = (person: string) =>
  `openbot-${endpoint.host}-organization-${person}`.replace(
    /[^a-zA-Z0-9._-]/g,
    "-",
  );
export const organizationStore: OrganizationStore = {
  read: (person) => SecureStore.getItemAsync(pickedOrganization(person)),
  write: (person, id) =>
    SecureStore.setItemAsync(pickedOrganization(person), id),
  forget: (person) => SecureStore.deleteItemAsync(pickedOrganization(person)),
};

/**
 * Renew a hosted OpenBot's sign-in: its hosted sign-in (`signIn`, a path on this OpenBot) opened in the browser's
 * sign-in session (./sign-in-browser.ts). Somebody still signed in to OpenBot by CopilotKit goes through it with nothing to type; it
 * resolves when the browser comes back or is closed, and the request is then sent again.
 */
export async function renewHostedSignIn(signIn: string): Promise<void> {
  const address = new URL(signIn, serverUrl);
  address.searchParams.set("returnTo", "openbotmobile://renewed");
  await openSignIn(address.href);
}
