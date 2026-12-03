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
import { withRefusedTurns } from "../src/refused-turns";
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
