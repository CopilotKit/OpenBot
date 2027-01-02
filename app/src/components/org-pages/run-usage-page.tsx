import { useQuery } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import { BotOrb } from "@/components/agents/bot-orb";
import { IconChartBar, IconChevronDown } from "@/components/icons";
import {
  PageEmpty,
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import { SettingsLinkRow } from "@/components/settings/settings-link-row";
import { Segmented } from "@/components/ui/segmented";
import { agentListQueryOptions } from "@/lib/agents/queries";
import type {
  GetRunUsageDays,
  RunUsage,
  RunUsageByBotItem,
} from "@/lib/api/generated/model";
import { isOrganizationAdmin } from "@/lib/auth/roles";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { finishAttributes } from "@/lib/finish";
import { useOrganizationChoices } from "@/lib/organizations/queries";
import {
  ORG_USAGE_FOR_MEMBERS,
  type RunUsageWho,
  runUsageQueryOptions,
} from "@/lib/run-usage/queries";
import { exact, periodName, periodTick, share } from "@/lib/token-usage/view";
import { DayBars } from "./day-bars";

/**
 * USAGE in the new design (the design's `usage`, prototype 17316): how many runs were started over
 * the last 7 or 30 days, as one bar a day read with the keyboard, then each Bot's runs, then what
 * counts as a run. The tokens behind them open from a row (usage_.tokens.tsx).
 *
 * An owner or an admin reads the whole organization's runs, and their own with "Just me"; anybody
 * else reads their own (`ORG_USAGE_FOR_MEMBERS` holds the rest). Where the server won't show the
 * organization's (the person isn't an admin there), the page draws their own and says nothing of it.
 * An OpenBot that doesn't count runs yet says so, and still opens the tokens.
 */
export function RunUsagePage({
  orgUsageForMembers = ORG_USAGE_FOR_MEMBERS,
}: {
  /** Whether a member who isn't an admin reads the organization's runs too (the switch, for tests). */
  orgUsageForMembers?: boolean;
} = {}) {
  const choices = useOrganizationChoices();
  const organization = choices?.organizations.find(
    (one) => one.id === choices.currentId,
  );
  const capabilities = useQuery(deploymentCapabilitiesQueryOptions()).data;
  // The design opens Usage on the last 30 days.
  const [days, setDays] = useState<GetRunUsageDays>(30);
  const [picked, setPicked] = useState<RunUsageWho>("everyone");

  const admin = isOrganizationAdmin(organization?.role);
  const offersEveryone = admin || orgUsageForMembers;
  const organizationId = organization?.id ?? "";
  const everyone = useQuery({
    ...runUsageQueryOptions(organizationId, days, "everyone"),
    enabled: !!organization && offersEveryone && picked === "everyone",
  });
  // The organization's runs where they're offered and the server shows them; else the person's own.
  const refused = everyone.data?.kind === "refused";
  const who: RunUsageWho =
    offersEveryone && picked === "everyone" && !refused ? "everyone" : "me";
  const mine = useQuery({
    ...runUsageQueryOptions(organizationId, days, "me"),
    enabled: !!organization && who === "me",
  });
  const read = who === "everyone" ? everyone : mine;
  const choosesWho = offersEveryone && !refused;

  if (!organization) return null;
  const tokens =
    capabilities?.tokenUsage === true ? (
      <PageRows>
        <SettingsLinkRow
          description="The tokens your Bots used, by Bot and model, to export as CSV."
          icon={IconChartBar}
          link={{ to: "/settings/usage/tokens" }}
          title="Tokens"
        />
      </PageRows>
    ) : null;

  return (
    <PageShell phoneTitle="Usage" title="Usage">
      <div className="org-sized">
        {choosesWho ? (
          <Segmented
            className="org-usage-who"
            label="Whose runs"
            onValueChange={setPicked}
            options={[
              { value: "everyone", label: `Everyone in ${organization.name}` },
              { value: "me", label: "Just me" },
            ]}
            value={who}
          />
        ) : null}
        {read.data?.kind === "not-served" ? (
          <PageEmpty icon={IconChartBar} title="No run counts here yet">
            This OpenBot doesn't count runs yet.
            {tokens ? " Its tokens are below." : null}
          </PageEmpty>
        ) : read.isError ? (
          <PageEmpty icon={IconChartBar} title="Runs didn't load">
            Couldn't load how many runs were started. Try again in a moment.
          </PageEmpty>
        ) : read.data?.kind === "counts" ? (
          <Runs
            admin={admin}
            days={days}
            onDays={setDays}
            usage={read.data.usage}
            who={who}
          />
        ) : null}
        {tokens}
      </div>
    </PageShell>
  );
}

/** The design's two ranges (`period-7`, `period-30`), as the switch's values. */
const DAY_CHOICES = [
  { value: "7", label: "7 days" },
  { value: "30", label: "30 days" },
] as const;
const DAYS: Record<(typeof DAY_CHOICES)[number]["value"], GetRunUsageDays> = {
  "7": 7,
  "30": 30,
};

/** "1,204 runs", "1 run". */
function runs(count: number): string {
  return `${exact(count)} ${count === 1 ? "run" : "runs"}`;
}

/**
 * The total and its days (the design's `usageTop`), with what stands beside them (the range's
 * switch on the page). Shared with get_run_usage's card, so the two read the same.
 */
export function RunsTotal({
  total,
  days,
  children,
}: {
  total: number;
  days: number;
  children?: ReactNode;
}) {
  return (
    <div className="org-usage-top" data-slot="usage-top">
      <div>
        <strong>
          {exact(total)} <span>{total === 1 ? "run" : "runs"}</span>
        </strong>
        <span>{`Last ${days} days`}</span>
      </div>
      {children}
    </div>
  );
}

/** One bar a day, read with the keyboard: the page's chart, and the card's. */
export function RunDays({
  perDay,
}: {
  perDay: readonly { date: string; runs: number }[];
}) {
  const first = perDay[0];
  return (
    <DayBars
      bars={perDay.map((day) => ({
        key: day.date,
        label: `${periodName(day.date, "day")} · ${runs(day.runs)}`,
        value: day.runs,
      }))}
      chartLabel="Daily runs. Use the arrow keys to move between days."
      ends={[first ? periodTick(first.date, "day") : "", "Today"]}
    />
  );
}

function Runs({
  admin,
  days,
  onDays,
  usage,
  who,
}: {
  admin: boolean;
  days: GetRunUsageDays;
  onDays: (days: GetRunUsageDays) => void;
  usage: RunUsage;
  who: RunUsageWho;
}) {
  return (
    <>
      <RunsTotal days={usage.days} total={usage.total}>
        <Segmented
          label="Days"
          onValueChange={(value) => onDays(DAYS[value])}
          options={DAY_CHOICES}
          value={days === 30 ? "30" : "7"}
        />
      </RunsTotal>
      <RunDays
        // The chart's days and Bots are read afresh for each range and person.
        key={`${usage.days}-${who}-${usage.to}`}
        perDay={usage.perDay}
      />
      <PageSection title="Runs by Bot">
        {usage.byBot.length ? (
          <BotRuns
            bots={usage.byBot}
            organizationList={admin && who === "everyone"}
            total={usage.total}
          />
        ) : (
          <p className="org-use-none">No runs in this period.</p>
        )}
      </PageSection>
      <details className="org-more">
        <summary>
          What counts as a run?
          <IconChevronDown aria-hidden />
        </summary>
        <p>{WHAT_COUNTS}</p>
      </details>
    </>
  );
}

/** Each Bot as the design's `useRow`: its orb in its finish, its name, a small bar, its runs. */
function BotRuns({
  bots,
  organizationList,
  total,
}: {
  bots: readonly RunUsageByBotItem[];
  /** Whether to find each Bot's finish in the organization's list, which only an admin reads. */
  organizationList: boolean;
  total: number;
}) {
  const list = useQuery(
    agentListQueryOptions(false, organizationList ? "organization" : "caller"),
  ).data;
  return (
    <div data-slot="usage-rows">
      {bots.map((row) => {
        const bot = list?.find((one) => one.id === row.botId);
        const name = row.name ?? DELETED_BOT;
        // A Bot the list doesn't hold is the neutral orb, never a colour made from its id.
        const seed = bot?.avatarSeed || null;
        return (
          <BotRunRow
            botId={row.botId}
            count={row.runs}
            finish={bot?.finish ?? null}
            key={row.botId}
            name={name}
            orb={
              <BotOrb
                finish={bot?.finish ?? null}
                name={name}
                seed={seed}
                size={22}
              />
            }
            seed={seed}
            total={total}
          />
        );
      })}
    </div>
  );
}

/** What a Bot with no name any more is called: it ran, and was deleted since. */
export const DELETED_BOT = "A deleted Bot";

/**
 * One Bot's runs as the design's `useRow`: its orb, its name, a small bar in its colour and its
 * runs. `seed` null: a Bot nobody here holds a record of, whose bar is the chart's colour and whose
 * orb the caller draws neutral. Shared with get_run_usage's card.
 */
export function BotRunRow({
  botId,
  name,
  count,
  total,
  seed,
  finish,
  orb,
}: {
  botId: string;
  name: string;
  count: number;
  total: number;
  seed: string | null;
  finish: string | null;
  orb: ReactNode;
}) {
  return (
    <div
      className="org-use-row"
      data-usage-group={botId}
      title={`${name}: ${runs(count)}, ${share(count, total)}.`}
      {...(seed ? finishAttributes(seed, finish) : {})}
    >
      <span aria-hidden className="org-use-mark">
        {orb}
      </span>
      <span>{name}</span>
      <div aria-hidden className="org-tiny-bar">
        <span
          style={{
            width: `${total > 0 ? (count / total) * 100 : 0}%`,
            background: "var(--bot, var(--chart-1))",
          }}
        />
      </div>
      <b>{exact(count)}</b>
      <span className="sr-only">{`runs, ${share(count, total)}.`}</span>
    </div>
  );
}

/** What counts as a run, as the page says it under its rows, and the card under its own. */
export const WHAT_COUNTS =
  "A new request or a scheduled task starts a run. Approvals within that run don't count again. Days start at midnight UTC.";
