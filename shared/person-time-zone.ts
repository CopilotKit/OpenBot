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

import cldrTimeZones from "cldr-bcp47/bcp47/timezone.json";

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

/** Whether this runtime's Intl knows a zone name, as it names it, or undefined. */
function intlZone(zone: string): string | undefined {
  try {
    return new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
    }).resolvedOptions().timeZone;
  } catch {
    return undefined;
  }
}

/**
 * Every name a zone goes by, to the one IANA uses for it now, from Unicode CLDR (`cldr-bcp47`): the
 * data browsers' own time zones come from. Each CLDR zone lists its names (`_alias`, first the one
 * CLDR has always used) and, where that one is out of date, IANA's current name (`_iana`).
 */
const CURRENT_ZONE_NAMES: ReadonlyMap<string, string> = (() => {
  const names = new Map<string, string>();
  const zones = cldrTimeZones.keyword.u.tz as Record<string, unknown>;
  for (const zone of Object.values(zones)) {
    if (typeof zone !== "object" || zone === null) continue;
    const { _alias: alias, _iana: iana } = zone as {
      _alias?: unknown;
      _iana?: unknown;
    };
    if (typeof alias !== "string") continue;
    const all = alias.split(" ");
    const current = typeof iana === "string" ? iana : all[0];
    if (!current) continue;
    for (const name of all) names.set(name, current);
  }
  /*
   * And the four System V zones, which CLDR still lists as zones of their own. IANA keeps them only
   * in its `backward` file, "for backward compatibility with Unix System V (1983)", and says "New
   * software should use settings like TZ='America/New_York' instead" (tz `backward`, 2026). So a
   * database without that file, PostgreSQL on Debian 13 among them, refuses them as it refused
   * Asia/Calcutta. Each keeps the US rules of the place IANA names, the same clock since 2007.
   */
  for (const [old, current] of [
    ["EST5EDT", "America/New_York"],
    ["CST6CDT", "America/Chicago"],
    ["MST7MDT", "America/Denver"],
    ["PST8PDT", "America/Los_Angeles"],
  ] as const)
    names.set(old, current);
  return names;
})();

/**
 * A zone's current IANA name, for any of its old ones: `Asia/Calcutta` is `Asia/Kolkata`,
 * `Europe/Kiev` is `Europe/Kyiv`, `US/Pacific` is `America/Los_Angeles`. Every name for UTC is `UTC`.
 *
 * Chrome, Safari and Node still report the old names CLDR has always used (`Asia/Calcutta` for
 * India), and not every database knows them: the IANA database keeps them only as links in its
 * `backward` file, and Debian 13 moved those to a package of their own (`tzdata-legacy`) that the
 * official PostgreSQL image does not install. PostgreSQL on it refused "Asia/Calcutta", and a person
 * whose browser said so got an error for their usage page (OpenBot Desktop, 11 December 2026).
 *
 * Renames only, as ECMA-402 reads a zone's primary name and Firefox reports it: a zone IANA folded
 * into another country's (Europe/Oslo into Europe/Berlin) keeps its own name, which every
 * database ships. A name CLDR doesn't list, or whose current name this runtime doesn't know yet, is
 * kept as it is.
 */
function currentZoneName(zone: string): string {
  const current = CURRENT_ZONE_NAMES.get(zone) ?? zone;
  if (current === "Etc/UTC") return "UTC";
  return current === zone || intlZone(current) ? current : zone;
}

/**
 * The value as a time zone this runtime knows, under its current IANA name (`currentZoneName`), or
 * undefined for anything else.
 *
 * A run property is whatever the browser sent, so it is checked here rather than trusted: not a
 * string, too long, not shaped like an IANA name, or a name Intl does not know all read as absent,
 * and the Bot is told the date in UTC instead. Every zone the server takes in, keeps or hands to its
 * database goes through here, so an old name is never kept and never reaches the database.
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
  const known = intlZone(zone);
  if (known !== undefined) return currentZoneName(known);
  // A name this engine doesn't take but IANA does, under a current name it takes: the System V
  // zones, which Bun on Linux takes and on macOS doesn't. Every engine reads them as one zone.
  const current = CURRENT_ZONE_NAMES.get(zone);
  return current !== undefined && intlZone(current) !== undefined
    ? currentZoneName(current)
    : undefined;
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
