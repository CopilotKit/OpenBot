import {
  botDaySentences,
  lastThirtyDaysSentence,
  lookSentences,
  usageSentence,
  wakeUsageTitle,
} from "@openbot/shared/proactivity-look-words";
import type { ReactNode } from "react";
import { AbstractAvatar } from "@/components/agents/abstract-avatar";
import { HeldWhy } from "@/components/chief-of-staff/held-why";
import { IconArrowUp, IconRadar } from "@/components/icons";
import { Badge } from "@/components/ui/badge";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import {
  Progress,
  ProgressLabel,
  ProgressValue,
} from "@/components/ui/progress";
import type {
  ProactivityBotRef,
  ProactivityLook,
  ProactivityUsage,
  ProactivityUsageWindow,
} from "@/lib/api/generated/model";
import { useCoordinatorWords, useListWords } from "@/lib/inbox/design-words";
import { relativeTime } from "@/lib/relative-time";
import { activityLookRun, lookWaitsOnYou } from "@/lib/tasks-list/paused-run";
import { CardLabel } from "./admin-card-parts";
import { OwnSection } from "./own-rows";
import type { SettingsApprovalBody, SettingsToolCardProps } from "./registry";
import {
  SettingsChangeCard,
  type SettingsChangeState,
  settingsChangeOf,
} from "./settings-change-card";
import { SettingsReadCard } from "./settings-read-card";

/**
 * `get_proactivity_activity` and `raise_held_back_item`, drawn: what the person's Bots looked at on
 * their own, what each look cost against the day's looks, and an item the Chief of Staff held back,
 * brought to them anyway.
 *
 * The looks are the Chief of Staff's rows (chief-of-staff-card): each Bot's avatar, its name, one
 * badge for how the look ended, and one line for when, what woke it and what it cost. A Chief of
 * Staff's look lists what it held back under it. Usage is the day's and the week's looks as two
 * tiles, then each Bot's share of its allowance as a bar. Stacked for the chat column: nothing sits
 * side by side but the two tiles.
 */

/** At most this many looks are drawn; the Bot is told the rest are there. */
const SHOWN = 12;

/** How a look ended: the badge's words and its tone. */
const ENDED: Record<
  string,
  {
    label: string;
    variant: "success" | "warning" | "muted" | "destructive" | "in-progress";
  }
> = {
  running: { label: "Looking", variant: "in-progress" },
  quiet: { label: "Nothing needed you", variant: "muted" },
  raised: { label: "Raised", variant: "success" },
  held_back: { label: "Held back", variant: "warning" },
  skipped: { label: "Skipped", variant: "muted" },
  failed: { label: "Didn't finish", variant: "destructive" },
  not_woken: { label: "Checked, not woken", variant: "muted" },
};
/** A look paused at its limit, waiting on the person: its state reads running, but nothing is looking. */
const WAITING = { label: "Waiting for you", variant: "warning" } as const;

/** The badge on the Bot that runs the checks across Bots, where its own name doesn't already say it. */
function ChiefBadge({
  chiefOfStaff,
  bot,
}: {
  chiefOfStaff: boolean;
  bot: ProactivityBotRef;
}) {
  const words = useCoordinatorWords();
  return chiefOfStaff && bot.name !== "Chief of Staff" ? (
    <Badge variant="secondary">{words.badge}</Badge>
  ) : null;
}

const plural = (count: number, one: string, many = `${one}s`) =>
  `${count} ${count === 1 ? one : many}`;

function BotAvatar({ bot }: { bot: ProactivityBotRef }) {
  return (
    <AbstractAvatar name={bot.name} seed={bot.avatarSeed || bot.id} size={28} />
  );
}

/** One row: a Bot's avatar, a title with a badge, and a line or two under it. */
function Row({
  id,
  bot,
  title,
  badge,
  status,
  lines,
  children,
}: {
  id: string;
  bot: ProactivityBotRef;
  title: string;
  badge?: ReactNode;
  status?: ReactNode;
  lines: readonly string[];
  children?: ReactNode;
}) {
  return (
    <Item className="gap-3 px-3 py-2.5" data-look={id} size="sm">
      <ItemMedia>
        <BotAvatar bot={bot} />
      </ItemMedia>
      <ItemContent className="min-w-0">
        <ItemTitle className="line-clamp-none flex-wrap [overflow-wrap:anywhere]">
          <span>{title}</span>
          {badge}
        </ItemTitle>
        <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-muted-foreground text-xs">
          {status}
          {lines.length > 0 ? <span>{lines[0]}</span> : null}
        </div>
        {lines.slice(1).map((line) => (
          <ItemDescription
            className="line-clamp-none text-xs [overflow-wrap:anywhere]"
            key={line}
          >
            {line}
          </ItemDescription>
        ))}
        {children}
      </ItemContent>
    </Item>
  );
}

