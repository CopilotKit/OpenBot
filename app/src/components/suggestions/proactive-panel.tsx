import {
  useInfiniteQuery,
  useMutation,
  useMutationState,
  useQuery,
} from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Fragment, useId, useState } from "react";
import {
  OnChiefOfStaffSchedule,
  useReportsToChiefOfStaff,
} from "@/components/chief-of-staff/schedule";
import {
  IconBulb,
  IconChevronDown,
  IconChevronRight,
  IconPlus,
  IconRadar,
} from "@/components/icons";
import {
  PageEmpty,
  PageRows,
  PageSection,
} from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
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
import { agentListQueryOptions } from "@/lib/agents/queries";
import {
  OFF_FOR_ALL_LABEL,
  PAUSED_LABEL,
  type ProactivityOff,
} from "@/lib/bot-proactivity/looking";
import { conversationLabel } from "@/lib/channels/label";
import { channelListQueryOptions } from "@/lib/channels/queries";
import { useNamedBotList } from "@/lib/chief-of-staff/coordinator";
import { useCoordinatorWords } from "@/lib/inbox/design-words";
import { useReadOnly } from "@/lib/licence/read-only";
import { OFF_WHILE_READ_ONLY } from "@/lib/licence/read-only-words";
import { failureSaid } from "@/lib/load-failure";
import {
  checkInPause,
  createProactiveSettingMutationOptions,
  type LastCheckIn,
  type ProactiveSetting,
  type ProactivityPause,
  proactiveAllowedQueryOptions,
  proactiveSettingsQueryOptions,
  proactiveSuggestionsQueryOptions,
  turnBackOnMutationOptions,
  watchedSubject,
} from "@/lib/proactive";
import { relativeTime } from "@/lib/relative-time";
import { CHECK_IN_INTERVALS, intervalLabel } from "@/lib/routines/merged";
import { checkStopped, STOPPED_STATUS } from "@/lib/run-stop";
import { useUserPreferences } from "@/lib/settings/message-list";
import { lookWaitsOnYou } from "@/lib/tasks-list/paused-run";
import { cn } from "@/lib/utils";
import { queryClient } from "@/query-client";
import { SuggestionRow } from "./suggestion-row";

export const intervals = CHECK_IN_INTERVALS;
/** The label map, so a closed trigger says "Every 4 hours" rather than 240. */
export const intervalItems = intervals.map((interval) => ({
  value: interval.minutes,
  label: interval.label,
}));
/** How many suggestions show before the rest fold behind "Show more". */
const SUGGESTIONS_SHOWN = 3;

/**
 * What the person's Bots found in their check-ins, each with why, its source and its Bot, to Start
 * as a task or Hide. The skins list it on its own (OpenDuet's Up next, OpenFuse's Ideas); OpenBot's
 * own pages list the same rows under Needs you.
 */
