import {
  botWeekSentence,
  checkedNotWokenSentence,
  usageSentence,
  wakeUsageTitle,
  weekLooks,
} from "@openbot/shared/proactivity-look-words";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Fragment, type ReactNode } from "react";
import { AbstractAvatar } from "@/components/agents/abstract-avatar";
import { IconChevronRight, IconInbox } from "@/components/icons";
import {
  PageEmpty,
  PageRows,
  PageSection,
  PageShell,
  WHOLE_ROWS,
} from "@/components/layout/page-shell";
import { CheckInsSection } from "@/components/settings/check-ins";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import type { EventWakeUp } from "@/lib/api/generated/model";
import {
  type CoverageChange,
  updateChiefOfStaffCoverageMutationOptions,
} from "@/lib/chief-of-staff/mutations";
import {
  type ChiefOfStaffAnswer,
  type CoveredBot,
  canChooseBot,
  canPause,
  chiefOfStaffAppsQueryOptions,
  chiefOfStaffCoverageQueryOptions,
  chiefOfStaffInstructionsQueryOptions,
  chiefOfStaffQueryOptions,
  chiefOfStaffWakeUpsQueryOptions,
  proactivityUsageQueryOptions,
  type ReadApp,
  seesApps,
  type Usage,
} from "@/lib/chief-of-staff/queries";
import { useCoordinatorWords } from "@/lib/inbox/design-words";
import { useReadOnly } from "@/lib/licence/read-only";
import { OFF_WHILE_READ_ONLY } from "@/lib/licence/read-only-words";
import { failureSaid, loadFailure } from "@/lib/load-failure";
import { useCheckInPause } from "@/lib/proactive";
import { usePersonClock } from "@/lib/schedule-clock";
import { NotReadYet } from "@/lib/value-unknown";
import { queryClient } from "@/query-client";
import { ClosedSection } from "./closed-section";

const COVERAGE_UNREAD =
  "Couldn't load the Bots you use. Try again in a moment.";
const USAGE_UNREAD =
  "Couldn't load how many looks were used. Try again in a moment.";

import {
  coverageLine,
  NEW_BOTS_JOIN,
  type Route,
  routeOf,
  useBotFinishes,
  useBotSeeds,
} from "./coverage-rows";
import { MorningBriefRow } from "./morning-brief-row";
import { ProactivityOffNotice } from "./off-notice";
import { lookWhen, StatusLine, WHAT_IT_DOES } from "./page-frame";
import { looksLine } from "./schedule";
import { ChooseBotRow, PauseRow } from "./sees-more";

type Configured = NonNullable<ChiefOfStaffAnswer["chiefOfStaff"]>;

/** Back to the Chief of Staff's page, from its settings. */
const BACK_TO_PAGE = {
  label: "Chief of Staff",
  linkProps: { to: "/chief-of-staff" },
} as const;

/** The chevron a summary row ends on, to the screen of its own it opens. */
function Chevron() {
  return (
    <ItemActions>
      <IconChevronRight className="size-4 shrink-0 text-muted-foreground" />
    </ItemActions>
  );
}

/** A summary row: what it is, its current answer under it, and a chevron to its own screen. */
function SummaryRow({
  title,
  description,
  link,
  slot,
}: {
  title: string;
  description: ReactNode;
  link: ReactNode;
  slot: string;
}) {
  return (
    <Item data-settings-row={slot} render={link as never} size="sm">
      <ItemContent>
        <ItemTitle>{title}</ItemTitle>
        <ItemDescription>{description}</ItemDescription>
      </ItemContent>
      <Chevron />
    </Item>
  );
}

