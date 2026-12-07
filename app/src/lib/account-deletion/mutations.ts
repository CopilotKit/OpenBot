import { mutationOptions, type QueryClient } from "@tanstack/react-query";
import type { DeletedAccount } from "@/lib/api/generated/model";
import { requestAccountDeletion } from "@/lib/api/generated/people/people";
import { idempotencyKey } from "@/lib/api/request";
import { inBackground } from "@/lib/in-background";
import { accountDeletionKeys } from "./queries";

const REQUEST_FALLBACK = "Couldn't delete your account. Try again.";

/** What the person confirmed with: their email address and the phrase, as they typed them. */
export type AccountDeletionInput = {
  confirmEmail: string;
  confirmPhrase: string;
};

/**
 * Delete the person's account, now, in this one request: when it answers, the account is gone. The
 * server checks the email and the phrase, the sign-in's age and the organizations that block it,
 * and refuses each in its own words. A refusal reads the deletion again, so the section lists an
 * organization that blocks it, and a deletion that stopped partway is known to be unfinished. An
 * answer reads nothing: there is no account left to ask about.
 */
export function requestAccountDeletionMutationOptions(
  queryClient: QueryClient,
) {
  return mutationOptions({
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
      ),
    // The refusal is said at once; the deletion's own read follows it behind the screen.
    onError: () =>
      inBackground(
        queryClient.invalidateQueries({ queryKey: accountDeletionKeys.all }),
      ),
  });
}
