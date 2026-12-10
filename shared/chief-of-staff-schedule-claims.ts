/**
 * Every claim a text makes about when a Chief of Staff looks by default, and whether it is the one default
 * (shared/chief-of-staff-schedule.ts).
 *
 * FOUND IN PROACTIVITY 2 (10 Dec 2026). The default moved from every hour to a morning brief at 8:00 and then
 * every 4 hours, and the Chief of Staff's page went on saying "every hour or on the schedule you choose": the
 * default was written out by hand in each place that said it (the page, the phone, the docs, the server's
 * guides and tools), so changing it in one left the others behind. Each of them now reads it from
 * shared/chief-of-staff-schedule.ts, and their tests run what they say through `wrongDefaultClaims`, so one that
 * names another default goes red.
 *
 * A claim is an interval or a brief time tied to a default: "every hour (the default)", "every 4 hours unless
 * you choose", "Left out, every hour", "every hour or on the schedule you choose", "on by default, at 9:00". A
 * sentence about an OpenBot from before ("A server from before Proactivity 2 makes it every hour") is history,
 * not a claim, and is left alone. Lists of the choices ("every hour, every 4 hours, twice a day") claim nothing.
 */
import { CHIEF_OF_STAFF_DEFAULT } from "./chief-of-staff-schedule";

const INTERVAL = String.raw`every hour|hourly|every \d+ hours|every four hours|twice a day|once a day|every \d+ minutes|(?:at most )?once an hour`;

/** An interval, then what ties it to the default. */
const INTERVAL_THEN_MARK = new RegExp(
  String.raw`\b(${INTERVAL})\s*(?:\((?:the )?default\)|,\s*the default\)|by default\b|unless\b|when (?:none|nothing|nobody)\b|,?\s*or on (?:the|a) schedule (?:you|they) choose)`,
  "gi",
);

/** What ties it to the default, then an interval. */
const MARK_THEN_INTERVAL = new RegExp(
  String.raw`(?:\bleft out|\bby default|\bdefaults? (?:is|to|of)|\bthe default is)[,:]?\s*(?:it (?:looks|runs)\s*)?(${INTERVAL})\b`,
  "gi",
);

/** A brief time tied to the default, either way round. */
const BRIEF_TIME =
  /\b(\d{1,2}):(\d{2})\b[^.;]{0,40}?(?:unless\b|by default\b|\(the default\))|(?:\bby default|\bon by default|\bdefault)[^.;]{0,40}?\bat (\d{1,2}):(\d{2})\b/gi;

/** An interval's words as minutes. */
function minutesOf(words: string): number {
  const said = words.toLowerCase();
  if (
    said === "every hour" ||
    said === "hourly" ||
    said === "once an hour" ||
    said === "at most once an hour"
  )
    return 60;
  if (said === "every four hours") return 240;
  if (said === "twice a day") return 720;
  if (said === "once a day") return 1440;
  const hours = said.match(/^every (\d+) hours$/);
  if (hours) return Number(hours[1]) * 60;
  const minutes = said.match(/^every (\d+) minutes$/);
  if (minutes) return Number(minutes[1]);
  return Number.NaN;
}

const DEFAULT_BRIEF = CHIEF_OF_STAFF_DEFAULT.briefTime.split(":").map(Number);

/** Markdown, code quotes and line breaks out, so a sentence reads as a person reads it. */
function plain(text: string): string {
  return (
    text
      // A line break inside JSON (a tool's description, stringified) is the two characters \n.
      .replace(/\\n/g, " ")
      .replace(/\*\*|__|`/g, "")
      .replace(/"\s*\+\s*"/g, "")
      .replace(/\s+/g, " ")
  );
}

/**
 * How often it looks or tells the person, said outright: "Your Bots check what they can read and tell
 * you when something needs you, at most once an hour", "brings them what needs them, every hour".
 * Found on the test box (Proactivity 2, 10 Dec 2026): Settings said "at most once an hour" under
 * Proactivity while the Chief of Staff's Schedule said every 4 hours, because the row wrote a cadence
 * of its own. A sentence that names two or more intervals is a list of the choices, and claims none.
 */
const HOW_OFTEN = new RegExp(
  String.raw`\b(?:looks?|looking|checks?|checking|tells?|brings?|found|reads?)\b[^.;:]{0,90}?\b(${INTERVAL})\b`,
  "gi",
);
const ANY_INTERVAL = new RegExp(String.raw`\b(${INTERVAL})\b`, "gi");

/** The sentences of `text`. */
function sentences(text: string): string[] {
  // A sentence ends in code too, inside its quotes: `"... waiting on.",` then the next string.
  return plain(text).split(/(?<=[.!?]["'`]?[,;)]?)\s+/);
}

/**
 * The claims in `text` that name a default other than the Chief of Staff's own: each as the sentence it is in,
 * for a test to show. Empty when every claim it makes is the default, or it makes none.
 */
export function wrongDefaultClaims(text: string): string[] {
  const wrong: string[] = [];
  for (const sentence of sentences(text)) {
    if (/\bbefore\b/i.test(sentence)) continue;
    const named = new Set(
      [...sentence.matchAll(ANY_INTERVAL)].map((match) =>
        minutesOf(match[1] as string),
      ),
    );
    const patterns =
      named.size > 1
        ? [INTERVAL_THEN_MARK, MARK_THEN_INTERVAL]
        : [INTERVAL_THEN_MARK, MARK_THEN_INTERVAL, HOW_OFTEN];
    for (const pattern of patterns)
      for (const match of sentence.matchAll(pattern))
        if (
          minutesOf(match[1] as string) !==
          CHIEF_OF_STAFF_DEFAULT.intervalMinutes
        )
          wrong.push(sentence.trim());
    for (const match of sentence.matchAll(BRIEF_TIME)) {
      const hours = Number(match[1] ?? match[3]);
      const minutes = Number(match[2] ?? match[4]);
      if (hours !== DEFAULT_BRIEF[0] || minutes !== DEFAULT_BRIEF[1])
        wrong.push(sentence.trim());
    }
  }
  return [...new Set(wrong)];
}
