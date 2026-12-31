import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query";
import { useId } from "react";
import { clockOf } from "@/components/chief-of-staff/morning-brief-row";
import { clockTime, lookWhen } from "@/components/chief-of-staff/page-frame";
import { isOpenBotsOwn } from "@/components/chief-of-staff/sees-more";
import {
  IconAdjustmentsHorizontal,
  IconBell,
  IconBolt,
  IconBulb,
  IconClock,
  IconInbox,
  IconLayoutGrid,
  IconPlug,
  IconRefresh,
  IconSun,
  IconUserCheck,
} from "@/components/icons";
import {
  PageRows,
  PageSection,
  PageShell,
  WHOLE_ROWS,
} from "@/components/layout/page-shell";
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
import { Switch } from "@/components/ui/switch";
import { agentListQueryOptions } from "@/lib/agents/queries";
import type { EventWakeUp } from "@/lib/api/generated/model";
import {
  chooseChiefOfStaffBotMutationOptions,
  pauseChiefOfStaffMutationOptions,
} from "@/lib/chief-of-staff/mutations";
import {
  canChooseBot,
  canPause,
  chiefOfStaffActivityQueryOptions,
  chiefOfStaffCoverageQueryOptions,
  chiefOfStaffWakeUpsQueryOptions,
  seesApps,
} from "@/lib/chief-of-staff/queries";
import { useReadOnly } from "@/lib/licence/read-only";
import { failureSaid, loadFailure } from "@/lib/load-failure";
import { intervalLabel } from "@/lib/routines/merged";
import { usePersonClock } from "@/lib/schedule-clock";
import { morningBriefSettingsQueryOptions } from "@/lib/tasks-list/queries";
import { queryClient } from "@/query-client";
import { type Coordinator, useCoordinator } from "./coordinator";
import {
  BACK_TO_NOTIFICATIONS,
  briefDays,
  CHECKS_PATH,
  Hint,
  NavRow,
  READ_AND_SUGGEST,
  SetUpSection,
} from "./parts";

/** How often the checks run, as the Frequency row says it, or why they don't. */
export function frequencyLine(
  coordinator: Coordinator | null,
  off: string | null,
): string {
  if (off) return "Proactivity off";
  if (coordinator?.paused) return "Paused";
  return coordinator?.intervalMinutes === undefined
    ? "How often your Bots are checked."
    : intervalLabel(coordinator.intervalMinutes);
}

/**
 * CHECKS ACROSS BOTS (Settings → Notifications), the cross-Bot coverage's main page: Pause, the
 * schedule (how often, the morning brief, what wakes it), what is checked (the Bots, the connectors,
 * the instructions), recent checks and what was held back, and which Bot does the checks. Every row
 * opens a screen of its own, as the design draws them; Pause saves as it changes.
 *
 * Opening it makes nothing and runs nothing: the coordinator is read only once one is known
 * (`useCoordinator`); before that, the page offers Set up.
 */
export function ChecksAcrossBotsPage() {
  const { known, settled, coordinator, off, state } = useCoordinator();
  return (
    <PageShell
      backButton={BACK_TO_NOTIFICATIONS}
      className={WHOLE_ROWS}
      description="Choose when your Bots are checked together and what is included."
      title="Checks across Bots"
    >
      {off ? (
        <PageSection>
          <PageRows>
            <NavRow
              description={
                off === "admin"
                  ? "Off for your organization."
                  : "Review notification settings."
              }
              icon={IconBell}
              link={{ to: "/settings/notifications" }}
              slot="proactivity-off"
              title="Proactivity is off"
            />
          </PageRows>
        </PageSection>
      ) : coordinator && canPause(coordinator) ? (
        <PageSection>
          <PageRows>
            <PauseRow coordinator={coordinator} />
          </PageRows>
        </PageSection>
      ) : settled && !known ? (
        <SetUpSection />
      ) : null}
      {state.error ? (
        <p className="mt-8 text-destructive text-sm" role="alert">
          {loadFailure(
            state.error,
            "Couldn't load your checks across Bots. Try again in a moment.",
          )}
        </p>
      ) : null}
      <ScheduleSection coordinator={coordinator} off={off} />
      <WhatToCheckSection coordinator={coordinator} />
      <RecentSection coordinator={coordinator} off={off} />
      {coordinator ? (
        <WhoChecksSection coordinator={coordinator} off={off} />
      ) : null}
      <Hint>{READ_AND_SUGGEST}</Hint>
    </PageShell>
  );
}

