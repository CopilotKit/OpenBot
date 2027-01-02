/**
 * A Bot's computer waiting on the person, on the phone: a card in the conversation while the computer says the request
 * is open, there again when the conversation is opened again, and one line under its step once it is over.
 *
 * FOUND IN DOGFOODING (2026-12-16): on a phone, a Bot opened a payroll site that put up a Cloudflare check. The Bot's
 * computer asked the person to take over ("The Bot needs you. This site presented a Cloudflare security challenge…"),
 * and the conversation showed only "Worked through 2 steps". Nothing said the Bot was waiting on them. ChatGPT,
 * Claude, Gemini and Grok all put the take-over in the chat thread, and keep it there until it is answered.
 *
 * Each case goes through the phone's own reading: the run's AG-UI events through live-run's `reduce`, the messages as
 * listConversationMessages answers them (newest first), the calls kept from the runs (`knownCalls`), and the control
 * state as getComputerControl answers it.
 */
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type {
  ComputerControl,
  ConversationMessage,
} from "../src/api/generated/model";
import {
  browserWaitOf,
  endedAs,
  PASSKEY_NOTICE,
  waitStepsOf,
} from "../src/browser-wait";
import { type LiveRuns, reduce } from "../src/live-run";
import type { LiveEvent } from "../src/live-thread";
import { knownCalls, NO_CALLS } from "../src/run-steps";

const BOT = "payroll-helper";
const CHALLENGE =
  "This site presented a Cloudflare security challenge. Take control and complete the check, then hand control back.";

const message = (
  id: string,
  role: ConversationMessage["role"],
  text: string,
): ConversationMessage => ({
  id,
  role,
  personId: role === "person" ? "p1" : null,
  botId: role === "person" ? null : BOT,
  text,
  status: "completed",
  createdAt: "2026-12-16T09:00:00.000Z",
});

/** The run that met the check: it opened the site, read it, and ended. */
const run: LiveEvent[] = [
  { type: "RUN_STARTED", runId: "run-1" },
  {
    type: "TOOL_CALL_START",
    runId: "run-1",
    toolCallId: "call-open",
    toolCallName: "computer_navigate",
  },
  {
    type: "TOOL_CALL_ARGS",
    toolCallId: "call-open",
    delta: '{"url":"https://payroll.example.com"}',
  },
  { type: "TOOL_CALL_END", toolCallId: "call-open" },
  {
    type: "TOOL_CALL_RESULT",
    toolCallId: "call-open",
    messageId: "call-open",
    content:
      '{"ok":true,"challenge":{"kind":"cloudflare","requestId":"req-1"}}',
  },
  {
    type: "TOOL_CALL_START",
    runId: "run-1",
    toolCallId: "call-read",
    toolCallName: "computer_snapshot",
  },
  { type: "TOOL_CALL_END", toolCallId: "call-read" },
  {
    type: "TOOL_CALL_RESULT",
    toolCallId: "call-read",
    messageId: "call-read",
    content: '{"ok":true}',
  },
  { type: "RUN_FINISHED", runId: "run-1" },
];
const ran = run.reduce(reduce, [] as LiveRuns);

/** The same turn read back, newest first: the two steps by the calls they answered. */
const read: ConversationMessage[] = [
  message("call-read", "tool", '{"ok":true}'),
  message(
    "call-open",
    "tool",
    '{"ok":true,"challenge":{"kind":"cloudflare","requestId":"req-1"}}',
  ),
  message("ask", "person", "Download my payslip from the payroll site."),
];

const control = (
  request: Partial<NonNullable<ComputerControl["request"]>> | null,
  more: Partial<ComputerControl> = {},
): ComputerControl => ({
  holder: "bot",
  since: "2026-12-16T09:00:01.000Z",
  requested: request?.status === "waiting",
  transitioning: false,
  resumeSnapshotRequired: false,
  recoveryRequired: false,
  ...(request
    ? {
        reason: request.reason ?? CHALLENGE,
        request: {
          id: "req-1",
          toolCallId: "call-open",
          reason: CHALLENGE,
          source: "cloudflare",
          status: "waiting",
          createdAt: "2026-12-16T09:00:01.000Z",
          updatedAt: "2026-12-16T09:00:01.000Z",
          ...request,
        },
      }
    : {}),
  ...more,
});

test("the Cloudflare check the computer raised on a step is a card in the conversation, with what to cancel", () => {
  const steps = waitStepsOf(read, ran, knownCalls(NO_CALLS, ran));
  expect(browserWaitOf(BOT, steps, control({}), true)).toEqual({
    state: "open",
    botId: BOT,
    toolCallId: "call-open",
    requestId: "req-1",
    reason: CHALLENGE,
    holding: false,
  });
});

test("opened again, with no run left to name the steps, the card is still there until the request is answered", () => {
  // The runs went once the messages held them: all the phone has is what was read back.
  const steps = waitStepsOf(read, [], NO_CALLS);
  const open = browserWaitOf(BOT, steps, control({}), true);
  expect(open?.state).toBe("open");
  expect(open?.toolCallId).toBe("call-open");
  // A person holding the wheel (on the Computer, here or on the web app) is still the request's, now in their hands.
  const taken = browserWaitOf(
    BOT,
    steps,
    control({ status: "taken" }, { holder: "human" }),
    true,
  );
  expect(taken).toMatchObject({ state: "open", holding: true });
});

