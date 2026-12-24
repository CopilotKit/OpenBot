import { mutationOptions, type QueryClient } from "@tanstack/react-query";
import {
  advanceOnboarding,
  completeOnboarding,
} from "@/lib/api/generated/people/people";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import {
  type AuthenticatedUser,
  authKeys,
  type OnboardingStatus,
} from "@/lib/auth/queries";
import { channelKeys } from "@/lib/channels/queries";
import { NoAnswerError } from "@/lib/client";
import { embedConfig } from "@/lib/embed/config";
import { inBackground } from "@/lib/in-background";
import { ONBOARDING_VERSION, type OnboardingAttempt } from "./attempt";
import { sharesOnboardingData } from "./telemetry";

/** The sentence for every write here, since they all fail the same way to a reader. */
const FALLBACK = "Onboarding could not be saved";

/**
 * The status lives on the current user, so that is what a write refreshes.
 *
 * No `onboardingKeys` on purpose: a key nothing reads would be a cache entry nothing invalidates.
 * The `_authed` gate and the wizard both read `currentUserQueryOptions`.
 *
 * `refetchType: "all"`, because nothing may be observing that query: the gate reads it through
 * `ensureQueryData`, which takes the cache as it finds it. The default only refetches active
 * queries, so completing onboarding left a stale "not onboarded" user behind and the gate bounced
 * the navigation straight back to the wizard.
 */
function invalidateCurrentUser(queryClient: QueryClient) {
  return queryClient.invalidateQueries({
    queryKey: authKeys.currentUser(),
    refetchType: "all",
  });
}

/**
 * Where the person is now, as the server answered it, on the current user at once: the gate reads it
 * from the cache (`ensureQueryData`), so the navigation a step leads to passes it with no second
 * round trip. The user is still read again, behind the screen, for anything else that moved.
 */
function putOnboarding(queryClient: QueryClient, onboarding: OnboardingStatus) {
  queryClient.setQueryData<AuthenticatedUser | null>(
    authKeys.currentUser(),
    (user) => user && { ...user, onboarding },
  );
  inBackground(invalidateCurrentUser(queryClient));
}

export function advanceOnboardingMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (step: number): Promise<OnboardingStatus> =>
      (
        await advanceOnboarding(
          organizationId(),
          "me",
          { step },
          { "Idempotency-Key": idempotencyKey() },
          { fallback: FALLBACK },
        )
      ).onboarding,
    onSuccess: (onboarding) => putOnboarding(queryClient, onboarding),
  });
}

export function completeOnboardingMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (
      attempt?: OnboardingAttempt,
    ): Promise<OnboardingStatus> => {
      const organization = organizationId();
      const headers = { "Idempotency-Key": idempotencyKey() };
      const options = { fallback: FALLBACK };
      if (
        attempt?.organization === organization &&
        (await sharesOnboardingData())
      ) {
        try {
          const result = await completeOnboarding(
            organization,
            "me",
            {
              ...headers,
              "OpenBot-Onboarding-Attempt-Id": attempt.id,
              "OpenBot-Onboarding-Version": ONBOARDING_VERSION,
            },
            options,
          );
          return result.onboarding;
        } catch (error) {
          // Older servers can block the optional headers in an embedded app's CORS preflight.
          // Reuse the write's key in case the first request reached the server.
          if (!embedConfig() || !(error instanceof NoAnswerError)) throw error;
        }
      }
      return (await completeOnboarding(organization, "me", headers, options))
        .onboarding;
    },
    /*
     * The roster too, not just the user: finishing the wizard navigates straight into the app, and
     * a channel list cached from before it — or mid-fetch while the wizard held the screen — lands
     * the person on an empty sidebar their reload then fixes. `refetchType: "all"` for the same
     * reason as the user: nothing is observing these queries while the wizard is up. Started at once
     * and not waited for: the sidebar draws the list when it lands.
     */
    onSuccess: (onboarding) => {
      putOnboarding(queryClient, onboarding);
      inBackground(
        queryClient.invalidateQueries({
          queryKey: channelKeys.list(),
          refetchType: "all",
        }),
      );
    },
  });
}
