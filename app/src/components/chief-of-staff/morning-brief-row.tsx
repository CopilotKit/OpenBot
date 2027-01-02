import {
  CHIEF_OF_STAFF_DEFAULT,
  daysWords,
  type IsoWeekday,
} from "@openbot/shared/chief-of-staff-schedule";
import { deviceTimeZone, zoneName } from "@openbot/shared/person-time-zone";
import { sayDay } from "@openbot/shared/scheduled-time";
import { formatTime } from "@openbot/shared/time-text";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useId } from "react";
import {
  PausedWhy,
  TurnBackOnButton,
} from "@/components/suggestions/proactive-panel";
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
import { Switch } from "@/components/ui/switch";
import { PAUSED_LABEL } from "@/lib/bot-proactivity/looking";
import { useCoordinator } from "@/lib/chief-of-staff/coordinator";
import { useReadOnly } from "@/lib/licence/read-only";
import { NOT_WHILE_READ_ONLY } from "@/lib/licence/read-only-words";
import { failureSaid } from "@/lib/load-failure";
import { type ProactivityPause, useCheckInPause } from "@/lib/proactive";
import { updateMorningBriefMutationOptions } from "@/lib/tasks-list/mutations";
import { morningBriefSettingsQueryOptions } from "@/lib/tasks-list/queries";
import { NotReadYet } from "@/lib/value-unknown";
import { queryClient } from "@/query-client";
import { TimeZoneNotice } from "./time-zone-notice";

/**
 * The times a person picks from, every half hour from 6:00 to 11:00, always with the default
 * (`CHIEF_OF_STAFF_DEFAULT.briefTime`, the one default every surface reads).
 */
const TIMES = [
  ...new Set([
    ...Array.from({ length: 11 }, (_, index) => {
      const minutes = 6 * 60 + index * 30;
      return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
    }),
    CHIEF_OF_STAFF_DEFAULT.briefTime,
  ]),
].sort();

/** "8:00 AM", in the person's own way of writing a time. */
export function clockOf(time: string): string {
  const [hours, minutes] = time.split(":").map(Number);
  if (hours === undefined || minutes === undefined) return time;
  return formatTime(new Date(2000, 0, 1, hours, minutes), {
    hour: "numeric",
    minute: "2-digit",
  });
}

/**
 * Which day the next brief comes, as a person says it: "today", "tomorrow", "Monday". Its time is
 * said beside it already, in the zone it is kept in, so the day is counted there too, never on this
 * device's calendar (shared/scheduled-time.ts).
 */
export function nextBrief(
  iso: string,
  zone: string,
  device: string | undefined,
): string {
  return sayDay(iso, { zone, device });
}

/**
 * The Chief of Staff's own pause, when nothing it raised got an answer for 14 days, or null. The
 * brief is its first look of the workday, so while it is paused no brief comes, whatever the brief's
 * own switch says. Read from the check-ins list (`pause` on its check-in), and the Chief of Staff only
 * where it is known to be there (`useCoordinator`): reading it never sets one up.
 */
export function useBriefPause(): {
  botId: string;
  pause: ProactivityPause;
} | null {
  const { coordinator } = useCoordinator();
  const pause = useCheckInPause(coordinator?.checkInId);
  return coordinator && pause ? { botId: coordinator.botId, pause } : null;
}

/**
 * THE MORNING BRIEF, ON OR OFF, AND WHEN. The Chief of Staff's first look of the workday: it rebuilds
 * the Tasks list and posts one summary in its conversation, with a push, as Claude Duet's morning
 * brief does. On by default, at `CHIEF_OF_STAFF_DEFAULT`'s time and days in the person's own time
 * zone; the row says the time and days the server saved for them. The switch turns it
 * off or on; the time moves it. Each is saved as soon as it is changed, as every switch is.
 *
 * While the Chief of Staff is paused (`useBriefPause`), the row says Paused and never when the next
 * brief comes, and a row under it says why with Turn back on, as the Chief of Staff's Schedule says
 * its next look. The brief's own switch and time stay the person's to change.
 */
