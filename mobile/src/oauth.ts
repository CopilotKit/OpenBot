/**
 * Signing the phone in to OpenBot: OAuth 2.1 authorization code with PKCE (S256), as the public client `openbot-mobile`
 * the server keeps for this app (the back end's auth/oauth.ts). It is the one way in that works on every OpenBot: on
 * OpenBot Cloud the authorization page sends the person through OpenBot by CopilotKit, and a self-hosted OpenBot shows
 * its own sign-in. A cookie session can't come back to the app from a hosted sign-in, so the app holds tokens instead.
 *
 * The phone opens the authorization endpoint in the system browser's sign-in session, and the browser returns to
 * {@link REDIRECT_URI} with a code. The app exchanges the code and its verifier for an access token that lasts an hour
 * and a refresh token that rotates on every use. The server accepts the custom scheme only where it runs the app
 * (EXPO_PROJECT_ID); PKCE is what makes a code caught by another app worthless.
 *
 * This file is only the protocol: what to ask, and how to read the answers. It imports nothing that needs a phone, so
 * it can be tested. ./auth.ts drives it with the phone's browser, crypto and secure store.
 */
import { notAvailableSentence } from "./shared-copy/feature-gates";

/** The client the server keeps for this app. */
export const CLIENT_ID = "openbot-mobile";

/** Where the browser comes back to. The server names exactly this address for {@link CLIENT_ID}. */
export const REDIRECT_URI = "openbotmobile://oauth/callback";

/** Where the authorization server's metadata is, under the server's address (RFC 8414, Better Auth's base). */
export const METADATA_PATH = "/.well-known/oauth-authorization-server/api/auth";

/** The scope that gives a refresh token. Without it the person would sign in again every hour. */
export const OFFLINE_ACCESS = "offline_access";

/**
 * The scope for OpenBot's own apps: every other scope, decided as each request is made, so a sign-in also gets scopes
 * added after it, and the address the browser opens stays short. A server that doesn't list it is asked for every
 * scope it lists instead.
 */
export const OPENBOT_SCOPE = "openbot";

/** What the app needs from the metadata. */
export type Metadata = {
  authorizationEndpoint: string;
  tokenEndpoint: string;
  revocationEndpoint?: string;
  /** A hosted OpenBot's sign-out page, which signs the browser out of OpenBot by CopilotKit too. */
  endSessionEndpoint?: string;
  /** The name the server gives itself, in its answers too ({@link readCallback}). */
  issuer?: string;
  /** Whether the server says it names itself in every answer. */
  namesItself?: true;
  /** Every scope the server lists. */
  scopes: string[];
};

/** What a token answer gives. `refreshToken` is absent when the server kept the one it was given. */
export type Grant = {
  accessToken: string;
  refreshToken?: string;
  /** Seconds. */
  expiresIn: number;
};

/** A sign-in that did not finish, in the words the person is shown. */
export class SignInError extends Error {
  constructor(
    message: string,
    /** The OAuth error code, when the server gave one. */
    readonly code?: string,
  ) {
    super(message);
    this.name = "SignInError";
  }
}

/** The sentence for a server too old to sign the app in this way. */
export const SERVER_TOO_OLD =
  "You can't sign in to this OpenBot from OpenBot Mobile yet. Ask an admin to update OpenBot.";

/** An address the app may send the person or a token to: https, or http only in a development build. */
function usable(value: unknown, development: boolean): value is string {
  if (typeof value !== "string") return false;
  try {
    const url = new URL(value);
    if (url.username || url.password || url.hash) return false;
    return (
      url.protocol === "https:" || (development && url.protocol === "http:")
    );
  } catch {
    return false;
  }
}