export function SuggestionsInbox({
  agentId,
}: {
  /** Only this Bot's suggestions, and nothing at all when it has none. */
  agentId?: string;
} = {}) {
  const suggestions = useQuery(proactiveSuggestionsQueryOptions());
  const shown = (suggestions.data ?? []).filter(
    (suggestion) => agentId === undefined || suggestion.botId === agentId,
  );
  // Named by the one rule: the coordinator's Bot is the checks across Bots in the new design.
  const bots = useNamedBotList();
  const [expanded, setExpanded] = useState(false);
  const botName = (id: string) =>
    bots.data?.find((bot) => bot.id === id)?.name ?? "Your Bot";
  if (agentId !== undefined && shown.length === 0) return null;
  /*
   * The newest few, the rest a click away. Each suggestion is a paragraph with two buttons, and a
   * Bot that had piled up sixty of them made its own page 8,000px of suggestions with its settings
   * somewhere underneath. The list arrives newest first.
   */
  const hidden = expanded ? 0 : Math.max(0, shown.length - SUGGESTIONS_SHOWN);
  const visible = hidden ? shown.slice(0, SUGGESTIONS_SHOWN) : shown;
  return (
    <PageSection title="Suggested next steps">
      {suggestions.isPending ? null : suggestions.error ? (
        <p role="alert" className="mt-4 text-destructive text-sm">
          {failureSaid(suggestions.error)}
        </p>
      ) : shown.length ? (
        <PageRows>
          {visible.map((suggestion, index) => (
            <Fragment key={suggestion.id}>
              {index > 0 ? <Separator /> : null}
              <SuggestionRow
                botName={botName(suggestion.botId)}
                suggestion={suggestion}
              />
            </Fragment>
          ))}
          {hidden ? (
            <>
              <Separator />
              <Item
                render={<button type="button" />}
                onClick={() => setExpanded(true)}
                size="sm"
              >
                <ItemContent>
                  <ItemTitle className="text-muted-foreground">
                    Show {hidden} more
                  </ItemTitle>
                </ItemContent>
                <ItemActions>
                  <IconChevronDown className="size-4 text-muted-foreground" />
                </ItemActions>
              </Item>
            </>
          ) : null}
        </PageRows>
      ) : (
        <PageEmpty icon={IconBulb} title="Nothing needs you right now">
          When a Bot's proactivity finds something that needs you, it shows up
          here.
        </PageEmpty>
      )}
    </PageSection>
  );
}

/**
 * Why no Bot checks in for this person whatever its own setting says, or null when they do: an
 * admin turned check-ins off for them, they turned them off for all their Bots, or OpenBot is
 * read-only for want of a payment.
 */
export function useCheckInsBlocked(): string | null {
  return blockedLabel(useProactivityOff(), useReadOnly());
}

export type { ProactivityOff };

/**
 * Who turned proactivity off for this person, whatever each Bot's own setting says, or null while it
 * is on: their admin, or they themselves for all their Bots in Notifications.
 */
export function useProactivityOff(): ProactivityOff {
  const allowed = useQuery(proactiveAllowedQueryOptions());
  const preferences = useUserPreferences();
  if (allowed.data === false) return "admin";
  if (preferences.data?.proactive === "off") return "self";
  return null;
}

/**
 * What a proactive check's row says in place of when it runs next, while proactivity is off, or while
 * OpenBot is read-only.
 */
export function blockedLabel(
  off: ProactivityOff,
  readOnly = false,
): string | null {
  if (off) return OFF_FOR_ALL_LABEL[off];
  return readOnly ? OFF_WHILE_READ_ONLY : null;
}

/**
 * A Bot's check-ins: it reads the apps it can already read, quietly, and tells the person when
 * something needs them. Read-only.
 *
 * Each Bot's check-ins are a row stating its current answer; it opens a dialog to change how often,
 * run one now, turn it off or remove it. Turning it on is a dialog behind the section's action,
 * offered only for a Bot with none: one that has them turns them on and off from its own row, and a
 * second would only be refused.
 *
 * When an admin or the person turned check-ins off for all their Bots, each row says so in place of
 * when it runs next, since none will run whatever the row's own switch says.
 */
