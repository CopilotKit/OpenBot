import { type QueryClient, queryOptions } from "@tanstack/react-query";
import type {
  AccountDeletion,
  AccountDeletionBlocker,
  AccountDeletionReceipt,
} from "@/lib/api/generated/model";
import {
  getAccountDeletion,
  getAccountDeletionReceipt,
} from "@/lib/api/generated/people/people";
import { ClientError } from "@/lib/client";
import {
  type DeploymentCapabilities,
  deploymentCapabilitiesQueryOptions,
} from "@/lib/deployment/queries";
import { receiptReadAgainMs } from "./receipt";

/**
 * Where deleting the person's own account stands (getAccountDeletion, api/openapi/accounts.yaml):
 * the organizations that stop it now (`blockers`, the server's verdict), and whether a deletion they
 * confirmed stopped partway and is still finishing (`status` deleting). Deleting is done in the one
 * request that asks for it: there is no wait and nothing to cancel. The account is the person's,
 * not an organization's, so the answer is the same whichever organization they work in
 * (query-client.ts keeps it under no organization).
 */
export type { AccountDeletion, AccountDeletionBlocker };

export const accountDeletionKeys = {
  all: ["account-deletion"] as const,
  mine: ["account-deletion", "mine"] as const,
  receipt: (receiptId: string) =>
    ["account-deletion", "receipt", receiptId] as const,
};

/**
 * A deletion's receipt (getAccountDeletionReceipt): what it did, per system. Asked as nobody, with
 * none of the page's cookies: the account is gone by the time it is read, or soon will be, and a
 * dead session's cookie must not be what the answer turns on. Read again by itself while there is
 * something left to finish (`receiptReadAgainMs`), and never retried on a 404: a receipt that isn't
 * there (never was, or its 30 days are over) stays not there.
 */
export function accountDeletionReceiptQueryOptions(receiptId: string) {
  return queryOptions({
    queryKey: accountDeletionKeys.receipt(receiptId),
    queryFn: ({ signal }): Promise<AccountDeletionReceipt> =>
      getAccountDeletionReceipt(receiptId, {
        signal,
        credentials: "omit",
        fallback: "Couldn't load this receipt. Try again in a moment.",
      }),
    refetchInterval: (query) =>
      receiptReadAgainMs(query.state.data, query.state.dataUpdateCount),
    retry: (failures, error) =>
      !(error instanceof ClientError && error.status === 404) && failures < 3,
  });
}

/** The words the person types to confirm, as the API checks them. */
export const DELETE_PHRASE = "delete my account";

export {
  ACCOUNT_PENDING_DELETION,
  beingDeletedRefusal,
} from "./being-deleted";

/** The API's code for a session that has to sign in again before it may delete the account. */
export const REAUTHENTICATE = "REAUTHENTICATE";

/** The API's code for a deletion an organization blocks; the problem carries `blockers`. */
export const ACCOUNT_DELETION_BLOCKED = "ACCOUNT_DELETION_BLOCKED";

/**
 * The API's code for a deletion a Windows computer OpenBot made stops. The problem carries
 * `blockers` with the reason `windows_computer`, as the account deletion's own blockers list them.
 */
export const WINDOWS_COMPUTER_STILL_THERE = "WINDOWS_COMPUTER_STILL_THERE";

/** The API's code (503) for a deletion that stopped partway; sending it again finishes it. */
export const ACCOUNT_DELETION_INCOMPLETE = "ACCOUNT_DELETION_INCOMPLETE";

/** The API's code (409) while another request is deleting the account; send it again in a moment. */
export const ACCOUNT_DELETION_UNDER_WAY = "ACCOUNT_DELETION_UNDER_WAY";

/**
 * What the delete dialog says for a refusal that the same button answers by trying again, in the
 * app's words, since they name the button: a deletion that stopped partway, or one another request
 * is making. Undefined for every other refusal, which is said in the server's own words.
 */
export function deleteAgainSaid(error: unknown): string | undefined {
  if (!(error instanceof ClientError)) return undefined;
  if (error.code === ACCOUNT_DELETION_INCOMPLETE)
    return "Your account isn't fully deleted yet. Press Delete account again to finish.";
  if (error.code === ACCOUNT_DELETION_UNDER_WAY)
    return "Your account is already being deleted. Try again in a moment.";
  return undefined;
}