function LookRow({ look }: { look: ProactivityLook }) {
  // Paused at its limit, it waits on the person's answer in Tasks: never a look under way.
  const waiting = lookWaitsOnYou(activityLookRun(look));
  const ended = (waiting ? WAITING : ENDED[look.outcome.state]) ?? {
    label: "Other",
    variant: "muted" as const,
  };
  // When, then what woke it, what it read and what it cost, each a whole sentence.
  const lines = [
    relativeTime(look.startedAt),
    lookSentences(look),
    ...(look.outcome.why ? [look.outcome.why] : []),
  ];
  return (
    <Row
      badge={<ChiefBadge bot={look.bot} chiefOfStaff={look.chiefOfStaff} />}
      bot={look.bot}
      id={look.id}
      lines={lines}
      status={
        <Badge
          data-ended={look.outcome.state}
          data-waiting={waiting}
          variant={ended.variant}
        >
          {look.outcome.state === "raised" && look.outcome.raised > 1
            ? `Raised ${look.outcome.raised}`
            : ended.label}
        </Badge>
      }
      title={look.bot.name}
    >
      {look.heldBack.length > 0 ? (
        <ul
          className="mt-2 flex flex-col gap-1.5 border-border border-l-2 pl-3"
          data-held-back
        >
          {look.heldBack.map((item) => (
            <li
              className="flex flex-col gap-0.5 text-xs"
              data-held-item={item.itemId}
              key={item.itemId}
            >
              <span className="text-foreground [overflow-wrap:anywhere]">
                {item.title}
              </span>
              <span className="flex flex-wrap items-center gap-1.5 text-muted-foreground">
                From {item.fromBot.name}
                {item.raisedAnyway ? (
                  <Badge variant="success">Raised anyway</Badge>
                ) : null}
              </span>
              <HeldWhy why={item.why} />
            </li>
          ))}
        </ul>
      ) : null}
    </Row>
  );
}

function Looks({
  looks,
  more,
}: {
  looks: readonly ProactivityLook[];
  more: boolean;
}) {
  const shown = looks.slice(0, SHOWN);
  const hidden = looks.length - shown.length;
  return (
    <div className="flex flex-col gap-1.5">
      <OwnSection
        empty="No looks in the last 30 days. Looks appear here once a Bot with proactivity on looks."
        title="Newest first"
      >
        {shown.map((look) => (
          <LookRow key={look.id} look={look} />
        ))}
      </OwnSection>
      {hidden > 0 || more ? (
        <p className="text-muted-foreground text-xs" data-more>
          {hidden > 0
            ? `${plural(hidden, "more look")} not shown. Ask your Bot about one Bot or one kind of wake-up.`
            : "There are older looks. Ask your Bot for them."}
        </p>
      ) : null}
    </div>
  );
}

function Tile({
  label,
  value,
  detail,
}: {
  label: string;
  value: number;
  detail: string;
}) {
  return (
    <div
      className="flex min-w-0 flex-col gap-0.5 rounded-lg border border-border px-3 py-2.5"
      data-tile={label}
    >
      <span className="text-muted-foreground text-xs">{label}</span>
      <span className="font-medium text-2xl tabular-nums">{value}</span>
      <span className="text-muted-foreground text-xs">{detail}</span>
    </div>
  );
}

/** A window's tile line: what didn't cost a look beside what did. */
const tileDetail = (window: ProactivityUsageWindow) =>
  window.checkedNotWoken > 0
    ? `${plural(window.checkedNotWoken, "change")} checked, not woken`
    : window.looks === 1
      ? "look used"
      : "looks used";