/**
 * The Chief of Staff's settings: a screen of its own, opened from the page's Settings button, not
 * part of the account menu's Settings. Every proactivity choice the person makes for all their Bots
 * is here, once (the route-tree test holds each to one screen):
 *
 * - BOTS: one row per Bot they use, saying where what it raises goes, with a switch for covered or
 *   not. The row opens that Bot's own Proactivity tab.
 * - ACTIVITY: a summary and a chevron to every look, and what it held back.
 * - WHAT IT CLOSED: what the Bots reported in the last 30 days, each raised or held back, for every
 *   Bot or one.
 * - PROACTIVITY: the switch for all their Bots, moved here from Notifications, which keeps a row
 *   that links here.
 * - WHEN IT LOOKS: Pause, the morning brief (on or off, and when), the schedule (a summary and a
 *   chevron to its screen), and Wakes when, the app events it listens for, on its own Bot's
 *   Proactivity tab.
 * - WHAT IT WATCHES: Your apps, a summary and a chevron to Apps it reads, each app switchable there.
 *   The Bots it hears from are the Bots section.
 * - REACHING YOU: where its pings go, a chevron to Notifications. Only Now items push.
 * - HOW IT WORKS: which Bot is the Chief of Staff, its instructions (versions, Reset to default) and
 *   what it has learned.
 * - USAGE: read-only, looks today and this week, by Bot and by what woke them.
 *
 * Pause, Which Bot and Apps it reads show only where the server sends `paused`, `builtIn` and `apps`
 * (`canPause`, `canChooseBot`, `seesApps`): a server from before them has no route to ask.
 */
export function ChiefOfStaffSettingsPage() {
  const state = useQuery(chiefOfStaffQueryOptions());
  const chief = state.data?.chiefOfStaff ?? null;
  const off = state.data?.off ?? null;
  return (
    <PageShell
      className={WHOLE_ROWS}
      backButton={BACK_TO_PAGE}
      description={
        <>
          How your Chief of Staff looks, which Bots it covers and how it reaches
          you.
          {chief ? <StatusLine chief={chief} /> : null}
        </>
      }
      learnMore={WHAT_IT_DOES}
      title="Chief of Staff settings"
    >
      <ProactivityOffNotice off={off} />
      {/*
       * Its Chief of Staff not read yet: every section below waits on it (Pause, Which Bot, What it
       * watches draw nothing without it), so the page says it is loading, or that it couldn't load,
       * rather than leave them missing without a word.
       */}
      <NotReadYet
        className="mt-4"
        loading="Loading your Chief of Staff"
        read={state}
        rows={3}
        said="Couldn't load your Chief of Staff. Try again in a moment."
      />
      <BotsSection enabled={chief !== null} off={off} />
      <ActivitySection enabled={chief !== null} />
      <ClosedSection enabled={chief !== null} />
      <CheckInsSection />
      <WhenItLooksSection chief={chief} off={off} />
      {chief && seesApps(chief) ? <WhatItWatchesSection chief={chief} /> : null}
      <PageSection title="Reaching you">
        <PageRows>
          <SummaryRow
            description="Only what can't wait is pushed to you. The rest waits for your morning brief. Pick where pings go."
            link={<Link to="/settings/notifications" />}
            slot="where-pings-go"
            title="Where pings go"
          />
        </PageRows>
      </PageSection>
      <HowItWorksSection chief={chief} off={off} />
      <UsageSection enabled={chief !== null} />
    </PageShell>
  );
}

/**
 * One Bot: its avatar, its name and what its switch is set to (`coverageLine`), opening its own
 * Proactivity tab, where Reports to changes where it reports and Proactive whether it looks on its
 * own; and a switch for whether the Chief of Staff hears from it, saved as it changes.
 *
 * ONE ROW, ONE SETTING. The row says nothing of another setting: a "Proactivity off" badge beside
 * the name read as what the switch did (dogfooding, 16 Dec 2026). `data-covered` carries what the
 * line says, from the value the switch shows.
 */
function BotRow({
  bot,
  seed,
  finish,
  enabled,
  route,
  disabled,
  onEnabled,
}: {
  bot: CoveredBot;
  seed: string;
  finish: string | null | undefined;
  enabled: boolean;
  route: Route;
  disabled: boolean;
  onEnabled: (enabled: boolean) => void;
}) {
  const words = useCoordinatorWords();
  return (
    <Item data-bot-id={bot.botId} data-row="coverage-row" size="sm">
      <Link
        aria-label={`${bot.name} proactivity`}
        // The picture and the list's 128px floor for words: past that, the actions wrap below.
        className="flex min-w-42 flex-1 items-center gap-3 rounded-md outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
        params={{ agentId: bot.botId }}
        to="/bots/$agentId/proactivity"
      >
        <ItemMedia>
          <AbstractAvatar
            finish={finish}
            name={bot.name}
            seed={seed}
            size={28}
          />
        </ItemMedia>
        <ItemContent>
          <ItemTitle>
            <span className="truncate">{bot.name}</span>
          </ItemTitle>
          <ItemDescription data-covered={enabled}>
            {coverageLine(enabled, route, words)}
          </ItemDescription>
        </ItemContent>
      </Link>
      <ItemActions>
        <Switch
          aria-label={`Cover ${bot.name}`}
          checked={enabled}
          data-proactivity-setting="chief-of-staff-coverage"
          disabled={disabled}
          onCheckedChange={onEnabled}
        />
      </ItemActions>
    </Item>
  );
}

