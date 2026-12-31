/**
 * Every sentence a person reads about a look: what woke it, what it read, what it cost, and how many
 * looks there were. One place, written whole for each case and each count, for the web app's Activity,
 * Usage and Recent looks, the chat's activity card, and OpenBot Mobile (copied there by
 * scripts/generate-mobile-shared.ts).
 *
 * FOUND IN THE END-TO-END TEST (Proactivity 2, 10 Dec 2026): the Chief of Staff's Activity read
 * "1 look, from Look now's", and Usage "Woken by look now", because each line was glued from pieces
 * ("1 look" + ", from " + a name, a wake's name lowercased into "Woken by …"), and every surface glued
 * its own. Here each case is its own sentence, and a count says one and many apart.
 * shared/tests/proactivity-look-words.test.ts holds every wake kind at one and at two to the
 * sentence it should be.
 */
import { appName } from "./app-name";
import { eventWords } from "./event-name";

/** What woke a look, as the activity log says it (the API's `ProactivityWake`). */
export type LookWake = {
  source: string;
  event?: { app: string; name: string } | null;
  fromBots?: readonly { name: string }[] | null;
  inFlight?: { title?: string | null } | null;
};

/** What a look read, by app (the API's `ProactivityReads`). */
export type LookReads = {
  total: number;
  apps: readonly { app: string; count: number }[];
};

/** A look, as these sentences need it (the API's `ProactivityLook`). */
export type LookForWords = {
  kind?: string;
  wake: LookWake;
  reads: LookReads;
  /** How many looks of the allowance it used. */
  looks: number;
  /** Whether the person asked for it (Look now, or a Bot's Run now). */
  runNow?: boolean;
  /** The Chief of Staff's round it was part of, and whether this Bot led it. */
  round?: { lead: boolean } | null;
  /** Whether it is the Chief of Staff's own look: its button is Look now, a Bot's is Run now. */
  chiefOfStaff?: boolean;
};

