import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query";
import { clockOf } from "@/components/chief-of-staff/morning-brief-row";
import { clockTime, lookWhen } from "@/components/chief-of-staff/page-frame";
import {
  IconAdjustmentsHorizontal,
  IconBell,
  IconBolt,
  IconBulb,
  IconClock,
  IconFiles,
  IconInbox,
  IconLayoutGrid,
  IconPlug,
  IconRefresh,
  IconSun,
} from "@/components/icons";
import {
  PageRows,
  PageSection,
  PageShell,
  WHOLE_ROWS,
} from "@/components/layout/page-shell";
import { useUpdateKindSummary } from "@/components/settings/update-routing";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import type { EventWakeUp } from "@/lib/api/generated/model";
import { pauseChiefOfStaffMutationOptions } from "@/lib/chief-of-staff/mutations";
import {
  canPause,
  chiefOfStaffActivityQueryOptions,
  chiefOfStaffCoverageQueryOptions,
  chiefOfStaffWakeUpsQueryOptions,
  seesApps,
} from "@/lib/chief-of-staff/queries";
import { useReadOnly } from "@/lib/licence/read-only";
import { failureSaid, loadFailure } from "@/lib/load-failure";
import { useCheckInPause } from "@/lib/proactive";
import { intervalLabel } from "@/lib/routines/merged";
import { usePersonClock } from "@/lib/schedule-clock";
import { morningBriefSettingsQueryOptions } from "@/lib/tasks-list/queries";
import { NotReadYet } from "@/lib/value-unknown";
import { queryClient } from "@/query-client";
import { type Coordinator, useCoordinator } from "./coordinator";

const STATE_UNREAD =
  "Couldn't load your checks across Bots. Try again in a moment.";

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
  /** Its check-ins paused because nothing it raised got an answer for 14 days (`useCheckInPause`). */
  checksPaused = false,
): string {
  if (off) return "Proactivity off";
  if (coordinator?.paused || checksPaused) return "Paused";
  return coordinator?.intervalMinutes === undefined
    ? "How often your Bots are checked."
    : intervalLabel(coordinator.intervalMinutes);
}

/**
 * CHECKS ACROSS BOTS (Settings → Notifications), the cross-Bot coverage's main page, in the design's
 * order: Pause, the schedule (how often, the morning brief), what is checked (the Bots, the
 * connections, what matters to you), then recent checks and what was held back. Every row opens a
 * screen of its own, as the design draws them; Pause saves as it changes. As the design, the title
 * has no line under it, and the rows are the new design's flat rows (`PageRows` in a `RedesignPage`).
 *
 * NO BOT PICKER. The checks are a background service, not a Bot the person picks or talks to: the
 * page never asks which Bot runs them. The server keeps running them on the Bot it already has,
 * unseen (today's design still offers the choice, on its own pages). What today's page has and the
 * design leaves out stays, drawn as the design's rows: Wakes when, What it has learned, and Where
 * pings go under Reaching you.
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
      {/*
       * Pause and the rows below wait on this read: while it can't be read (offline, or asked again
       * after a failure) the page says so, rather than leave Pause missing without a word.
       */}
      {state.isPending ? (
        <NotReadYet
          className="mt-8"
          loading="Loading your checks across Bots"
          read={state}
          said={STATE_UNREAD}
        />
      ) : state.error ? (
        <p className="mt-8 text-destructive text-sm" role="alert">
          {loadFailure(state.error, STATE_UNREAD)}
        </p>
      ) : null}
      <ScheduleSection coordinator={coordinator} off={off} />
      <WhatToCheckSection coordinator={coordinator} />
      <ReachingYouSection />
      <RecentSection coordinator={coordinator} off={off} />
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
      {/* Level with the middle of the title and its line, as the design draws it. */}
      <ItemActions className="self-center">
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
  const checksPaused = useCheckInPause(coordinator?.checkInId) !== null;
  return (
    <PageSection title="Schedule">
      <PageRows>
        <NavRow
          description={frequencyLine(coordinator, off, checksPaused)}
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
                  ? // The brief is its first look of the day: while it is paused, none comes.
                    checksPaused
                    ? "Paused"
                    : `${briefDays(brief.data.weekdays)} at ${clockOf(brief.data.time)}`
                  : "Off"
                : undefined
          }
          icon={IconSun}
          link={{ to: "/settings/notifications/brief" }}
          paused={checksPaused && brief.data?.enabled === true}
          slot="morning-brief"
          title="Morning brief"
        />
        {coordinator ? (
          <>
            <Separator />
            {/* Today's page has it and the design leaves it out, so it stays, drawn as the design's rows. */}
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

/** What to check: the Bots included, the connections read, the instructions, what they learned. */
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
              title="Connections"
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
        {coordinator ? (
          <>
            <Separator />
            {/* Today's page has it and the design leaves it out, so it stays, drawn as the design's rows. */}
            <NavRow
              description="What these checks learned from what you found useful, and what you didn't."
              icon={IconBulb}
              link={{
                to: "/bots/$agentId/proactivity/learned",
                params: { agentId: coordinator.botId },
              }}
              slot="learned"
              title="What it has learned"
            />
          </>
        ) : null}
      </PageRows>
    </PageSection>
  );
}

/**
 * Reaching you: where the checks' pings go. Today's page has it and the design leaves it out, so it
 * stays, drawn as the design's rows. It opens the page of the one kind of update the checks send
 * ("Something needs you", `attention`), where its channels are chosen, and says where it goes now,
 * as that kind's row on Notifications does. Only what can't wait is pushed; the rest waits for the
 * morning brief.
 */
function ReachingYouSection() {
  const where = useUpdateKindSummary("attention");
  return (
    <PageSection title="Reaching you">
      <PageRows>
        <NavRow
          description={
            where.error
              ? loadFailure(
                  where.error,
                  "Couldn't load where your updates go. Try again in a moment.",
                )
              : where.summary
          }
          icon={IconBell}
          link={{
            to: "/settings/notifications/$kind",
            params: { kind: "attention" },
          }}
          slot="where-pings-go"
          title="Where pings go"
        />
      </PageRows>
    </PageSection>
  );
}

/** Recent checks and what was held back, each opening Recent checks; then what its Bots made. */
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
  // Its check-ins paused because nothing it raised got an answer for 14 days: no next check.
  const checksPaused = useCheckInPause(coordinator?.checkInId) !== null;
  const next =
    coordinator && !coordinator.paused && !checksPaused && !off && !readOnly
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
        <Separator />
        {/* Today's Made tab, kept (the design leaves it out), drawn as the design's rows. */}
        <NavRow
          description="Artifacts the Bots your checks cover made for you."
          icon={IconFiles}
          link={{ to: `${CHECKS_PATH}/made` }}
          slot="made"
          title="Made"
        />
      </PageRows>
    </PageSection>
  );
}
