import { useMutation, useQuery } from "@tanstack/react-query";
import {
  ASK_EVERY_CHANGE_DESCRIPTION,
  ASK_EVERY_CHANGE_TITLE,
} from "@/components/approvals/ask-first-copy";
import { IconHandStop } from "@/components/icons";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Switch } from "@/components/ui/switch";
import {
  approvalPreferencesMutationOptions,
  approvalSettingsOptions,
} from "@/lib/approvals";
import { loadFailure } from "@/lib/load-failure";
import { trackOnboarding } from "@/lib/onboarding/telemetry";
import { ValueUnknownLine } from "@/lib/value-unknown";
import { queryClient } from "@/query-client";

/**
 * The preferences step's approval setting: Ask before, the same preference as Settings → Approvals
 * (AskBeforeRow), offered as one switch, "Ask before every change", on for Every change and off for
 * Risky changes. A setup step had the whole Settings row, four sentences with a choice beside them,
 * and read as a wall of text (22 Dec 2026). It keeps the setting's name, so the step, the screen and
 * the card a Bot draws never call it two things. It takes effect when switched, and a change that
 * fails is said under it.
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
      <Item size="sm" variant="outline">
        <ItemMedia variant="icon">
          <IconHandStop />
        </ItemMedia>
        <ItemContent>
          <ItemTitle className="text-pretty">
            {ASK_EVERY_CHANGE_TITLE}
          </ItemTitle>
          <ItemDescription className="line-clamp-none">
            {ASK_EVERY_CHANGE_DESCRIPTION}
          </ItemDescription>
        </ItemContent>
        <ItemActions>
          <Switch
            aria-label={ASK_EVERY_CHANGE_TITLE}
            checked={enabled}
            // Never over a value nobody read: not after a failed read either.
            disabled={!inbox.data || preferences.isPending}
            onCheckedChange={(next) =>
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
        </ItemActions>
      </Item>
      {preferences.error ? (
        <p className="text-sm text-destructive" role="alert">
          {loadFailure(
            preferences.error,
            "Couldn't change it. Try again, or change it later in Settings.",
          )}
        </p>
      ) : (
        // Not known (failed, offline or being asked again): why the switch can't be turned.
        <ValueUnknownLine
          read={inbox}
          said="Couldn't load this setting. You can change it later in Settings."
        />
      )}
    </div>
  );
}
