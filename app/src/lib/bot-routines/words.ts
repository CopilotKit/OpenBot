import { formatDate, formatTime } from "@openbot/shared/time-text";
import { objectWords, possessiveWords } from "@/lib/bot-admin/viewer-words";
import { OFF_WHILE_READ_ONLY } from "@/lib/licence/read-only-words";
import { runSourceLabel } from "@/lib/routines/run-source";
import type { BotRoutineRecord, BotRoutineRunRecord } from "./queries";

/*
 * How Bot Admin's Routines & triggers says each item, in the prototype's words: a kind beside the
 * name ("Routine", "Trigger · Gmail", "Webhook"), one sentence of what it does ("Every Monday at
 * 8:00 AM, if …: …."), and one status line ("Last ran Dec 7 · Next run Mon Dec 14, 8:00 AM",
 * "Skipped Dec 11, the condition was no", "Never fired · Listening", "Paused").
 *
 * The server says each part in words already (`when`, `onlyIf`, `does`, a run's `why`); this only
 * puts them together, so nothing here reads a schedule or decides a rule.
 */

/** Kinds started by an outside event, not a clock: they listen, and "fire". */
const EVENT_KINDS = new Set(["trigger", "event_wake_up"]);

/**
 * A routine one of the Bot's connected apps starts each time it sends an event (Gmail's new email),
 * in place of a schedule. The list says so by its source, which a routine on a schedule never has.
 */
export function startsFromApp(
  item: Pick<BotRoutineRecord, "kind" | "source">,
): boolean {
  return item.kind === "routine" && Boolean(item.source);
}

export function startsOnEvent(
  item: Pick<BotRoutineRecord, "kind" | "source">,
): boolean {
  return EVENT_KINDS.has(item.kind) || startsFromApp(item);
}

/**
 * What starts an event's item, without a "When" of its own: the server may say "When Gmail sends New
 * email" or "Its webhook is called", and the sentence and the When row add their own.
 */
export function eventPhrase(when: string): string {
  return when.trim().replace(/^when\s+/i, "");
}

/**
 * The kind beside the name. A check-in is a "Proactive check" on every screen (openbot-copy); a goal
 * trigger from a webhook is a "Webhook", and one from anywhere else, an app event that wakes a
 * proactive check, or a routine an app event starts, is a "Trigger" from its source, as the
 * prototype labels "Trigger · HubSpot".
 */
export function kindLabel(
  item: Pick<BotRoutineRecord, "kind" | "source">,
): string {
  switch (item.kind) {
    case "routine":
      return item.source ? `Trigger · ${item.source.name}` : "Routine";
    case "goal":
      return "Goal";
    case "check_in":
      return "Proactive check";
    case "trigger":
    case "event_wake_up":
      if (item.source?.id === "webhook") return "Webhook";
      return item.source ? `Trigger · ${item.source.name}` : "Trigger";
    default:
      return "Routine";
  }
}

/**
 * Words that open a phrase and are never a name, so they can go mid-sentence in lower case. Any
 * other first word keeps its capital: it may be an app ("Gmail needs reconnecting"), a person or a
 * product, and lowering it misspells it.
 */
const NEVER_A_NAME = new Set([
  "a",
  "an",
  "the",
  "it",
  "it's",
  "its",
  "this",
  "that",
  "these",
  "those",
  "there",
  "no",
  "nothing",
  "not",
  "someone",
  "somebody",
  "anyone",
  "every",
  "each",
  "any",
]);

/** Whether a phrase starts with a word that may go in lower case mid-sentence. */
function opensLower(phrase: string): boolean {
  const first = phrase.split(/\s+/, 1)[0] ?? "";
  return NEVER_A_NAME.has(first.toLowerCase().replace(/[’]/g, "'"));
}

/** A phrase that goes mid-sentence: its end stop dropped, and its first word lowered only where that is safe. */
export function midSentence(text: string): string {
  const trimmed = text.trim().replace(/[.\s]+$/, "");
  return opensLower(trimmed)
    ? (trimmed[0]?.toLowerCase() ?? "") + trimmed.slice(1)
    : trimmed;
}

/** What a trigger or a wake-up does when its event arrives, where it says nothing of its own. */
function startsWhat(item: BotRoutineRecord): string | null {
  if (!item.partOf) return null;
  if (item.partOf.kind === "goal")
    return `work on the goal "${item.partOf.name}"`;
  if (item.partOf.kind === "check_in")
    return `run the proactive check "${item.partOf.name}"`;
  return null;
}

/**
 * The one sentence under the name: when, the condition if there is one, then what the Bot does.
 * "When a new email arrives in Gmail, if it's from a customer: run the proactive check "Inbox"."
 */
export function summary(item: BotRoutineRecord): string {
  const when = startsOnEvent(item)
    ? `When ${midSentence(eventPhrase(item.when))}`
    : item.when.trim().replace(/[.\s]+$/, "");
  const condition = item.onlyIf ? `, if ${midSentence(item.onlyIf)}` : "";
  const what = item.does ? midSentence(item.does) : startsWhat(item);
  return `${when}${condition}${what ? `: ${what}` : ""}.`;
}

