/**
 * THE ONE WAY A SCHEDULED TIME IS SAID: the time of a look the Chief of Staff or a Bot made or will
 * make, the morning brief, and a routine's runs, on the web app, OpenBot Desktop and OpenBot Mobile.
 *
 * The rule:
 * - A time is said on the clock its schedule is kept on: the person's own kept zone for the Chief
 *   of Staff, its morning brief and every look (the zone the server reads them in, people/time-zone.ts
 *   on the server), and a routine's own zone for a routine. Never the device's clock just because the
 *   screen happens to be on it.
 * - When this device keeps a different clock, the zone is named beside the time: "Today at 7:23 AM
 *   Pacific Time". When it keeps the same one, it isn't: the time is already the person's own.
 * - A span ("in 3 hours", "2 hours ago") is the same on every clock and names no zone.
 *
 * Why: the Chief of Staff's Settings said "At 8:00 AM Pacific Time" for the morning brief and "Next:
 * Today at 2:23 PM" for the next look just below it, on a laptop set to UTC: two clocks on one screen,
 * and no way to tell which was right. The leaders show a schedule on the account's zone, not the
 * device's (Google Calendar's primary time zone, Outlook's calendar time zone, Slack's profile time
 * zone for reminders, Gemini's schedules "locked to the timezone of the location where it was
 * created"), and ask before moving it, as OpenBot's Morning brief row does.
 */
import {
  deviceTimeZone,
  deviceZoneDiffers,
  personTimeZone,
  zoneName,
} from "./person-time-zone";
import { formatDate, formatTime, NO_BREAK } from "./time-text";

/** Which clock a time is said on. */
export type ScheduleClock = {
  /**
   * The zone the schedule is kept in: the person's kept zone (getMorningBriefSettings' `timeZone`), or a
   * routine's own. Absent, or one this runtime doesn't know, and the device's clock is used, unnamed.
   */
  zone?: string | null | undefined;
  /** This device's zone. The runtime's own unless a test gives one; null when it can't be told. */
  device?: string | null | undefined;
  /** The moment "today" is counted from. Now unless a test gives one. */
  now?: Date | undefined;
  /** The language the words are in. The runtime's own unless given. */
  locale?: string | undefined;
};

type Resolved = {
  zone: string | undefined;
  named: string | null;
  now: Date;
  locale: string | undefined;
};

function resolve(clock: ScheduleClock = {}): Resolved {
  const now = clock.now ?? new Date();
  const device =
    clock.device === undefined ? deviceTimeZone() : (clock.device ?? undefined);
  const kept = personTimeZone(clock.zone);
  const zone = kept ?? personTimeZone(device);
  const named =
    kept && deviceZoneDiffers(kept, device, now)
      ? zoneName(kept, clock.locale)
      : null;
  return { zone, named, now, locale: clock.locale };
}

/**
 * The zone's name, when this device keeps a different clock from the one a schedule is kept on
 * ("Pacific Time"), or null when it keeps the same one (or either can't be told).
 */
export function scheduleZoneNamed(clock: ScheduleClock = {}): string | null {
  return resolve(clock).named;
}

function parse(iso: string | null | undefined): Date | undefined {
  if (!iso) return undefined;
  const at = new Date(iso);
  return Number.isFinite(at.getTime()) ? at : undefined;
}

/** The calendar day a moment falls on in a zone, as whole days since 1970. */
function dayNumber(at: Date, zone: string | undefined): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    ...(zone ? { timeZone: zone } : {}),
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(at);
  const get = (type: string) =>
    Number(parts.find((part) => part.type === type)?.value);
  return Math.round(
    Date.UTC(get("year"), get("month") - 1, get("day")) / 86_400_000,
  );
}

/** Calendar days from now to `at` on the schedule's clock: 0 today, 1 tomorrow, -1 yesterday. */
function daysAhead(at: Date, { zone, now }: Resolved): number {
  return dayNumber(at, zone) - dayNumber(now, zone);
}

/** "10:23 AM", never broken between the time and its AM or PM (shared/time-text.ts). */
function timeOf(at: Date, { zone, locale }: Resolved): string {
  return formatTime(
    at,
    { ...(zone ? { timeZone: zone } : {}), hour: "numeric", minute: "2-digit" },
    locale,
  );
}

function weekdayOf(
  at: Date,
  { zone, locale }: Resolved,
  weekday: "long" | "short",
): string {
  return formatDate(
    at,
    { ...(zone ? { timeZone: zone } : {}), weekday },
    locale,
  );
}

