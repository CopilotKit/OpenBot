import {
  botWeekSentence,
  checkedNotWokenSentence,
  usageSentence,
  wakeUsageTitle,
  weekLooks,
} from "@openbot/shared/proactivity-look-words";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { Fragment, useState } from "react";
import {
  HeldBackRow,
  LookRow,
} from "@/components/chief-of-staff/activity-screen";
import { ClosedSection } from "@/components/chief-of-staff/closed-section";
import { useLookNow } from "@/components/chief-of-staff/page-frame";
import { IconEye, IconInbox } from "@/components/icons";
import {
  PageEmpty,
  PageRows,
  PageSection,
  PageShell,
  WHOLE_ROWS,
} from "@/components/layout/page-shell";
import { WorkButton } from "@/components/licence/work-button";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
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
  chiefOfStaffActivityQueryOptions,
  chiefOfStaffCoverageQueryOptions,
  proactivityUsageQueryOptions,
} from "@/lib/chief-of-staff/queries";
import { loadFailure } from "@/lib/load-failure";
import { NotReadYet } from "@/lib/value-unknown";
import { type Coordinator, useCoordinator } from "./coordinator";
import { BACK_TO_CHECKS } from "./parts";

const EVERY_BOT = "every";

/**
 * RECENT CHECKS, opened from Checks across Bots → Recent checks or Held back: what was held back, each
 * with Raise anyway; every check of the last 30 days, newest first (what woke it, what it read, how it
 * ended and what it cost), for every Bot or one; what was raised or held back of what the Bots
 * reported; and how many checks were used. Check now runs one, on the person's press.
 *
 * The activity log and the usage make nothing on the server; what was closed is the coordinator's,
 * read only once one is known (`useCoordinator`).
 */
