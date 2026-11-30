/**
 * Deleting the person's own account from the phone: what they type to confirm, how OpenBot's refusals are read,
 * and the words for each.
 *
 * The API does the deleting (`requestAccountDeletion`, api/openapi.yaml). The account goes 14 days after the
 * person asks, or at once. From the moment they ask they are signed out everywhere, and signing in again shows
 * only when the account goes and a way to cancel (./deletion-gate.tsx).
 *
 * Imports nothing that needs a phone, so it can be tested.
 */
import type { AccountDeletionBlocker } from "./api/generated/model";

/** The words the person types, as the API matches them: without regard to case or the spaces around them. */
export const DELETE_PHRASE = "delete my account";
/** How long the account waits before it is deleted, unless the person says now. */
export const DELETION_WAIT_DAYS = 14;

/** The API's codes for the refusals this app answers with something other than the sentence it sent. */
const REAUTHENTICATE = "REAUTHENTICATE";
const ACCOUNT_DELETION_BLOCKED = "ACCOUNT_DELETION_BLOCKED";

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
 * Whether a deletion is scheduled. A state this app doesn't know reads as scheduled, as the API says to read
 * one: the person is then shown when the account goes and how to cancel, which is right for any state but none.
 */
export function deletionScheduled(status: string | undefined): boolean {
  return status !== undefined && status !== "none";
}

/**
 * What a refused deletion needs next.
 *
 * - `sign-in-again`: the sign-in is older than ten minutes. The person signs in again, then asks again.
 * - `blocked`: an organization stops it. The screen reads again what stops it, and lists each.
 * - `other`: the sentence OpenBot sent says it all.
 */
export type RefusalKind = "sign-in-again" | "blocked" | "other";

export function refusalKind(error: unknown): RefusalKind {
  const code =
    typeof error === "object" && error !== null
      ? (error as { code?: unknown }).code
      : undefined;
  if (code === REAUTHENTICATE) return "sign-in-again";
  if (code === ACCOUNT_DELETION_BLOCKED) return "blocked";
  return "other";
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

/** Whether what the person typed is the organization's name, which deleting it waits for, as the web app does. */
export function typedOrganizationName(name: string, typed: string): boolean {
  return Boolean(name.trim()) && typed.trim() === name.trim();
}

/** The day an account goes, as a person reads a date: "December 14", with the year when it is another one. */
export function deletionDay(
  deleteAfter: string | undefined,
  now = new Date(),
): string | undefined {
  if (!deleteAfter) return undefined;
  const day = new Date(deleteAfter);
  if (Number.isNaN(day.getTime())) return undefined;
  return day.toLocaleDateString(undefined, {
    month: "long",
    day: "numeric",
    ...(day.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
  });
}

/** What the person is told once the deletion is scheduled, before the app goes back to the sign-in screen. */
export function scheduledSentence(
  deleteAfter: string | undefined,
  immediate: boolean,
  now = new Date(),
): string {
  if (immediate) return "Your account is being deleted.";
  const day = deletionDay(deleteAfter, now);
  return day
    ? `Your account will be deleted on ${day}. Sign in before then to cancel.`
    : "Your account will be deleted. Sign in before then to cancel.";
}
