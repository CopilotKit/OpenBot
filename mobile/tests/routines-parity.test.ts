/**
 * A routine's run on the phone (src/routines.ts) says how OpenBot stopped it in the web app's words
 * (app/src/lib/run-stop.ts), and a routine waiting on the person says so as the web app's Routines do
 * (app/src/lib/planning/records.ts `waitingFact`).
 */
import { expect, test } from "bun:test";
import { waitingFact } from "../../app/src/lib/planning/records";
import { stoppedLabel as webStoppedLabel } from "../../app/src/lib/run-stop";
import { stoppedLabel, waitingLine } from "../src/routines";

test("a run OpenBot stopped says why as the web app says it", () => {
  for (const reason of [
    "step_limit",
    "repeating",
    "no_progress",
    "a_reason_from_a_newer_server",
    null,
    undefined,
  ])
    expect(stoppedLabel(reason)).toBe(
      webStoppedLabel(reason as Parameters<typeof webStoppedLabel>[0]),
    );
});

test("a routine waiting on the person says how many of its times were skipped, as the web app does", () => {
  for (const skippedRuns of [0, 1, 2, 17, -1])
    expect(waitingLine({ skippedRuns })).toBe(waitingFact(skippedRuns));
});