export function RecentChecksPage() {
  const { known, coordinator } = useCoordinator();
  const [bot, setBot] = useState<string>(EVERY_BOT);
  const coverage = useQuery(chiefOfStaffCoverageQueryOptions());
  const activity = useInfiniteQuery(
    chiefOfStaffActivityQueryOptions(bot === EVERY_BOT ? undefined : bot),
  );
  // The checks' own runs go by the service's name, never the Bot behind them (checks-page.tsx).
  const choices = [
    ...(coordinator
      ? [{ id: coordinator.botId, name: BACK_TO_CHECKS.label }]
      : []),
    ...(coverage.data ?? []).map((covered) => ({
      id: covered.botId,
      name: covered.name,
    })),
  ];
  const chosen =
    bot === EVERY_BOT
      ? "Every Bot"
      : (choices.find((choice) => choice.id === bot)?.name ?? "A Bot");
  const looks = activity.data?.pages.flatMap((page) => page.looks) ?? [];
  const held = looks.flatMap((look) =>
    look.heldBack.map((item) => ({ item, at: look.startedAt })),
  );
  return (
    <PageShell
      action={coordinator ? <CheckNow coordinator={coordinator} /> : undefined}
      backButton={BACK_TO_CHECKS}
      className={WHOLE_ROWS}
      description="See every check from the last 30 days: what started it, what it read, how it ended and what it cost."
      title="Recent checks"
    >
      {held.length > 0 ? (
        <PageSection
          count={held.length}
          description="Updates that were weighed and didn't need you."
          title="Held back"
        >
          <PageRows>
            {held.map(({ item, at }, index) => (
              <Fragment key={item.itemId}>
                {index > 0 ? <Separator /> : null}
                <HeldBackRow at={at} item={item} />
              </Fragment>
            ))}
          </PageRows>
        </PageSection>
      ) : null}
      <PageSection
        action={
          choices.length > 1 ? (
            <Select
              onValueChange={(value) => setBot(String(value ?? EVERY_BOT))}
              value={bot}
            >
              <SelectTrigger aria-label="Whose checks" size="sm">
                <SelectValue>{chosen}</SelectValue>
              </SelectTrigger>
              <SelectContent align="end" alignItemWithTrigger={false} sticky>
                <SelectItem value={EVERY_BOT}>Every Bot</SelectItem>
                {choices.map((choice) => (
                  <SelectItem key={choice.id} value={choice.id}>
                    {choice.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : null
        }
        description="Newest first."
        title="Activity"
      >
        {activity.isPending ? (
          <NotReadYet
            className="mt-4"
            loading="Loading the activity"
            read={activity}
            said="Couldn't load the activity. Try again in a moment."
          />
        ) : activity.error ? (
          <p className="mt-4 text-destructive text-sm" role="alert">
            {loadFailure(
              activity.error,
              "Couldn't load the activity. Try again in a moment.",
            )}
          </p>
        ) : looks.length === 0 ? (
          <PageEmpty icon={IconInbox} title="Nothing yet">
            Each check shows here once your Bots have looked.
          </PageEmpty>
        ) : (
          <>
            <PageRows>
              {looks.map((look, index) => (
                <Fragment key={look.id}>
                  {index > 0 ? <Separator /> : null}
                  <LookRow look={look} />
                </Fragment>
              ))}
            </PageRows>
            {activity.hasNextPage ? (
              <Button
                className="mt-4 self-start"
                disabled={activity.isFetchingNextPage}
                onClick={() => void activity.fetchNextPage()}
                size="sm"
                variant="outline"
              >
                {activity.isFetchingNextPage ? "Loading…" : "Show more"}
              </Button>
            ) : null}
          </>
        )}
      </PageSection>
      <ClosedSection enabled={known && coordinator !== null} />
      <UsageSection />
    </PageShell>
  );
}

/** Check now: one check across the Bots, at once, on the person's press. */
function CheckNow({ coordinator }: { coordinator: Coordinator }) {
  const look = useLookNow(coordinator);
  const running = look.looking;
  return (
    <WorkButton
      aria-busy={look.isPending || running}
      data-check-now
      disabled={look.isPending}
      onClick={() => {
        if (running) look.open();
        else look.press();
      }}
      size="lg"
      starts={!running}
    >
      <IconEye />
      {look.isPending ? "Starting…" : running ? "Checking…" : "Check now"}
    </WorkButton>
  );
}

/**
 * Usage: read-only, how many checks were used today and this week, by Bot and by what started them,
 * against the daily allowance.
 */
function UsageSection() {
  const usage = useQuery(proactivityUsageQueryOptions());
  const data = usage.data;
  return (
    <PageSection
      description={
        data
          ? `Each Bot can look ${data.looksPerDay} times a day. A round of checks across Bots counts once, and Check now never uses a scheduled look.`
          : undefined
      }
      title="Usage"
    >
      {usage.isPending ? (
        <NotReadYet
          className="mt-4"
          loading="Loading how many checks were used"
          read={usage}
          said="Couldn't load how many checks were used. Try again in a moment."
        />
      ) : usage.error ? (
        <p className="mt-4 text-destructive text-sm" role="alert">
          {loadFailure(
            usage.error,
            "Couldn't load how many checks were used. Try again in a moment.",
          )}
        </p>
      ) : data ? (
        <PageRows>
          <Fact
            title="Looks"
            value={usageSentence(data.today.looks, data.week.looks)}
          />
          {data.week.byBot.map((row) => (
            <Fragment key={`bot-${row.bot.id}`}>
              <Separator />
              <Fact
                title={row.bot.name}
                value={botWeekSentence(row.looks, row.inRounds)}
              />
            </Fragment>
          ))}
          {data.week.byWake.map((row) => (
            <Fragment key={`wake-${row.wake}`}>
              <Separator />
              <Fact
                title={wakeUsageTitle(row.wake)}
                value={weekLooks(row.looks)}
              />
            </Fragment>
          ))}
          {data.week.checkedNotWoken > 0 ? (
            <>
              <Separator />
              <Fact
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
function Fact({ title, value }: { title: string; value: string }) {
  return (
    <Item data-row="usage" size="sm">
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