function UsageReport({ usage }: { usage: ProactivityUsage }) {
  const { today, week, looksPerDay } = usage;
  const words = useCoordinatorWords();
  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-2 gap-2">
        <Tile detail={tileDetail(today)} label="Today" value={today.looks} />
        <Tile detail={tileDetail(week)} label="This week" value={week.looks} />
      </div>
      <OwnSection
        empty="No looks today yet. A Bot with proactivity on looks on its schedule."
        title="By Bot, today"
      >
        {today.byBot.map((row) => {
          const own = row.chiefOfStaff || row.allowanceUsed > 0;

          return (
            <Row
              badge={
                <ChiefBadge bot={row.bot} chiefOfStaff={row.chiefOfStaff} />
              }
              bot={row.bot}
              id={row.bot.id}
              key={row.bot.id}
              lines={[botDaySentences(row)]}
              title={row.bot.name}
            >
              {own ? (
                <Progress
                  className="mt-2 gap-1.5"
                  max={looksPerDay}
                  value={Math.min(row.allowanceUsed, looksPerDay)}
                >
                  <ProgressLabel className="font-normal text-muted-foreground text-xs">
                    Scheduled looks, last 24 hours
                  </ProgressLabel>
                  <ProgressValue className="text-xs">
                    {() => `${row.allowanceUsed} of ${looksPerDay}`}
                  </ProgressValue>
                </Progress>
              ) : null}
            </Row>
          );
        })}
      </OwnSection>
      {today.byWake.length > 0 ? (
        <section data-section="What woke them">
          <CardLabel>What woke them, today</CardLabel>
          <div className="flex flex-wrap gap-1.5">
            {today.byWake.map((row) => (
              <Badge data-wake={row.wake} key={row.wake} variant="outline">
                {`${wakeUsageTitle(row.wake)} · ${row.checks}`}
              </Badge>
            ))}
          </div>
        </section>
      ) : null}
      <p className="text-muted-foreground text-xs">
        {`Each Bot that looks has ${looksPerDay} a day, and ${looksPerDay} more for Run now. ${words.roundCounts}`}
      </p>
    </div>
  );
}

type ActivityOutput = {
  looks?: ProactivityLook[];
  more?: boolean;
  usage?: ProactivityUsage;
};

export function ProactivityActivityCard({
  args,
  output,
  state,
  reason,
}: SettingsToolCardProps) {
  const read = output as ActivityOutput | null;
  const words = useCoordinatorWords();
  const usage = args.show === "usage" || Boolean(read?.usage);
  const looks = read?.looks ?? [];
  const caption = usage
    ? read?.usage
      ? usageSentence(read.usage.today.looks, read.usage.week.looks)
      : undefined
    : lastThirtyDaysSentence(looks.length, Boolean(read?.more));
  return (
    <SettingsReadCard
      caption={caption}
      icon={IconRadar}
      reason={reason}
      state={state}
      title={usage ? "Your looks today" : "What your Bots looked at"}
      {...(state === "done"
        ? {
            link: { to: words.openPath, label: words.openLabel },
          }
        : {})}
    >
      {read?.usage ? (
        <UsageReport usage={read.usage} />
      ) : read ? (
        <Looks looks={looks} more={read.more === true} />
      ) : null}
    </SettingsReadCard>
  );
}

type RaisedOutput = {
  itemId: string;
  alreadyRaised: boolean;
  title: string;
  fromBot: ProactivityBotRef;
};

const CHANGE_STATE: Record<
  SettingsToolCardProps["state"],
  SettingsChangeState
> = {
  running: "running",
  done: "done",
  refused: "refused",
  failed: "failed",
  stopped: "stopped",
};

/** The item itself, as the list will show it. */
function HeldItem({
  title,
  fromBot,
}: {
  title: string;
  fromBot: ProactivityBotRef;
}) {
  const words = useCoordinatorWords();
  return (
    <div className="overflow-hidden rounded-lg border border-border">
      <Row
        bot={fromBot}
        id={fromBot.id}
        lines={[`From ${fromBot.name}, ${words.heldFrom}`]}
        title={title}
      />
    </div>
  );
}

export function RaiseHeldBackCard({
  output,
  state,
  reason,
}: SettingsToolCardProps) {
  const raised = output as RaisedOutput | null;
  // The item drawn above says what changed; an "Off, On" row under it would only say it again.
  const change = settingsChangeOf(raised);
  const words = useCoordinatorWords();
  const list = useListWords();
  return (
    <SettingsChangeCard
      change={change ? { summary: change.summary } : null}
      icon={IconArrowUp}
      lead={
        raised?.title && raised.fromBot ? (
          <HeldItem fromBot={raised.fromBot} title={raised.title} />
        ) : null
      }
      state={CHANGE_STATE[state]}
      stateLabels={{
        running: "Raising",
        done: raised?.alreadyRaised ? "Already raised" : "Raised",
        refused: "Not raised",
      }}
      title={words.raiseTitle}
      {...(reason ? { reason } : {})}
      {...(state === "done"
        ? { link: { to: list.openPath, label: list.openLabel } }
        : {})}
    />
  );
}

/** While it waits: the item, and that the checks across Bots learn from it. */
export const RaiseHeldBackApproval: SettingsApprovalBody = ({ change }) => (
  <RaiseHeldBackWaiting summary={change.summary} />
);

function RaiseHeldBackWaiting({ summary }: { summary: string }) {
  const words = useCoordinatorWords();
  return (
    <div className="flex flex-col gap-2">
      <p className="text-sm">{summary}</p>
      <p className="text-muted-foreground text-xs">{words.raiseGoes}</p>
    </div>
  );
}
