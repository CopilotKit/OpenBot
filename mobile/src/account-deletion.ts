/**
 * Deleting the person's own account from the phone: what they type to confirm, how OpenBot's refusals are read,
 * and the words for each.
 *
 * The API deletes the account in the one request that asks for it (`requestAccountDeletion`, api/openapi.yaml).
 * The same request, sent again, finishes a deletion that stopped partway. The page for such a deletion is
 * ./deletion-gate.tsx.
 *
 * Imports nothing that needs a phone, so it can be tested.
 */
import type { AccountDeletionBlocker } from "./api/generated/model";
import { fullJitter } from "./shared-copy/retry-wait";

/** The words the person types, as the API matches them: without regard to case or the spaces around them. */
export const DELETE_PHRASE = "delete my account";

/** The API's codes for the refusals this app answers with something other than the sentence it sent. */
const REAUTHENTICATE = "REAUTHENTICATE";
const ACCOUNT_DELETION_BLOCKED = "ACCOUNT_DELETION_BLOCKED";
const ACCOUNT_DELETION_INCOMPLETE = "ACCOUNT_DELETION_INCOMPLETE";
const ACCOUNT_DELETION_UNDER_WAY = "ACCOUNT_DELETION_UNDER_WAY";
/** A 401 that ends no sign-in: a hosted OpenBot's sign-in needs renewing, and ./api/request.ts offers it. */
const RENEWAL_REQUIRED = "HOSTED_SIGN_IN_RENEWAL_REQUIRED";

const same = (typed: string, wanted: string) =>
  typed.trim().toLowerCase() === wanted.trim().toLowerCase();

/**
 * Whether what the person typed is what the API will take: their own email address and the phrase. The button
 * waits for it, so a slip is caught before anything is sent. The API checks again, and its answer is the one
 * that counts.
 */
export function typedRight(
  email: string | undefined,
  typedEmail: string,
  typedPhrase: string,
): boolean {
  return (
    Boolean(email) &&
    same(typedEmail, email ?? "") &&
    same(typedPhrase, DELETE_PHRASE)
  );
}

/**
 * Whether the account is being deleted. Any state but none says that it is:
 *
 * - `deleting`: a deletion that the person confirmed earlier is not finished yet.
 * - A state that this app does not know. The API says to read it as deleting.
 * - `scheduled`, from an OpenBot older than 1.2.4.
 */
export function beingDeleted(status: string | undefined) {
  return status !== undefined && status !== "none";
}

/**
 * What a refused deletion needs next.
 *
 * - `sign-in-again`: the sign-in is older than ten minutes. The person signs in again, then asks again.
 * - `blocked`: an organization stops it. The screen reads again what stops it, and lists each.
 * - `incomplete`: the deletion stopped partway. The person presses Delete account again to finish it.
 * - `under-way`: another request deletes the account now. The person asks again in a moment.
 * - `gone`: the sign-in ended with the request, as it does once the account is deleted (for example, after an
 *   answer was lost on the way back). The app goes to sign-in.
 * - `other`: the sentence OpenBot sent says it all.
 */
export type RefusalKind =
  | "sign-in-again"
  | "blocked"
  | "incomplete"
  | "under-way"
  | "gone"
  | "other";

/**
 * What a refusal of `requestAccountDeletion` needs next. `error` is what the request threw. The API's code
 * decides first, then the status.
 */
export function refusalKind(error: unknown) {
  // The app's API client throws an ApiError with the API's `code` and the response's `status` (./api/request.ts).
  // That file needs a phone, so this one reads the two fields from any object.
  const refusal: { code?: unknown; status?: unknown } =
    typeof error === "object" && error !== null ? error : {};
  switch (refusal.code) {
    case REAUTHENTICATE:
      return "sign-in-again";
    case ACCOUNT_DELETION_BLOCKED:
      return "blocked";
    case ACCOUNT_DELETION_INCOMPLETE:
      return "incomplete";
    case ACCOUNT_DELETION_UNDER_WAY:
      return "under-way";
    case RENEWAL_REQUIRED:
      return "other";
    default:
      return refusal.status === 401 ? "gone" : "other";
  }
}