/** Pause the checks across Bots, or start them again: saved as it changes. */
function PauseRow({ coordinator }: { coordinator: Coordinator }) {
  const pause = useMutation(pauseChiefOfStaffMutationOptions(queryClient));
  const readOnly = useReadOnly();
  const paused = pause.isPending
    ? pause.variables
    : coordinator.paused === true;
  return (
    <Item data-checks-row="pause" size="sm">
      <ItemContent>
        <ItemTitle>Pause checks across Bots</ItemTitle>
        <ItemDescription>
          {readOnly && !paused
            ? "Checks don't run while OpenBot is read-only."
            : "Bots can still check on their own schedules."}
        </ItemDescription>
        {pause.error ? (
          <p className="text-destructive text-sm" role="alert">
            {failureSaid(pause.error)}
          </p>
        ) : null}
      </ItemContent>
      <ItemActions>
        <Switch
          aria-label="Pause checks across Bots"
          checked={paused}
          data-proactivity-setting="chief-of-staff-pause"
          disabled={pause.isPending}
          onCheckedChange={(next) => pause.mutate(next)}
        />
      </ItemActions>
    </Item>
  );
}

/** "A new email arrives in Gmail, only if it's a customer complaint", for the Wakes when row. */
function wakeUpWords(wakeUps: readonly EventWakeUp[]): string {
  const on = wakeUps.filter((wakeUp) => wakeUp.enabled);
  const [first] = on;
  if (!first) return "Only the schedule starts a check.";
  const said = first.condition
    ? `${first.eventName}, only if ${first.condition}`
    : first.eventName;
  return on.length === 1 ? said : `${said}, and ${on.length - 1} more`;
}

/** Schedule: how often, the morning brief (its own page), and what wakes a check between them. */
function ScheduleSection({
  coordinator,
  off,
}: {
  coordinator: Coordinator | null;
  off: string | null;
}) {
  const brief = useQuery(morningBriefSettingsQueryOptions());
  const wakeUps = useQuery({
    ...chiefOfStaffWakeUpsQueryOptions(coordinator?.checkInId ?? ""),
    enabled: coordinator !== null,
  });
  return (
    <PageSection title="Schedule">
      <PageRows>
        <NavRow
          description={frequencyLine(coordinator, off)}
          icon={IconClock}
          link={{ to: `${CHECKS_PATH}/frequency` }}
          slot="frequency"
          title="Frequency"
        />
        <Separator />
        <NavRow
          description={
            brief.error
              ? failureSaid(brief.error)
              : brief.data
                ? brief.data.enabled
                  ? `${briefDays(brief.data.weekdays)} at ${clockOf(brief.data.time)}`
                  : "Off"
                : undefined
          }
          icon={IconSun}
          link={{ to: "/settings/notifications/brief" }}
          slot="morning-brief"
          title="Morning brief"
        />
        {coordinator ? (
          <>
            <Separator />
            <NavRow
              description={
                wakeUps.error
                  ? loadFailure(
                      wakeUps.error,
                      "Couldn't load what starts a check. Try again in a moment.",
                    )
                  : wakeUps.data
                    ? wakeUpWords(wakeUps.data)
                    : undefined
              }
              icon={IconBolt}
              link={{
                to: "/bots/$agentId/proactivity",
                params: { agentId: coordinator.botId },
              }}
              slot="wakes-when"
              title="Wakes when"
            />
          </>
        ) : null}
      </PageRows>
    </PageSection>
  );
}

/** What to check: the Bots included, the connectors read, and the instructions. */
function WhatToCheckSection({
  coordinator,
}: {
  coordinator: Coordinator | null;
}) {
  // The list of Bots makes nothing on the server: it is read whether or not checks are set up.
  const coverage = useQuery(chiefOfStaffCoverageQueryOptions());
  const bots = coverage.data ?? [];
  return (
    <PageSection title="What to check">
      <PageRows>
        <NavRow
          description={
            coverage.error
              ? loadFailure(
                  coverage.error,
                  "Couldn't load the Bots you use. Try again in a moment.",
                )
              : coverage.data
                ? `${bots.filter((bot) => bot.enabled).length} of ${bots.length} included`
                : undefined
          }
          icon={IconLayoutGrid}
          link={{ to: `${CHECKS_PATH}/bots` }}
          slot="bots"
          title="Bots"
        />
        {coordinator && seesApps(coordinator) ? (
          <>
            <Separator />
            <NavRow
              description={`${coordinator.apps} available to read`}
              icon={IconPlug}
              link={{ to: `${CHECKS_PATH}/connections` }}
              slot="connections"
              title="Connectors"
            />
          </>
        ) : null}
        <Separator />
        <NavRow
          description="Private instructions and previous versions."
          icon={IconAdjustmentsHorizontal}
          link={{ to: `${CHECKS_PATH}/instructions` }}
          slot="instructions"
          title="What matters to you"
        />
      </PageRows>
    </PageSection>
  );
}

