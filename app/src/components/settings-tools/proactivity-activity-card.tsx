import { eventWords } from "@openbot/shared/event-name";
import type { ReactNode } from "react";
import { AbstractAvatar } from "@/components/agents/abstract-avatar";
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
import { relativeTime } from "@/lib/relative-time";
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

/** What woke a look, in the person's words. A wake-up this app doesn't know reads as "other". */
const WAKE: Record<string, string> = {
  schedule: "On its schedule",
  brief: "Morning brief",
  event: "A change in an app",
  bot_report: "A Bot reported",
  in_flight: "Something under way changed",
  run_now: "Run now",
};

const wakeWords = (source: string) => WAKE[source] ?? "Other";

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

/** The Chief of Staff badge, where the Bot's own name doesn't already say it. */
const chiefBadge = (chiefOfStaff: boolean, bot: ProactivityBotRef) =>
  chiefOfStaff && bot.name !== "Chief of Staff" ? (
    <Badge variant="secondary">Chief of Staff</Badge>
  ) : null;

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

/** What woke a look, with who: "A Bot reported: Inbox, Calendar". */
function wokeBy(look: ProactivityLook): string {
  const words = wakeWords(look.wake.source);
  const from = look.wake.fromBots?.map((bot) => bot.name) ?? [];
  if (from.length > 0) return `${words}: ${from.join(", ")}`;
  // The event in plain words, which name its app: "A new email arrives in Gmail".
  if (look.wake.event)
    return eventWords(look.wake.event.app, look.wake.event.name);
  return words;
}

/** What a look cost: "1 look", "In your Chief of Staff's round", "Free". */
function costOf(look: ProactivityLook): string {
  if (look.round && !look.round.lead) return "In your Chief of Staff's round";
  if (look.looks === 0) return "Cost no look";
  return look.runNow ? "1 Run now look" : "1 look";
}

function LookRow({ look }: { look: ProactivityLook }) {
  const ended = ENDED[look.outcome.state] ?? {
    label: "Other",
    variant: "muted" as const,
  };
  const reads =
    look.reads.total > 0
      ? look.reads.apps.length > 0
        ? `Read ${look.reads.apps.map((app) => `${app.app} (${app.count})`).join(", ")}`
        : `Read ${plural(look.reads.total, "thing")}`
      : null;
  const lines = [
    `${relativeTime(look.startedAt)} · ${wokeBy(look)} · ${costOf(look)}`,
    ...(reads ? [reads] : []),
    ...(look.outcome.why ? [look.outcome.why] : []),
  ];
  return (
    <Row
      badge={chiefBadge(look.chiefOfStaff, look.bot)}
      bot={look.bot}
      id={look.id}
      lines={lines}
      status={
        <Badge data-ended={look.outcome.state} variant={ended.variant}>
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
          const parts = [
            plural(row.looks, "look"),
            ...(row.inRounds > 0
              ? [`${row.inRounds} in your Chief of Staff's rounds`]
              : []),
            ...(row.runNow > 0 ? [`${row.runNow} Run now`] : []),
            ...(row.skipped > 0 ? [`${row.skipped} skipped`] : []),
          ];
          return (
            <Row
              badge={chiefBadge(row.chiefOfStaff, row.bot)}
              bot={row.bot}
              id={row.bot.id}
              key={row.bot.id}
              lines={[parts.join(" · ")]}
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
                {`${wakeWords(row.wake)} · ${row.checks}`}
              </Badge>
            ))}
          </div>
        </section>
      ) : null}
      <p className="text-muted-foreground text-xs">
        {`Each Bot that looks has ${looksPerDay} a day, and ${looksPerDay} more for Run now. A Chief of Staff's round counts once, with every Bot that looks in it.`}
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
  const usage = args.show === "usage" || Boolean(read?.usage);
  const looks = read?.looks ?? [];
  const caption = usage
    ? read?.usage
      ? `${plural(read.usage.today.looks, "look")} today, ${read.usage.week.looks} this week`
      : undefined
    : looks.length > 0
      ? `The last 30 days, ${plural(looks.length, "look")}${read?.more ? " and more" : ""}`
      : "The last 30 days";
  return (
    <SettingsReadCard
      caption={caption}
      icon={IconRadar}
      reason={reason}
      state={state}
      title={usage ? "Your looks today" : "What your Bots looked at"}
      {...(state === "done"
        ? {
            link: {
              to: "/settings/chief-of-staff",
              label: "Open Chief of Staff",
            },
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
};

/** The item itself, as the Needs you list will show it. */
function HeldItem({
  title,
  fromBot,
}: {
  title: string;
  fromBot: ProactivityBotRef;
}) {
  return (
    <div className="overflow-hidden rounded-lg border border-border">
      <Row
        bot={fromBot}
        id={fromBot.id}
        lines={[`From ${fromBot.name}, held back by your Chief of Staff`]}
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
      title="Raise what your Chief of Staff held back"
      {...(reason ? { reason } : {})}
      {...(state === "done"
        ? { link: { to: "/bots", label: "Open Needs you" } }
        : {})}
    />
  );
}

/** While it waits: the item, and that the Chief of Staff learns from it. */
export const RaiseHeldBackApproval: SettingsApprovalBody = ({ change }) => (
  <div className="flex flex-col gap-2">
    <p className="text-sm">{change.summary}</p>
    <p className="text-muted-foreground text-xs">
      It goes on your Needs you list, and your Chief of Staff learns you wanted
      it.
    </p>
  </div>
);