/**
 * The Bots it covers, each switch saved as soon as it changes. The row follows the press
 * while the save is out, and what was saved after.
 */
function BotsSection({
  enabled,
  off,
}: {
  enabled: boolean;
  off: string | null;
}) {
  const coverage = useQuery({
    ...chiefOfStaffCoverageQueryOptions(),
    enabled,
  });
  const update = useMutation(
    updateChiefOfStaffCoverageMutationOptions(queryClient),
  );
  const seeds = useBotSeeds();
  const finishes = useBotFinishes();
  const pending: CoverageChange | undefined = update.isPending
    ? update.variables
    : undefined;
  const bots = coverage.data ?? [];
  const pick = (bot: CoveredBot) => {
    const change = pending?.botId === bot.botId ? pending : undefined;
    return {
      enabled: change?.enabled ?? bot.enabled,
      route: routeOf(change?.route ?? bot.route),
    };
  };
  return (
    <PageSection
      count={
        coverage.data ? bots.filter((bot) => bot.enabled).length : undefined
      }
      description={NEW_BOTS_JOIN}
      title="Bots"
    >
      {!enabled ? null : coverage.isPending ? (
        <NotReadYet
          className="mt-4"
          loading="Loading the Bots you use"
          read={coverage}
          rows={3}
          said={COVERAGE_UNREAD}
        />
      ) : coverage.error ? (
        <p className="mt-4 text-destructive text-sm" role="alert">
          {loadFailure(coverage.error, COVERAGE_UNREAD)}
        </p>
      ) : bots.length === 0 ? (
        <PageEmpty icon={IconInbox} title="No Bots yet">
          Bots you start using join here, switched on.
        </PageEmpty>
      ) : (
        <PageRows>
          {bots.map((bot, index) => {
            const shown = pick(bot);
            return (
              <Fragment key={bot.botId}>
                {index > 0 ? <Separator /> : null}
                <BotRow
                  bot={bot}
                  disabled={off === "admin" || update.isPending}
                  enabled={shown.enabled}
                  finish={finishes?.get(bot.botId)}
                  onEnabled={(next) =>
                    update.mutate({ botId: bot.botId, enabled: next })
                  }
                  route={shown.route}
                  seed={seeds?.get(bot.botId) || bot.botId}
                />
              </Fragment>
            );
          })}
        </PageRows>
      )}
      {update.error ? (
        <p className="mt-4 text-destructive text-sm" role="alert">
          {failureSaid(update.error)}
        </p>
      ) : null}
    </PageSection>
  );
}

/** "3 looks today and 14 looks this week.", from the usage the activity log counts. */
export function usageLine(usage: Usage): string {
  return usageSentence(usage.today.looks, usage.week.looks);
}

/** Activity: a summary of how many looks there were, and a chevron to every one of them. */
function ActivitySection({ enabled }: { enabled: boolean }) {
  const usage = useQuery({ ...proactivityUsageQueryOptions(), enabled });
  return (
    <PageSection title="Activity">
      <PageRows>
        <SummaryRow
          description={
            usage.data
              ? `${usageLine(usage.data)} See every look, what it read and what it held back.`
              : "See every look, what it read and what it held back."
          }
          link={<Link to="/chief-of-staff/settings/activity" />}
          slot="activity"
          title="Activity"
        />
      </PageRows>
    </PageSection>
  );
}

/** "A new email arrives in Gmail, only if it's a customer complaint", for the Wakes when row. */
function wakeUpWords(wakeUps: readonly EventWakeUp[]): string {
  const on = wakeUps.filter((wakeUp) => wakeUp.enabled);
  if (on.length === 0) return "Only its schedule and what's under way wake it.";
  const [first] = on;
  const said = first
    ? first.condition
      ? `${first.eventName}, only if ${first.condition}`
      : first.eventName
    : "";
  return on.length === 1 ? said : `${said}, and ${on.length - 1} more`;
}

