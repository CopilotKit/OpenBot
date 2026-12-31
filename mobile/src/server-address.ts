/**
 * The web address of a company's own OpenBot, as somebody types it, made into the one the app talks to, and checked to
 * be an OpenBot this app can sign in to. OpenBot Desktop asks the same of the same address, in the same words
 * (desktop/src-tauri/src/connected/address.rs).
 *
 * Everything asked is public and goes to that address alone: what it offers (`deployment`, which every OpenBot answers
 * before sign-in), how an app signs in to it (its authorization server metadata), and whether it takes the sign-in of
 * the app from the stores, which it does only once its admin has set it up (EXPO_PROJECT_ID). No token is held or sent.
 *
 * It imports nothing that needs a phone, so it can be tested. ./chosen-server.ts keeps the answer.
 */
import { compatibility, phoneUpdateDetail } from "./client-version";
import {
  authorizationUrl,
  METADATA_PATH,
  type Metadata,
  readMetadata,
} from "./oauth";
import { notAvailableSentence } from "./shared-copy/feature-gates";

/** Where an app talks to OpenBot Cloud. */
export const CLOUD = "https://api.open.bot";
/** The addresses people know OpenBot Cloud by: its site, and its web app. */
const CLOUD_HOSTS = ["open.bot", "www.open.bot", "my.open.bot", "api.open.bot"];

/** How long one question may take before the address counts as not answering. */
const ANSWER_WITHIN_MS = 15_000;

/** This device itself, where a development build's OpenBot runs. 10.0.2.2 is that, from Android's emulator. */
const LOCAL_HOSTS = ["localhost", "127.0.0.1", "[::1]", "10.0.2.2"];

/** Why an address can't be used, in the words the person is shown. */
export class ServerAddressError extends Error {
  constructor(
    message: string,
    /** Whether the address is what to change, so the sentence belongs to its field. */
    readonly field = false,
  ) {
    super(message);
    this.name = "ServerAddressError";
  }
}

const notAnAddress = () =>
  new ServerAddressError(
    "That isn't an address OpenBot can connect to. Use one that starts with https://, such as https://openbot.example.com.",
    true,
  );
const notOpenBot = (host: string) =>
  new ServerAddressError(
    `There's no OpenBot at ${host}. Check the address with whoever runs your OpenBot.`,
    true,
  );
const tooOld = (host: string) =>
  new ServerAddressError(
    `The OpenBot at ${host} is on a release this app can't connect to yet. Ask whoever runs it to update OpenBot.`,
  );
const busy = (host: string) =>
  new ServerAddressError(
    `The OpenBot at ${host} isn't answering right now. Try again in a moment.`,
  );

/**
 * An address the app may hold a sign-in with, as its origin alone: https, or http to this device in a development
 * build. Undefined for anything else, a user name or password in it included.
 */
export function serverOrigin(
  address: string,
  development: boolean,
): string | undefined {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return undefined;
  }
  if (url.username || url.password || !url.hostname) return undefined;
  const local = LOCAL_HOSTS.includes(url.hostname);
  if (development && local && /^https?:$/.test(url.protocol)) return url.origin;
  // A name with no dot is one computer's own word for another, which a phone can't look up.
  if (url.protocol !== "https:" || local || !url.hostname.includes("."))
    return undefined;
  return url.origin;
}

/**
 * What somebody typed as the address to ask: no scheme is https, and a page's address is its site's. OpenBot Cloud's
 * site and web app are its address for apps.
 */
