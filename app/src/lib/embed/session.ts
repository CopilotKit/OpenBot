/**
 * Renewing an embedded session with the host app's assertion.
 *
 * Embedded, the person is signed in to the host app, not to OpenBot. The host vouches for them with
 * an assertion; OpenBot checks it and starts a session cookie. When that session runs out the page
 * asks the host for a fresh assertion and trades it in again, without asking the person anything.
 */
import { ClientError, retryAfterOf, withClientName } from "../client";
import { waitAfterFailure, waitOut } from "../failure-wait";
import { BUSY, TOO_MANY_REQUESTS } from "../load-failure";
import { holdSends, pagePerson } from "../page-person";
import {
  apiUrl,
  embedConfig,
  embedConfigGeneration,
  onEmbedResetForTests,
} from "./config";

/** Where the host's assertion is traded for an OpenBot session. */
export const EMBED_SESSION_PATH = "/api/auth/embed/session";

/** What a refusal says when it has no reason of its own to give. */
export const EMBED_REFUSED_DEFAULT_MESSAGE =
  "Couldn't confirm who you are. Sign in again, then try again.";

/** Why a session could not be started: the API's code and a sentence for the person. */
export type EmbedRefusal = { code: string; message: string };

const UNAVAILABLE: EmbedRefusal = {
  code: "EMBED_UNAVAILABLE",
  message: "Couldn't reach OpenBot. Try again in a moment.",
};

/** The refusal's code for a trade refused 429 for longer than a renewal waits (`NOT_NOW_WITHIN_MS`). */
export const EMBED_BUSY = "EMBED_BUSY";

const BUSY_REFUSAL: EmbedRefusal = { code: EMBED_BUSY, message: BUSY };

/** The refusal's code for a person who signed out here: the page says so and offers nothing to retry. */
export const EMBED_SIGNED_OUT = "EMBED_SIGNED_OUT";

/** What the page says to a person who signed out here, under the heading "You're signed out". */
export const EMBED_SIGNED_OUT_MESSAGE =
  "Open OpenBot again from your app to sign back in.";

/** The refusal for a person who signed out here (`markEmbeddedSignedOut`). */
export const SIGNED_OUT: EmbedRefusal = {
  code: EMBED_SIGNED_OUT,
  message: EMBED_SIGNED_OUT_MESSAGE,
};

/**
 * What the renewal leans on that a test replaces: Better Auth's own sign-out, loaded only when a
 * session a renewal started after the person signed out has to be ended again (`discard`), and how
 * long to wait between tries.
 */
export const embedSessionDeps = {
  signOut: async (): Promise<{ error?: unknown } | null | undefined> => {
    const { authClient } = await import("../auth/client");
    return authClient.signOut();
  },
  /** Whether the renewed session is still `was`'s, another's, or can't be told (lib/auth/person-change.ts). */
  afterRenewal: async (
    was: string | undefined,
  ): Promise<"same" | "another" | "unknown"> => {
    const { whoAfterRenewal } = await import("../auth/person-change");
    return whoAfterRenewal(was);
  },
  /** The first wait between tries; each one after waits about twice as long. */
  retryDelayMs: 250,
  /** The wait after the first trade refused "not now" (`renew`); each one in a row doubles it. */
  notNowFirstMs: 1_000,
  /** The longest a renewal waits out trades refused "not now" before it says the refusal. */
  notNowWithinMs: 15_000,
};

/** The refusal's code for a session renewed as another person than the page's (`ANOTHER_PERSON`). */
export const EMBED_ANOTHER_PERSON = "EMBED_ANOTHER_PERSON";

/** The refusal's code for a session renewed when OpenBot never said whose it is (`UNCONFIRMED`). */
export const EMBED_UNCONFIRMED = "EMBED_UNCONFIRMED";

/** What the person reads when whose the session is couldn't be told, and nothing was sent. */
export const EMBED_UNCONFIRMED_MESSAGE =
  "Couldn't confirm who's signed in. Nothing was sent. Try again in a moment.";

/**
 * The session was renewed, but OpenBot never said whose it is, though it was asked a few times. The
 * page is not forgotten, and nothing refused or waiting is sent: it stays where it was (a message in
 * its box). Until OpenBot says, every send asks again first (lib/page-person.ts). The signed-in gate
 * goes on, and reads who it is itself.
 */
