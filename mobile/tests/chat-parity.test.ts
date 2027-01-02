/**
 * What the phone's conversation draws as the web app's does: refused turns kept with why (src/refused-turns.ts), steps
 * that didn't happen said so (src/run-steps.ts), a hand-off's own answers (src/approval-words.ts), and a Team Bot's ask
 * drawn as its card (src/app-access.ts).
 */
import { expect, test } from "bun:test";
import type {
  ConversationMessage,
  RefusedTurn,
} from "../src/api/generated/model";
import { appPromptOf, consentAnswered } from "../src/app-access";
import {
  approvalCaption,
  approvalChoices,
  decisionLabel,
} from "../src/approval-words";
import { asMessages, failedBefore } from "../src/live-run";
import { unlessRefused, withRefusedTurns } from "../src/refused-turns";
import { NO_CALLS, stepIssues, stepLines, stepOutcome } from "../src/run-steps";

const message = (
  id: string,
  role: ConversationMessage["role"],
  text: string,
): ConversationMessage => ({
  id,
  role,
  personId: role === "person" ? "p1" : null,
  botId: role === "person" ? null : "b1",
  text,
  status: "completed",
  createdAt: "2026-12-02T10:00:00.000Z",
});

const turn = (fields: Partial<RefusedTurn>): RefusedTurn => ({
  id: "t1",
  botId: "b1",
  threadId: "th1",
  afterMessageId: null,
  message: null,
  initiator: "person",
  code: "usage_limit",
  detail: "You've used this month's AI. Add a card to keep going.",
  createdAt: "2026-12-02T10:01:00.000Z",
  ...fields,
});

test("a refused message comes back after the message it followed, with why under it", () => {
  const read = [message("m2", "bot", "Hi."), message("m1", "person", "Hello")];
  const { messages, refusals } = withRefusedTurns(read, [
    turn({ afterMessageId: "m2", message: { id: "m3", text: "And now?" } }),
  ]);
  expect(messages.map((one) => one.id)).toEqual(["m3", "m2", "m1"]);
  expect(messages[0]).toMatchObject({ role: "person", text: "And now?" });
  expect(refusals.get("m3")).toBe(
    "You've used this month's AI. Add a card to keep going.",
  );
});

test("a refused turn with nothing said puts why under the message it came after", () => {
  const read = [message("m2", "bot", "Hi."), message("m1", "person", "Hello")];
  const { messages, refusals } = withRefusedTurns(read, [
    turn({ afterMessageId: "m1" }),
  ]);
  expect(messages.map((one) => one.id)).toEqual(["m2", "m1"]);
  expect([...refusals.keys()]).toEqual(["m1"]);
});

test("a refused message already read is not drawn twice", () => {
  const read = [message("m1", "person", "Hello")];
  const { messages } = withRefusedTurns(read, [
    turn({ message: { id: "m1", text: "Hello" } }),
  ]);
  expect(messages.map((one) => one.id)).toEqual(["m1"]);
});

/*
 * A step its platform answered in place of a result never finished (shared/no-answer.ts): the phone
 * reads it cut off, as the web app does, never as done. FOUND ON STAGING (1.5): a stock AG-UI Bot's
 * step a take over cut carried CopilotKit's stop closer, and the phone drew it as done.
 */
test("a step answered only by its platform's stand-in or stop closer reads as cut off, never as done", () => {
  for (const answer of [
    JSON.stringify({
      status: "stopped",
      reason: "stop_requested",
      message: "Run stopped by user",
    }),
    JSON.stringify({
      status: "error",
      reason: "missing_terminal_event",
      message: "Run ended without emitting a terminal event",
    }),
    "Outcome unknown: this call was started, and the run was cut off before its result was recorded.",
  ])
    expect({ answer, outcome: stepOutcome(answer) }).toEqual({
      answer,
      outcome: "interrupted",
    });
  // A Bot's own answer that merely says stopped is its answer, not a cut.
  expect(stepOutcome(JSON.stringify({ status: "stopped" }))).toBeUndefined();
});

test("a step that was refused or broke says so, as the web app's step does", () => {
  expect(stepOutcome("Refused. Sending email is off for this Bot.")).toBe(
    "refused",
  );
  expect(stepOutcome('"Refused. Off."')).toBe("refused");
  expect(stepOutcome("Error: The vendor reported an error: 500")).toBe(
    "failed",
  );
  expect(stepOutcome("Sent.")).toBeUndefined();
  const lines = stepLines(
    [
      message("s1", "tool", "Refused. Sending email is off for this Bot."),
      message("s2", "tool", "Done."),
    ],
    NO_CALLS,
  );
  expect(lines[0]).toMatchObject({
    label: "Blocked: Use a tool",
    outcome: "refused",
    reason: "Sending email is off for this Bot.",
  });
  expect(lines[1]?.outcome).toBeUndefined();
  expect(stepIssues(lines)).toBe("1 issue");
});

/*
 * A WINDOWS STEP THAT DIDN'T HAPPEN NEVER SAYS IT DID (live check, 14 Dec 2026): with no Windows computer yet, a Bot's
 * Notepad step was answered `{"ok":false,"notPerformed":true,…}` and read "Opened program". The phone reads the same
 * rule as the web app (shared/desktop-step.ts): didn't happen, waiting for the computer to start, or nobody knows.
 */
