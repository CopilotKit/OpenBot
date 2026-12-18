import { useMutation, useQuery } from "@tanstack/react-query";
import { AskBeforeRow } from "@/components/approvals/ask-before-row";
import {
  approvalPreferencesMutationOptions,
  approvalSettingsOptions,
} from "@/lib/approvals";
import { loadFailure } from "@/lib/load-failure";
import { trackOnboarding } from "@/lib/onboarding/telemetry";
import { queryClient } from "@/query-client";

/**
 * The preferences step's approval setting, offered on the step rather than described: Ask before,
 * the same row, the same choices and the same preference as Settings → Approvals (AskBeforeRow), so
 * the step, the screen and the card a Bot draws all say "Ask before: Every change / Risky changes".
 * It takes effect when chosen, and a change that fails is said under it.
 */
export function AskBeforePreference() {
  // The person's settings, read once and kept.
  const inbox = useQuery(approvalSettingsOptions());
  const preferences = useMutation(
    approvalPreferencesMutationOptions(queryClient),
  );
  // While a change is on its way, the row shows it rather than snapping back until it lands.
  const enabled = preferences.isPending
    ? preferences.variables.enabled === true
    : (inbox.data?.enabled ?? false);
  return (
    <div className="flex w-full flex-col gap-2 text-left">
      <AskBeforeRow
        disabled={inbox.isPending || preferences.isPending}
        enabled={enabled}
        framed
        onChange={(next) =>
          preferences.mutate(
            { enabled: next },
            {
              onSuccess: () =>
                void trackOnboarding("preferences", "vigilant_changed", {
                  on: next,
                }),
              onError: () =>
                void trackOnboarding("preferences", "failed", {
                  reason: "vigilant_failed",
                }),
            },
          )
        }
      />
      {preferences.error ? (
        <p className="text-sm text-destructive" role="alert">
          {loadFailure(
            preferences.error,
            "Couldn't change it. Try again, or change it later in Settings.",
          )}
        </p>
      ) : inbox.error ? (
        <p className="text-sm text-muted-foreground" role="status">
          {loadFailure(
            inbox.error,
            "Couldn't load this setting. You can change it later in Settings.",
          )}
        </p>
      ) : null}
    </div>
  );
}
