import { eventWords } from "@openbot/shared/event-name";
import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query";
import { Fragment, useState } from "react";
import { AbstractAvatar } from "@/components/agents/abstract-avatar";
import { IconInbox } from "@/components/icons";
import {
  PageEmpty,
  PageRows,
  PageSection,
  PageShell,
  WHOLE_ROWS,
} from "@/components/layout/page-shell";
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
import type { ProactivityHeldBackItem } from "@/lib/api/generated/model";
import { raiseHeldBackMutationOptions } from "@/lib/chief-of-staff/mutations";
import {
  chiefOfStaffActivityQueryOptions,
  chiefOfStaffCoverageQueryOptions,
  chiefOfStaffQueryOptions,
  type Look,
} from "@/lib/chief-of-staff/queries";
import { failureSaid, loadFailure } from "@/lib/load-failure";
import { relativeTime } from "@/lib/relative-time";
import { queryClient } from "@/query-client";
import { BACK_TO_SETTINGS } from "./page-frame";

const EVERY_BOT = "every";

/** What woke a look, in plain words. A kind this app doesn't know yet is said as "Woke". */
export function wakeWords(look: Look): string {
  const { wake } = look;
  switch (wake.source) {
    case "schedule":
      return "On its schedule";
    case "brief":
      return "Morning brief";
    case "run_now":
      return "Look now";
    case "event":
      // In plain words, which name its app: "A new email arrives in Gmail", never
      // "github: issue_comment.created".
      return wake.event
        ? eventWords(wake.event.app, wake.event.name)
        : "An app event";
    case "bot_report":
      return wake.fromBots?.length
        ? `A report from ${wake.fromBots.map((bot) => bot.name).join(", ")}`
        : "A Bot's report";
    case "in_flight":
      return wake.inFlight?.title
        ? `Something under way changed: ${wake.inFlight.title}`
        : "Something under way changed";
    default:
      return "Woke";
  }
}

/** What a look read, by app, most first: "Read Gmail 12, Slack 3", or that it read nothing. */
export function readWords(look: Look): string | null {
  if (look.kind === "event_check") return null;
  const { reads } = look;
  if (reads.apps.length > 0)
    return `Read ${reads.apps.map((app) => `${app.app} ${app.count}`).join(", ")}`;
  return reads.total > 0 ? `Read ${reads.total}` : null;
}

/** What it cost: a look of the allowance, nothing in its Chief of Staff's round, or nothing at all. */
export function costWords(look: Look): string {
  if (look.looks > 0) return look.runNow ? "1 look, from Look now's" : "1 look";
  if (look.round && !look.round.lead)
    return "No cost: in its Chief of Staff's round";
  return "No cost";
}

/** How a look ended, as its badge says it, and the badge's tone. */
export function outcomeOf(look: Look): {
  words: string;
  variant: "muted" | "warning" | "destructive" | "in-progress" | "success";
} {
  const { outcome } = look;
  switch (outcome.state) {
    case "running":
      return { words: "Looking", variant: "in-progress" };
    case "quiet":
      return { words: "Nothing needed you", variant: "muted" };
    case "raised":
      return { words: `Raised ${outcome.raised}`, variant: "warning" };
    case "held_back":
      return { words: `Held back ${outcome.heldBack}`, variant: "muted" };
    case "skipped":
      return { words: "Skipped", variant: "muted" };
    case "failed":
      return { words: "Couldn't finish", variant: "destructive" };
    case "not_woken":
      return { words: "Checked, not woken", variant: "muted" };
    default:
      return { words: "Ended", variant: "muted" };
  }
}

/**
 * Activity, on a screen of its own: every look the person's Bots and Chief of Staff took in the last
 * 30 days, newest first, each saying what woke it, what it read, how it ended and what it cost; and
 * what the Chief of Staff weighed and held back, each with Raise anyway. An app event checked and not
 * woken for is listed too, at no cost. Every Bot's, or one Bot's. Read from the activity log
 * (`listProactivityActivity`, api/openapi/proactivity-activity.yaml), so nothing a Bot read is
 * hidden from the person: Grok Bot's background reads drew a backlash because nobody could see them.
 */