/**
 * When it looks: its schedule (a summary and a chevron to its own screen), the morning brief (on or
 * off, and when), and what wakes it between looks: the app events it listens for, kept on its own
 * Bot's Proactivity tab, where Add event is, as every Bot's are.
 */
export function WhenItLooksSection({
  chief,
  off,
}: {
  chief: Configured | null;
  off: string | null;
}) {
  const wakeUps = useQuery({
    ...chiefOfStaffWakeUpsQueryOptions(chief?.checkInId ?? ""),
    enabled: chief !== null,
  });
  // Nothing starts by itself while OpenBot is read-only, whatever else would have stopped it says so.
  const held = useReadOnly() && off === null && !chief?.paused;
  // On the morning brief's clock, the person's own, just above it: one clock on the screen.
  const clock = usePersonClock();
  // Its check-ins paused because nothing it raised got an answer for 14 days: no next look.
  const checksPaused = useCheckInPause(chief?.checkInId) !== null;
  return (
    <PageSection title="When it looks">
      <PageRows>
        {/* Stops it looking until switched off again; it keeps everything it is set to. */}
        {chief && canPause(chief) ? (
          <div
            className="contents"
            data-proactivity-setting="chief-of-staff-pause"
          >
            <PauseRow chiefOfStaff={chief} off={off} />
          </div>
        ) : null}
        {/* The workday's first look, on or off and when: saved as it changes. */}
        <div className="contents" data-proactivity-setting="morning-brief">
          <MorningBriefRow disabled={off === "admin"} />
        </div>
        <Separator />
        <SummaryRow
          description={
            chief
              ? [
                  chief.intervalMinutes === undefined || held
                    ? null
                    : looksLine(chief.intervalMinutes),
                  chief.paused || checksPaused
                    ? "Paused."
                    : held
                      ? `${OFF_WHILE_READ_ONLY}.`
                      : chief.nextSweepAt
                        ? `Next: ${lookWhen(chief.nextSweepAt, clock)}.`
                        : null,
                ]
                  .filter(Boolean)
                  .join(" ") || "How often it looks."
              : "How often it looks."
          }
          link={<Link to="/chief-of-staff/settings/schedule" />}
          slot="schedule"
          title="Schedule"
        />
        {chief ? (
          <>
            <Separator />
            <SummaryRow
              description={
                wakeUps.error
                  ? loadFailure(
                      wakeUps.error,
                      "Couldn't load what wakes it. Try again in a moment.",
                    )
                  : wakeUps.data
                    ? wakeUpWords(wakeUps.data)
                    : "These events wake it between checks."
              }
              link={
                <Link
                  params={{ agentId: chief.botId }}
                  to="/bots/$agentId/proactivity"
                />
              }
              slot="wakes-when"
              title="Wakes when"
            />
          </>
        ) : null}
      </PageRows>
    </PageSection>
  );
}

/**
 * "Gmail, Google Calendar, Slack and 2 more", the apps it reads, for the Your apps row. None read, or
 * none connected, says so.
 */
export function appsLine(apps: readonly ReadApp[]): string {
  if (apps.length === 0) return "No connectors yet.";
  const read = apps.filter((app) => app.enabled).map((app) => app.name);
  if (read.length === 0) return "It reads through none of your connectors.";
  const shown = read.slice(0, 3).join(", ");
  return read.length > 3 ? `${shown} and ${read.length - 3} more` : shown;
}

/**
 * What it watches: the person's own apps, read-only, as a summary and a chevron to Apps it reads,
 * where each is switched on or off. The Bots it hears from are the Bots section above.
 */
function WhatItWatchesSection({ chief }: { chief: Configured }) {
  const apps = useQuery(chiefOfStaffAppsQueryOptions());
  return (
    <PageSection title="What it watches">
      <PageRows>
        <SummaryRow
          description={
            apps.error
              ? loadFailure(
                  apps.error,
                  "Couldn't load your connectors. Try again in a moment.",
                )
              : apps.data
                ? appsLine(apps.data)
                : `${chief.apps} ${chief.apps === 1 ? "connector" : "connectors"}`
          }
          link={<Link to="/chief-of-staff/settings/apps" />}
          slot="your-apps"
          title="Your connectors"
        />
      </PageRows>
    </PageSection>
  );
}

/**
 * Usage: read-only, how many looks were used today and this week, by Bot and by what woke them, and
 * the daily allowance each counts against. Counted from the same looks Activity lists.
 */
