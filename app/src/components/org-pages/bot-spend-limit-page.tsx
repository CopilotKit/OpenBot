import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, Navigate, useNavigate } from "@tanstack/react-router";
import { useId, useState } from "react";
import { BotOrb } from "@/components/agents/bot-orb";
import { SpendBar } from "@/components/bot-admin/bot-spend";
import { IconChartPie } from "@/components/icons";
import {
  PageEmpty,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { toast } from "@/components/ui/toast";
import { agentQueryOptions } from "@/lib/agents/queries";
import { useBotAdmin } from "@/lib/bot-admin/use-bot-admin";
import {
  removeBotSpendLimitMutationOptions,
  setBotSpendLimitMutationOptions,
} from "@/lib/bot-spend/mutations";
import {
  type BotSpendRecord,
  botSpendQueryOptions,
} from "@/lib/bot-spend/queries";
import {
  LIMIT_TOO_LOW,
  limitHint,
  limitTyped,
  limitWords,
  SPEND_LIMIT_MAX_USD,
  SPEND_LIMIT_MIN_USD,
  spendStateOf,
  spendSummary,
} from "@/lib/bot-spend/words";
import { useRedesignAnswer } from "@/lib/deployment/queries";
import { loadFailure } from "@/lib/load-failure";

/** The page's title, as the design names it (prototype 14181, `setBudget`). */
export const SPEND_LIMIT_TITLE = "Spend this month";

const MONTHLY_SPEND = "/admin/spend";

/**
 * ONE BOT'S MONTHLY SPEND LIMIT, in the new design's Admin settings (the design's `setBudget`,
 * prototype 14305-14311), opened from the Bot's row in Monthly spend: the Bot and its spend this month
 * against its limit, the bar, what happens at the limit, and the limit itself in US dollars, with Save
 * and Remove limit (Cancel where it has none). Saved or removed, it goes back to Monthly spend and
 * says so, as the design's `announce('limits', …)` does.
 *
 * The same reads and writes as the limit's form on the Bot's Overview in Bot admin
 * (`getBotSpendLimit`, `putBotSpendLimit`, `deleteBotSpendLimit`), with the server's own verdict on
 * who may change it (`canChange`): anybody else reads the limit and is told who can. The leaders put
 * a spend limit in the same place: a row per workspace or project on the organization's limits page,
 * opening an edit of its monthly amount, for admins (Claude Console "Change limit" under Monthly
 * limit, support.claude.com/en/articles/9796807; OpenAI Limits, "Edit spend limit",
 * developers.openai.com/api/docs/guides/spend-limits; Cursor's Spending tab,
 * cursor.com/docs/account/billing/spend-limits; read 31 Dec 2026).
 *
 * Only where Bot admin is offered (`useBotAdmin`, the team edition where the server turns it on), and
 * only in the new design: with it off, the limit is set on the Bot's Overview in Bot admin, where this
 * address goes.
 */
export function BotSpendLimitPage({ botId }: { botId: string }) {
  const redesign = useRedesignAnswer();
  const offered = useBotAdmin();
  const back = {
    label: "Monthly spend",
    linkProps: { to: MONTHLY_SPEND },
  } as const;
  // Decided on the server's answer, never before it is in (`useRedesignAnswer`).
  if (redesign === undefined) return null;
  if (!redesign)
    return <Navigate params={{ botId }} replace to="/bot-admin/$botId" />;
  if (!offered)
    return (
      <PageShell backButton={back} title={SPEND_LIMIT_TITLE}>
        <PageEmpty icon={IconChartPie} title="Not available here">
          Monthly spend limits aren't available here.
        </PageEmpty>
      </PageShell>
    );
  return (
    <PageShell backButton={back} title={SPEND_LIMIT_TITLE}>
      <BotSpendLimit botId={botId} />
    </PageShell>
  );
}

function BotSpendLimit({ botId }: { botId: string }) {
  const bot = useQuery(agentQueryOptions(botId));
  const spend = useQuery(botSpendQueryOptions(botId));
  if (spend.isPending) return null;
  if (spend.error)
    return (
      <p className="org-danger text-sm" role="alert">
        {loadFailure(
          spend.error,
          "Couldn't load this Bot's spend limit. Try again in a moment.",
        )}
      </p>
    );
  const limit = spend.data;
  const state = spendStateOf(limit.state);
  const name = bot.data?.name ?? "";
  return (
    <>
      <PageSection>
        <Item className="bot-spend-who" data-spend-state={state} size="sm">
          <ItemMedia>
            {/* Drawn from the Bot's own record only, its saved finish with it, never from its id. */}
            {bot.data ? (
              <BotOrb
                finish={bot.data.finish ?? null}
                name={name}
                seed={bot.data.avatarSeed}
                size={28}
              />
            ) : null}
          </ItemMedia>
          <ItemContent>
            <ItemTitle>{name}</ItemTitle>
            <ItemDescription className="tabular-nums">
              {spendSummary(
                limit.spentUsd,
                limit.monthlyLimitUsd,
                limit.unpricedRequests,
              )}
            </ItemDescription>
          </ItemContent>
          {/* Today's row says a Bot at its limit is stopped; here as the design's tag (`scopeTag`). */}
          {state === "reached" ? (
            <ItemActions>
              <span className="org-pill" data-spend-state="reached">
                At limit
              </span>
            </ItemActions>
          ) : null}
        </Item>
      </PageSection>
      <SpendBar
        className="bot-spend-meter"
        label="Monthly spend"
        limitUsd={limit.monthlyLimitUsd}
        spentUsd={limit.spentUsd}
        state={state}
        unpricedRequests={limit.unpricedRequests}
      />
      <p className="bot-spend-hint">
        {limitHint(limit.resetsAt, limit.canChange)}
      </p>
      {limit.canChange ? (
        <LimitForm botId={botId} limit={limit} />
      ) : (
        <p className="bot-spend-hint" data-spend-read-only>
          {limitWords(limit.monthlyLimitUsd)}. Only your organization's admins
          can change a Bot's spend limit.
        </p>
      )}
    </>
  );
}

/**
 * The limit in US dollars, as the design's field takes it (a number from $1 to $1,000,000, to the
 * cent, "No limit" when empty), with Save and Remove limit, or Cancel where there is no limit.
 */
function LimitForm({ botId, limit }: { botId: string; limit: BotSpendRecord }) {
  const id = useId();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const save = useMutation(setBotSpendLimitMutationOptions(queryClient));
  const remove = useMutation(removeBotSpendLimitMutationOptions(queryClient));
  const [typed, setTyped] = useState<string | null>(null);
  const [checked, setChecked] = useState<string | null>(null);
  // A field nobody typed in follows the limit as it is, so Save never sends an old value back.
  const value =
    typed ??
    (limit.monthlyLimitUsd === null ? "" : String(limit.monthlyLimitUsd));
  const busy = save.isPending || remove.isPending;
  const failed = save.error ?? remove.error;
  const done = (said: string) => {
    toast.add({ title: said, type: "success" });
    void navigate({ to: MONTHLY_SPEND });
  };
  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    const read = limitTyped(value);
    if (!read.ok) {
      // Past the most a limit may be, today's words say so; anything else is the design's one error.
      setChecked(
        Number(value) > SPEND_LIMIT_MAX_USD ? read.error : LIMIT_TOO_LOW,
      );
      return;
    }
    setChecked(null);
    save.mutate(
      { botId, monthlyLimitUsd: read.usd },
      { onSuccess: () => done("Monthly limit saved.") },
    );
  };
  const field = `${id}-limit`;
  return (
    <form className="org-form" data-spend-form noValidate onSubmit={submit}>
      <Field data-invalid={checked ? true : undefined}>
        <FieldLabel htmlFor={field}>Monthly limit in USD</FieldLabel>
        <Input
          aria-invalid={checked ? true : undefined}
          className="bot-spend-amount"
          id={field}
          inputMode="decimal"
          max={SPEND_LIMIT_MAX_USD}
          min={SPEND_LIMIT_MIN_USD}
          onChange={(event) => setTyped(event.target.value)}
          placeholder="No limit"
          required
          step=".01"
          type="number"
          value={value}
        />
        {checked ? <FieldError>{checked}</FieldError> : null}
        {failed ? (
          <FieldError>
            {loadFailure(failed, "Couldn't save the limit. Try again.")}
          </FieldError>
        ) : null}
      </Field>
      <div className="org-actions">
        <Button disabled={busy} type="submit">
          Save
        </Button>
        {limit.monthlyLimitUsd !== null ? (
          <Button
            disabled={busy}
            onClick={() =>
              remove.mutate(
                { botId },
                { onSuccess: () => done("Monthly limit removed.") },
              )
            }
            type="button"
            variant="outline"
          >
            Remove limit
          </Button>
        ) : (
          <Button
            render={<Link to={MONTHLY_SPEND} />}
            nativeButton={false}
            variant="outline"
          >
            Cancel
          </Button>
        )}
      </div>
    </form>
  );
}
