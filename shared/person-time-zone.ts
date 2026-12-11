/**
 * The person's own time zone, as their browser reports it, for the runs they start.
 *
 * A Bot works out "tomorrow" and "9am" from the date it is told and the clock of the machine it
 * runs on, and both were UTC. Asked "what's on my calendar tomorrow?" late on a Friday afternoon in
 * California, which is already Saturday in UTC, a Bot looked up Sunday. Asked for "every weekday at
 * 9am", it had to ask which time zone was meant. The browser knows the answer (the IANA zone the
 * device is set to), so it says so on every run it starts, and the server tells every Bot.
 *
 * Sent as a run property (AG-UI `forwardedProps`) rather than a header, because it then travels with
 * the run itself: into an approval's stored continuation, and into the tool calls the run makes,
 * where a routine set without a zone takes this one.
 */

/** The `forwardedProps` key a browser run carries the person's IANA time zone under. */
export const PERSON_TIME_ZONE_PROP = "openbotTimeZone";

/**
 * The header every OpenBot app names the device's IANA zone in, on every request it sends, not only
 * a chat's run: `OpenBot-Time-Zone: America/Los_Angeles`. The server keeps it as the person's zone
 * while they have none (a device's UTC excepted), so their morning brief and every run nobody's
 * browser starts read their clock. Until then their brief has no time: on 11 December 2026 most
 * people had no zone kept and were briefed at 08:00 UTC, midnight in California, because only a chat
 * in the web app carried one. Optional: a server that doesn't read it ignores it.
 */
export const TIME_ZONE_HEADER = "OpenBot-Time-Zone";

/**
 * Longer than any zone the IANA database names; anything past it is not one. The API's
 * `TimeZoneName` schema holds the same limit (api/openapi-time-zones.test.ts keeps them one rule).
 */
export const MAX_TIME_ZONE_LENGTH = 64;

/**
 * Area/Location names and the bare ones (`UTC`), never an offset such as `+05:00`, which Intl
 * accepts on newer engines but which follows no daylight saving rule and is not a place. The API's
 * `TimeZoneName` schema holds the same pattern.
 */
export const IANA_TIME_ZONE_NAME =
  /^[A-Za-z][A-Za-z0-9_+-]*(?:\/[A-Za-z0-9_+-]+)*$/;

/**
 * The value as a time zone this runtime knows, canonicalised, or undefined for anything else.
 *
 * A run property is whatever the browser sent, so it is checked here rather than trusted: not a
 * string, too long, not shaped like an IANA name, or a name Intl does not know all read as absent,
 * and the Bot is told the date in UTC instead.
 */
export function personTimeZone(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const zone = value.trim();
  if (
    zone.length === 0 ||
    zone.length > MAX_TIME_ZONE_LENGTH ||
    !IANA_TIME_ZONE_NAME.test(zone)
  )
    return undefined;
  try {
    return new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
    }).resolvedOptions().timeZone;
  } catch {
    return undefined;
  }
}

/** The person's time zone a run carries, checked. Undefined when it carries none or a bad one. */
export function runTimeZone(forwardedProps: unknown): string | undefined {
  if (
    typeof forwardedProps !== "object" ||
    forwardedProps === null ||
    Array.isArray(forwardedProps)
  )
    return undefined;
  return personTimeZone(
    (forwardedProps as Record<string, unknown>)[PERSON_TIME_ZONE_PROP],
  );
}

/** Minutes ahead of UTC in a zone at one moment. */
function offsetAt(zone: string, at: Date): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).formatToParts(at);
  const get = (type: string) =>
    Number(parts.find((part) => part.type === type)?.value);
  const wall = Date.UTC(
    get("year"),
    get("month") - 1,
    get("day"),
    get("hour"),
    get("minute"),
  );
  return Math.round(
    (wall - Math.floor(at.getTime() / 60_000) * 60_000) / 60_000,
  );
}

/**
 * Whether a device's zone keeps a different clock from the person's kept one, all year round: two
 * names for one clock (UTC and Etc/UTC, Tokyo and Seoul) are the same, and a device whose
 * zone can't be told never differs. Only then is the person asked whether to move their kept zone:
 * it never moves on its own (the server's people/time-zone.ts), as Google Calendar and Outlook ask
 * before they change an account's zone.
 */
export function deviceZoneDiffers(
  kept: string | null | undefined,
  device: string | null | undefined,
  now: Date = new Date(),
): boolean {
  const a = personTimeZone(kept);
  const b = personTimeZone(device);
  if (!a || !b || a === b) return false;
  const year = now.getUTCFullYear();
  try {
    return [
      now,
      new Date(Date.UTC(year, 0, 15)),
      new Date(Date.UTC(year, 6, 15)),
    ].some((at) => offsetAt(a, at) !== offsetAt(b, at));
  } catch {
    // A runtime that can't read a zone's clock: never asks.
    return false;
  }
}

/**
 * A zone as a person reads it: "Pacific Time", "Japan Standard Time", "UTC". The browser's own
 * name for it, in the person's language; the IANA name when the browser has none.
 */
export function zoneName(zone: string, locale?: string): string {
  if (/^(Etc\/)?(UTC|UCT|GMT|Universal|Zulu)$/.test(zone)) return "UTC";
  try {
    const name = new Intl.DateTimeFormat(locale, {
      timeZone: zone,
      timeZoneName: "longGeneric",
    })
      .formatToParts(new Date())
      .find((part) => part.type === "timeZoneName")?.value;
    if (name && !/^GMT[+-]/.test(name)) return name;
  } catch {
    // A zone this runtime doesn't know: said by its name.
  }
  return zone.replace(/_/g, " ");
}

/** The time zone this device is set to, as the browser reports it. Undefined when it cannot say. */
export function deviceTimeZone(): string | undefined {
  try {
    return personTimeZone(Intl.DateTimeFormat().resolvedOptions().timeZone);
  } catch {
    return undefined;
  }
}