test("once it is over, one line under its step says what came of it, while it is the computer's last word there", () => {
  const steps = waitStepsOf(read, [], NO_CALLS);
  for (const [status, title, done] of [
    ["completed", "Taken over and handed back", true],
    ["cancelled", "Request cancelled", false],
    ["expired", "Nobody took over in time", false],
  ] as const)
    expect(browserWaitOf(BOT, steps, control({ status }), true)).toEqual({
      state: "ended",
      botId: BOT,
      toolCallId: "call-open",
      ended: { title, done },
      reason: CHALLENGE,
    });
  // A status this app doesn't know draws nothing rather than a guess.
  expect(
    browserWaitOf(BOT, steps, control({ status: "paused-for-lunch" }), true),
  ).toBeNull();
});

test("a request for another conversation's step, or a person's own take, is not this conversation's", () => {
  const steps = waitStepsOf(read, [], NO_CALLS);
  // Named for a step this conversation doesn't hold: the guess is only for a request that names none here and only
  // while this conversation's last computer step is unanswered, which it isn't.
  expect(
    browserWaitOf(BOT, steps, control({ toolCallId: "elsewhere" }), true),
  ).toBeNull();
  expect(
    browserWaitOf(
      BOT,
      steps,
      control({ status: "cancelled", toolCallId: "elsewhere" }),
      true,
    ),
  ).toBeNull();
  // Nothing asked.
  expect(browserWaitOf(BOT, steps, control(null), true)).toBeNull();
});

/** A run still under way: the Bot asked for help itself, and the call waits for the answer. */
const asking = [
  ...run.slice(0, 5),
  {
    type: "TOOL_CALL_START",
    runId: "run-1",
    toolCallId: "call-help",
    toolCallName: "computer_request_help",
  },
  {
    type: "TOOL_CALL_ARGS",
    toolCallId: "call-help",
    delta: '{"reason":"Please sign in to the payroll site."}',
  },
  { type: "TOOL_CALL_END", toolCallId: "call-help" },
].reduce(reduce, [] as LiveRuns);

test("the Bot asking for help itself is a card too: the phone has no card of its own for it", () => {
  const steps = waitStepsOf([read[2] as ConversationMessage], asking, NO_CALLS);
  const asked = control({
    toolCallId: "call-help",
    source: "model",
    reason: "Please sign in to the payroll site.",
  });
  expect(browserWaitOf(BOT, steps, asked, true)).toMatchObject({
    state: "open",
    toolCallId: "call-help",
    requestId: "req-1",
    reason: "Please sign in to the payroll site.",
  });
  // A request that names no step goes to the conversation's last computer step, while it has no answer, in a
  // conversation with one Bot.
  const unnamed = control({
    toolCallId: undefined,
    source: "visible-challenge",
  });
  expect(browserWaitOf(BOT, steps, unnamed, true)).toMatchObject({
    state: "open",
    toolCallId: "call-help",
  });
  // In a group the steps may be another Bot's: no guess.
  expect(browserWaitOf(BOT, steps, unnamed, false)).toBeNull();
  // A person's own take of the wheel is not the Bot asking.
  expect(
    browserWaitOf(
      BOT,
      steps,
      control({ toolCallId: undefined, source: "manual" }),
      true,
    ),
  ).toBeNull();
});

test("a passkey the page asked for since is said after the reason, as on the web app", () => {
  const steps = waitStepsOf(read, [], NO_CALLS);
  const wait = browserWaitOf(
    BOT,
    steps,
    control({
      passkey: {
        host: "payroll.example.com",
        askedAt: "2026-12-16T09:00:02.000Z",
      },
    }),
    true,
  );
  expect(wait?.state === "open" ? wait.reason : undefined).toBe(
    `${CHALLENGE} ${PASSKEY_NOTICE}`,
  );
});

test("a value the Bot asks for is a card while its ask is the last computer step, with nothing to cancel here", () => {
  const secret = [
    ...run.slice(0, 5),
    {
      type: "TOOL_CALL_START",
      runId: "run-1",
      toolCallId: "call-secret",
      toolCallName: "computer_request_secret",
    },
    { type: "TOOL_CALL_END", toolCallId: "call-secret" },
  ].reduce(reduce, [] as LiveRuns);
  const steps = waitStepsOf([], secret, NO_CALLS);
  const wanted = control(null, {
    secretId: "secret-1",
    secretWanted: "Your payroll password",
  });
  expect(browserWaitOf(BOT, steps, wanted, true)).toEqual({
    state: "open",
    botId: BOT,
    toolCallId: "call-secret",
    reason: "Your payroll password",
    holding: false,
  });
});

test("the phone says how a request ended, and the passkey notice, in the web app's words", () => {
  const root = join(import.meta.dir, "../../app/src");
  const card = readFileSync(
    join(root, "components/computer/help-request-card.tsx"),
    "utf8",
  );
  for (const status of ["completed", "cancelled", "expired", "interrupted"])
    expect(card).toContain(`"${endedAs(status)?.title}"`);
  const control = readFileSync(join(root, "lib/computers/control.ts"), "utf8");
  expect(control).toContain(JSON.stringify(PASSKEY_NOTICE));
});