function UsageSection({ enabled }: { enabled: boolean }) {
  const usage = useQuery({ ...proactivityUsageQueryOptions(), enabled });
  const data = usage.data;
  return (
    <PageSection
      description={
        data
          ? `Each Bot can look ${data.looksPerDay} times a day. A round your Chief of Staff leads counts once, and Look now never uses a scheduled look.`
          : undefined
      }
      title="Usage"
    >
      {!enabled ? null : usage.isPending ? (
        <NotReadYet
          className="mt-4"
          loading="Loading how many looks were used"
          read={usage}
          rows={2}
          said={USAGE_UNREAD}
        />
      ) : usage.error ? (
        <p className="mt-4 text-destructive text-sm" role="alert">
          {loadFailure(usage.error, USAGE_UNREAD)}
        </p>
      ) : data ? (
        <PageRows>
          <Fact slot="usage-total" title="Looks" value={usageLine(data)} />
          {data.week.byBot.map((row) => (
            <Fragment key={`bot-${row.bot.id}`}>
              <Separator />
              <Fact
                slot="usage-bot"
                title={row.bot.name}
                value={botWeekSentence(row.looks, row.inRounds)}
              />
            </Fragment>
          ))}
          {data.week.byWake.map((row) => (
            <Fragment key={`wake-${row.wake}`}>
              <Separator />
              <Fact
                slot="usage-wake"
                title={wakeUsageTitle(row.wake)}
                value={weekLooks(row.looks)}
              />
            </Fragment>
          ))}
          {data.week.checkedNotWoken > 0 ? (
            <>
              <Separator />
              <Fact
                slot="usage-not-woken"
                title="Events checked, not woken"
                value={checkedNotWokenSentence(data.week.checkedNotWoken)}
              />
            </>
          ) : null}
        </PageRows>
      ) : null}
    </PageSection>
  );
}

/** A read-only row: what it is, and its number on the right. */
function Fact({
  title,
  value,
  slot,
}: {
  title: string;
  value: string;
  slot: string;
}) {
  return (
    <Item data-row={slot} size="sm">
      <ItemContent>
        <ItemTitle>
          <span className="truncate">{title}</span>
        </ItemTitle>
      </ItemContent>
      <ItemActions>
        <span className="text-muted-foreground text-sm tabular-nums">
          {value}
        </span>
      </ItemActions>
    </Item>
  );
}

/** The first line of the instructions, which the row shows as their summary. */
const firstLine = (text: string) =>
  text
    .split("\n")
    .map((line) => line.replace(/^[#>*\-\s]+/, "").trim())
    .find((line) => line !== "") ?? "";

/**
 * How it works: which Bot does the job (OpenBot's own, or one of the person's own), its instructions,
 * and what it has learned, which is its own Bot's learned note on that Bot's Proactivity tab: one
 * home for it, for the Chief of Staff as for any Bot.
 */
function HowItWorksSection({
  chief,
  off,
}: {
  chief: Configured | null;
  off: string | null;
}) {
  const instructions = useQuery({
    ...chiefOfStaffInstructionsQueryOptions(),
    enabled: chief !== null,
  });
  const said = instructions.data;
  return (
    <PageSection title="How it works">
      <PageRows>
        {chief && canChooseBot(chief) ? (
          <>
            <div
              className="contents"
              data-proactivity-setting="chief-of-staff-bot"
            >
              <ChooseBotRow chiefOfStaff={chief} off={off} />
            </div>
            <Separator />
          </>
        ) : null}
        <SummaryRow
          description={
            instructions.error
              ? loadFailure(
                  instructions.error,
                  "Couldn't load the instructions. Try again in a moment.",
                )
              : said
                ? `${said.isDefault ? "OpenBot's default" : `Your version ${said.version}`} · ${firstLine(said.text)}`
                : "How it decides what needs you, and how it tells you."
          }
          link={<Link to="/chief-of-staff/settings/instructions" />}
          slot="instructions"
          title="Instructions"
        />
        {chief ? (
          <>
            <Separator />
            <SummaryRow
              description="What it learned from what you found useful, and what you didn't."
              link={
                <Link
                  params={{ agentId: chief.botId }}
                  to="/bots/$agentId/proactivity"
                />
              }
              slot="learned"
              title="What it has learned"
            />
          </>
        ) : null}
      </PageRows>
    </PageSection>
  );
}