export const UNCONFIRMED: EmbedRefusal = {
  code: EMBED_UNCONFIRMED,
  message: EMBED_UNCONFIRMED_MESSAGE,
};

/**
 * The session was renewed, but as another person: the host switched people without loading the page.
 * The page was forgotten (lib/auth/person-change.ts), and nothing refused is sent again, since the
 * session is no longer the one it was asked under. The signed-in gate goes on as the new person.
 */
export const ANOTHER_PERSON: EmbedRefusal = {
  code: EMBED_ANOTHER_PERSON,
  message: EMBED_REFUSED_DEFAULT_MESSAGE,
};

/** How many times ending such a session is tried before it is left to the sign-in gate. */
const DISCARD_TRIES = 3;

/**
 * End the session a renewal just started. Better Auth answers a refusal rather than throwing, so an
 * answer with an error is a failure as much as a network one, and both are tried again a few times.
 * Whether it ended or not, the person stays signed out here: the sign-in gate refuses them before it
 * reads who is signed in (routes/_authed.tsx), so a session that survives never shows the app.
 */
async function discard(): Promise<boolean> {
  for (let tried = 1; ; tried++) {
    const answered = await embedSessionDeps.signOut().catch(() => null);
    if (answered && !answered.error) return true;
    if (tried >= DISCARD_TRIES) return false;
    await new Promise((resolve) =>
      setTimeout(resolve, embedSessionDeps.retryDelayMs * tried),
    );
  }
}

/**
 * What the refusal page says for each refusal it knows, by code. The page shows only these, never a
 * sentence carried in its address, which anybody can write; a code it does not know reads
 * {@link EMBED_REFUSED_DEFAULT_MESSAGE}.
 */
const REFUSAL_SENTENCES: Record<string, string> = {
  [EMBED_SIGNED_OUT]: EMBED_SIGNED_OUT_MESSAGE,
  EMBED_UNAVAILABLE: UNAVAILABLE.message,
  [EMBED_BUSY]: BUSY_REFUSAL.message,
  EMBED_ORIGIN: "This page isn't allowed to sign people in to OpenBot.",
  EMBED_REPLAYED: "That sign-in was already used. Try again.",
  EMBED_KEYS_UNAVAILABLE:
    "Couldn't reach the sign-in service. Try again in a moment.",
  EMBED_SESSION_UNAVAILABLE: "Couldn't sign you in. Try again in a moment.",
  EMBED_REFUSED_DOMAIN: "This email address isn't allowed to use OpenBot.",
  EMBED_REFUSED_REVOKED: "Your access to OpenBot was removed. Ask an admin.",
  EMBED_NO_ORGANIZATION:
    "Your organization isn't set up in OpenBot yet. Ask an admin to open OpenBot first.",
  EMBED_EMAIL_TAKEN: "An account with this email already exists. Ask an admin.",
};

/** The sentence the refusal page shows for a refusal's code (`REFUSAL_SENTENCES`). */
export function embedRefusalSaid(code: string | undefined): string {
  return (
    (code !== undefined && Object.hasOwn(REFUSAL_SENTENCES, code)
      ? REFUSAL_SENTENCES[code]
      : undefined) ?? EMBED_REFUSED_DEFAULT_MESSAGE
  );
}

/** The renewal under way, and the configuration it was started under (`embedConfigGeneration`). */
let inFlight:
  | { generation: number; attempt: Promise<"ok" | EmbedRefusal> }
  | undefined;
/** Reads under way that must not renew (`withoutEmbedRenewal`). */
let held = 0;
/** The configuration the person signed out under (`markEmbeddedSignedOut`). */
let signedOutUnder: number | undefined;

/** Everything this module keeps, forgotten with the configuration in tests (`resetEmbedForTests`). */
export function resetEmbedSessionForTests(): void {
  inFlight = undefined;
  held = 0;
  signedOutUnder = undefined;
}
onEmbedResetForTests(resetEmbedSessionForTests);