export function ProactiveResearchSettings({
  agentId: fixedBot,
}: {
  /** Only this Bot's check-ins, and a new one is this Bot's without asking. */
  agentId?: string;
} = {}) {
  const settings = useQuery(proactiveSettingsQueryOptions());
  // Named by the one rule: the coordinator's Bot is the checks across Bots in the new design.
  const bots = useNamedBotList();
  const blocked = useCheckInsBlocked();
  const [adding, setAdding] = useState(false);
  const shown = (settings.data ?? []).filter(
    (setting) => fixedBot === undefined || setting.botId === fixedBot,
  );
  const canAdd =
    settings.isSuccess && (fixedBot === undefined || shown.length === 0);
  return (
    <PageSection
      action={
        canAdd ? (
          <Button onClick={() => setAdding(true)} size="sm" variant="ghost">
            <IconPlus />
            Turn on proactivity
          </Button>
        ) : null
      }
      description="A Bot offers to be proactive when you look at something together that keeps changing, like a document or your inbox. It reads that once a day, or as often as you choose, and tells you when something there needs you. It can only read: it can't send messages, change anything through a connector, or use a browser or computer."
      title="Proactivity"
    >
      {blocked ? (
        <p className="mt-1 max-w-prose text-muted-foreground text-sm">
          {blocked === "Off for all your Bots" ? (
            <>
              You turned off proactivity for all your Bots in{" "}
              <Link
                className="underline underline-offset-4"
                to="/settings/notifications"
              >
                Notifications
              </Link>
              .
            </>
          ) : (
            "Your admin turned off proactivity for you."
          )}
        </p>
      ) : null}
      {settings.isPending ? null : settings.error ? (
        <p role="alert" className="mt-4 text-destructive text-sm">
          {failureSaid(settings.error)}
        </p>
      ) : shown.length === 0 ? (
        <PageEmpty
          action={
            <Button onClick={() => setAdding(true)} size="sm" variant="outline">
              <IconPlus />
              Turn on proactivity
            </Button>
          }
          icon={IconRadar}
          title="No proactive checks yet"
        />
      ) : (
        <PageRows>
          {shown.map((setting, index) => (
            <Fragment key={setting.id}>
              {index > 0 ? <Separator /> : null}
              <SettingRow
                blocked={blocked}
                setting={setting}
                botName={
                  bots.data?.find((bot) => bot.id === setting.botId)?.name ??
                  setting.botId
                }
              />
            </Fragment>
          ))}
        </PageRows>
      )}
      {adding ? (
        <TurnOnResearchDialog
          fixedBot={fixedBot}
          onClose={() => setAdding(false)}
        />
      ) : null}
    </PageSection>
  );
}

/**
 * Which Bot, which conversation it checks from, how often, and what to look for. Only Bots without
 * check-ins, and only the person's own conversations with the Bot: a task's conversation holds one
 * piece of work, and is no place for check-ins to reach them.
 */
