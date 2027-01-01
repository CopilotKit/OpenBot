import { mutationOptions, type QueryClient } from "@tanstack/react-query";
import {
  recordBillingNoticeShown,
  refreshBilling,
  requestLicenceExtension,
} from "@/lib/api/generated/licence/licence";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import { type Billing, billingKey, newerBilling } from "./billing";

/** The most a message holds, as the API takes it. */
export const MORE_TIME_MESSAGE_MAX = 2000;

/**
 * Ask OpenBot by CopilotKit for more time, with an optional message. It changes nothing here: the
 * license stays as it is until OpenBot by CopilotKit gives more, so there is nothing to read again. A
 * refusal is the server's own sentence, which says who to write to when the request couldn't be sent.
 */
export function askForMoreTimeMutationOptions() {
  return mutationOptions({
    mutationFn: async (message: string): Promise<void> => {
      const words = message.trim();
      await requestLicenceExtension(
        organizationId(),
        words ? { message: words } : {},
        { "Idempotency-Key": idempotencyKey() },
        { fallback: "Couldn't send your request. Try again in a moment." },
      );
    },
  });
}

/**
 * Have the server bring the billing state up to date now, for somebody back from the billing page. Each
 * press is a question of its own, so each has its own key. The answer can be the last state known, when
 * the server couldn't ask: never put over a later one.
 */
export function refreshBillingMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (): Promise<Billing> =>
      refreshBilling(
        organizationId(),
        { "Idempotency-Key": idempotencyKey() },
        { fallback: "Couldn't check your payment. Try again in a moment." },
      ),
    onSuccess: (answer) => {
      queryClient.setQueryData<Billing | null>(billingKey, (held) =>
        newerBilling(held, answer),
      );
    },
  });
}

/**
 * Tell the server this person closed the notice of a failed payment, on every device of theirs. No
 * longer due once it is told; when it can't be told it stays due, and is back when the app next loads.
 */
export function billingNoticeClosedMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (): Promise<void> => {
      await recordBillingNoticeShown(organizationId(), {
        "Idempotency-Key": idempotencyKey(),
      });
    },
    onMutate: () => ({ closedIn: organizationId() }),
    onSuccess: async (_answer, _input, { closedIn }) => {
      // What is held is the organization on screen's, which may be another one by now.
      if (organizationId() !== closedIn) return;
      // A read from before it was closed would say it is still due.
      await queryClient.cancelQueries({ queryKey: billingKey });
      queryClient.setQueryData<Billing | null>(billingKey, (held) =>
        held ? { ...held, noticeDue: false } : held,
      );
    },
  });
}
