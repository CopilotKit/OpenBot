/**
 * The clock every Bot holds: `openbot_current_time`, the exact date and time now, on the person's
 * clock.
 *
 * A Bot is told the date and the hour once, as its turn starts (`todayGuidance` in bot-prompt.ts, in
 * a note on the person's message that the deployment keeps, never in the system prompt), and only to
 * the hour. That is right
 * for most turns and wrong for a long one: a routine, a walk-away job or a run carried on after an
 * approval can work for hours on a prompt that still says "between 08:00 and 09:00". Then "due in the
 * last hour", "today", "as of" times and how long until a deadline are all worked out from a time
 * that has passed. The model has no clock of its own.
 *
 * WHAT CLAUDE DOES (read 2026-12-05). claude.ai gives its model the date in the prompt and a
 * `current_time` tool with no arguments: "Returns the current date and time as an ISO 8601 timestamp
 * with its UTC offset, in the person's time zone when it is known and otherwise in UTC. Claude has no
 * clock of its own, so it calls this tool, rather than running a command, whenever an answer depends
 * on the current time or date" (the claude.ai Fable 5.2 prompt, github.com/asgeirtj/system_prompts_leaks,
 * Anthropic/claude-fable-5.2.md). Claude Code keeps its prompt still for the cache and hands a model
 * anything newer in the conversation instead ("Lessons from building Claude Code: prompt caching is
 * everything", claude.com/blog; code.claude.com/docs/en/prompt-caching). So the same here: the hour
 * is said in the conversation, on the turn's first message, and never changes once said, and the
 * minute comes from a tool, whose answer sits in the conversation where it costs the cache nothing.
 *
 * HELD BY EVERY BOT, CONNECTED ONES INCLUDED: the server answers it, and a Bot at its own address is
 * offered it over AG-UI with OpenBot's other tools, so a stock AG-UI agent calls it like any tool.
 *
 * NAMED IN OPENBOT'S OWN NAMESPACE, `openbot_`, not Claude's bare `current_time`. FOUND BY THE STOCK
 * SUITE: the AG-UI repository's own Pydantic AI example (`agentic_chat`) has a `current_time` tool,
 * and Pydantic AI refuses a whole run whose client tools share a name with the agent's own ("The
 * AG-UI frontend tools defines a tool whose name conflicts with existing tool from the agent"), so
 * every run of a Bot built from it failed. Claude names its clock in a namespace too
 * (`mcp__claude_ai__current_time`), as every MCP client prefixes a server's tools with the server.
 * `own-tool-namespace.test.ts` holds every tool OpenBot adds from now on to the same prefix.
 */
export const CURRENT_TIME_TOOL = "openbot_current_time";

/**
 * What the Bot is told on the tool itself: when to call it, and when the date it was already told is
 * enough.
 *
 * FOUND IN THE SPEED BUILD (candidate 3, PX-53 and PX-57, 12 Dec 2026). Every run called the clock in
 * its first step, beside its plan and its first search, and again a few minutes later: "is anything
 * behind schedule as of today?" read as "an 'as of' time", and "what is due or late" as needing the
 * time now, though the note on the person's message had said the day and the hour. Twice a task, for
 * a date the Bot already held. The leaders give the date in the conversation and let it stand for
 * "today": ChatGPT's instructions carry "Current date", Codex sends `<current_date>` in its
 * environment context (openai/codex, `environment_context`), and claude.ai pairs the date in its
 * prompt with a `current_time` tool for when the time itself matters (all read 12 Dec 2026). So the
 * day-level questions go by the note, and the clock is for the time of day and for a run that has
 * gone on long.
 */
export const CURRENT_TIME_TOOL_DESCRIPTION = [
  "Returns the exact date and time now, with its UTC offset, in the person's time zone (or in UTC when theirs is not known).",
  "You have no clock of your own. The note on the person's message gives today's date and the hour when this run began: use it for anything by the day, such as today, this week, 'as of today', a due date, or what is late or behind by date. Don't call this for those.",
  "Call this, rather than running a command, when the answer turns on the time of day: a window such as 'the last hour' or 'this morning', or how many hours or minutes until or since something. On a long job (one that has run past the hour in the note, or carried on after a wait) call it before such an answer, since time has passed.",
].join(" ");

/**
 * The one line beside the date that points at the clock, for a run that holds it: the date line says
 * to use its hour for anything relative to now, which on a long run is no longer now.
 */
export const CLOCK_LINE = `That time is when this run began. For the exact time now, call ${CURRENT_TIME_TOOL}.`;

/**
 * The clock's answer for `now`, on the clock of `timeZone` when it is one this runtime knows, else in
 * UTC, said to be. One short line, since every later step of the run reads it back:
 * "2026-12-05T09:47:12-08:00 (Saturday, America/Los_Angeles)".
 */
export function clockReading(now: Date, timeZone?: string): string {
  const local = timeZone ? wallClock(now, timeZone) : undefined;
  if (local && timeZone) return `${local.iso} (${local.day}, ${timeZone})`;
  const utc = wallClock(now, "UTC");
  const iso = utc?.iso ?? `${now.toISOString().slice(0, 19)}+00:00`;
  return `${iso} (${utc?.day ?? "UTC"}, UTC; the person's time zone is not known)`;
}

/** `now` as an ISO 8601 local time with its offset in `timeZone`, and its weekday there. */
function wallClock(
  now: Date,
  timeZone: string,
): { iso: string; day: string } | undefined {
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone,
      weekday: "long",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
      timeZoneName: "longOffset",
    }).formatToParts(now);
    const part = (type: Intl.DateTimeFormatPartTypes) =>
      parts.find((entry) => entry.type === type)?.value;
    const [day, year, month, date, hour, minute, second, zone] = [
      part("weekday"),
      part("year"),
      part("month"),
      part("day"),
      part("hour"),
      part("minute"),
      part("second"),
      part("timeZoneName"),
    ];
    if (!day || !year || !month || !date || !hour || !minute || !second)
      return undefined;
    if (!zone) return undefined;
    // "GMT-08:00", "GMT+05:30", or a bare "GMT" for an offset of zero.
    const offset = zone === "GMT" ? "+00:00" : zone.replace("GMT", "");
    if (!/^[+-]\d{2}:\d{2}$/.test(offset)) return undefined;
    return {
      iso: `${year}-${month}-${date}T${hour}:${minute}:${second}${offset}`,
      day,
    };
  } catch {
    return undefined;
  }
}
