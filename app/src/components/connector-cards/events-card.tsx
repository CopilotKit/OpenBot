import type { EventItem } from "@openbot/shared/connector-results";
import { formatDate } from "@openbot/shared/time-text";
import { Badge } from "@/components/gallery/frame";
import {
  CardRow,
  CardRows,
  ConnectorCardFrame,
  clock,
  Details,
  dayKey,
  dayName,
  keyed,
  localDay,
} from "./parts";

/**
 * A calendar's events, as a day's agenda: each day under its name, its all-day entries first, then
 * its meetings by time, with a meeting that overlaps another marked. As Google Calendar's and
 * Outlook's own agenda views lay a day out, stacked for the chat's narrow column.
 */
export function EventsCard({
  appId,
  appName,
  items,
  changed,
  from,
}: {
  appId: string;
  appName: string;
  items: readonly EventItem[];
  changed: boolean;
  /** When the reads asked their events from, where a call said: the day asked about. */
  from?: string | undefined;
}) {
  const days = byDay(items, new Date(), from);
  const [only] = days;
  const count = `${items.length} ${items.length === 1 ? "event" : "events"}`;
  return (
    <ConnectorCardFrame
      appId={appId}
      appName={appName}
      changed={changed}
      title={days.length === 1 && only ? `${only.name} · ${count}` : count}
    >
      <div className="flex flex-col gap-3">
        {days.map((day) => (
          <section aria-label={day.name} key={day.key}>
            {days.length > 1 ? (
              <h3 className="pb-1 text-xs font-medium text-muted-foreground">
                {day.name}
              </h3>
            ) : null}
            <CardRows>
              {keyed(day.events).map(([key, { event, overlaps }]) => (
                <CardRow
                  href={event.link}
                  key={key}
                  name={`${event.title}, ${whenWords(event)}`}
                >
                  <span className="w-[4.5rem] shrink-0 pt-px text-xs tabular-nums text-muted-foreground">
                    {event.allDay ? "All day" : clock(new Date(event.start))}
                  </span>
                  <span
                    aria-hidden
                    className={`w-0.5 shrink-0 self-stretch rounded-full ${
                      event.cancelled ? "bg-border" : "bg-primary"
                    }`}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-start justify-between gap-2">
                      <span
                        className={`min-w-0 break-words text-sm ${
                          event.cancelled
                            ? "text-muted-foreground"
                            : "font-medium"
                        }`}
                      >
                        {event.title}
                      </span>
                      {event.cancelled ? (
                        <Badge>Cancelled</Badge>
                      ) : overlaps ? (
                        <Badge tone="caution">Overlaps</Badge>
                      ) : null}
                    </span>
                    <Details
                      parts={[
                        event.allDay ? untilWords(event) : rangeWords(event),
                        event.location,
                        event.calendar,
                      ]}
                    />
                  </span>
                </CardRow>
              ))}
            </CardRows>
          </section>
        ))}
      </div>
    </ConnectorCardFrame>
  );
}

type Day = {
  key: string;
  name: string;
  events: { event: EventItem; overlaps: boolean }[];
};

const startOf = (event: EventItem) =>
  event.allDay ? localDay(event.start) : new Date(event.start);

const endOf = (event: EventItem) =>
  event.end === undefined
    ? undefined
    : event.allDay
      ? localDay(event.end)
      : new Date(event.end);

/**
 * The day an event is laid on: the day it starts, or, for one that began before the window the reads
 * asked from (`from`) and still runs in it, the window's first day. A calendar's agenda shows an
 * entry on each day of the view it covers, so a week's leave asked about on its Saturday is under
 * Saturday, not under the Monday it began.
 */
function dayOf(event: EventItem, from: Date | undefined): Date {
  const at = startOf(event);
  if (!from || at.getTime() >= from.getTime()) return at;
  const end = endOf(event);
  if (!end || !(end.getTime() > from.getTime())) return at;
  return new Date(from.getFullYear(), from.getMonth(), from.getDate());
}

/**
 * The events by the day they are laid on (`dayOf`), days in order, all-day first in each, then by
 * time.
 */
export function byDay(
  items: readonly EventItem[],
  now = new Date(),
  from?: string,
): Day[] {
  const asked = from === undefined ? undefined : new Date(from);
  const start = asked && Number.isFinite(asked.getTime()) ? asked : undefined;
  const days = new Map<string, { at: Date; events: EventItem[] }>();
  for (const event of items) {
    const at = dayOf(event, start);
    if (!Number.isFinite(at.getTime())) continue;
    const key = dayKey(at);
    const day = days.get(key) ?? { at, events: [] };
    day.events.push(event);
    days.set(key, day);
  }
  return [...days.entries()]
    .sort(([, a], [, b]) => a.at.getTime() - b.at.getTime())
    .map(([key, { at, events }]) => {
      const sorted = [...events].sort(
        (a, b) =>
          Number(b.allDay) - Number(a.allDay) ||
          startOf(a).getTime() - startOf(b).getTime(),
      );
      return {
        key,
        name: dayName(at, now),
        events: sorted.map((event) => ({
          event,
          overlaps: sorted.some(
            (other) => other !== event && clash(event, other),
          ),
        })),
      };
    });
}

/** Two meetings that both take time and share some of it. An all-day entry clashes with nothing. */
function clash(a: EventItem, b: EventItem): boolean {
  if (a.allDay || b.allDay || a.cancelled || b.cancelled || !a.end || !b.end)
    return false;
  return (
    new Date(a.start).getTime() < new Date(b.end).getTime() &&
    new Date(b.start).getTime() < new Date(a.end).getTime()
  );
}

/** "9:00 AM – 9:30 AM". */
function rangeWords(event: EventItem): string {
  const start = new Date(event.start);
  if (!event.end) return clock(start);
  const end = new Date(event.end);
  if (!Number.isFinite(end.getTime())) return clock(start);
  if (dayKey(end) !== dayKey(start))
    return `${clock(start)} – ${formatDate(end, { month: "short", day: "numeric" })}, ${clock(end)}`;
  return `${clock(start)} – ${clock(end)}`;
}

/** For an all-day entry over more than one day, the last day it covers: "Until Jan 5". */
function untilWords(event: EventItem): string | undefined {
  if (!event.end) return undefined;
  const start = localDay(event.start);
  // A calendar ends a whole-day entry on the day after its last.
  const last = new Date(localDay(event.end).getTime() - 86_400_000);
  if (!Number.isFinite(last.getTime()) || dayKey(last) === dayKey(start))
    return undefined;
  return `Until ${formatDate(last, { month: "short", day: "numeric" })}`;
}

function whenWords(event: EventItem): string {
  const day = dayName(startOf(event));
  return event.allDay ? `${day}, all day` : `${day}, ${rangeWords(event)}`;
}