/** The metadata as the server answered it, or why it can't be used. */
export function readMetadata(body: unknown, development = false): Metadata {
  if (!body || typeof body !== "object") throw new SignInError(SERVER_TOO_OLD);
  const document = body as Record<string, unknown>;
  const {
    authorization_endpoint: authorization,
    token_endpoint: token,
    revocation_endpoint: revocation,
    end_session_endpoint: endSession,
    issuer,
    authorization_response_iss_parameter_supported: namesItself,
    scopes_supported: scopes,
    code_challenge_methods_supported: methods,
  } = document;
  if (!usable(authorization, development) || !usable(token, development))
    throw new SignInError(SERVER_TOO_OLD);
  const listed = Array.isArray(scopes)
    ? scopes.filter((scope): scope is string => typeof scope === "string")
    : [];
  if (!listed.includes(OFFLINE_ACCESS)) throw new SignInError(SERVER_TOO_OLD);
  if (!Array.isArray(methods) || !methods.includes("S256"))
    throw new SignInError(SERVER_TOO_OLD);
  return {
    authorizationEndpoint: authorization,
    tokenEndpoint: token,
    ...(usable(revocation, development)
      ? { revocationEndpoint: revocation }
      : {}),
    ...(usable(endSession, development)
      ? { endSessionEndpoint: endSession }
      : {}),
    ...(typeof issuer === "string" ? { issuer } : {}),
    ...(namesItself === true ? { namesItself } : {}),
    scopes: listed,
  };
}

/** Bytes as standard base64. */
export function base64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/** Bytes as base64url without padding (RFC 7636's encoding of the verifier and the challenge). */
export function base64Url(bytes: Uint8Array): string {
  return base64ToBase64Url(base64(bytes));
}

