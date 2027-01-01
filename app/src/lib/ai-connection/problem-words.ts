import {
  GOOGLE_SIGN_IN_ENDED,
  PERSONAL_PLAN,
  PROVIDER_RETIRED,
} from "./providers";

/**
 * The short title of each reason an AI connection can't run, said the same way by the card in a
 * conversation and by the connection's page in Settings. The sentence under it is the server's.
 *
 * Every reason the API description lists has one (stopped-connection-notice.test.tsx): a reason that
 * borrowed another's title told people "Model not found" of a model that exists.
 */
const TITLES: ReadonlyMap<string, string> = new Map([
  ["out-of-credit", "Out of credit"],
  ["key-refused", "Key not accepted"],
  ["no-key", "Key missing"],
  ["model-not-found", "Model not found"],
  ["refuses-runs", "Requests turned down"],
  ["limit-too-small", "Too small for a Bot"],
  ["not-connected", "No AI connected"],
  ["sign-in-ended", "Sign-in ended"],
  ["no-default", "No default AI"],
  ["sign-in-retired", GOOGLE_SIGN_IN_ENDED.title],
  ["provider-retired", PROVIDER_RETIRED.title],
  ["personal-plan", PERSONAL_PLAN.title],
  ["unreachable", "Can't reach your AI"],
]);

/** A reason this app doesn't know yet (the list grows, api/README.md "Enums that grow"). */
const UNKNOWN = "Your AI can't run";

export function problemTitle(code: string): string {
  return TITLES.get(code) ?? UNKNOWN;
}

/** The problems another model fixes: their one way on is choosing it, on the connection's own page. */
const FIXED_BY_A_MODEL: ReadonlySet<string> = new Set([
  "model-not-found",
  "refuses-runs",
  "limit-too-small",
]);

export function needsAnotherModel(code: string | undefined): boolean {
  return code !== undefined && FIXED_BY_A_MODEL.has(code);
}

/** Its button, in the conversation's card and in Settings. */
export const CHOOSE_ANOTHER_MODEL = "Choose another model";