export function TurnOnResearchDialog({
  fixedBot,
  onClose,
}: {
  fixedBot?: string;
  onClose: () => void;
}) {
  const settings = useQuery(proactiveSettingsQueryOptions());
  const allBots = useQuery(agentListQueryOptions());
  const bots = {
    data: allBots.data?.filter(
      (bot) => !settings.data?.some((setting) => setting.botId === bot.id),
    ),
  };
  const channels = useInfiniteQuery(channelListQueryOptions());
  const [pickedBot, setAgentId] = useState("");
  const agentId = fixedBot ?? pickedBot;
  const [channelId, setChannelId] = useState("");
  const [focus, setFocus] = useState("");
  // Hourly, the most often a Bot checks and the default for a new Bot.
  const [intervalMinutes, setIntervalMinutes] = useState(60);
  const id = useId();
  const eligibleChannels = (channels.data ?? []).filter(
    (channel) =>
      channel.active && !channel.task && channel.agentIds.includes(agentId),
  );
  const add = useMutation(createProactiveSettingMutationOptions(queryClient));
  // A Bot that reports to the Chief of Staff looks on its schedule: no how often of its own.
  const onChiefOfStaffSchedule = useReportsToChiefOfStaff()(agentId);
  return (
    <Dialog onOpenChange={(next) => !next && onClose()} open>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Turn on proactivity</DialogTitle>
          <DialogDescription>
            It reads through the connectors it can use in this conversation and
            tells you when something needs you.
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="mt-4 overflow-y-auto">
          {/* The submit button is in the footer and reaches this form by id, so DialogBody stays a
              direct child of DialogContent and keeps scrolling. */}
          <form
            id={id}
            onSubmit={(event) => {
              event.preventDefault();
              add.mutate(
                {
                  botId: agentId,
                  conversationId: channelId,
                  focus,
                  ...(onChiefOfStaffSchedule ? {} : { intervalMinutes }),
                },
                { onSuccess: onClose },
              );
            }}
          >
            <FieldGroup>
              {fixedBot === undefined ? (
                <Field>
                  <FieldLabel htmlFor={`${id}-bot`}>Bot</FieldLabel>
                  <Select
                    items={bots.data?.map((bot) => ({
                      value: bot.id,
                      label: bot.name,
                    }))}
                    onValueChange={(value) => {
                      setAgentId(value ?? "");
                      setChannelId("");
                    }}
                    required
                    value={agentId || null}
                  >
                    <SelectTrigger className="w-full" id={`${id}-bot`}>
                      <SelectValue placeholder="Choose a Bot" />
                    </SelectTrigger>
                    <SelectContent>
                      {bots.data?.map((bot) => (
                        <SelectItem key={bot.id} value={bot.id}>
                          {bot.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </Field>
              ) : null}
              <Field>
                <FieldLabel htmlFor={`${id}-channel`}>Conversation</FieldLabel>
                <Select
                  items={eligibleChannels.map((channel) => ({
                    value: channel.id,
                    label: conversationLabel(channel),
                  }))}
                  onValueChange={(value) => setChannelId(value ?? "")}
                  required
                  value={channelId || null}
                >
                  <SelectTrigger className="w-full" id={`${id}-channel`}>
                    <SelectValue placeholder="Choose a conversation" />
                  </SelectTrigger>
                  <SelectContent>
                    {eligibleChannels.map((channel) => (
                      <SelectItem key={channel.id} value={channel.id}>
                        {conversationLabel(channel)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
              {onChiefOfStaffSchedule ? (
                <Field>
                  <FieldLabel>How often</FieldLabel>
                  <OnChiefOfStaffSchedule />
                </Field>
              ) : (
                <Field>
                  <FieldLabel htmlFor={`${id}-interval`}>How often</FieldLabel>
                  <Select
                    items={intervalItems}
                    onValueChange={(value) => {
                      if (value !== null) setIntervalMinutes(value);
                    }}
                    value={intervalMinutes}
                  >
                    <SelectTrigger className="w-full" id={`${id}-interval`}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {intervals.map((interval) => (
                        <SelectItem
                          key={interval.minutes}
                          value={interval.minutes}
                        >
                          {interval.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </Field>
              )}
              <Field>
                <FieldLabel htmlFor={`${id}-focus`}>
                  What to look for (optional)
                </FieldLabel>
                <Input
                  id={`${id}-focus`}
                  maxLength={1000}
                  value={focus}
                  onChange={(event) => setFocus(event.target.value)}
                  placeholder="Open issues assigned to me and questions waiting on me"
                />
              </Field>
            </FieldGroup>
          </form>
          {add.error && (
            <p role="alert" className="text-destructive text-sm">
              {failureSaid(add.error)}
            </p>
          )}
        </DialogBody>
        <DialogFooter className="mt-4">
          <Button onClick={onClose} size="sm" variant="outline">
            Cancel
          </Button>
          <Button
            disabled={add.isPending || !agentId || !channelId}
            form={id}
            size="sm"
            type="submit"
          >
            Turn on proactivity
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Whether it is on, and when it runs next. Stated rather than captured, so it follows the query.
 * While check-ins are off for all the person's Bots, that is the answer, whatever this one says.
 *
 * When is said the way a routine's page says it ("in 6 days", "tomorrow"), never as a date and
 * time. A time already past is one the scheduler hasn't picked up yet, so it is due, not "ago".
 * While its Bot's Proactivity is paused (`pause`), it says Paused: that time is none it will run at.
 */
export function checkInStatus(
  setting: ProactiveSetting,
  blocked: string | null,
) {
  if (!setting.enabled) return "Off";
  // A look already under way when OpenBot became read-only goes on to its end, and says so.
  if (blocked === OFF_WHILE_READ_ONLY && setting.lastStatus === "running")
    return "Checking now";
  if (blocked) return blocked;
  // Its Bot's Proactivity paused: it doesn't run, and its next time is none it will run at.
  if (checkInPause(setting)) return PAUSED_LABEL;
  // Paused at its limit, it waits on the person's answer on the Tasks list: not a check under way.
  if (lookWaitsOnYou(setting.lastRun)) return "Waiting for you";
  if (setting.lastStatus === "running") return "Checking now";
  return Date.parse(setting.nextRunAt) <= Date.now()
    ? "Next check due"
    : `Next check ${relativeTime(setting.nextRunAt)}`;
}

/** When a check-in happened, as its line says it: "just now" for the moment after a Run now. */
const sinceThen = (iso: string) =>
  Date.now() - Date.parse(iso) < 60_000 ? "just now" : relativeTime(iso);

/**
 * What the Bot's last check-in did, in a sentence: found nothing, found something, was skipped and
 * why, or couldn't finish and why. The why is the server's, written for the person. Null before the
 * first one.
 */
export function lastCheckInLine(run: LastCheckIn | null | undefined) {
  if (!run) return null;
  const when = sinceThen(run.startedAt);
  /*
   * OpenBot stopped it before the Bot finished looking. Its outcome is failed, since the outcome is a
   * closed list, but it is a stop, said as one, with the server's sentence on why.
   */
  if (checkStopped(run))
    return run.why ? `Stopped ${when}. ${run.why}` : `Stopped ${when}.`;
  // Paused at its limit: its outcome reads running, and it waits on the person's answer.
  if (lookWaitsOnYou(run))
    return `Started ${when}. Paused at its limit, waiting for you in Tasks.`;
  switch (run.outcome) {
    case "running":
      return `Started ${when}.`;
    case "quiet":
      return `Checked ${when}. Nothing needed you.`;
    case "raised":
      return `Checked ${when}. Found ${run.itemsRaised === 1 ? "1 thing" : `${run.itemsRaised} things`} for you.`;
    case "failed":
      return `Checked ${when}. ${run.why ?? "Couldn't finish."}`;
    case "skipped":
      return run.why ? `Skipped ${when}. ${run.why}` : `Skipped ${when}.`;
  }
}

/**
 * Where the last check stands, for finding its line: the outcome, or "stopped" for one OpenBot
 * stopped, which the server sends as failed with a `stopReason`.
 */
export function lastCheckInState(
  run: LastCheckIn | null | undefined,
): string | undefined {
  if (!run) return undefined;
  return checkStopped(run) ? STOPPED_STATUS : run.outcome;
}

/**
 * The last check's line in its tone: a failure in destructive, a stop in the tone of what needs the
 * person (never a failure's red), and anything else as the row's own quiet line.
 */
export function lastCheckInTone(
  run: LastCheckIn | null | undefined,
): string | undefined {
  const state = lastCheckInState(run);
  if (state === STOPPED_STATUS) return "text-warning";
  return state === "failed" ? "text-destructive" : undefined;
}

/**
 * One Bot's check-ins: a summary of its current answer and a chevron, linking to its page, where it
 * is changed, run and removed.
 *
 * The summary leads with how often and when it runs next, which always fits. A last check-in that
 * was skipped or couldn't finish says why on a line of its own, since that is something to act on,
 * and the focus, in the person's own words and often long, comes last on one line.
 */
export function SettingRow({
  setting,
  botName,
  blocked,
  showBot = true,
  label,
  agentId,
}: {
  setting: ProactiveSetting;
  botName: string;
  blocked: string | null;
  /** Off on one Bot's own list, where every row is that Bot's. */
  showBot?: boolean;
  /** A small word beside the title, as the Routines list marks a check-in among its routines. */
  label?: string;
  /** The Bot whose own list this is, so the page's back link returns to it. */
  agentId?: string;
}) {
  // When it starts, what it does, and where it stands: the Routines list's sentence for a check-in.
  // While its Bot reports to the Chief of Staff it looks on that schedule; the row is a link, so the
  // way to change it is on the page it opens.
  const words = useCoordinatorWords();
  const often = setting.followsChiefOfStaff
    ? words.onSchedule
    : intervalLabel(setting.intervalMinutes);
  const status = checkInStatus(setting, blocked);
  const summary = `${often} · Tells you · ${status}`;
  const last = lastCheckInLine(setting.lastRun);
  const outcome = setting.lastRun?.outcome;
  const subject = watchedSubject(setting.subject, botName);
  const linkProps = {
    params: { checkInId: setting.id },
    search: agentId ? { agentId } : {},
    to: "/routines/check-ins/$checkInId",
  } as const;
  const tag = label ? (
    <span className="font-normal text-muted-foreground text-xs">{label}</span>
  ) : null;
  const lines = (
    <>
      <ItemDescription>
        {subject && showBot ? `${botName} · ${summary}` : summary}
      </ItemDescription>
      {last && (outcome === "skipped" || outcome === "failed") ? (
        <ItemDescription
          className={lastCheckInTone(setting.lastRun)}
          data-last-check={lastCheckInState(setting.lastRun)}
        >
          {last}
        </ItemDescription>
      ) : null}
      {setting.focus ? (
        <ItemDescription className="line-clamp-1">
          Looks for: {setting.focus}
        </ItemDescription>
      ) : null}
    </>
  );
  /*
   * Its Bot's Proactivity paused: the row says so and why, and offers Turn back on beside the link to
   * its page, never inside it, as a routine row keeps its switch.
   */
  if (status === PAUSED_LABEL)
    return (
      <Item data-paused="" size="sm">
        <ItemContent className="min-w-0">
          <ItemTitle>
            <Link
              {...linkProps}
              className="rounded-md outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
            >
              {subject || botName}
            </Link>
            {tag}
          </ItemTitle>
          {lines}
          <PausedWhy botId={setting.botId} pause={checkInPause(setting)} />
        </ItemContent>
        <ItemActions>
          <TurnBackOnButton botId={setting.botId} />
        </ItemActions>
      </Item>
    );
  return (
    <Item render={<Link {...linkProps} />} size="sm">
      <ItemContent>
        {/* What it watches leads, where it watches one thing; the Bot is who watches it. */}
        <ItemTitle>
          {subject || botName}
          {tag}
        </ItemTitle>
        {lines}
      </ItemContent>
      <ItemActions>
        <IconChevronRight className="size-4 text-muted-foreground" />
      </ItemActions>
    </Item>
  );
}

/** What Turn back on leaves to say: that it couldn't, or nothing. One per Bot, shared by its rows. */
const turnBackOnKey = (botId: string) =>
  ["proactive", "turn-back-on", botId] as const;

/**
 * Turn a paused Bot's Proactivity back on in one press, where a row says it is paused: the same write
 * as the Bot's Proactivity page (`turnBackOnMutationOptions`). Its failure is said by `PausedWhy`.
 */
export function TurnBackOnButton({ botId }: { botId: string }) {
  const turnBackOn = useMutation({
    ...turnBackOnMutationOptions(queryClient),
    mutationKey: turnBackOnKey(botId),
  });
  return (
    <Button
      disabled={turnBackOn.isPending}
      onClick={() => turnBackOn.mutate({ botId })}
      size="sm"
      variant="outline"
    >
      {turnBackOn.isPending ? "Turning on…" : "Turn back on"}
    </Button>
  );
}

/**
 * Why a paused Bot doesn't look, in the server's sentence, or what went wrong turning it back on.
 * A server from before `pause` says only that it doesn't look until it is turned back on.
 */
export function PausedWhy({
  botId,
  pause,
}: {
  botId: string;
  pause: ProactivityPause | null;
}) {
  // The newest press only: one that failed and was pressed again says nothing until it fails too.
  const newest = useMutationState({
    filters: { mutationKey: turnBackOnKey(botId) },
    select: (mutation) => mutation.state,
  }).at(-1);
  const failed = newest?.status === "error" ? newest.error : null;
  return (
    <ItemDescription
      className={cn("line-clamp-none", failed ? "text-destructive" : "")}
      role={failed ? "alert" : undefined}
    >
      {failed
        ? failureSaid(failed)
        : (pause?.why ?? "It doesn't look until you turn it back on.")}
    </ItemDescription>
  );
}