async function renew(): Promise<"ok" | EmbedRefusal> {
  const noAssertion: EmbedRefusal = {
    code: "EMBED_HOST_NO_ASSERTION",
    message: EMBED_REFUSED_DEFAULT_MESSAGE,
  };
  const config = embedConfig();
  if (!config) return noAssertion;
  /*
   * Whose the refused requests were, noted before the host is asked: an answer read meanwhile (a
   * screen reading who is signed in as the window gets focus) may make the page the next person's
   * before the renewal is done.
   */
  const was = pagePerson();
  const startedUnder = embedConfigGeneration();
  /** The host configured the app afresh since this began: what it asked for is not for the new one. */
  const stale = () => embedConfigGeneration() !== startedUnder;
  const startedAt = Date.now();
  /*
   * A TRADE REFUSED "NOT NOW" IS WAITED OUT ON THE APP'S ONE RULE (lib/failure-wait.ts), as every
   * read is: a 429, a 5xx or no answer at all waits (doubled, jittered, never sooner than
   * Retry-After) and the host is asked for a fresh assertion, since each is good for one use. Only
   * past `notNowWithinMs` is the refusal said. FOUND IN AN AUDIT OF REFUSED REQUESTS (Jan 2027): one
   * 429 here sent the person to the refusal page, told that OpenBot couldn't confirm who they are.
   */
  for (let failures = 1; ; failures++) {
    let assertion: string;
    try {
      assertion = await config.getAssertion();
    } catch {
      return noAssertion;
    }
    // Signed out while the host was asked: nothing is traded in.
    if (embeddedSignedOut()) return SIGNED_OUT;
    if (stale()) return UNAVAILABLE;
    /*
     * From the trade until whose the new session is known, nothing else is sent: a request sent then
     * would carry the new session, whoever's it is (lib/page-person.ts). What waited is sent once it
     * is the same person, and dropped otherwise.
     */
    const release = holdSends();
    let waited: "send" | "drop" = "send";
    let answer: "ok" | EmbedRefusal | NotNow;
    try {
      answer = await trade(assertion, was, stale, () => {
        waited = "drop";
      });
    } finally {
      release(waited);
    }
    if (answer === "ok" || !("notNow" in answer)) return answer;
    const wait = waitAfterFailure(
      answer.notNow,
      failures,
      embedSessionDeps.notNowFirstMs,
    );
    if (
      wait === null ||
      Date.now() + wait > startedAt + embedSessionDeps.notNowWithinMs
    )
      return answer.refusal;
    await waitOut(wait);
  }
}

/** A trade refused "not now": why, for the wait, and the refusal said if it is not waited out. */
type NotNow = { notNow: unknown; refusal: EmbedRefusal };

/** Trade the host's assertion for a session, and find out whose it is (`renew`). */
async function trade(
  assertion: string,
  was: string | undefined,
  stale: () => boolean,
  dropWaiting: () => void,
): Promise<"ok" | EmbedRefusal | NotNow> {
  let response: Response;
  try {
    response = await fetch(apiUrl(EMBED_SESSION_PATH), {
      method: "POST",
      credentials: "include",
      headers: withClientName({ "content-type": "application/json" }),
      body: JSON.stringify({ assertion }),
    });
  } catch (error) {
    return { notNow: error, refusal: UNAVAILABLE };
  }
  if (response.ok) {
    /*
     * Signed out while the session was being started: the sign-out may have reached OpenBot before
     * this did, so the session it just started is ended again rather than signing the person back in.
     */
    if (embeddedSignedOut()) {
      await discard();
      return SIGNED_OUT;
    }
    /*
     * Configured afresh meanwhile, perhaps for another person or another OpenBot: the session is
     * the old configuration's, so it is ended, and the next request renews under the new one.
     */
    if (stale()) {
      await discard();
      return UNAVAILABLE;
    }
    /*
     * WHO IT IS NOW, BEFORE ANYTHING IS SENT AGAIN. The host vouches for whoever it has signed in
     * now, who may not be the person this page was theirs: it can switch people without a load.
     * Every caller (a request refused, a socket, the signed-in gate) shares this one renewal, so none
     * of them resends the last person's request under the next one's session. Another person: the
     * page was forgotten, and what waited was asked for before, so it is not sent. Can't be told:
     * nothing is forgotten, and nothing is sent.
     */
    const who = await embedSessionDeps
      .afterRenewal(was)
      .catch(() => "unknown" as const);
    if (who === "another") return ANOTHER_PERSON;
    if (who === "unknown") {
      dropWaiting();
      return UNCONFIRMED;
    }
    return "ok";
  }
  const status = response.status;
  let refusal: EmbedRefusal =
    status === TOO_MANY_REQUESTS ? BUSY_REFUSAL : UNAVAILABLE;
  try {
    const body = (await response.json()) as Partial<EmbedRefusal> | null;
    if (typeof body?.code === "string" && typeof body.message === "string")
      refusal = { code: body.code, message: body.message };
  } catch {
    // Not JSON, such as a gateway's error page: it is the same as not being reachable.
  }
  // Asking again later can change these ("not now"): `renew` waits them out.
  if (status === 408 || status === TOO_MANY_REQUESTS || status >= 500)
    return {
      notNow: new ClientError(
        refusal.message,
        status,
        refusal.code,
        undefined,
        retryAfterOf(response),
      ),
      refusal,
    };
  return refusal;
}

