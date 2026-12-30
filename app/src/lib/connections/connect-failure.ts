import { keyedLookup } from "@/lib/lookup";

/**
 * WHAT FAILED WHEN AN APP'S SIGN-IN CAME BACK WITHOUT A CONNECTION, in words.
 *
 * The server's callback names the step that failed as a code beside each screen's own failure word
 * (`reason`), with the app's own standard error code where it sent one (`code`), the app (`app`) and
 * a reference that names the server's `oauth-connect-failed` log line (`ref`). Before this, every one of them was "Couldn't connect that account. Nothing was saved. Try again.",
 * which told somebody whose app refuses OpenBot by design to keep trying.
 *
 * THE WORDS LIVE HERE AND THE ADDRESS CARRIES ONLY CODES, for the reason `AUTHORIZATION_NOTICES`
 * gives on the Apps page: a sentence read off the address is a sentence anybody can author on this
 * OpenBot's own origin. A code this build does not know draws the old sentence, so a newer server
 * never leaves the person with nothing.
 *
 * What the leaders show, as of December 2026: Claude names the step ("Authorization with the MCP
 * server failed", "Couldn't reach the MCP server") with an `ofid_` reference that traces the attempt
 * (https://claude.com/docs/connectors/building/troubleshooting); Cursor names the step and its cause
 * ("Could not connect to MCP server ...: OAuth token exchange failed: ...", forum.cursor.com). This
 * says the step in plain words, the app's standard code in the reference line, and one next step.
 */

/** The sentence a failure with no reason, or one this build doesn't know, has always drawn. */
export const CONNECT_FAILED_FALLBACK =
  "Couldn't connect that account. Nothing was saved. Try again.";

type Words = (app: string) => string;

/** The app said no: the sentence depends on which standard code it said it with. */
const REFUSED: ReadonlyMap<string, Words> = new Map([
  [
    "access_denied",
    (app) =>
      `${app} said no, so nothing was saved. If you didn't cancel the sign-in, ${app} only lets in apps it has approved, and OpenBot isn't one of them yet. Ask ${app}'s owner to allow OpenBot.`,
  ],
  [
    "invalid_scope",
    (app) =>
      `${app} refused the access OpenBot asked for, so nothing was saved. Ask ${app}'s owner which access it allows.`,
  ],
  [
    "server_error",
    (app) =>
      `${app} had a problem on its side, so nothing was saved. Connect again in a few minutes.`,
  ],
  [
    "temporarily_unavailable",
    (app) =>
      `${app} is busy or down for now, so nothing was saved. Connect again in a few minutes.`,
  ],
  [
    "login_required",
    (app) =>
      `${app} needs you to sign in first, so nothing was saved. Connect again and sign in when ${app} asks.`,
  ],
  [
    "consent_required",
    (app) =>
      `${app} needs you to allow OpenBot, so nothing was saved. Connect again and allow it when ${app} asks.`,
  ],
  [
    "interaction_required",
    (app) =>
      `${app} needs you to finish its sign-in, so nothing was saved. Connect again and follow ${app}'s steps.`,
  ],
]);

const REFUSED_OTHERWISE: Words = (app) =>
  `${app} refused the sign-in, so nothing was saved. Connect again, and ask ${app}'s owner if it keeps happening.`;

/** Every other step, in the team edition's words. */
const STEPS: ReadonlyMap<string, Words> = new Map([
  [
    "expired",
    (app) =>
      `The sign-in to ${app} took too long or was already used, so nothing was saved. Connect again.`,
  ],
  [
    "other-person",
    (app) =>
      `This browser is signed in to a different OpenBot account than the one that started connecting ${app}, so nothing was saved. Switch to that account, then connect again.`,
  ],
  [
    "other-organization",
    (app) =>
      `You can't connect ${app} in the organization where you started, so nothing was saved. Ask an admin of that organization.`,
  ],
  [
    "wrong-issuer",
    (app) =>
      `${app}'s sign-in came back from a different sign-in service than the one OpenBot sent you to, so OpenBot didn't trust it. Ask an admin to check the connector.`,
  ],
  [
    "not-set-up",
    (app) =>
      `${app} isn't set up for signing in here, so nothing was saved. Ask an admin to set it up.`,
  ],
  [
    "not-redeemed",
    (app) =>
      `You signed in to ${app}, but it wouldn't give OpenBot access afterwards. Connect again, and ask ${app}'s owner if it keeps happening.`,
  ],
  [
    "not-recorded",
    (app) =>
      `You signed in to ${app}, but OpenBot couldn't save the connection. Connect again, or ask an admin if it keeps happening.`,
  ],
  [
    "failed",
    (app) =>
      `Something went wrong in OpenBot while finishing the sign-in to ${app}, so nothing was saved. Connect again, or ask an admin if it keeps happening.`,
  ],
]);

