/**
 * Signing in to an AI provider from the phone, as the web app does in a browser (app/src/components/settings/
 * ai-connection-chooser.tsx): a ChatGPT plan, a Claude plan, or an xAI account, for a provider the server lists in
 * the person's `signIns`. The server runs the sign-in and keeps what the provider hands it; the phone opens the
 * provider's page in the browser, and either reads where the sign-in stands until it is approved (`poll`), or takes
 * the code the provider's page shows once the person approves (`code`, Claude). Approved, the sign-in is connected
 * as the person's AI.
 *
 * ChatGPT signs in with a code (`device`): its browser sign-in ends on a page that doesn't load, whose address the
 * person would copy, which a phone's browser sheet doesn't let them do. A code needs device code sign-in turned on
 * in ChatGPT, and the screen says so when OpenAI gives none.
 *
 * It imports nothing from the phone, so it can be tested without one.
 */
import type {
  AiConnectionInput,
  AiConnectionProvider,
  AiSignIn,
  AiSignInInput,
} from "./api/generated/model";
import { CHATGPT_DEVICE_CODE_OFF } from "./shared-copy/outside-steps";

/** The providers a phone can sign in to, of those the server can. */
export const SIGN_IN_PROVIDERS = ["openai", "anthropic", "xai"] as const;
export type SignInProvider = (typeof SIGN_IN_PROVIDERS)[number];

/** Whether the person can sign in to `provider` here: the server lists it, and the phone knows how. */
export function canSignIn(
  provider: string,
  signIns: readonly string[] | undefined,
): provider is SignInProvider {
  return (
    (SIGN_IN_PROVIDERS as readonly string[]).includes(provider) &&
    Boolean(signIns?.includes(provider))
  );
}

/** The button that starts it, in the words people know the plan by. */
export function signInLabel(provider: SignInProvider): string {
  if (provider === "openai") return "Sign in with ChatGPT";
  if (provider === "anthropic") return "Sign in with Claude";
  return "Sign in with Grok";
}

/** What starting the sign-in sends. */
export function signInStart(provider: SignInProvider): AiSignInInput {
  return provider === "openai"
    ? { provider, method: "device" }
    : { provider: provider as AiConnectionProvider };
}

/**
 * The connection an approved sign-in makes: a plan for ChatGPT and Claude, an xAI sign-in on the model the person's
 * xAI endpoint names (`model`).
 */
export function signedInConnection(
  provider: SignInProvider,
  model: string | undefined,
): AiConnectionInput {
  if (provider === "xai")
    return { provider, login: "oauth", model: model ?? "" };
  return { provider, login: "plan" };
}

/**
 * What OpenAI's refusal to give a code means, said once: device code sign-in is off, for the person or, on a
 * work or school account, for their workspace. The same words as the web app (shared/outside-steps.ts).
 */
export const CHATGPT_NO_CODE = CHATGPT_DEVICE_CODE_OFF;

/**
 * Begin a started sign-in: its page opens at once only when it has no code for the person to take there (Claude, whose
 * page gives a code back). A sign-in with a code (ChatGPT, xAI) waits for the person: the phone's browser sheet covers
 * the app, so a page opened at once hid the code a moment after it showed, and people arrived on OpenAI's page without
 * it. Its page opens from {@link copyAndContinue}, as the GitHub CLI shows its one-time code and waits for Enter before
 * it opens the browser. Returns whether the page opened.
 */
export function beginSignIn(
  signIn: Pick<AiSignIn, "url" | "userCode">,
  open: (url: string) => void,
): boolean {
  if (signIn.userCode) return false;
  open(signIn.url);
  return true;
}

/** "Copy code and continue": the code is copied, then the provider's page opens, in that order, every time. */
export async function copyAndContinue(
  signIn: Pick<AiSignIn, "url" | "userCode">,
  steps: {
    copy: (code: string) => Promise<unknown>;
    open: (url: string) => void;
  },
): Promise<void> {
  // A copy the phone refused still leaves the code on screen, big, to type.
  if (signIn.userCode) await steps.copy(signIn.userCode).catch(() => false);
  steps.open(signIn.url);
}

/**
 * Whether a failed read of a waiting sign-in may succeed sent again: no answer at all (the phone lost its connection,
 * so the error names no status), a timeout, too many requests, or a server error. Never a refusal. As the web app's
 * `mayPass`.
 */
export function readMayPass(error: unknown): boolean {
  const status =
    error instanceof Error && "status" in error ? error.status : undefined;
  if (typeof status !== "number") return true;
  return status === 408 || status === 429 || status >= 500;
}

/** What a sign-in that ended without an approval says, where the server gave no reason. */
export const SIGN_IN_DIDNT_FINISH = "The sign-in didn't finish. Try again.";