function dateOf(at: Date, resolved: Resolved): string {
  const { zone, locale, now } = resolved;
  const year = (d: Date) =>
    new Intl.DateTimeFormat("en-US", {
      ...(zone ? { timeZone: zone } : {}),
      year: "numeric",
    }).format(d);
  return formatDate(
    at,
    {
      ...(zone ? { timeZone: zone } : {}),
      month: "short",
      day: "numeric",
      ...(year(at) === year(now) ? {} : { year: "numeric" }),
    },
    locale,
  );
}

/** A time of day, with the zone named when the device keeps another clock: "7:23 AM Pacific Time". */
function clockOf(at: Date, resolved: Resolved): string {
  const time = timeOf(at, resolved);
  return resolved.named ? `${time} ${resolved.named}` : time;
}

/**
 * When something next happens, as a sentence says it: "Today at 3:00 PM", "Tomorrow at 9:00 AM",
 * "Monday at 9:00 AM", "Dec 18 at 9:00 AM" further out, each with the zone named when the device
 * keeps another clock. A time already past is one the scheduler hasn't picked up yet: "Due now",
 * never "Today at" an hour ago. The Chief of Staff's next look.
 */
export function sayNext(iso: string, clock: ScheduleClock = {}): string {
  const at = parse(iso);
  if (!at) return iso;
  const resolved = resolve(clock);
  if (at.getTime() <= resolved.now.getTime()) return "Due now";
  const time = clockOf(at, resolved);
  const days = daysAhead(at, resolved);
  if (days <= 0) return `Today at ${time}`;
  if (days === 1) return `Tomorrow at ${time}`;
  if (days < 7) return `${weekdayOf(at, resolved, "long")} at ${time}`;
  return `${dateOf(at, resolved)} at ${time}`;
}

/**
 * A time as a status line says it, past or to come: the time of day when it is today ("10:02 AM"),
 * the short weekday before it when it isn't ("Tue 2:00 PM"), with the zone named when the device
 * keeps another clock. "Last looked 10:02 AM · Next at 2:00 PM".
 *
 * The short weekday and its time are one piece, held by a no-break space: on a phone "Fri" was left
 * at the end of one line and "12:45 AM" started the next. The zone's name after it may still wrap.
 */
export function sayClock(iso: string, clock: ScheduleClock = {}): string {
  const at = parse(iso);
  if (!at) return iso;
  const resolved = resolve(clock);
  const time = clockOf(at, resolved);
  return daysAhead(at, resolved) === 0
    ? time
    : `${weekdayOf(at, resolved, "short")}${NO_BREAK}${time}`;
}

/** Only the time of day ("9:48 PM"), with the zone named when the device keeps another clock. */
export function sayTimeOfDay(
  iso: string | null | undefined,
  clock: ScheduleClock = {},
): string {
  const at = parse(iso);
  return at ? clockOf(at, resolve(clock)) : "";
}

/**
 * A moment as a sentence reads it, past or to come: "Today, 8:42 AM", "Tomorrow, 9:00 AM",
 * "Yesterday, 5:42 PM", "Monday, 5:42 PM" within the week, else "Dec 1, 5:42 PM", with the zone
 * named when the device keeps another clock. Empty when there is no moment. A look's row, a run's.
 */
export function sayMoment(
  iso: string | null | undefined,
  clock: ScheduleClock = {},
): string {
  const at = parse(iso);
  if (!at) return "";
  const resolved = resolve(clock);
  const days = daysAhead(at, resolved);
  const day =
    days === 0
      ? "Today"
      : days === -1
        ? "Yesterday"
        : days === 1
          ? "Tomorrow"
          : Math.abs(days) < 7
            ? weekdayOf(at, resolved, "long")
            : dateOf(at, resolved);
  return `${day}, ${clockOf(at, resolved)}`;
}

/**
 * Which day something comes, as a person says it when its time is said beside it already: "today",
 * "tomorrow", "Monday". Counted on the schedule's clock: 8:00 AM in California is "tomorrow" there
 * even when it is already tomorrow's date on a device set to UTC. The morning brief's Next.
 */
export function sayDay(iso: string, clock: ScheduleClock = {}): string {
  const at = parse(iso);
  if (!at) return iso;
  const resolved = resolve(clock);
  const days = daysAhead(at, resolved);
  if (days <= 0) return "today";
  if (days === 1) return "tomorrow";
  if (days < 7) return weekdayOf(at, resolved, "long");
  return dateOf(at, resolved);
}

/**
 * A schedule's own words ("Weekdays at 09:00", already on its own clock), with its zone named when
 * the device keeps another clock: "Weekdays at 09:00 · Eastern Time". A routine's schedule.
 */
export function sayScheduleIn(
  schedule: string,
  clock: ScheduleClock = {},
): string {
  const named = scheduleZoneNamed(clock);
  return named ? `${schedule} · ${named}` : schedule;
}
