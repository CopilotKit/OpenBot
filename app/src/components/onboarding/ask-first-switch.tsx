import { useMutation, useQuery } from "@tanstack/react-query";
import { useId } from "react";
import {
  ALWAYS_ASKS_SHORT,
  ASK_FIRST_DESCRIPTION,
  ASK_FIRST_TITLE,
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
import { queryClient } from "@/query-client";

export function AskFirstSection() {
  const heading = useId();
  return (
    <section
      aria-labelledby={heading}
      className="flex flex-col gap-3 text-left"
    >
      <div className="flex flex-col gap-1">
        <h2 className="text-lg font-semibold text-pretty" id={heading}>
          Choose when Bots ask
        </h2>
        <p className="text-pretty text-muted-foreground">{ALWAYS_ASKS_SHORT}</p>
      </div>
      <AskFirstSwitch />
      <p className="text-sm text-pretty text-muted-foreground">
        You can change this anytime in Settings.
      </p>
    </section>
  );
}

/**
 * The approval step's one setting, offered on the step rather than described: Extra vigilant, the
 * same switch and the same preference as Settings → Approvals, in the same words
 * (ask-first-copy.ts). It takes effect when switched, and a change that fails is said under it.
 *
 * The step is still a picture of what a Bot asks; the switch sits with the words, outside the
 * picture's frame, because it is the one real control here.
 */
export function AskFirstSwitch() {
  // The person's settings, read once and kept.
  const inbox = useQuery(approvalSettingsOptions());
  const preferences = useMutation(
    approvalPreferencesMutationOptions(queryClient),
  );
  // While a change is on its way, the switch shows it rather than snapping back until it lands.
  const checked = preferences.isPending
    ? preferences.variables.enabled === true
    : (inbox.data?.enabled ?? false);
  return (
    <div className="flex w-full flex-col gap-2 text-left">
      <Item size="sm" variant="outline">
        <ItemMedia variant="icon">
          <IconHandStop />
        </ItemMedia>
        <ItemContent>
          <ItemTitle>{ASK_FIRST_TITLE}</ItemTitle>
          <ItemDescription className="line-clamp-none">
            {ASK_FIRST_DESCRIPTION}
          </ItemDescription>
        </ItemContent>
        <ItemActions>
          <Switch
            aria-label={ASK_FIRST_TITLE}
            checked={checked}
            disabled={inbox.isPending || preferences.isPending}
            onCheckedChange={(enabled) => preferences.mutate({ enabled })}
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