export function MorningBriefRow({
  disabled = false,
  device = deviceTimeZone(),
  offSaid = "Off. Your Chief of Staff doesn't brief you in the morning.",
}: {
  disabled?: boolean;
  /** This device's time zone: the browser's own unless a test gives one. */
  device?: string | undefined;
  /** What the row says while the brief is off. */
  offSaid?: string;
}) {
  const id = useId();
  const readOnly = useReadOnly();
  const settings = useQuery(morningBriefSettingsQueryOptions());
  const update = useMutation(updateMorningBriefMutationOptions(queryClient));
  const paused = useBriefPause();
  const saved = settings.data;
  if (!saved) {
    // Not read yet: the row keeps its place, and says it is loading or couldn't load.
    if (!settings.error)
      return (
        <Item size="sm">
          <ItemContent>
            <ItemTitle>Morning brief</ItemTitle>
            <NotReadYet
              loading="Loading your morning brief"
              read={settings}
              said="Couldn't load your morning brief. Try again in a moment."
              shape="line"
            />
          </ItemContent>
        </Item>
      );
    return (
      <Item size="sm">
        <ItemContent>
          <ItemTitle>Morning brief</ItemTitle>
          <ItemDescription role="alert">
            {failureSaid(settings.error)}
          </ItemDescription>
        </ItemContent>
      </Item>
    );
  }
  // The change shows while it is saved, and what the server saved after.
  const shown = update.isPending ? { ...saved, ...update.variables } : saved;
  const times = TIMES.includes(shown.time) ? TIMES : [...TIMES, shown.time];
  // On, but its Chief of Staff paused: no brief comes until it is turned back on.
  const briefPaused = shown.enabled ? paused : null;
  return (
    <>
      {/*
       * Marked by an attribute of its own, never its `data-slot`: PageRows lays out its rows by
       * `data-slot="item"`, and a row renamed there was drawn indented from the rows around it.
       */}
      <Item
        data-morning-brief-row=""
        data-paused={briefPaused ? "" : undefined}
        size="sm"
      >
        <ItemContent>
          <ItemTitle>
            <label htmlFor={`${id}-on`}>Morning brief</label>
          </ItemTitle>
          {/* Wrapped, never clamped: at a phone's width the time and switch leave it two lines. */}
          <ItemDescription className="line-clamp-none">
            {shown.enabled
              ? `At ${clockOf(shown.time)} ${zoneName(shown.timeZone)}, ${daysWords(
                  shown.weekdays as IsoWeekday[],
                )}.${
                  briefPaused
                    ? ` ${PAUSED_LABEL}.`
                    : readOnly
                      ? ` ${NOT_WHILE_READ_ONLY}.`
                      : saved.nextAt
                        ? ` Next: ${nextBrief(saved.nextAt, saved.timeZone, device)}.`
                        : ""
                }`
              : offSaid}
          </ItemDescription>
        </ItemContent>
        <ItemActions>
          {shown.enabled ? (
            <Select
              disabled={disabled || update.isPending}
              items={times.map((time) => ({
                value: time,
                label: clockOf(time),
              }))}
              onValueChange={(time) => {
                if (time !== null && time !== shown.time)
                  update.mutate({ time });
              }}
              value={shown.time}
            >
              <SelectTrigger
                aria-label="Morning brief time"
                className="w-28"
                size="sm"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {times.map((time) => (
                  <SelectItem key={time} value={time}>
                    {clockOf(time)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : null}
          <Switch
            aria-label="Morning brief"
            checked={shown.enabled}
            disabled={disabled || update.isPending}
            id={`${id}-on`}
            onCheckedChange={(enabled) => update.mutate({ enabled })}
          />
        </ItemActions>
      </Item>
      {briefPaused ? (
        // Nothing the Chief of Staff raised got an answer for 14 days: no brief until it is back on.
        <Item data-next-brief="" data-paused="" size="sm">
          <ItemContent>
            <ItemTitle>Next brief</ItemTitle>
            <PausedWhy botId={briefPaused.botId} pause={briefPaused.pause} />
          </ItemContent>
          <ItemActions>
            <TurnBackOnButton botId={briefPaused.botId} />
          </ItemActions>
        </Item>
      ) : null}
      <TimeZoneNotice
        device={device}
        disabled={update.isPending}
        kept={saved.timeZone}
        onUpdate={(timeZone) => update.mutate({ timeZone })}
      />
      {update.error ? (
        <p className="px-2 pb-2 text-destructive text-sm" role="alert">
          {failureSaid(update.error)}
        </p>
      ) : null}
    </>
  );
}
