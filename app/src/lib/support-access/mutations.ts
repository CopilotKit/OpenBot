import { mutationOptions, type QueryClient } from "@tanstack/react-query";
import type {
  SupportAccess,
  SupportAccessDuration,
} from "@/lib/api/generated/model";
import {
  exitSupportSession,
  turnOffSupportAccess,
  turnOnSupportAccess,
} from "@/lib/api/generated/support-access/support-access";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import { ClientError } from "@/lib/client";
import { inBackground } from "@/lib/in-background";
import { noticeBotAdminOff, supportAccessKeys } from "./queries";
import { forgetSupportSession } from "./session-memory";

const FALLBACK = "Couldn't change support access. Try again in a moment.";

/** Turn support access on for 4 hours, 24 hours or 7 days from now. The answer goes in the cache. */
export function turnOnSupportAccessMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (duration: SupportAccessDuration): Promise<SupportAccess> =>
      turnOnSupportAccess(
        organizationId(),
        { duration },
        { "Idempotency-Key": idempotencyKey() },
        { fallback: FALLBACK },
      ),
    onSuccess: (access) => {
      queryClient.setQueryData(supportAccessKeys.access(), access);
      inBackground(
        queryClient.invalidateQueries({ queryKey: supportAccessKeys.access() }),
      );
    },
    onError: (error) => noticeBotAdminOff(error),
  });
}

/**
 * Turn support access off now. Answers nothing a screen can draw, so the read that says it's off
 * is waited for: the page shows Off once the server says so.
 */
export function turnOffSupportAccessMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (): Promise<void> => {
      await turnOffSupportAccess(
        organizationId(),
        { "Idempotency-Key": idempotencyKey() },
        { fallback: FALLBACK },
      );
    },
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: supportAccessKeys.access() }),
    onError: (error) => noticeBotAdminOff(error),
  });
}

/**
 * Leave the support session for good. Already gone (404, or 401 once its cookie is gone) is the same
 * outcome, so it isn't a failure. The tab forgets it was in one, so nothing asks again.
 */
export function exitSupportSessionMutationOptions() {
  return mutationOptions({
    mutationFn: async (): Promise<void> => {
      try {
        await exitSupportSession(
          organizationId(),
          { "Idempotency-Key": idempotencyKey() },
          { fallback: "Couldn't leave the support session. Try again." },
        );
      } catch (error) {
        if (
          !(error instanceof ClientError) ||
          (error.status !== 404 && error.status !== 401)
        )
          throw error;
      }
    },
    onSuccess: () => forgetSupportSession(),
  });
}