/** Standard base64 (what expo-crypto's digest answers) as base64url without padding. */
export function base64ToBase64Url(base64: string): string {
  return base64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/**
 * What the app asks for: `openbot` and `offline_access` where the server offers `openbot`, else every scope it lists,
 * since the app's screens use the whole API.
 */
export function scopesToAsk(listed: readonly string[]): string[] {
  return listed.includes(OPENBOT_SCOPE)
    ? [OPENBOT_SCOPE, OFFLINE_ACCESS]
    : [...listed];
}

/**
 * The address the browser opens to sign in. `fresh` asks OpenBot to sign the person in again though the browser
 * still remembers them (OpenID Connect's `prompt=login`): what deleting the account needs, which takes only a
 * sign-in from the last ten minutes, and the first sign-in after a sign-out on Android (../auth.ts), so a browser that
 * still remembers the last person shows OpenBot's sign-in page rather than signing them straight back in.
 */
export function authorizationUrl(
  metadata: Metadata,
  {
    state,
    challenge,
    fresh,
  }: { state: string; challenge: string; fresh?: boolean },
): string {
  const url = new URL(metadata.authorizationEndpoint);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", CLIENT_ID);
  url.searchParams.set("redirect_uri", REDIRECT_URI);
  url.searchParams.set("scope", scopesToAsk(metadata.scopes).join(" "));
  url.searchParams.set("state", state);
  url.searchParams.set("code_challenge", challenge);
  url.searchParams.set("code_challenge_method", "S256");
  if (fresh) url.searchParams.set("prompt", "login");
  return url.href;
}

/**
 * Where the browser comes back to once a sign-out has ended its session at OpenBot: OpenBot's signed-out page sends it
 * here (`?app=1`, the back end's auth/oauth-pages.ts `signedOutPage`), which brings the app to the front and, on
 * Android, takes the Custom Tab away.
 */
export const SIGNED_OUT_URI = "openbotmobile://signed-out";

/** OpenBot's signed-out page, on the origin the browser signs in at. */
const SIGNED_OUT_PATH = "/api/auth/signed-out";

/**
 * The address that signs the browser out of OpenBot (OpenID Connect RP-Initiated Logout's `end_session_endpoint`): on
 * a hosted OpenBot, OpenBot's session in that browser and the person's OpenBot by CopilotKit session with it. It names
 * this app (`client_id`) and comes back to the signed-out page on the authorization endpoint's origin, which sends the
 * browser back to the app ({@link SIGNED_OUT_URI}). No `id_token_hint`: the app keeps no ID token. OpenBot Desktop
 * sends the same, without `?app=1`. Undefined when the server publishes none, as one on a company's own servers.
 *
 * A server from before `?app=1` shows its signed-out page as it does for Desktop, and the person closes the tab: both
 * sessions have ended all the same.
 */
export function endSessionUrl(metadata: Metadata): string | undefined {
  if (!metadata.endSessionEndpoint) return undefined;
  const url = new URL(metadata.endSessionEndpoint);
  url.searchParams.set("client_id", CLIENT_ID);
  url.searchParams.set(
    "post_logout_redirect_uri",
    `${new URL(metadata.authorizationEndpoint).origin}${SIGNED_OUT_PATH}?app=1`,
  );
  return url.href;
}

/** The sentence for an OAuth error the authorization endpoint sent back. */
function refusedSentence(code: string): string {
  if (code === "access_denied") return "Sign-in was cancelled.";
  if (code === "invalid_redirect" || code === "invalid_client")
    // Set up where OpenBot runs, not by any admin's switch: said as the one rule says it (shared/feature-gates.ts).
    return notAvailableSentence("OpenBot Mobile");
  return "Sign-in didn't finish. Try again.";
}

/**
 * The code in the address the browser came back to. Anything that is not this sign-in's answer is refused, a code and an
 * error alike: another address, another `state`, or a server that names itself (`iss`, RFC 9207) as anything but exactly
 * the `issuer` in its metadata. One whose metadata says it always names itself (`namesItself`) has to.
 */
export function readCallback(
  returned: string,
  {
    state,
    issuer,
    namesItself,
  }: { state: string } & Pick<Metadata, "issuer" | "namesItself">,
): string {
  let url: URL;
  try {
    url = new URL(returned);
  } catch {
    throw new SignInError("Sign-in didn't finish. Try again.");
  }
  const expected = new URL(REDIRECT_URI);
  if (
    url.protocol !== expected.protocol ||
    url.host !== expected.host ||
    url.pathname !== expected.pathname
  )
    throw new SignInError("Sign-in didn't finish. Try again.");
  const params = url.searchParams;
  if (params.get("state") !== state)
    throw new SignInError("Sign-in didn't finish. Try again.");
  const iss = params.get("iss");
  if (iss === null ? namesItself : iss !== issuer)
    throw new SignInError("Sign-in didn't finish. Try again.");
  const error = params.get("error");
  if (error) throw new SignInError(refusedSentence(error), error);
  const code = params.get("code");
  if (!code) throw new SignInError("Sign-in didn't finish. Try again.");
  return code;
}

/** The form a token request sends to exchange the code. */
export function codeExchange(code: string, verifier: string): URLSearchParams {
  return new URLSearchParams({
    grant_type: "authorization_code",
    code,
    redirect_uri: REDIRECT_URI,
    client_id: CLIENT_ID,
    code_verifier: verifier,
  });
}

/** The form a token request sends to replace the access token. */
export function refreshExchange(refreshToken: string): URLSearchParams {
  return new URLSearchParams({
    grant_type: "refresh_token",
    refresh_token: refreshToken,
    client_id: CLIENT_ID,
  });
}

/** A token answer, or why it can't be used. */
export function readGrant(body: unknown): Grant {
  if (!body || typeof body !== "object")
    throw new SignInError("Sign-in didn't finish. Try again.");
  const answer = body as Record<string, unknown>;
  const {
    access_token: access,
    refresh_token: refresh,
    expires_in: expires,
  } = answer;
  if (typeof access !== "string" || !access)
    throw new SignInError("Sign-in didn't finish. Try again.");
  return {
    accessToken: access,
    ...(typeof refresh === "string" && refresh
      ? { refreshToken: refresh }
      : {}),
    expiresIn:
      typeof expires === "number" && Number.isFinite(expires) && expires > 0
        ? expires
        : 3600,
  };
}

/**
 * Whether a refused token request means the sign-in is over (the refresh token was revoked, used twice, or its owner
 * removed), as opposed to the server being unreachable, failing for a while, or refusing too many requests (429), when
 * the sign-in may still be good.
 */
export function signInEnded(status: number): boolean {
  return status >= 400 && status < 500 && status !== 429;
}