/**
 * The personal edition's words for the steps whose team sentence sends somebody to an admin. Its one
 * person is the admin.
 */
const PERSONAL_STEPS: ReadonlyMap<string, Words> = new Map([
  [
    "wrong-issuer",
    (app) =>
      `${app}'s sign-in came back from a different sign-in service than the one OpenBot sent you to, so OpenBot didn't trust it. Check the connector's address on its page.`,
  ],
  [
    "not-set-up",
    (app) =>
      `${app} isn't set up for signing in here, so nothing was saved. Set it up on the connector's page.`,
  ],
  [
    "not-recorded",
    (app) =>
      `You signed in to ${app}, but OpenBot couldn't save the connection. Connect again, or check OpenBot's logs if it keeps happening.`,
  ],
  [
    "failed",
    (app) =>
      `Something went wrong in OpenBot while finishing the sign-in to ${app}, so nothing was saved. Connect again, or check OpenBot's logs if it keeps happening.`,
  ],
]);

/** A reference the server made: `cf_` and twelve hex digits, and nothing else is drawn. */
const REF = /^cf_[0-9a-f]{12}$/;

/** The app's own standard codes are short lowercase words; anything else isn't drawn. */
const CODE = /^[a-z_]{1,40}$/;

export type ConnectFailureNotice = {
  /** What failed and what to do. */
  text: string;
  /** For whoever looks into it: the reference, and the app's own code where it sent one. */
  reference: string | null;
  /**
   * Whether connecting again from here can help, so the screen offers Connect again in one press.
   * False where the next step is an admin's or the app's owner's (a sign-in that isn't set up, one
   * from a different sign-in service, access the app won't give), which another press can't fix, and
   * where this browser is somebody else's or in another organization, which would connect the wrong one.
   */
  retry: boolean;
};

/** The steps another press here can't fix: they wait on an admin, the app's owner or another account. */
const NOT_RETRIED_STEPS: ReadonlySet<string> = new Set([
  "other-person",
  "other-organization",
  "wrong-issuer",
  "not-set-up",
]);
const NOT_RETRIED_REFUSALS: ReadonlySet<string> = new Set(["invalid_scope"]);

/**
 * What to tell the person about a failed sign-in, from the codes the server sent back. `app` is the
 * app's name as this person's list knows it; without one the sentence says "the app".
 */
export function connectFailureNotice(
  read: {
    reason?: string | undefined;
    code?: string | undefined;
    ref?: string | undefined;
  },
  app: string | null | undefined,
  edition: "team" | "personal" = "team",
): ConnectFailureNotice {
  const name = app?.trim() || "the connector";
  const code = read.code && CODE.test(read.code) ? read.code : undefined;
  const ref = read.ref && REF.test(read.ref) ? read.ref : undefined;
  const words =
    read.reason === "refused"
      ? ((code ? keyedLookup(REFUSED, code) : undefined) ?? REFUSED_OTHERWISE)
      : read.reason
        ? ((edition === "personal"
            ? keyedLookup(PERSONAL_STEPS, read.reason)
            : undefined) ?? keyedLookup(STEPS, read.reason))
        : undefined;
  const text = words ? capitalised(words(name)) : CONNECT_FAILED_FALLBACK;
  const reference = ref
    ? `Reference ${ref}${code && code !== "other" ? ` (${code})` : ""}`
    : null;
  const retry =
    !(words && read.reason && NOT_RETRIED_STEPS.has(read.reason)) &&
    !(
      words &&
      read.reason === "refused" &&
      code &&
      NOT_RETRIED_REFUSALS.has(code)
    );
  return { text, reference: words ? reference : null, retry };
}

/** "the app said no" at the start of a sentence. */
function capitalised(sentence: string): string {
  return sentence.charAt(0).toUpperCase() + sentence.slice(1);
}
