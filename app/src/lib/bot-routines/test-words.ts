import type { BotRoutineDetailRecord, BotRoutineTestRecord } from "./queries";

/*
 * How Bot Admin says a drafted routine and its test, in the prototype's words, on the Routines &
 * triggers screen and on `build_bot_routine`'s card alike, so the two never say it differently.
 * The server words each part already (the test's input, the condition's answer, where a real run
 * would post); this only puts them in sentences.
 */

/** The note on a drafted routine until it is switched on. */
export const DRAFT_NOTE =
  "New, from your description. Test it, then turn it on.";

/** The note on a routine an app event starts, made from the event picked, until it is switched on. */
export function triggerDraftNote(appTitle: string): string {
  return `New trigger from ${appTitle}. Test it, then turn it on.`;
}

/** The draft note a routine shows: from the app it listens to, or from a description. */
export function draftNoteOf(
  item: Pick<BotRoutineDetailRecord["item"], "kind" | "source">,
  startedBy?: BotRoutineDetailRecord["startedBy"],
): string {
  const app =
    startedBy?.appTitle ?? (item.kind === "routine" ? item.source?.name : null);
  return app ? triggerDraftNote(app) : DRAFT_NOTE;
}

/**
 * An event's name mid-sentence, "new email" from "New email": the first letter lowered only where
 * the next one is lower case too and the first word isn't the app's own name, so a name that opens
 * with an acronym or a name ("CRM deal created", "Gmail label added") keeps it.
 */
function eventNameMidSentence(name: string, appTitle: string): string {
  const trimmed = name.trim();
  const [first, second] = trimmed;
  if (!first || !second || second !== second.toLowerCase()) return trimmed;
  const firstWord = trimmed.split(/\s+/, 1)[0] ?? "";
  if (appTitle.split(/\s+/).includes(firstWord)) return trimmed;
  return first.toLowerCase() + trimmed.slice(1);
}

/**
 * An item whose `when` is its app event in these words, where the routine's detail names the event,
 * so its sentence reads "When Gmail sends new email: …" on the screen and on the card alike.
 */
export function withEventWhen<T extends { when: string }>(
  item: T,
  startedBy: BotRoutineDetailRecord["startedBy"] | undefined,
): T {
  return startedBy ? { ...item, when: eventWhenWords(startedBy) } : item;
}

/** The When row of a routine an app event starts: "Gmail sends new email". */
export function eventWhenWords(
  startedBy: Pick<
    NonNullable<BotRoutineDetailRecord["startedBy"]>,
    "appTitle" | "eventName"
  >,
): string {
  return `${startedBy.appTitle} sends ${eventNameMidSentence(startedBy.eventName, startedBy.appTitle)}`;
}

/** What a description that isn't a routine gets back. */
export const NOT_ROUTINE =
  "That doesn't read as something for this Bot to do on a schedule. Try saying what it does and when.";

/** A new conversation's title made from the event that started the run, in a line. */
export const EVENT_TITLE = "{event}";

/** The line on the Bot row of an open routine: whose instructions and tools a run has. */
export const RUNS_AS_BOT =
  "Runs as this Bot, with its instructions, skills and connectors";

/**
 * The Posts in row of an open routine: the conversation it posts in, or how a new one is made and
 * titled. The chip above says it in the server's own short words (`destination.words`).
 */
export function destinationWords(routine: BotRoutineDetailRecord): string {
  const { mode, titleTemplate, eventKey, words } = routine.destination;
  if (mode === "new_each_run" && routine.startedBy) {
    if (!titleTemplate) return "A new conversation for each event";
    return titleTemplate.trim() === EVENT_TITLE
      ? "A new conversation for each event, titled from the event"
      : `A new conversation for each event, titled "${titleTemplate}"`;
  }
  if (mode === "new_each_run")
    return titleTemplate
      ? `A new conversation each run, titled "${titleTemplate}"`
      : "A new conversation each run";
  if (mode === "per_event")
    return [
      eventKey
        ? `One conversation per ${eventKey}`
        : "One conversation per event",
      titleTemplate ? `, titled "${titleTemplate}"` : "",
    ].join("");
  return words.replace(/^Posts in /, "");
}

/** "Test run, just now." for one that ended in the last minute, otherwise when. */
export function testedWhen(
  test: Pick<BotRoutineTestRecord, "finishedAt" | "startedAt">,
  now: Date = new Date(),
): string {
  const at = new Date(test.finishedAt ?? test.startedAt).getTime();
  if (!Number.isFinite(at) || now.getTime() - at < 60_000)
    return "Test run, just now.";
  const minutes = Math.round((now.getTime() - at) / 60_000);
  if (minutes < 60)
    return `Test run, ${minutes} minute${minutes === 1 ? "" : "s"} ago.`;
  const hours = Math.round(minutes / 60);
  if (hours < 24)
    return `Test run, ${hours} hour${hours === 1 ? "" : "s"} ago.`;
  const days = Math.round(hours / 24);
  return `Test run, ${days} day${days === 1 ? "" : "s"} ago.`;
}

/** Where the preview went, and where a real run would have posted instead. */
export function previewWords(
  test: Pick<BotRoutineTestRecord, "wouldHavePostedIn">,
): string {
  const where = test.wouldHavePostedIn.trim().replace(/[.\s]+$/, "");
  return where
    ? `Posted a preview to you only. Nothing went to ${where}.`
    : "Posted a preview to you only.";
}

/**
 * How many writes were simulated, for a test that simulated them: "2 writes were simulated, nothing
 * was sent." Null for a test whose writes were real.
 */
export function simulatedWords(
  test: Pick<BotRoutineTestRecord, "writes" | "simulatedWrites">,
): string | null {
  if (test.writes !== "simulated") return null;
  const count = test.simulatedWrites;
  if (count === 0) return "Writes were simulated. It didn't need to make any.";
  return `${count} write${count === 1 ? " was" : "s were"} simulated, nothing was sent.`;
}

/** What a test that didn't finish says as its heading. */
export function unfinishedTitle(status: string): string {
  if (status === "waiting") return "Waiting on you in the test conversation";
  if (status === "stopped") return "The test was stopped";
  return "The test failed";
}

/** Whether a test ended the way a run ends well: it ran, or its condition said no. */
export function testFinished(status: string): boolean {
  return status === "succeeded" || status === "skipped";
}
