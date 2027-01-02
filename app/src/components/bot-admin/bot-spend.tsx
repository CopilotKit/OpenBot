import { Progress as ProgressPrimitive } from "@base-ui/react/progress";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type ReactElement, useState } from "react";
import { IconChevronRight } from "@/components/icons";
import { PageCard } from "@/components/layout/page-parts";
import { Button } from "@/components/ui/button";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import { ProgressIndicator, ProgressTrack } from "@/components/ui/progress";
import { useBotAdmin } from "@/lib/bot-admin/use-bot-admin";
import {
  removeBotSpendLimitMutationOptions,
  setBotSpendLimitMutationOptions,
} from "@/lib/bot-spend/mutations";
import { botSpendQueryOptions } from "@/lib/bot-spend/queries";
import {
  limitTyped,
  limitWords,
  type SpendState,
  spendLine,
  spendNote,
  spendStateOf,
  spentPercent,
} from "@/lib/bot-spend/words";
import { loadFailure } from "@/lib/load-failure";
import { cn } from "@/lib/utils";
import { UsageFailure } from "./usage-parts";

/**
 * A Bot's monthly spend limit, in Bot Admin: the row on its Overview ("Spend this month", a bar,
 * "$12.40 of $50.00") and the form an admin sets the limit with. At the limit the Bot starts no new
 * conversation or run until the first of next month, or until an admin raises it; a reply already
 * running finishes.
 *
 * THE BAR TURNS AMBER PAST 85%, as the prototype draws it and as Claude's and OpenAI's usage pages
 * warn before the limit: the server says where it stands (`state`, past `warnAt`), so the app never
 * works the threshold out itself. At the limit it is red, because new work is being refused.
 *
 * Drawn only where the server offers Bot Admin (`useBotAdmin`). Anybody who reads the limit sees the
 * row; only an admin (`canChange`) gets the chevron and the form.
 */

/** The bar's color for each state: the app's chart blue, amber past `warnAt`, red at the limit. */
const BAR: Record<SpendState, string> = {
  none: "bg-chart-1",
  under: "bg-chart-1",
  near: "bg-warning",
  reached: "bg-destructive",
};

/** The month's spend against the limit, as a thin bar a screen reader reads as "$12.40 of $50.00". */
export function SpendBar({
  spentUsd,
  limitUsd,
  state,
  className,
  label = "Spend this month",
  unpricedRequests = 0,
}: {
  spentUsd: number;
  limitUsd: number | null;
  state: SpendState;
  className?: string;
  /** What a screen reader calls the bar: the new design's limit page names it "Monthly spend". */
  label?: string;
  /** Requests this month with no known price: with nothing priced, the bar reads "Not priced". */
  unpricedRequests?: number;
}) {
  if (limitUsd === null) return null;
  return (
    <ProgressPrimitive.Root
      aria-label={label}
      className={cn("w-full", className)}
      data-slot="spend-bar"
      data-spend-state={state}
      getAriaValueText={() => spendLine(spentUsd, limitUsd, unpricedRequests)}
      value={spentPercent(spentUsd, limitUsd)}
    >
      <ProgressTrack className="h-1.5">
        <ProgressIndicator className={cn("rounded-full", BAR[state])} />
      </ProgressTrack>
    </ProgressPrimitive.Root>
  );
}

/**
 * "Spend this month" on a Bot's Overview: the bar, what it means, and the amount against the limit.
 * Read-only for anybody who can't change it. For an admin, pass `render` (the `Link` to the limit's
 * screen, with no children) and the row opens it, with a chevron.
 */
