/**
 * A conversation on the phone shows the person's words, the Bot's replies and its steps, never the system messages
 * a run records beside the reply (src/shown-messages.ts), as the web app's chat shows none.
 */
import { expect, test } from "bun:test";
import type { ConversationMessage } from "../src/api/generated/model";
import { TOLD_IT } from "../src/shared-copy/tool-name";
import { isSteerLine, shownMessages } from "../src/shown-messages";

const message = (
  id: string,
  role: ConversationMessage["role"],
  text: string,
): ConversationMessage => ({
  id,
  role,
  personId: null,
  botId: role === "person" ? null : "bot-1",
  text,
  status: "completed",
  createdAt: "2026-12-01T17:44:00.000Z",
});

test("leaves out the instructions a run recorded as a system message", () => {
  const messages = [
    message(
      "m3",
      "system",
      "You can use these apps for the person you are working with: …",
    ),
    message("m2", "bot", "This week's team update"),
    message("m1", "tool", "Searched the web"),
    message("m0", "person", "Turn my notes into this week's update"),
  ];
  expect(shownMessages(messages).map((shown) => shown.id)).toEqual([
    "m2",
    "m1",
    "m0",
  ]);
});

test("keeps the order the API answered in", () => {
  const messages = [
    message("b", "bot", "Done."),
    message("a", "person", "Please do it."),
  ];
  expect(shownMessages(messages)).toEqual(messages);
});

test("never shows a message made for the Bot's model as the person's own", () => {
  const picture =
    '<system-reminder>\nThe image "screenshot.jpg" returned by tool call call_1 (not a message from the person):\n</system-reminder>';
  const messages = [
    message("result-1-images", "person", picture),
    message("openbot:working-rules:1", "person", "Work step by step."),
    message("openbot-send-back:progress:1", "person", "Say a line."),
    // Somebody who types the tags wrote this, and sees it.
    message("typed", "person", picture),
    message("asked", "person", "Update my security settings"),
  ];
  expect(shownMessages(messages).map((shown) => shown.id)).toEqual([
    "typed",
    "asked",
  ]);
});

// A job's Stop is one message, as on the web: its receipt until the outcome is said, then only the outcome.
test("a Stop's receipt gives way to its outcome, newest first as the API answers", () => {
  const receipt =
    "task-report:failed:task-a:stop-received-0f3a9c1d2e4b5a6978c1d2e3";
  const outcome = "task-report:failed:task-a:stop-9c8b7a6f5e4d3c2b1a0f9e8d";
  const waiting = [
    message(receipt, "bot", "I got your Stop. No new steps will start."),
    message("m0", "person", "Stop that"),
  ];
  expect(shownMessages(waiting).map((shown) => shown.id)).toEqual([
    receipt,
    "m0",
  ]);
  const said = [
    message(outcome, "bot", "I stopped the job. Nothing went out."),
    ...waiting,
  ];
  expect(shownMessages(said).map((shown) => shown.id)).toEqual([outcome, "m0"]);
});

/*
 * FOUND ON STAGING (1.5): after a take over, what the person then told the job in its thread ("Carry on.") is said
 * back in the chat that asked. It must read as theirs, where they said it: after the take-over's notice, before the
 * result that came of it, and once per job, at the latest thing they told it. The phone drew it as the Bot saying
 * "Carry on.", and every earlier one too.
 */
test("what the person told a job reads as theirs, where they said it, once per job", () => {
  const notice = "task-report:failed:task-a:stop-9c8b7a6f5e4d3c2b1a0f9e8d";
  const firstSteer = "task-report:steer:task-a:1a2b3c4d";
  const result = "task-report:result:task-a:5e6f7a8b";
  const latestSteer = "task-report:steer:task-a:9c0d1e2f";
  const otherJob = "task-report:steer:task-b:3a4b5c6d";
  // Newest first, as the API answers.
  const messages = [
    message(latestSteer, "bot", "Check Friday too."),
    message(otherJob, "bot", "Only the ones downtown."),
    message(result, "bot", "Three museums are open today."),
    message(firstSteer, "bot", "Carry on."),
    message(
      notice,
      "bot",
      "You took over, so I stopped working on this. Hand it back and I'll carry on.",
    ),
    message("m0", "person", "Find today's museum hours"),
  ];
  const shown = shownMessages(messages);
  expect(shown.map((line) => line.id)).toEqual([
    latestSteer,
    otherJob,
    result,
    notice,
    "m0",
  ]);
  expect(shown.map(isSteerLine)).toEqual([true, true, false, false, false]);
  // Before the later one was said, the first sits after the notice and before nothing else of the job.
  const before = shownMessages(messages.slice(3)).map((line) => line.id);
  expect(before).toEqual([firstSteer, notice, "m0"]);
  expect(TOLD_IT).toBe("You told it:");
});
