import { SpendBar } from "@/components/bot-admin/bot-spend";
import { IconChartBar } from "@/components/icons";
import { spendLine, spendNote } from "@/lib/bot-spend/words";
import { cn } from "@/lib/utils";
import {
  type BotSpendResult,
  botSpendResultOf,
} from "./bot-spend-tool-results";
import { type SettingsToolCardProps, spokenName } from "./registry";
import { openScreen } from "./screen-link";
import { SettingsChangeCard, settingsChangeOf } from "./settings-change-card";
import { SettingsReadCard } from "./settings-read-card";

/**
 * `manage_bot_spend_limit`, drawn. A read is the Bot's spend this month against its limit, with the
 * bar its Overview draws (amber past 85%, red at the limit). A change is the limit before and after,
 * the same rows the approval card showed, with the bar as it now stands under them.
 *
 * Read only from the tool's output, so it is drawn the same live and from history after a reload.
 * The approval card itself is the shared one (before and after, Allow once and Deny): a spend limit
 * asks every time, and the server's preview gives it its rows.
 */

function SpendPart({ result }: { result: BotSpendResult }) {
  return (
    <div
      className="flex flex-col gap-2"
      data-bot-spend={result.action}
      data-spend-state={result.state}
    >
      <div className="flex items-baseline justify-between gap-3">
        <span className="font-medium text-sm">Spend this month</span>
        <span className="font-medium text-sm tabular-nums">
          {spendLine(
            result.spentUsd,
            result.monthlyLimitUsd,
            result.unpricedRequests,
          )}
        </span>
      </div>
      <SpendBar
        limitUsd={result.monthlyLimitUsd}
        spentUsd={result.spentUsd}
        state={result.state}
        unpricedRequests={result.unpricedRequests}
      />
      <p
        className={cn(
          "text-muted-foreground text-xs",
          result.state === "reached" && "text-destructive",
        )}
      >
        {spendNote(result.state, result.resetsAt)}
      </p>
    </div>
  );
}

export function BotSpendLimitCard({
  args,
  output,
  state,
  reason,
}: SettingsToolCardProps) {
  const result = botSpendResultOf(output);
  const action =
    result?.action ??
    (args.action === "set" || args.action === "remove" ? args.action : "read");
  const title = result?.name || spokenName(args.botId) || "A Bot's spend limit";
  const [screen] = result?.screens ?? [];
  const link = screen
    ? { link: { to: screen.path, label: openScreen(screen.label) } }
    : {};
  const bot =
    result?.botId && result.name
      ? { ...result, id: result.botId, name: result.name }
      : null;
  if (action === "read")
    return (
      <SettingsReadCard
        bot={bot}
        caption="Monthly spend limit"
        icon={IconChartBar}
        reason={reason}
        state={state}
        title={title}
        {...link}
      >
        {result ? <SpendPart result={result} /> : null}
      </SettingsReadCard>
    );
  return (
    <SettingsChangeCard
      bot={bot}
      change={settingsChangeOf(output)}
      icon={IconChartBar}
      state={state}
      title={title}
      {...(reason ? { reason } : {})}
      {...(state === "done" ? link : {})}
    >
      {result && state === "done" ? <SpendPart result={result} /> : null}
    </SettingsChangeCard>
  );
}