/** "Sales", "Sales and Support", "Sales, Support and Finance". */
export function namesWords(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/** "No looks", "1 look", "2 looks". */
export function looksCount(count: number): string {
  if (count === 0) return "No looks";
  return count === 1 ? "1 look" : `${count} looks`;
}

/** The button the person pressed for it: Look now on the Chief of Staff, Run now on a Bot. */
const pressed = (look: Pick<LookForWords, "chiefOfStaff">) =>
  look.chiefOfStaff === false ? "Run now" : "Look now";

/**
 * An event, in the one rule's plain words (shared/event-name.ts), which name its app: "an event: A new
 * email arrives in Gmail". Words a stored row kept that don't name the app get it: "an event in Gmail: A new
 * email". Never the event's identifier ("issue_comment.created").
 */
function eventPhrase(event: { app: string; name: string }): string {
  const words = eventWords(event.app, event.name);
  const app = appName(event.app);
  return words.includes(app)
    ? `an event: ${words}`
    : `an event in ${app}: ${words}`;
}

/** What woke it, in one sentence: "Looked because you pressed Look now." */
export function lookWakeSentence(
  look: Pick<LookForWords, "kind" | "wake" | "chiefOfStaff">,
): string {
  const { wake } = look;
  if (look.kind === "event_check")
    return wake.event
      ? `Checked ${eventPhrase(wake.event)}.`
      : "Checked an event in one of your connectors.";
  switch (wake.source) {
    case "schedule":
      return "Looked on its schedule.";
    case "brief":
      return "Looked for your morning brief.";
    case "run_now":
      return `Looked because you pressed ${pressed(look)}.`;
    case "event":
      return wake.event
        ? `Looked for ${eventPhrase(wake.event)}.`
        : "Looked for an event in one of your connectors.";
    case "bot_report": {
      const names = (wake.fromBots ?? []).map((bot) => bot.name);
      return names.length > 0
        ? `Looked because ${namesWords(names)} reported something.`
        : "Looked because a Bot reported something.";
    }
    case "in_flight": {
      const title = wake.inFlight?.title?.trim();
      return title
        ? `Looked because something under way changed: ${title}.`
        : "Looked because something under way changed.";
    }
    default:
      return "Looked.";
  }
}

/** "1 item", "12 items". */
const items = (count: number) => (count === 1 ? "1 item" : `${count} items`);

/** What it read, in one sentence, or null when it read nothing: "Read 12 items from Gmail and 1 from Slack." */
export function lookReadSentence(
  look: Pick<LookForWords, "kind" | "reads">,
): string | null {
  if (look.kind === "event_check") return null;
  const { reads } = look;
  if (reads.apps.length > 0) {
    const [first, ...rest] = reads.apps;
    const parts = [
      `${items(first?.count ?? 0)} from ${first?.app ?? ""}`,
      ...rest.map((app) => `${app.count} from ${app.app}`),
    ];
    return `Read ${namesWords(parts)}.`;
  }
  return reads.total > 0 ? `Read ${items(reads.total)}.` : null;
}

/** What it cost, in one sentence: "Counted as 1 look for Look now, not a scheduled one." */
export function lookCostSentence(look: LookForWords): string {
  if (look.round && !look.round.lead)
    return "Cost no look. It was part of its Chief of Staff's round.";
  if (look.looks === 0) return "Cost no look.";
  if (look.runNow)
    return look.looks === 1
      ? `Counted as 1 look for ${pressed(look)}, not a scheduled one.`
      : `Counted as ${look.looks} looks for ${pressed(look)}, not scheduled ones.`;
  return `Counted as ${looksCount(look.looks).toLowerCase()}.`;
}

/** A look's whole line: what woke it, what it read and what it cost, each a sentence. */
export function lookSentences(look: LookForWords): string {
  return [
    lookWakeSentence(look),
    lookReadSentence(look),
    lookCostSentence(look),
  ]
    .filter(Boolean)
    .join(" ");
}

/** "3 looks today and 14 looks this week." */
export function usageSentence(today: number, week: number): string {
  return `${looksCount(today)} today and ${looksCount(week).toLowerCase()} this week.`;
}

/** One Bot's week: "2 looks this week, and 11 in its Chief of Staff's rounds." */
export function botWeekSentence(looks: number, inRounds: number): string {
  if (inRounds === 0) return `${looksCount(looks)} this week.`;
  const rounds =
    inRounds === 1
      ? "its Chief of Staff's round"
      : "its Chief of Staff's rounds";
  if (looks === 0)
    return inRounds === 1
      ? `1 look this week, in ${rounds}.`
      : `${inRounds} looks this week, all in ${rounds}.`;
  return `${looksCount(looks)} this week, and ${inRounds} in ${rounds}.`;
}

/** One Bot's day, as the chat's usage card says it: each count its own sentence. */
export function botDaySentences(row: {
  looks: number;
  inRounds: number;
  runNow: number;
  skipped: number;
}): string {
  return [
    `${looksCount(row.looks)} today.`,
    row.inRounds === 0
      ? null
      : row.inRounds === 1
        ? "1 was in your Chief of Staff's round."
        : `${row.inRounds} were in your Chief of Staff's rounds.`,
    row.runNow === 0
      ? null
      : row.runNow === 1
        ? "1 was asked for with Run now."
        : `${row.runNow} were asked for with Run now.`,
    row.skipped === 0
      ? null
      : row.skipped === 1
        ? "1 was skipped."
        : `${row.skipped} were skipped.`,
  ]
    .filter(Boolean)
    .join(" ");
}

/** What woke them, as a Usage row's title: "Woken by Look now". A kind this app doesn't know is "Woken by something else". */
export function wakeUsageTitle(wake: string): string {
  switch (wake) {
    case "schedule":
      return "Woken by its schedule";
    case "brief":
      return "Woken for the morning brief";
    case "event":
      return "Woken by connector events";
    case "bot_report":
      return "Woken by Bots' reports";
    case "in_flight":
      return "Woken by work under way";
    case "run_now":
      return "Woken by Look now";
    default:
      return "Woken by something else";
  }
}

/** "1 look this week.", "2 looks this week.": a whole sentence, as every Usage value is. */
export function weekLooks(count: number): string {
  return `${looksCount(count)} this week.`;
}

/** Events checked and not woken for: "1 event this week, at no cost." */
export function checkedNotWokenSentence(count: number): string {
  return count === 1
    ? "1 event this week, at no cost."
    : `${count} events this week, at no cost.`;
}

/** "1 look in the last 30 days.", with "There are older ones." when more weren't read. */
export function lastThirtyDaysSentence(count: number, more: boolean): string {
  const said =
    count === 0
      ? "No looks in the last 30 days."
      : `${looksCount(count)} in the last 30 days.`;
  return more ? `${said} There are older ones.` : said;
}
