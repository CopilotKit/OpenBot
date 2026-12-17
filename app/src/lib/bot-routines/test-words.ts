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

/** What a description that isn't a routine gets back. */
export const NOT_ROUTINE =
  "That doesn't read as something for this Bot to do on a schedule. Try saying what it does and when.";

/** The line on the Bot row of an open routine: whose instructions and tools a run has. */
export const RUNS_AS_BOT =
  "Runs as this Bot, with its instructions, skills and apps";

/**
 * The Posts in row of an open routine: the conversation it posts in, or how a new one is made and
 * titled. The chip above says it in the server's own short words (`destination.words`).
 */
export function destinationWords(routine: BotRoutineDetailRecord): string {
  const { mode, titleTemplate, eventKey, words } = routine.destination;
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