/** Recent checks and what was held back, each opening Recent checks. */
function RecentSection({
  coordinator,
  off,
}: {
  coordinator: Coordinator | null;
  off: string | null;
}) {
  const clock = usePersonClock();
  const readOnly = useReadOnly();
  // The activity log makes nothing on the server either.
  const activity = useInfiniteQuery(chiefOfStaffActivityQueryOptions());
  const held = (activity.data?.pages ?? [])
    .flatMap((page) => page.looks)
    .flatMap((look) => look.heldBack)
    .filter((item) => !item.raisedAnyway).length;
  const last = coordinator?.lastRun?.startedAt;
  const next =
    coordinator && !coordinator.paused && !off && !readOnly
      ? coordinator.nextSweepAt
      : null;
  return (
    <PageSection>
      <PageRows>
        <NavRow
          description={
            last
              ? [
                  `Last check at ${clockTime(last, clock)}`,
                  next ? `Next at ${clockTime(next, clock)}` : null,
                ]
                  .filter(Boolean)
                  .join(" · ")
              : next
                ? `No checks yet · Next ${lookWhen(next, clock)}`
                : "See every check, what it read and what it cost."
          }
          icon={IconRefresh}
          link={{ to: `${CHECKS_PATH}/activity` }}
          slot="recent-checks"
          title="Recent checks"
        />
        {held > 0 ? (
          <>
            <Separator />
            <NavRow
              description={`${held} ${held === 1 ? "update" : "updates"} to review`}
              icon={IconInbox}
              link={{ to: `${CHECKS_PATH}/activity` }}
              slot="held-back"
              title="Held back"
            />
          </>
        ) : null}
      </PageRows>
    </PageSection>
  );
}

/** OpenBot's own Bot for the job, as the chooser offers it first. */
const OPENBOT_OWN = "OpenBot's own";
const BUILT_IN = "openbot";

/**
 * Who checks: which Bot runs the checks across Bots (OpenBot's own, or one of the person's own Bots,
 * one they connected included; its schedule, Bots, connectors and instructions carry over), and what
 * it has learned, on that Bot's own Proactivity tab.
 */
function WhoChecksSection({
  coordinator,
  off,
}: {
  coordinator: Coordinator;
  off: string | null;
}) {
  const id = useId();
  const bots = useQuery(agentListQueryOptions());
  const choose = useMutation(chooseChiefOfStaffBotMutationOptions(queryClient));
  const saved = coordinator.builtIn === false ? coordinator.botId : BUILT_IN;
  const shown = choose.isPending ? (choose.variables ?? BUILT_IN) : saved;
  const own = (bots.data ?? []).filter(
    (bot) =>
      bot.mine && !bot.systemOwned && !isOpenBotsOwn(coordinator, bot.id),
  );
  const items = [
    { value: BUILT_IN, label: OPENBOT_OWN },
    ...own.map((bot) => ({ value: bot.id, label: bot.name })),
    ...(saved !== BUILT_IN && !own.some((bot) => bot.id === saved)
      ? [{ value: saved, label: coordinator.name || "Your Bot" }]
      : []),
  ];
  return (
    <PageSection title="Who checks">
      <PageRows>
        {canChooseBot(coordinator) ? (
          <>
            <Item data-checks-row="which-bot" size="sm">
              <ItemMedia>
                <IconUserCheck className="size-4 text-muted-foreground" />
              </ItemMedia>
              <ItemContent>
                <ItemTitle>
                  <label htmlFor={`${id}-bot`}>Checked by</label>
                </ItemTitle>
                <ItemDescription>
                  Any of your own Bots can run these checks. Its schedule and
                  instructions carry over.
                </ItemDescription>
                {choose.error ? (
                  <p className="text-destructive text-sm" role="alert">
                    {failureSaid(choose.error)}
                  </p>
                ) : null}
              </ItemContent>
              <ItemActions>
                <Select
                  disabled={off === "admin" || choose.isPending}
                  items={items}
                  onValueChange={(value) => {
                    if (value === null || value === shown) return;
                    choose.mutate(value === BUILT_IN ? null : String(value));
                  }}
                  value={shown}
                >
                  <SelectTrigger
                    aria-label="Which Bot runs these checks"
                    className="max-w-44"
                    data-proactivity-setting="chief-of-staff-bot"
                    id={`${id}-bot`}
                    size="sm"
                  >
                    <SelectValue className="truncate" />
                  </SelectTrigger>
                  <SelectContent
                    align="end"
                    alignItemWithTrigger={false}
                    sticky
                  >
                    {items.map((item) => (
                      <SelectItem key={item.value} value={item.value}>
                        {item.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </ItemActions>
            </Item>
            <Separator />
          </>
        ) : null}
        <NavRow
          description="What it learned from what you found useful, and what you didn't."
          icon={IconBulb}
          link={{
            to: "/bots/$agentId/proactivity",
            params: { agentId: coordinator.botId },
          }}
          slot="learned"
          title="What it has learned"
        />
      </PageRows>
    </PageSection>
  );
}