/**
 * Start a session from the host's assertion. Callers at the same moment, under the same
 * configuration, share one attempt. After the
 * person signed out here it is refused at once, without asking the host (`embeddedSignedOut`).
 */
export function renewEmbedSession(): Promise<"ok" | EmbedRefusal> {
  if (embeddedSignedOut()) return Promise.resolve(SIGNED_OUT);
  const generation = embedConfigGeneration();
  // Shared only within one configuration: a renewal begun under an earlier one is not this one's.
  if (inFlight?.generation !== generation) {
    const attempt: Promise<"ok" | EmbedRefusal> = renew().finally(() => {
      if (inFlight?.attempt === attempt) inFlight = undefined;
    });
    inFlight = { generation, attempt };
  }
  return inFlight.attempt;
}

/**
 * Run `read` with no request renewing the session while it runs. The sign-in gate reads who is
 * signed in this way and renews once itself: the host's assertion is good for one use, and every
 * request in that read would otherwise renew on its own refusal. A hover's preload only reads, so
 * nothing it sends renews. A request refused meanwhile, from anywhere on the page, is answered as it
 * came; the next one renews.
 */
export async function withoutEmbedRenewal<T>(
  read: () => Promise<T>,
): Promise<T> {
  held++;
  try {
    return await read();
  } finally {
    held--;
  }
}

/** Whether a request refused now may renew the session (`withoutEmbedRenewal`). */
export function embedRenewalAllowed(): boolean {
  return held === 0;
}

/**
 * The person signed out of OpenBot here, marked before the sign-out is sent: a request refused while
 * it is out must not renew. Nothing renews the session from the host's assertion again
 * until the host configures the app afresh (`configureEmbed`) or the page loads again: otherwise the
 * next request would sign them straight back in.
 */
export function markEmbeddedSignedOut(): void {
  signedOutUnder = embedConfigGeneration();
}

/** The sign-out did not happen after all (`markEmbeddedSignedOut`): renewing is allowed again. */
export function clearEmbeddedSignedOut(): void {
  signedOutUnder = undefined;
}

/** Whether the person signed out under the configuration in force (`markEmbeddedSignedOut`). */
export function embeddedSignedOut(): boolean {
  return (
    signedOutUnder !== undefined && signedOutUnder === embedConfigGeneration()
  );
}

/**
 * One socket's renewal. Embedded, a socket whose session ran out is refused before it opens, and a
 * browser only sees it close. So a socket that closed before it ever opened renews the session once
 * and is opened again at once; it renews again only after a socket has opened since. Standalone, or
 * when the renewal is refused, it is opened again the way it always was.
 */
export function embedSocketRenewal() {
  let renewed = false;
  return {
    /** The socket opened: a later refusal may renew again. */
    opened(): void {
      renewed = false;
    },
    /** The socket closed before it opened. True when the session was renewed, to reconnect now. */
    async closedBeforeOpening(): Promise<boolean> {
      if (renewed || !embedConfig()) return false;
      renewed = true;
      return (await renewEmbedSession()) === "ok";
    },
  };
}