/**
 * The app's words for a refusal that the person answers when they press Delete account again. These words name
 * the button, so the app shows them in place of the server's sentence. The app says every other refusal in the
 * server's own words.
 */
export function deleteAgainSaid(kind: RefusalKind) {
  if (kind === "incomplete")
    return "Your account isn't fully deleted yet. Press Delete account again to finish.";
  if (kind === "under-way")
    return "Your account is already being deleted. Try again in a moment.";
  return undefined;
}

/**
 * What the person does about an organization that stops the deletion, in the web app's words. A reason this app
 * doesn't know reads as the one that is always enough: leaving the organization.
 */
export function blockerWords(blocker: AccountDeletionBlocker): string {
  if (blocker.reason === "only_owner")
    return "You're its only owner: make someone else an owner, or delete the organization.";
  if (blocker.reason === "only_admin")
    return "You're its only admin: make someone else an admin.";
  return "Leave this organization first.";
}

/**
 * What the phone offers for an organization that stops the deletion, so nobody is left on a list with no way on.
 *
 * - `delete`: the person is its only owner. The phone can delete it. Making someone else an owner is done in
 *   OpenBot in a browser, and the screen says so.
 * - `leave`: the person is an owner beside others, and leaves. So does a reason this app doesn't know, which the
 *   API says to read as having to leave.
 * - `none`: the person is its only admin where there is no owner. Somebody else has to be made an admin, which
 *   the phone has no screen for.
 */
export type BlockerWayOn = "delete" | "leave" | "none";

export function blockerWayOn(blocker: AccountDeletionBlocker): BlockerWayOn {
  if (blocker.reason === "only_owner") return "delete";
  if (blocker.reason === "only_admin") return "none";
  return "leave";
}

/** How many times a deletion that stopped partway, or one another request is making, is sent again by itself. */
export const DELETE_AGAIN_TIMES = 3;

/**
 * How long to wait before sending it again: the server's Retry-After, else a random time up to 1, 2 and 4 seconds
 * (`fullJitter`), never over 10.
 */
export function deleteAgainAfterMs(
  attempt: number,
  retryAfterMs: number | undefined,
  random: number = Math.random(),
): number {
  if (retryAfterMs !== undefined) return Math.min(retryAfterMs, 10_000);
  return fullJitter(Math.min(1000 * 2 ** attempt, 10_000), random);
}

/**
 * How sending the deletion ended, after sending it again by itself where the API says to:
 *
 * - `deleted`: the account is gone.
 * - `gone`: the sign-in ended with a request (the account went, another request finishing it, or an answer lost on
 *   the way back).
 * - `refused`: anything else, for the screen to say: `refusal` is what it needs next, `failure` what was thrown. A
 *   deletion still stopping partway, or still being made by another request, ends here too: the person presses
 *   Delete account again.
 */
export type DeleteOutcome =
  | { kind: "deleted" }
  | { kind: "gone" }
  | { kind: "refused"; refusal: RefusalKind; failure: unknown };

/**
 * Send the deletion (`send`, which makes a new Idempotency-Key each time), and send it again by itself up to
 * {@link DELETE_AGAIN_TIMES} times while it stops partway or another request is deleting it, waiting what the server
 * asked (`wait`), before the person is asked to do anything.
 */
export async function deleteAccountSendingAgain(
  send: () => Promise<unknown>,
  wait: (ms: number) => Promise<void>,
): Promise<DeleteOutcome> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await send();
      return { kind: "deleted" };
    } catch (failure) {
      const refusal = refusalKind(failure);
      const again = refusal === "incomplete" || refusal === "under-way";
      if (again && attempt < DELETE_AGAIN_TIMES) {
        const asked = (failure as { retryAfterMs?: unknown }).retryAfterMs;
        await wait(
          deleteAgainAfterMs(
            attempt,
            typeof asked === "number" ? asked : undefined,
          ),
        );
        continue;
      }
      if (refusal === "gone") return { kind: "gone" };
      return { kind: "refused", refusal, failure };
    }
  }
}

/** Whether what the person typed is the organization's name, which deleting it waits for, as the web app does. */
export function typedOrganizationName(name: string, typed: string): boolean {
  return Boolean(name.trim()) && typed.trim() === name.trim();
}