test("a Windows step that didn't happen says so, as the web app's step does", () => {
  const answers = {
    done: '{"ok":true,"outcome":"confirmed"}',
    none: '{"ok":false,"notPerformed":true,"reason":"The person has no Windows computer yet, so nothing was done."}',
    refused:
      "Error: That program isn't on this organization's list (app_not_allowed) Tell the person.",
    starting:
      '{"ok":false,"starting":true,"notPerformed":true,"reason":"Your Windows computer is starting."}',
    unknown:
      '{"ok":false,"outcome":"unknown","maybeDelivered":true,"reason":"The link closed."}',
  };
  const ids = Object.keys(answers);
  const known = new Map(
    ids.map((id) => [id, { name: "desktop_launch_app", args: "{}" }]),
  );
  const lines = stepLines(
    Object.entries(answers).map(([id, text]) => message(id, "tool", text)),
    known,
  );
  expect(lines.map(({ label, outcome }) => ({ label, outcome }))).toEqual([
    { label: "Opened program", outcome: undefined },
    { label: "Didn't open program", outcome: "failed" },
    { label: "Didn't open program", outcome: "failed" },
    { label: "Open program, not done yet", outcome: "not-yet" },
    { label: "Opening program, interrupted", outcome: "interrupted" },
  ]);
  // Only what didn't work is an issue: a wait and an unknown outcome are not.
  expect(stepIssues(lines)).toBe("2 issues");
});

/*
 * NOT STARTED IS NEVER BLOCKED (EBNX14, 12 Dec 2026): subtasks OpenBot's own one-round rule declined read as a red
 * "Blocked". As the web app reads them (shared/subtask-ending.ts): every code but `blocked`, and no code at all (a
 * server before them), is not started and not an issue; `blocked` is a block.
 */
test("a subtask OpenBot didn't start says not started, never Blocked, and is not an issue", () => {
  const answers = [
    "Refused. No subagent was started (one-round): this task has already had a round of subagents.",
    '"Refused. No subagent was started (task-cap): this task has started 6 subagents."',
    "Refused. No subagent was started: this answer has started 100 subagents.",
  ];
  for (const answer of answers)
    expect({ answer, outcome: stepOutcome(answer) }).toEqual({
      answer,
      outcome: "not-started",
    });
  const blocked =
    "Refused. No subagent was started (blocked): the work was not given to Field Desk";
  expect(stepOutcome(blocked)).toBe("refused");
  const lines = stepLines(
    [message("s1", "tool", answers[0] ?? ""), message("s2", "tool", blocked)],
    NO_CALLS,
  );
  expect(lines[0]).toMatchObject({
    outcome: "not-started",
    reason: "this task has already had a round of subagents.",
  });
  expect(lines[0]?.label.startsWith("Blocked")).toBe(false);
  expect(lines[1]).toMatchObject({
    outcome: "refused",
    reason: "No subagent was started: the work was not given to Field Desk",
  });
  // Only the block is an issue.
  expect(stepIssues(lines)).toBe("1 issue");
});

test("a hand-off is answered I did it myself or Don't do it, and says it is the person's to do", () => {
  const handOff = {
    botId: "b1",
    toolRef: "mcp__composio-gmail__GMAIL_SEND_EMAIL",
    scope: "x",
    policy: { source: "rule", behaviour: "hand_off" },
  };
  expect(approvalChoices(handOff)).toEqual(["handled", "deny"]);
  expect(decisionLabel(handOff, "deny")).toBe("Don't do it");
  expect(decisionLabel(handOff, "handled")).toBe("I did it myself");
  expect(approvalCaption(handOff)).toBe("This one is yours to do.");
});

test("a Team Bot's ask, refused, is its consent card", () => {
  const answer = `Refused. [team-bot-consent]${JSON.stringify({ botId: "b9", serverId: "composio-gmail" })} Sales Bot wants to use your own Gmail account.`;
  expect(appPromptOf(answer)).toEqual({
    kind: "consent",
    consent: {
      botId: "b9",
      serverId: "composio-gmail",
      message: "Sales Bot wants to use your own Gmail account.",
    },
  });
  expect(consentAnswered("allow_once")).toBe(
    "Allowed once. Ask the Bot to try again.",
  );
});

test("a card's button says only the verb; the web app's whole label is what a screen reader hears", async () => {
  const { shortLabel } = await import("../src/app-access");
  expect(
    shortLabel({
      kind: "give",
      label: "Connect and give it to Chief of Staff",
    }),
  ).toBe("Connect");
  expect(shortLabel({ kind: "give", label: "Give it to Chief of Staff" })).toBe(
    "Allow",
  );
  expect(shortLabel({ kind: "allow", label: "Connect and allow" })).toBe(
    "Connect",
  );
  expect(
    shortLabel({ kind: "connect", label: "Reconnect", keyForm: false }),
  ).toBe("Reconnect");
  expect(shortLabel({ kind: "request", addsOwn: false })).toBe("Request");
});

test("a connector step carries its app's id, so its logo can lead it", async () => {
  const { appOfTool, stepLine } = await import("../src/run-steps");
  expect(appOfTool("mcp__composio-gmail__GMAIL_SEND_EMAIL")).toBe(
    "composio-gmail",
  );
  expect(appOfTool("computer_click")).toBeUndefined();
  expect(
    stepLine({ name: "mcp__composio-gmail__GMAIL_SEND_EMAIL", args: "{}" })
      .server,
  ).toBe("composio-gmail");
});

test("a failed run the server also keeps as a refused turn is said once, under its message", () => {
  const live = asMessages(failedBefore([], "r1", "No AI is connected."), []);
  expect(live).toHaveLength(1);
  expect(unlessRefused(live, new Map([["m1", "No AI is connected."]]))).toEqual(
    [],
  );
  // An older turn refused for another reason hides nothing.
  expect(unlessRefused(live, new Map([["m0", "Over its budget."]]))).toEqual(
    live,
  );
});