/** "Dec 7": a day, in the viewer's own calendar, never broken inside. */
export function dayWords(iso: string, timeZone?: string): string {
  return formatDate(
    iso,
    { month: "short", day: "numeric", ...(timeZone ? { timeZone } : {}) },
    "en-US",
  );
}

/**
 * "Mon Dec 14, 8:00 AM": a time to come, with its day. Neither the day nor the time breaks inside;
 * a narrow column breaks only after the comma between them.
 */
export function nextWords(iso: string, timeZone?: string): string {
  const options = timeZone ? { timeZone } : {};
  const day = formatDate(
    iso,
    { weekday: "short", month: "short", day: "numeric", ...options },
    "en-US",
  ).replace(",", "");
  const time = formatTime(
    iso,
    { hour: "numeric", minute: "2-digit", ...options },
    "en-US",
  );
  return `${day}, ${time}`;
}

/**
 * A run's own reason after its day: ", the condition was no" as the prototype says it, or
 * " · Gmail needs reconnecting" where the reason opens with a name, which a comma would run on into.
 */
function reasonTail(why: string | null): string {
  if (!why) return "";
  return opensLower(why.trim())
    ? `, ${midSentence(why)}`
    : ` · ${midSentence(why)}`;
}

/** How the newest run went, in the status line's words. */
function lastWords(item: BotRoutineRecord, timeZone?: string): string {
  const last = item.lastRun;
  if (!last) return startsOnEvent(item) ? "Never fired" : "Hasn't run yet";
  const day = dayWords(last.at, timeZone);
  switch (last.status) {
    case "running":
      return "Running now";
    case "waiting":
      return `Waiting for an answer since ${day}`;
    case "succeeded":
      return `Last ran ${day}`;
    case "failed":
      return `Failed ${day}${reasonTail(last.why)}`;
    case "skipped":
      return `Skipped ${day}${reasonTail(last.why)}`;
    case "stopped":
      return `Stopped ${day}${reasonTail(last.why)}`;
    default:
      return `Last ran ${day}`;
  }
}

/**
 * The status line at the foot of an item: paused or completed says only that; otherwise how the
 * newest run went, then when it runs next, "Listening" for one an event starts, or that it is off while
 * OpenBot is read-only.
 */
export function statusLine(
  item: BotRoutineRecord,
  timeZone?: string,
  /** Whether OpenBot is read-only for want of a payment (`useReadOnly`), when nothing starts it. */
  readOnly = false,
): string {
  if (item.state === "paused") return "Paused";
  if (item.state === "completed") return "Completed";
  if (item.state !== "on") return "Paused";
  const next = readOnly
    ? OFF_WHILE_READ_ONLY
    : item.nextRunAt
      ? `Next run ${nextWords(item.nextRunAt, timeZone)}`
      : startsOnEvent(item)
        ? "Listening"
        : null;
  return [lastWords(item, timeZone), next].filter(Boolean).join(" · ");
}

/** Whether the newest run needs a look: it failed, or waits on somebody. */
export function lastRunNeedsLook(item: BotRoutineRecord): boolean {
  return (
    item.state === "on" &&
    (item.lastRun?.status === "failed" || item.lastRun?.status === "waiting")
  );
}

/**
 * Where its runs post, as the chip says it: "your conversation" to whoever set it up, their name to
 * anyone else. Somebody else's conversation is never named by its title.
 */
export function postsInWords(
  item: Pick<BotRoutineRecord, "postsIn" | "createdBy">,
  viewerId: string | null | undefined,
): string {
  if (item.postsIn.newEachRun) return "New conversation each run";
  if (item.postsIn.title) return `Posts in ${item.postsIn.title}`;
  return `Posts in ${possessiveWords(item.createdBy, viewerId)} conversation`;
}

/** Who set it up, in the "Set up by" line: "you" to them. */
export function setUpByWords(
  item: Pick<BotRoutineRecord, "createdBy">,
  viewerId: string | null | undefined,
): string {
  return objectWords(item.createdBy, viewerId);
}

const RUN_WORDS: Partial<Record<string, string>> = {
  running: "Running now",
  waiting: "Waiting for an answer",
  succeeded: "Succeeded",
  failed: "Failed",
  skipped: "Skipped",
  stopped: "Stopped",
};

/**
 * One row of the run history: how it went, and what started it in the Routines page's words
 * ("Scheduled", "Manual", "Triggered"). Waiting says for an answer, not "for you": the person
 * reading may not be the one asked.
 */
export function runWords(run: BotRoutineRunRecord): {
  status: string;
  started: string;
} {
  return {
    status: RUN_WORDS[run.status] ?? "Finished",
    started: run.source === "event" ? "Triggered" : runSourceLabel(run.source),
  };
}