export function BotSpendRow({
  botId,
  render,
}: {
  botId: string;
  render?: ReactElement;
}) {
  const offered = useBotAdmin();
  const spend = useQuery({ ...botSpendQueryOptions(botId), enabled: offered });
  if (!offered || spend.isPending) return null;
  if (spend.error)
    return (
      <Item data-spend-row size="sm">
        <ItemContent>
          <ItemTitle>Spend this month</ItemTitle>
          <UsageFailure
            error={spend.error}
            own="Couldn't load this Bot's spend. Try again in a moment."
          />
        </ItemContent>
      </Item>
    );
  const limit = spend.data;
  const state = spendStateOf(limit.state);
  const opens = limit.canChange && render !== undefined;
  return (
    <Item
      className="flex-nowrap"
      data-spend-row
      data-spend-state={state}
      size="sm"
      {...(opens ? { render } : {})}
    >
      <ItemContent className="min-w-0 gap-1.5">
        <ItemTitle>Spend this month</ItemTitle>
        <SpendBar
          className="my-0.5"
          limitUsd={limit.monthlyLimitUsd}
          spentUsd={limit.spentUsd}
          state={state}
          unpricedRequests={limit.unpricedRequests}
        />
        <ItemDescription
          // The sentence is the point (when the Bot can start again): never cut.
          className={cn(
            "line-clamp-none",
            state === "reached" && "text-destructive",
          )}
        >
          {spendNote(state, limit.resetsAt)}
        </ItemDescription>
      </ItemContent>
      <ItemActions className="shrink-0">
        <span className="font-medium text-sm tabular-nums">
          {spendLine(
            limit.spentUsd,
            limit.monthlyLimitUsd,
            limit.unpricedRequests,
          )}
        </span>
        {opens ? (
          <IconChevronRight className="size-4 text-muted-foreground" />
        ) : null}
      </ItemActions>
    </Item>
  );
}

/**
 * The limit's own form: one amount in US dollars, Save, and Remove limit where there is one. For an
 * admin only; anybody else reads the limit and is told who can change it. Each change is on the audit
 * trail, and holds from the Bot's next conversation or run.
 */
export function BotSpendLimitForm({
  botId,
  onDone,
}: {
  botId: string;
  onDone?: () => void;
}) {
  const offered = useBotAdmin();
  const queryClient = useQueryClient();
  const spend = useQuery({ ...botSpendQueryOptions(botId), enabled: offered });
  const save = useMutation(setBotSpendLimitMutationOptions(queryClient));
  const remove = useMutation(removeBotSpendLimitMutationOptions(queryClient));
  const [typed, setTyped] = useState<string | null>(null);
  const [checked, setChecked] = useState<string | null>(null);
  if (!offered || spend.isPending) return null;
  if (spend.error)
    return (
      <UsageFailure
        error={spend.error}
        own="Couldn't load this Bot's spend limit. Try again in a moment."
      />
    );
  const limit = spend.data;
  if (!limit.canChange)
    return (
      <p className="text-muted-foreground text-sm" data-spend-read-only>
        {limitWords(limit.monthlyLimitUsd)}. Only your organization's admins can
        change a Bot's spend limit.
      </p>
    );
  // A field nobody typed in follows the limit as it is, so Save never sends an old value back.
  const value =
    typed ??
    (limit.monthlyLimitUsd === null ? "" : String(limit.monthlyLimitUsd));
  const busy = save.isPending || remove.isPending;
  const failed = save.error ?? remove.error;
  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    const read = limitTyped(value);
    if (!read.ok) {
      setChecked(read.error);
      return;
    }
    setChecked(null);
    save.mutate(
      { botId, monthlyLimitUsd: read.usd },
      {
        onSuccess: () => {
          setTyped(null);
          onDone?.();
        },
      },
    );
  };
  return (
    <form data-spend-form noValidate onSubmit={submit}>
      <PageCard
        footer={
          <>
            {limit.monthlyLimitUsd !== null ? (
              <Button
                disabled={busy}
                onClick={() =>
                  remove.mutate(
                    { botId },
                    {
                      onSuccess: () => {
                        setTyped(null);
                        onDone?.();
                      },
                    },
                  )
                }
                type="button"
                variant="outline"
              >
                Remove limit
              </Button>
            ) : null}
            <Button disabled={busy} type="submit">
              Save
            </Button>
          </>
        }
      >
        <Field data-invalid={checked ? true : undefined}>
          <FieldLabel htmlFor="bot-spend-limit">Monthly limit</FieldLabel>
          <Input
            aria-invalid={checked ? true : undefined}
            id="bot-spend-limit"
            inputMode="decimal"
            onChange={(event) => setTyped(event.target.value)}
            placeholder="100"
            value={value}
          />
          <FieldDescription>
            In US dollars. At the limit, this Bot starts nothing new until the
            first of next month. Replies already running finish.
          </FieldDescription>
          {checked ? <FieldError>{checked}</FieldError> : null}
          {failed ? (
            <FieldError>
              {loadFailure(failed, "Couldn't save the limit. Try again.")}
            </FieldError>
          ) : null}
        </Field>
      </PageCard>
    </form>
  );
}
