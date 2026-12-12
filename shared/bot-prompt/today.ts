/**
 * The date, hour and time zone a run is told on the person's message (never in the system
 * prompt, so the prompt stays cacheable).
 */

const WEEKDAYS = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
] as const;

/**
 * What day and time it is, and where, which a model cannot know.
 *
 * Without it a Bot asked for announcements "this quarter" guessed a quarter from its training data,
 * drew a table for the wrong one, and then reached for `date -I` on the computer, which is a command
 * and so waits for the person's approval. A subagent it gave the work to stopped at the same command
 * and handed it back. One line in the prompt answers all of that before it starts.
 *
 * In the person's own time zone when the run carries it (`person-time-zone.ts`), and said to be, so
 * "tomorrow" late on a Friday in California is Saturday and not the Sunday it already is in UTC,
 * and "9am" is their nine o'clock. In UTC, and said to be, when it does not: a run nobody started
 * from a browser, or a zone this runtime does not know. Then the Bot is told to say which zone its
 * dates are in, since they may not be the person's.
 *
 * THE TIME, TO THE HOUR, AND THE ZONE'S OFFSET. Only the day used to be said, as Claude Code and
 * claude.ai say only the day. A day is not enough to judge what is late or new within it: a task due
 * at 9am is overdue at 4pm and not at 8am, "the last three hours" and "this morning" have no edges,
 * and given a routine's next run in UTC a Bot told the person it was tomorrow, six minutes before it
 * ran. Claude Code's users ask for the same (anthropics/claude-code #55793, #84145: it reasons about
 * the time of day in UTC). The offset is said beside the zone's name, so a time a result gives in UTC
 * is turned into the person's without the Bot recalling the zone's rules.
 *
 * To the hour and not the minute, so a turn's note changes once an hour at most.
 *
 * NOT IN THE SYSTEM PROMPT. It used to be the prompt's last section, and so the prompt changed every
 * hour: a provider's prompt cache matches a request's start word for word, and the whole
 * conversation sits after the prompt, so each new hour wrote all of it to the cache again instead of
 * reading it, and mid-turn on a Bot whose every step is a request of its own. The deployment now
 * says it in the conversation, on the person's message that began the turn, where it differs from
 * the last one said, and keeps it so every later request says it again in the same words. Claude
 * Code does the same: what changes goes in the next message, never the system prompt
 * (code.claude.com/docs/en/prompt-caching), and Codex keeps the date and zone in a message of the
 * turn (openai/codex PR 12947).
 */
export function todayGuidance(now: Date, timeZone?: string): string {
  const local = timeZone ? clockIn(now, timeZone) : undefined;
  if (local) {
    return [
      `Today is ${local.day}, ${local.date} in the person's time zone, ${timeZone} (${local.offset}),`,
      `and the time there is ${local.hour}. Use this date and time for anything relative to now, such`,
      `as "tomorrow", "this morning", "this quarter", "last week" or "recent", and this time zone for`,
      `any time of day the person gives, such as "9am", unless they name another. Do not run a`,
      "command or start a subagent to find either out.",
    ].join(" ");
  }
  const utc = clockIn(now, "UTC");
  const day = WEEKDAYS[now.getUTCDay()];
  const date = now.toISOString().slice(0, 10);
  return [
    `Today is ${day}, ${date} (UTC), and the time is ${utc?.hour ?? "not known"} UTC. Use this date and`,
    `time for anything relative to now, such as "this quarter", "last week" or "recent", and do not run`,
    "a command or start a subagent to find it out. The person's own time zone is not known, so say",
    "which time zone the dates and times you give are in.",
  ].join(" ");
}

/**
 * The weekday, ISO date, hour and UTC offset `now` falls on in `timeZone`, or undefined when Intl
 * cannot say. The hour is a span ("between 16:00 and 17:00"), so nobody reads it as the minute.
 */
function clockIn(
  now: Date,
  timeZone: string,
): { day: string; date: string; hour: string; offset: string } | undefined {
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone,
      weekday: "long",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      hourCycle: "h23",
      timeZoneName: "longOffset",
    }).formatToParts(now);
    const part = (type: Intl.DateTimeFormatPartTypes) =>
      parts.find((entry) => entry.type === type)?.value;
    const [day, year, month, date, hour, zone] = [
      part("weekday"),
      part("year"),
      part("month"),
      part("day"),
      part("hour"),
      part("timeZoneName"),
    ];
    if (!day || !year || !month || !date || !hour || !zone) return undefined;
    const from = Number(hour);
    const to =
      from === 23 ? "midnight" : `${String(from + 1).padStart(2, "0")}:00`;
    // "GMT-08:00", or a bare "GMT" for UTC itself.
    const offset = zone === "GMT" ? "UTC+00:00" : zone.replace("GMT", "UTC");
    return {
      day,
      date: `${year}-${month}-${date}`,
      hour: `between ${String(from).padStart(2, "0")}:00 and ${to}`,
      offset,
    };
  } catch {
    return undefined;
  }
}
