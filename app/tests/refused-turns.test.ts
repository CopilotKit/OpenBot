import { expect, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import { readBrief } from "@openbot/shared/orchestration";
import { readFiring } from "@openbot/shared/routine-firing";
import type { RefusedTurn } from "@/lib/channels/queries";
import { withRefusedTurns } from "@/lib/channels/refused-turns";

/*
 * Refused turns put back into a conversation as the transcript draws it: nothing of a refused turn
 * reaches the thread, so the server's record (`listRefusedTurns`) is where its message and its
 * refusal come back from after a reload.
 */

const REFUSED =
  "This Bot uses GPT-4.1, which your team's models don't include. Ask an admin to change your team's models.";

const thread: Message[] = [
  { id: "asked", role: "user", content: "Name one primary colour." },
  { id: "answered", role: "assistant", content: "Red" },
];

function turn(
  id: string,
  rest: Partial<RefusedTurn> & Pick<RefusedTurn, "createdAt">,
): RefusedTurn {
  return {
    id,
    botId: "atlas",
    threadId: "thread",
    afterMessageId: null,
    message: null,
    initiator: "person",
    code: "MODEL_NOT_ALLOWED",
    detail: REFUSED,
    model: "openai/gpt-4.1",
    ...rest,
  };
}

test("two refused messages go back after the message each came after, oldest first, each with its refusal", () => {
  // Newest first, as the API lists them; the second was sent after the first.
  const turns = [
    turn("t2", {
      afterMessageId: "m1",
      message: { id: "m2", text: "And once more, one word." },
      createdAt: "2026-11-24T01:10:09.000Z",
    }),
    turn("t1", {
      afterMessageId: "answered",
      message: { id: "m1", text: "Say goodbye in one word." },
      createdAt: "2026-11-24T01:09:45.000Z",
    }),
  ];
  const { messages, refusals } = withRefusedTurns(thread, turns);
  expect(messages.map((message) => message.id)).toEqual([
    "asked",
    "answered",
    "m1",
    "m2",
  ]);
  expect(messages[2]).toEqual({
    id: "m1",
    role: "user",
    content: "Say goodbye in one word.",
  });
  expect([...refusals]).toEqual([
    ["m1", REFUSED],
    ["m2", REFUSED],
  ]);
});

test("a message the thread already holds (the live turn) is not drawn twice; its refusal is still said", () => {
  const live: Message[] = [
    ...thread,
    { id: "m1", role: "user", content: "Say goodbye in one word." },
  ];
  const { messages, refusals } = withRefusedTurns(live, [
    turn("t1", {
      afterMessageId: "answered",
      message: { id: "m1", text: "Say goodbye in one word." },
      createdAt: "2026-11-24T01:09:45.000Z",
    }),
  ]);
  expect(messages.map((message) => message.id)).toEqual([
    "asked",
    "answered",
    "m1",
  ]);
  expect(refusals.get("m1")).toBe(REFUSED);
});

test("a routine's and a task's refused turn read as their own kind of turn, after the thread's messages", () => {
  const { messages, refusals } = withRefusedTurns(thread, [
    turn("routine", {
      initiator: "routine",
      message: { id: null, text: "Say hello in one word." },
      createdAt: "2026-11-24T01:00:00.000Z",
    }),
    turn("task", {
      initiator: "task",
      message: { id: null, text: "Find this week's invoices." },
      createdAt: "2026-11-24T01:05:00.000Z",
    }),
  ]);
  const [routine, task] = messages.slice(2);
  // Drawn as the transcript draws a routine's turn (saying it didn't run) and a task's brief.
  expect(readFiring(String(routine?.content))).toBe("Say hello in one word.");
  expect(readBrief(String(task?.content))).toBe("Find this week's invoices.");
  expect(refusals.get("refused-turn:routine")).toBe(REFUSED);
  expect(refusals.get("refused-turn:task")).toBe(REFUSED);
});

/*
 * FOUND ON STAGING IN THE KEY LOOP, 14 Dec 2026: the message before the refused one never reached
 * the thread (its own run failed before it started), so `afterMessageId` named nothing the thread
 * holds and the refused turn was drawn below the later turn that worked.
 */
test("a turn whose last message never reached the thread goes after the newest message the thread holds, not at the end", () => {
  const later: Message[] = [
    ...thread,
    { id: "restored", role: "user", content: "Reply with the word restored." },
    { id: "restored-answer", role: "assistant", content: "Restored" },
  ];
  const { messages, refusals } = withRefusedTurns(later, [
    turn("t1", {
      afterMessageId: "never-sent",
      afterMessageIds: ["never-sent", "answered", "asked"],
      message: { id: "again", text: "Reply with the word again." },
      createdAt: "2026-12-14T13:10:00.000Z",
    }),
  ]);
  expect(messages.map((message) => message.id)).toEqual([
    "asked",
    "answered",
    "again",
    "restored",
    "restored-answer",
  ]);
  expect(refusals.get("again")).toBe(REFUSED);
});

test("a reply the thread keeps under another id: the turn goes at the end of the turn before it", () => {
  const stored: Message[] = [
    { id: "asked", role: "user", content: "Name one primary colour." },
    { id: "stored-step", role: "assistant", content: "" },
    { id: "stored-answer", role: "assistant", content: "Red" },
    { id: "next", role: "user", content: "And a secondary one?" },
    { id: "next-answer", role: "assistant", content: "Green" },
  ];
  const { messages } = withRefusedTurns(stored, [
    turn("t1", {
      // As the browser held the thread: the reply under the id it streamed with.
      afterMessageId: "streamed-answer",
      afterMessageIds: ["streamed-answer", "asked"],
      message: { id: "refused", text: "Say goodbye in one word." },
      createdAt: "2026-12-14T13:10:00.000Z",
    }),
  ]);
  expect(messages.map((message) => message.id)).toEqual([
    "asked",
    "stored-step",
    "stored-answer",
    "refused",
    "next",
    "next-answer",
  ]);
});

test("a turn with no message says its refusal under the message it came after", () => {
  const { messages, refusals } = withRefusedTurns(thread, [
    turn("silent", { createdAt: "2026-11-24T01:00:00.000Z" }),
  ]);
  expect(messages).toEqual(thread);
  expect(refusals.get("answered")).toBe(REFUSED);
});

/*
 * FOUND BY THE SERVER-KILLED TEST, 28 Dec 2026: once a refused message could be sent again as itself,
 * a turn cut off part way was taken for one answered since, and lost its notice.
 */
const ASKED = { id: "m1", text: "Send the plan to the team." };
const partAnswered: Message[] = [
  ...thread,
  { id: "m1", role: "user", content: ASKED.text },
  {
    id: "step",
    role: "assistant",
    content: "",
    toolCalls: [
      {
        id: "call",
        type: "function",
        function: { name: "send_message", arguments: "{}" },
      },
    ],
  },
  { id: "step-result", role: "tool", toolCallId: "call", content: "Sent." },
];
/** Refused before any run took it: the server names only what came before it. */
const neverRan = turn("before", {
  code: "AI_CONNECTION_STOPPED",
  afterMessageId: "answered",
  afterMessageIds: ["answered", "asked"],
  message: ASKED,
  createdAt: "2026-12-28T10:00:00.000Z",
});
/** Refused once a run had taken it: the server names its own message among what came before. */
const ranThenRefused = (code: string) =>
  turn("after", {
    code,
    detail: "This turn stopped part way.",
    afterMessageId: "m1",
    afterMessageIds: ["m1", "answered", "asked"],
    message: ASKED,
    createdAt: "2026-12-28T10:05:00.000Z",
  });

for (const code of [
  "RUN_CUT_OFF",
  "AI_CONNECTION_STOPPED",
  "ORGANIZATION_UNAVAILABLE",
])
  test(`a turn that ran and then stopped (${code}) keeps its notice over the part it got done`, () => {
    const { messages, refusals } = withRefusedTurns(partAnswered, [
      ranThenRefused(code),
    ]);
    expect(messages).toEqual(partAnswered);
    expect([...refusals]).toEqual([["m1", "This turn stopped part way."]]);
  });

test("a message refused before it ran, sent again and answered, says no refusal", () => {
  expect(withRefusedTurns(partAnswered, [neverRan]).refusals.size).toBe(0);
});

test("a message sent again from this page: its first refusal goes at once, and a cut-off of that send is said", () => {
  const sentAgain = new Set(["m1"]);
  const sent = partAnswered.slice(0, 3);
  expect(withRefusedTurns(sent, [neverRan], sentAgain).refusals.size).toBe(0);
  expect([
    ...withRefusedTurns(
      partAnswered,
      [ranThenRefused("RUN_CUT_OFF"), neverRan],
      sentAgain,
    ).refusals,
  ]).toEqual([["m1", "This turn stopped part way."]]);
});
