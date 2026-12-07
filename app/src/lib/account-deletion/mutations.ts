import { mutationOptions, type QueryClient } from "@tanstack/react-query";
import type { DeletedAccount } from "@/lib/api/generated/model";
import { requestAccountDeletion } from "@/lib/api/generated/people/people";
import { idempotencyKey } from "@/lib/api/request";
import { ClientError } from "@/lib/client";
import { inBackground } from "@/lib/in-background";
import { rememberReceipt } from "./being-deleted";
import {
  ACCOUNT_DELETION_INCOMPLETE,
  ACCOUNT_DELETION_UNDER_WAY,
  accountDeletionKeys,
} from "./queries";
import { receiptIdOf } from "./receipt";

const REQUEST_FALLBACK = "Couldn't delete your account. Try again.";

/** What the person confirmed with: their email address and the phrase, as they typed them. */
export type AccountDeletionInput = {
  confirmEmail: string;
  confirmPhrase: string;
};

/** How many times a deletion that stopped partway, or one another request is making, is sent again by itself. */
export const DELETE_AGAIN_TIMES = 3;
/** The longest it waits before sending it again, whatever the server's Retry-After said. */
const LONGEST_WAIT_MS = 10_000;

/**
 * Whether a refusal is one the same request finishes when sent again: the deletion stopped partway
 * (503 ACCOUNT_DELETION_INCOMPLETE), or another request is deleting the account right now (409
 * ACCOUNT_DELETION_UNDER_WAY). The API says to send it again for both.
 */
export function deletesWhenSentAgain(error: unknown): boolean {
  return (
    error instanceof ClientError &&
    (error.code === ACCOUNT_DELETION_INCOMPLETE ||
      error.code === ACCOUNT_DELETION_UNDER_WAY)
  );
}

/**
 * How long to wait before sending it again: what the server's Retry-After asked for, else 1, 2 and
 * 4 seconds, and never more than 10.
 */
export function deleteAgainAfterMs(attempt: number, error: unknown): number {
  const asked = error instanceof ClientError ? error.retryAfterMs : undefined;
  return Math.min(asked ?? 1000 * 2 ** attempt, LONGEST_WAIT_MS);
}

/**
 * Delete the person's account, now, in this one request: when it answers, the account is gone, and
 * the answer carries its receipt (what was deleted, kept and why, per system). The server checks the
 * email and the phrase, the sign-in's age and the organizations that block it, and refuses each in
 * its own words.
 *
 * A deletion that stopped partway, or one another request is making, is sent again by itself, a few
 * times, as the API says to, before the person is asked to do anything. Each time is its own
 * request, with its own Idempotency-Key.
 * Only once those run out does the refusal reach the screen, with its receipt's id.
 *
 * A refusal reads the deletion again, so the section lists an organization that blocks it, and a
 * deletion that stopped partway is known to be unfinished. An answer reads nothing: there is no
 * account left to ask about.
 */
export function requestAccountDeletionMutationOptions(
  queryClient: QueryClient,
) {
  return mutationOptions<DeletedAccount, Error, AccountDeletionInput>({
    mutationFn: (input: AccountDeletionInput): Promise<DeletedAccount> =>
      requestAccountDeletion(
        {
          confirmEmail: input.confirmEmail.trim(),
          confirmPhrase: input.confirmPhrase.trim(),
          // Always: deleting is immediate. The server refuses a request without it, which is how
          // an app from before (whose Delete in 14 days sent none) is told to update.
          immediate: true,
        },
        { "Idempotency-Key": idempotencyKey() },
        { fallback: REQUEST_FALLBACK },
      ).catch((error: unknown) => {
        // Kept from every refusal on the way, not only the last: sent again after another request
        // finished it, the answer is a 401 that carries none (the sign-in went with the account).
        rememberReceipt(receiptIdOf(error));
        throw error;
      }),
    retry: (failures, error) =>
      failures < DELETE_AGAIN_TIMES && deletesWhenSentAgain(error),
    retryDelay: deleteAgainAfterMs,
    // The refusal is said at once; the deletion's own read follows it behind the screen.
    onError: () =>
      inBackground(
        queryClient.invalidateQueries({ queryKey: accountDeletionKeys.all }),
      ),
  });
}
