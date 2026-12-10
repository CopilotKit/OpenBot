import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Fragment, useId, useState } from "react";
import { AbstractAvatar } from "@/components/agents/abstract-avatar";
import { IconChevronRight, IconInbox, IconMessage } from "@/components/icons";
import {
  PageEmpty,
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import { lastCheckInLine } from "@/components/suggestions/proactive-panel";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import {
  type CoverageChange,
  updateChiefOfStaffCoverageMutationOptions,
  updateChiefOfStaffScheduleMutationOptions,
} from "@/lib/chief-of-staff/mutations";
import {
  type ChiefOfStaffAnswer,
  type ClosedItem,
  type CoveredBot,
  canChooseBot,
  canPause,
  chiefOfStaffClosedQueryOptions,
  chiefOfStaffCoverageQueryOptions,
  chiefOfStaffInstructionsQueryOptions,
  seesApps,
} from "@/lib/chief-of-staff/queries";
import { failureSaid, loadFailure } from "@/lib/load-failure";
import { relativeTime } from "@/lib/relative-time";
import { queryClient } from "@/query-client";
import {
  CoverageRows,
  NEW_BOTS_JOIN,
  routeOf,
  useBotNames,
  useBotSeeds,
} from "./coverage-rows";
import { MorningBriefRow } from "./morning-brief-row";
import { ProactivityOffNotice } from "./off-notice";
import { HowOftenSelect, SCHEDULE_REACHES } from "./schedule";
import {
  AppsSection,
  ChooseBotSection,
  PauseRow,
  useFirstLook,
} from "./sees-more";
import { WHAT_IT_DOES, WHAT_IT_IS } from "./setup";

type Configured = NonNullable<ChiefOfStaffAnswer["chiefOfStaff"]>;

/**
 * When it looks next, as a person says it, at whatever time of day its schedule lands: "Today at
 * 3:00 PM", "Tomorrow at 9:00 AM", or the weekday further out, in the person's own time zone. A time
 * already past is one the scheduler hasn't picked up yet: it is due, never "Today at" an hour ago.
 */
export function lookWhen(iso: string, now: Date = new Date()): string {
  const at = new Date(iso);
  if (!Number.isFinite(at.getTime())) return iso;
  if (at.getTime() <= now.getTime()) return "Due now";
  const time = at.toLocaleTimeString(undefined, {
    hour: "numeric",
    minute: "2-digit",
  });
  const day = (d: Date) =>
    new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((day(at) - day(now)) / 86_400_000);
  if (days <= 0) return `Today at ${time}`;
  if (days === 1) return `Tomorrow at ${time}`;
  return `${at.toLocaleDateString(undefined, { weekday: "long" })} at ${time}`;
}

/**
 * The Chief of Staff's page, once there is one: its conversation, when it last looked and when it
 * looks next (and Pause), which Bot does the job, its instructions, the Bots it covers and the apps
 * it reads (each changed at once, as a switch is), and what it closed of what they reported, raised
 * to the person or held back. One that has never looked runs its first look as the page opens.
 */
export function ChiefOfStaffOverview({
  chiefOfStaff,
  off,
}: {
  chiefOfStaff: Configured;
  off: string | null;
}) {
  const firstLook = useFirstLook(chiefOfStaff, off);
  return (
    <PageShell
      action={
        <Button
          render={(props) => (
            <Link
              params={{ channelId: chiefOfStaff.conversationId }}
              to="/channel/$channelId"
              {...props}
            />
          )}
          size="lg"
        >
          <IconMessage />
          Open conversation
        </Button>
      }
      description={WHAT_IT_IS}
      learnMore={WHAT_IT_DOES}
      title={chiefOfStaff.name || "Chief of Staff"}
    >
      <ProactivityOffNotice off={off} />
      {firstLook.error ? (
        <p className="mt-8 text-destructive text-sm" role="alert">
          {failureSaid(firstLook.error)}
        </p>
      ) : null}
      <ScheduleSection chiefOfStaff={chiefOfStaff} off={off} />
      {canChooseBot(chiefOfStaff) ? (
        <ChooseBotSection chiefOfStaff={chiefOfStaff} off={off} />
      ) : null}
      <InstructionsSection />
      <CoverageSection off={off} />
      {seesApps(chiefOfStaff) ? <AppsSection off={off} /> : null}
      <ClosedSection />
    </PageShell>
  );
}

/** A read-only fact: what it is on the left, its value under it. */
function Fact({ title, value }: { title: string; value: string }) {
  return (
    <Item size="sm">
      <ItemContent>
        <ItemTitle>{title}</ItemTitle>
        <ItemDescription>{value}</ItemDescription>
      </ItemContent>
    </Item>
  );
}

/**
 * Its schedule: how often it looks (saved as soon as it is picked; the Bots that report to it follow
 * it), when it last looked, and when it looks next. A server from before schedules sends no
 * `intervalMinutes`, and then there is nothing to pick.
 */
function ScheduleSection({
  chiefOfStaff,
  off,
}: {
  chiefOfStaff: Configured;
  off: string | null;
}) {
  const id = useId();
  const update = useMutation(
    updateChiefOfStaffScheduleMutationOptions(queryClient),
  );
  const saved = chiefOfStaff.intervalMinutes;
  // The pick shows while it is saved, and what the server saved after.
  const shown = update.isPending ? update.variables : saved;
  return (
    <PageSection title="Schedule">
      <PageRows>
        {canPause(chiefOfStaff) ? (
          <PauseRow chiefOfStaff={chiefOfStaff} off={off} />
        ) : null}
        {shown === undefined ? null : (
          <>
            <Item size="sm">
              <ItemContent>
                <ItemTitle>
                  <label htmlFor={`${id}-interval`}>How often it looks</label>
                </ItemTitle>
                <ItemDescription>{SCHEDULE_REACHES}</ItemDescription>
              </ItemContent>
              <ItemActions>
                <HowOftenSelect
                  disabled={off === "admin" || update.isPending}
                  id={`${id}-interval`}
                  onChange={(minutes) => update.mutate(minutes)}
                  value={shown}
                />
              </ItemActions>
            </Item>
            <Separator />
          </>
        )}
        {/* The workday's first look, on or off and when: its own row, saved at once. */}
        <MorningBriefRow disabled={off === "admin"} />
        <Separator />
        <Fact
          title="Last look"
          value={
            lastCheckInLine(chiefOfStaff.lastRun) ??
            "Not yet. Its first look runs in its conversation."
          }
        />
        <Separator />
        <Fact
          title="Next look"
          value={
            chiefOfStaff.paused
              ? "None while it's paused."
              : chiefOfStaff.nextSweepAt
                ? lookWhen(chiefOfStaff.nextSweepAt)
                : "None while proactivity is off."
          }
        />
      </PageRows>
      {update.error ? (
        <p className="mt-4 text-destructive text-sm" role="alert">
          {failureSaid(update.error)}
        </p>
      ) : null}
    </PageSection>
  );
}

/** The first line of the instructions, which the row shows as their summary. */
const firstLine = (text: string) =>
  text
    .split("\n")
    .map((line) => line.replace(/^[#>*\-\s]+/, "").trim())
    .find((line) => line !== "") ?? "";

function InstructionsSection() {
  const instructions = useQuery(chiefOfStaffInstructionsQueryOptions());
  const said = instructions.data;
  return (
    <PageSection title="Instructions">
      <PageRows>
        <Item
          render={<Link to="/settings/chief-of-staff/instructions" />}
          size="sm"
        >
          <ItemContent>
            <ItemTitle>
              {said
                ? said.isDefault
                  ? "OpenBot's default"
                  : `Your version ${said.version}`
                : "How it decides what needs you"}
            </ItemTitle>
            <ItemDescription>
              {instructions.error
                ? loadFailure(
                    instructions.error,
                    "Couldn't load the instructions. Try again in a moment.",
                  )
                : said
                  ? firstLine(said.text)
                  : null}
            </ItemDescription>
          </ItemContent>
          <ItemActions>
            <IconChevronRight className="size-4 text-muted-foreground" />
          </ItemActions>
        </Item>
      </PageRows>
    </PageSection>
  );
}

/**
 * The Bots it covers, each switch and route saved as soon as it changes. The row follows the press
 * while the save is out, and what was saved after.
 */
function CoverageSection({ off }: { off: string | null }) {
  const coverage = useQuery(chiefOfStaffCoverageQueryOptions());
  const update = useMutation(
    updateChiefOfStaffCoverageMutationOptions(queryClient),
  );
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
      title="Bots it covers"
    >
      {coverage.isPending ? null : coverage.error ? (
        <p className="mt-4 text-destructive text-sm" role="alert">
          {loadFailure(
            coverage.error,
            "Couldn't load the Bots you use. Try again in a moment.",
          )}
        </p>
      ) : bots.length === 0 ? (
        <PageEmpty icon={IconInbox} title="No Bots yet">
          Bots you start using join here, switched on.
        </PageEmpty>
      ) : (
        <CoverageRows
          bots={bots}
          disabled={() => off === "admin" || update.isPending}
          off={off}
          onEnabled={(bot, enabled) =>
            update.mutate({ botId: bot.botId, enabled })
          }
          onRoute={(bot, route) => update.mutate({ botId: bot.botId, route })}
          pick={pick}
        />
      )}
      {update.error ? (
        <p className="mt-4 text-destructive text-sm" role="alert">
          {failureSaid(update.error)}
        </p>
      ) : null}
    </PageSection>
  );
}

const EVERY_BOT = "every";

/**
 * What it closed in the last 30 days of what the Bots reported: raised to the person as one of its
 * own, or held back as not needing them. Every Bot's, or one Bot's.
 */
function ClosedSection() {
  const [bot, setBot] = useState<string>(EVERY_BOT);
  const coverage = useQuery(chiefOfStaffCoverageQueryOptions());
  const closed = useQuery(
    chiefOfStaffClosedQueryOptions(bot === EVERY_BOT ? undefined : bot),
  );
  const seeds = useBotSeeds();
  const listed = useBotNames();
  const names = new Map([
    ...(listed ?? []),
    ...(coverage.data ?? []).map(
      (covered) => [covered.botId, covered.name] as const,
    ),
  ]);
  const items = closed.data ?? [];
  const raised = items.filter((entry) => entry.outcome === "raised").length;
  const chosen = bot === EVERY_BOT ? "Every Bot" : (names.get(bot) ?? "A Bot");
  return (
    <PageSection
      action={
        coverage.data && coverage.data.length > 1 ? (
          <Select
            onValueChange={(value) => setBot(String(value ?? EVERY_BOT))}
            value={bot}
          >
            <SelectTrigger aria-label="Whose reports" size="sm">
              <SelectValue>{chosen}</SelectValue>
            </SelectTrigger>
            <SelectContent align="end" alignItemWithTrigger={false} sticky>
              <SelectItem value={EVERY_BOT}>Every Bot</SelectItem>
              {coverage.data.map((covered) => (
                <SelectItem key={covered.botId} value={covered.botId}>
                  {covered.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : null
      }
      count={closed.data ? items.length : undefined}
      description={
        closed.data && items.length > 0
          ? `Raised ${raised}, held back ${items.length - raised}, in the last 30 days.`
          : "What your Bots reported in the last 30 days, and what it did with each."
      }
      title="What it closed"
    >
      {closed.isPending ? null : closed.error ? (
        <p className="mt-4 text-destructive text-sm" role="alert">
          {loadFailure(
            closed.error,
            "Couldn't load what it closed. Try again in a moment.",
          )}
        </p>
      ) : items.length === 0 ? (
        <PageEmpty icon={IconInbox} title="Nothing yet">
          What your Bots report shows here once it has looked.
        </PageEmpty>
      ) : (
        <PageRows>
          {items.map((entry, index) => (
            <Fragment key={entry.item.id}>
              {index > 0 ? <Separator /> : null}
              <ClosedRow
                entry={entry}
                name={names.get(entry.item.botId) ?? "A Bot"}
                seed={seeds?.get(entry.item.botId) || entry.item.botId}
              />
            </Fragment>
          ))}
        </PageRows>
      )}
    </PageSection>
  );
}

/** One thing a Bot reported: whose, what, when it was closed, and raised or held back. */
function ClosedRow({
  entry,
  name,
  seed,
}: {
  entry: ClosedItem;
  name: string;
  seed: string;
}) {
  const raised = entry.outcome === "raised";
  return (
    <Item data-outcome={entry.outcome} data-row="closed-row" size="sm">
      <ItemMedia>
        <AbstractAvatar name={name} seed={seed} size={28} />
      </ItemMedia>
      <ItemContent>
        <ItemTitle>
          <span className="truncate">{entry.item.title}</span>
        </ItemTitle>
        <ItemDescription className="line-clamp-1">
          {name} · {relativeTime(entry.closedAt)}
        </ItemDescription>
      </ItemContent>
      <ItemActions>
        <Badge variant={raised ? "success" : "muted"}>
          {raised ? "Raised" : "Held back"}
        </Badge>
      </ItemActions>
    </Item>
  );
}
