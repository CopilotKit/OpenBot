import { mutationOptions } from "@tanstack/react-query";
import { requestLicenceExtension } from "@/lib/api/generated/licence/licence";
import { idempotencyKey, organizationId } from "@/lib/api/request";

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