export function typedServer(typed: string, development = false): string {
  const text = typed.trim();
  if (!text || /\s/.test(text)) throw notAnAddress();
  const origin = serverOrigin(
    /^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`,
    development,
  );
  if (!origin) throw notAnAddress();
  return CLOUD_HOSTS.includes(new URL(origin).host) ? CLOUD : origin;
}

/**
 * The domain a name is under, when that has a dot in it itself: `open.bot` for `api.open.bot`, and none for `open.bot`.
 * Names only: an IP address has no parent domain.
 */
function parentDomain({ hostname }: URL): string | undefined {
  if (hostname.startsWith("[") || /^[\d.]+$/.test(hostname)) return undefined;
  const parent = hostname.slice(hostname.indexOf(".") + 1).toLowerCase();
  return hostname.includes(".") && parent.includes(".") ? parent : undefined;
}

/**
 * Whether a page for the person's browser is where the OpenBot at `origin` may send it: that address itself, or, over
 * https and on the same port, a sibling name under the same parent domain. An OpenBot can answer apps and people's
 * browsers on two names, as OpenBot Cloud does (`api.open.bot` and `my.open.bot`).
 */
function ownPage(address: string, origin: string): boolean {
  let page: URL;
  try {
    page = new URL(address);
  } catch {
    return false;
  }
  const home = new URL(origin);
  if (page.origin === home.origin) return true;
  const parent = parentDomain(home);
  return (
    page.protocol === "https:" &&
    home.protocol === "https:" &&
    page.port === home.port &&
    parent !== undefined &&
    parentDomain(page) === parent
  );
}

/**
 * The metadata of an OpenBot the person chose, held to its own address: its tokens are only ever sent there, and the
 * browser only to a page of its own ({@link ownPage}). The name it gives itself (`issuer`), which its sign-in answers are
 * checked against, is held to the same addresses as its sign-in page. One whose token endpoint, sign-in page or name is
 * anywhere else, or that gives itself no name, isn't usable: every OpenBot an app can sign in to has given one. A
 * revocation endpoint or sign-out page anywhere else is left out.
 */
export function ownMetadata(found: Metadata, origin: string): Metadata | null {
  const { revocationEndpoint, endSessionEndpoint, ...rest } = found;
  if (
    new URL(found.tokenEndpoint).origin !== origin ||
    !ownPage(found.authorizationEndpoint, origin) ||
    !found.issuer ||
    !ownPage(found.issuer, origin)
  )
    return null;
  return {
    ...rest,
    ...(revocationEndpoint && new URL(revocationEndpoint).origin === origin
      ? { revocationEndpoint }
      : {}),
    ...(endSessionEndpoint && ownPage(endSessionEndpoint, origin)
      ? { endSessionEndpoint }
      : {}),
  };
}

/**
 * Whether a request failed on the address's certificate. The phone says so only in the failure's text: iOS's
 * NSURLError sentences, in English as the app is, and Android's TLS exceptions.
 */
export function isCertificateFailure(failure: unknown): boolean {
  return (
    failure instanceof Error &&
    /certificate|certpath|trust anchor|\bSSL|\bTLS\b|secure connection/i.test(
      failure.message,
    )
  );
}

export type ServerCheck = {
  /** Where an OpenBot says what it is, as the generated client writes it. */
  deploymentPath: string;
  /** Whether this is a development build, which may use http to this device. */
  development: boolean;
  /** This app's release. Undefined for a build that names none, which is never refused for a version. */
  release: string | undefined;
  /** What the app names itself in, on every request. */
  headers: Record<string, string>;
  /** Whether the phone has no connection at all. */
  offline: () => Promise<boolean>;
};

/**
 * The origin of the OpenBot at an address, once it is one this app can sign in to. Throws a {@link ServerAddressError}
 * that says what is wrong. An address that leads to OpenBot's own (a site that sends its visitors on, or a web app
 * whose OpenBot answers apps elsewhere) is followed there once, and that address is checked in full.
 */
export async function findServer(
  origin: string,
  check: ServerCheck,
  followed = false,
): Promise<string> {
  const host = new URL(origin).host;
  const ask = async (address: string) => {
    const stop = new AbortController();
    const timer = setTimeout(() => stop.abort(), ANSWER_WITHIN_MS);
    try {
      const response = await fetch(address, {
        headers: { ...check.headers, accept: "application/json" },
        credentials: "omit",
        signal: stop.signal,
      });
      const body: unknown = await response.json().catch(() => null);
      return { status: response.status, ok: response.ok, body, response };
    } catch (failure) {
      if (await check.offline().catch(() => false))
        throw new ServerAddressError(
          "Your phone isn't connected to the internet. Connect, then try again.",
        );
      if (isCertificateFailure(failure))
        throw new ServerAddressError(
          `Your phone can't make a secure connection to ${host}. Its certificate isn't one your phone trusts. Ask whoever runs your OpenBot to check it.`,
        );
      throw new ServerAddressError(
        `OpenBot couldn't reach ${host}. Check the address and your network, then try again.`,
        true,
      );
    } finally {
      clearTimeout(timer);
    }
  };
  const follow = (to: string) => {
    const next = serverOrigin(to, check.development);
    if (followed || !next) throw notOpenBot(host);
    return findServer(next, check, true);
  };

  const offered = await ask(`${origin}${check.deploymentPath}`);
  const landed = offered.response.url
    ? new URL(offered.response.url).origin
    : origin;
  if (landed !== origin) return follow(landed);
  if (offered.status === 429 || offered.status >= 500) throw busy(host);
  const deployment = offered.body as Record<string, unknown> | null;
  if (
    !offered.ok ||
    !deployment ||
    typeof deployment !== "object" ||
    typeof deployment.edition !== "string"
  )
    throw notOpenBot(host);
  const onePerson = () =>
    new ServerAddressError(
      `The OpenBot at ${host} is set up for one person on its own computer, so your phone can't connect to it.`,
      true,
    );
  if (deployment.localEvaluation === true) throw onePerson();
  const fit = compatibility(
    check.release ? deployment : { api: deployment.api },
    { kind: "mobile", version: check.release ?? "0.0.0" },
  );
  if (fit.fit === "server") throw tooOld(host);
  if (fit.fit === "app")
    throw new ServerAddressError(phoneUpdateDetail(fit.minimum, fit.security));

  const described = await ask(`${origin}${METADATA_PATH}`);
  if (described.status === 429 || described.status >= 500) throw busy(host);
  if (!described.ok)
    throw deployment.edition === "personal" ? onePerson() : tooOld(host);
  let metadata: Metadata;
  try {
    metadata = readMetadata(described.body, check.development);
  } catch {
    throw tooOld(host);
  }
  if (new URL(metadata.tokenEndpoint).origin !== origin)
    return follow(metadata.tokenEndpoint);
  // It answers apps here, but its sign-in page or its name isn't its own: there is no other address to follow it to.
  if (!ownMetadata(metadata, origin)) throw tooOld(host);

  /*
   * Whether it takes this app's sign-in. It accepts the app's address only once its admin has set it up, and otherwise
   * shows the person an error page in their browser that the app never hears about. So it is asked first, as a browser
   * would ask but for JSON: the challenge and state are nobody's, so no sign-in can come of it. Only a plain refusal
   * counts. Any other answer, or none, leaves it to the sign-in itself.
   */
  const accepted = await ask(
    authorizationUrl(metadata, {
      state: "check",
      challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
    }),
  ).catch(() => null);
  const next = (accepted?.body as { url?: unknown } | null | undefined)?.url;
  if (
    [next, accepted?.response.url].some(
      (sentTo) =>
        typeof sentTo === "string" &&
        /[?&]error=invalid_(redirect|client)\b/.test(sentTo),
    )
  )
    throw new ServerAddressError(
      `${notAvailableSentence("OpenBot Mobile")} Ask whoever runs the OpenBot at ${host} to set it up for phones.`,
    );
  return origin;
}