/** Whether a refusal says the session has to sign in again first. */
export function reauthenticationRequired(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { code?: unknown }).code === REAUTHENTICATE
  );
}

/**
 * Whether a failed read is an OpenBot older than this operation: the address is not served, so it
 * is the API's plain not found, or a 404 that names no code. There is nothing to show then.
 */
export function olderOpenBot(error: unknown): boolean {
  return (
    error instanceof ClientError &&
    error.status === 404 &&
    (error.code === undefined || error.code === "NOT_FOUND")
  );
}

/**
 * Whether this OpenBot deletes accounts at all. NOT IN THE PERSONAL EDITION: its one person is the
 * install's own (single-user mode), with no account to delete, and the server doesn't serve the
 * question there, so nothing asks it. An edition that could not be read is the team edition, as
 * everywhere else.
 */
export function offersAccountDeletion(
  capabilities: Pick<DeploymentCapabilities, "edition"> | undefined,
): boolean {
  return capabilities?.edition !== "personal";
}

/** The person's own account deletion. */
export function accountDeletionQueryOptions() {
  return queryOptions({
    queryKey: accountDeletionKeys.mine,
    queryFn: ({ signal }): Promise<AccountDeletion> =>
      getAccountDeletion({
        signal,
        fallback: "Couldn't check whether your account can be deleted.",
      }),
  });
}

/**
 * Whether the account is still being deleted (`status` other than none: deleting, or a state this
 * app doesn't know, which the API says to read as deleting), for the signed-in gate. A read that
 * fails says nothing about a deletion (an OpenBot older than the question, or one that couldn't
 * answer), so it lets the person in: a session whose account is being deleted is refused everywhere
 * else anyway, and that refusal shows the being-deleted page. In the personal edition nothing is
 * asked ({@link offersAccountDeletion}).
 */
export async function deletionUnfinished(
  queryClient: QueryClient,
): Promise<boolean> {
  const capabilities = await queryClient
    .ensureQueryData(deploymentCapabilitiesQueryOptions())
    .catch(() => undefined);
  if (!offersAccountDeletion(capabilities)) return false;
  try {
    // Asked once: the app waits on it, and a failure lets the person in anyway.
    const deletion = await queryClient.ensureQueryData({
      ...accountDeletionQueryOptions(),
      retry: false,
    });
    return beingDeletedNow(deletion);
  } catch {
    return false;
  }
}

/** Whether a read says the account is being deleted: anything but none, as the API says to read it. */
export function beingDeletedNow(
  deletion: AccountDeletion | undefined,
): boolean {
  return deletion !== undefined && deletion.status !== "none";
}

/** Whether what was typed is the person's email address, as the API matches it. */
export function sameEmail(typed: string, email: string | undefined): boolean {
  return !!email && typed.trim().toLowerCase() === email.trim().toLowerCase();
}

/** Whether what was typed is the phrase, as the API matches it. */
export function samePhrase(typed: string): boolean {
  return typed.trim().toLowerCase() === DELETE_PHRASE;
}

/**
 * What a blocker asks of the person, in their words. A reason this app doesn't know is read as
 * having to leave, as the API says to read it.
 */
export function blockerWords(blocker: AccountDeletionBlocker): string {
  if (blocker.reason === "only_owner")
    return "You're its only owner: make someone else an owner, or delete the organization.";
  if (blocker.reason === "only_admin")
    return "You're its only admin: make someone else an admin.";
  if (blocker.reason === "windows_computer")
    return "OpenBot made a Windows computer here. An admin removes or forgets it under Computers first.";
  return "Leave this organization first.";
}

/**
 * Whether leaving the organization settles a blocker. A Windows computer OpenBot made isn't settled
 * by leaving, which the server refuses while it's there: an admin of it removes or forgets it.
 */
export function settledByLeaving(blocker: AccountDeletionBlocker): boolean {
  return (
    !settledInItsSettings(blocker) && blocker.reason !== "windows_computer"
  );
}

/**
 * Whether what a blocker asks is done in the organization's own settings (making someone else an
 * owner or an admin, or deleting it) rather than by leaving it here.
 */
export function settledInItsSettings(blocker: AccountDeletionBlocker): boolean {
  return blocker.reason === "only_owner" || blocker.reason === "only_admin";
}