export function ChiefOfStaffActivityScreen() {
  const [bot, setBot] = useState<string>(EVERY_BOT);
  const state = useQuery(chiefOfStaffQueryOptions());
  const coverage = useQuery(chiefOfStaffCoverageQueryOptions());
  const activity = useInfiniteQuery(
    chiefOfStaffActivityQueryOptions(bot === EVERY_BOT ? undefined : bot),
  );
  const chief = state.data?.chiefOfStaff ?? null;
  const choices = [
    ...(chief ? [{ id: chief.botId, name: chief.name }] : []),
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
      className={WHOLE_ROWS}
      action={
        choices.length > 1 ? (
          <Select
            onValueChange={(value) => setBot(String(value ?? EVERY_BOT))}
            value={bot}
          >
            <SelectTrigger aria-label="Whose looks" size="sm">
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
      backButton={BACK_TO_SETTINGS}
      description="Every look in the last 30 days: what woke it, what it read, how it ended and what it cost."
      title="Activity"
    >
      {activity.isPending ? null : activity.error ? (
        <p className="mt-4 text-destructive text-sm" role="alert">
          {loadFailure(
            activity.error,
            "Couldn't load the activity. Try again in a moment.",
          )}
        </p>
      ) : looks.length === 0 ? (
        <PageEmpty icon={IconInbox} title="Nothing yet">
          Each look shows here once your Bots have looked.
        </PageEmpty>
      ) : (
        <>
          {held.length > 0 ? (
            <PageSection
              count={held.length}
              description="What your Chief of Staff weighed and decided didn't need you."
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
          <PageSection description="Newest first." title="Looks">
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
          </PageSection>
        </>
      )}
    </PageShell>
  );
}

/**
 * One look: whose, how it ended, and under it what woke it, what it read, what it cost and when. A
 * look that was skipped, couldn't finish or wasn't woken says why, in the server's sentence.
 */
function LookRow({ look }: { look: Look }) {
  const outcome = outcomeOf(look);
  const line = [
    wakeWords(look),
    readWords(look),
    costWords(look),
    relativeTime(look.startedAt),
  ].filter(Boolean);
  return (
    <Item
      data-look-kind={look.kind}
      data-outcome={look.outcome.state}
      data-row="look-row"
      data-wake={look.wake.source}
      size="sm"
    >
      <ItemMedia>
        <AbstractAvatar
          name={look.bot.name}
          seed={look.bot.avatarSeed || look.bot.id}
          size={28}
        />
      </ItemMedia>
      <ItemContent>
        <ItemTitle>
          <span className="truncate">{look.bot.name}</span>
        </ItemTitle>
        <ItemDescription className="line-clamp-2">
          {line.join(" · ")}
          {look.outcome.why ? (
            <span className="block">{look.outcome.why}</span>
          ) : null}
        </ItemDescription>
      </ItemContent>
      <ItemActions>
        <Badge variant={outcome.variant}>{outcome.words}</Badge>
      </ItemActions>
    </Item>
  );
}

/** Something held back: what the Bot raised, which Bot and when, and Raise anyway. */
function HeldBackRow({
  item,
  at,
}: {
  item: ProactivityHeldBackItem;
  at: string;
}) {
  const raise = useMutation(raiseHeldBackMutationOptions(queryClient));
  const raised = item.raisedAnyway || raise.isSuccess;
  return (
    <Item data-raised={raised} data-row="held-back-row" size="sm">
      <ItemMedia>
        <AbstractAvatar
          name={item.fromBot.name}
          seed={item.fromBot.avatarSeed || item.fromBot.id}
          size={28}
        />
      </ItemMedia>
      <ItemContent>
        <ItemTitle>
          <span className="truncate">{item.title}</span>
        </ItemTitle>
        <ItemDescription className="line-clamp-2">
          {item.fromBot.name} · {relativeTime(at)}
          {raise.error ? (
            <span className="block text-destructive" role="alert">
              {failureSaid(raise.error)}
            </span>
          ) : null}
        </ItemDescription>
      </ItemContent>
      <ItemActions>
        {raised ? (
          <Badge variant="success">Raised</Badge>
        ) : (
          <Button
            disabled={raise.isPending}
            onClick={() => raise.mutate(item.itemId)}
            size="sm"
            variant="outline"
          >
            {raise.isPending ? "Raising…" : "Raise anyway"}
          </Button>
        )}
      </ItemActions>
    </Item>
  );
}
