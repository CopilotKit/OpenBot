/**
 * A paused run's card says on the phone exactly what it says in the web app and OpenBot Desktop: the same heading for
 * each verdict, the same answers in the same order, the same line for how far it got. Read against the web app's own
 * module, so a change to either side's words fails here until the other says the same.
 */
import { expect, test } from "bun:test";
import * as webContract from "../../app/src/lib/copilot/run-paused";
import * as web from "../../app/src/lib/copilot/run-paused-words";
import { answerOf, isDecision } from "../src/gallery/drawn";
import * as phone from "../src/run-paused";

test("the phone's paused-run card says what the web app's says", () => {
  expect(phone.RUN_PAUSED_TOOL).toBe(webContract.RUN_PAUSED_TOOL);
  expect(phone.PAUSE_HEADINGS).toEqual(web.PAUSE_HEADINGS);
  expect(phone.PAUSE_ANSWERS).toEqual(web.PAUSE_ANSWERS);
  expect(phone.PAUSE_ANSWERED).toEqual(web.PAUSE_ANSWERED);
  expect(phone.PAUSE_ORDER).toEqual(web.PAUSE_ORDER);
  expect(phone.PAUSE_REPEATED_LABEL).toBe(web.PAUSE_REPEATED_LABEL);
  expect(phone.PAUSE_ANSWERED_BEFORE).toBe(web.PAUSE_ANSWERED_BEFORE);
  expect(phone.PAUSE_ANSWERED_BEFORE_LINE).toBe(web.PAUSE_ANSWERED_BEFORE_LINE);
  expect(phone.PAUSE_GONE).toBe(web.PAUSE_GONE);
  expect(phone.PAUSE_GONE_LINE).toBe(web.PAUSE_GONE_LINE);
  for (const reason of webContract.PAUSE_REASONS)
    for (const steps of [1, 120])
      expect(phone.pausedAfter({ steps, reason })).toBe(
        web.pausedAfter({ steps, reason }),
      );
});

test("the phone draws a paused run's card and reads its answer, as the web app does", () => {
  expect(isDecision(phone.RUN_PAUSED_TOOL)).toBe(true);
  for (const choice of webContract.PAUSE_CHOICES) {
    const stored = JSON.stringify({ choice });
    expect(answerOf(stored)).toEqual({ kind: "choice", choice });
    expect(webContract.readPauseChoice(stored)).toBe(choice);
  }
});
