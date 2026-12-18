import { describe, expect, test } from "bun:test";
import type { Message, ToolCall } from "@ag-ui/core";
import {
  readSubagentDone,
  readSubagentLaunched,
  SUBAGENT_DONE_ACTIVITY,
  SUBAGENT_TOOL,
  subagentDoneMessageId,
} from "@openbot/shared/subagent";
import { toVisibleChatItems } from "../src/components/channels/chat-messages";

/*
 * A HELPER STARTED IN THE BACKGROUND, AS CLAUDE CODE STARTS ONE (shared/subagent.ts
 * `SubagentLaunched`). The Bot's call is answered at once ("running in the background"), the Bot
 * carries on, and the helper's result arrives later in an activity message of its own. These are the
 * messages such a turn leaves, in the order the server writes them, and what the conversation draws
 * from them: the call's card working until the result is here, then drawn from it, and the result's
 * own message never drawn as a row of its own.
 */

const HELPER_THREAD = "0d7c1e55-9a1b-8c3e-a2f4-5b6c7d8e9f01";
const CALL = "call_helper_1";

const call: ToolCall = {
  id: CALL,
  type: "function",
  function: {
    name: SUBAGENT_TOOL,
    arguments: JSON.stringify({
      task: "Find the three newest pricing pages for Linear, Asana and Jira.",
      answer: "A list with a link each.",
    }),
  },
};

const started: Message = {
  id: "assistant-1",
  role: "assistant",
  content: "",
  toolCalls: [call],
};

const launched: Message = {
  id: "result-1",
  role: "tool",
  toolCallId: CALL,
  content: JSON.stringify({
    background: "running",
    threadId: HELPER_THREAD,
    next: "It works in the background; its result comes to you as a message when it finishes.",
  }),
};

const meanwhile: Message = {
  id: "assistant-2",
  role: "assistant",
  content: "While that runs, I'll draft the comparison table.",
};

const answer = {
  answer:
    "1. linear.app/pricing\n2. asana.com/pricing\n3. atlassian.com/jira/pricing",
  threadId: HELPER_THREAD,
  steps: 4,
  modelSteps: 5,
};

const done = {
  id: subagentDoneMessageId(CALL),
  role: "activity",
  activityType: SUBAGENT_DONE_ACTIVITY,
  content: {
    toolCallId: CALL,
    task: "Find the three newest pricing pages for Linear, Asana and Jira.",
    result: answer,
  },
} as unknown as Message;

describe("a helper started in the background", () => {
  test("its call is drawn as working while the helper runs, and the Bot's words after it as said", () => {
    const items = toVisibleChatItems([started, launched, meanwhile]);
    const step = items.find((item) => item.kind === "tool");
    expect(step).toMatchObject({ kind: "tool", id: CALL });
    // No result: the card polls the helper's own thread and shows its steps as it works.
    expect(step && "result" in step ? step.result : undefined).toBeUndefined();
    expect(items.map((item) => item.kind)).toEqual(["tool", "text"]);
  });

  test("its result, arriving later, is drawn on the call that started it and never as a row of its own", () => {
    const items = toVisibleChatItems([started, launched, meanwhile, done]);
    expect(items.map((item) => item.kind)).toEqual(["tool", "text"]);
    const step = items[0];
    expect(step?.kind).toBe("tool");
    if (step?.kind !== "tool") return;
    expect(JSON.parse(step.result ?? "null")).toEqual(answer);
  });

  test("a helper that ran in place is drawn from its call's answer, as before", () => {
    const inPlace: Message = {
      ...launched,
      content: JSON.stringify(answer),
    };
    const [step] = toVisibleChatItems([started, inPlace]);
    expect(step?.kind).toBe("tool");
    if (step?.kind !== "tool") return;
    expect(JSON.parse(step.result ?? "null")).toEqual(answer);
  });

  test("the shapes are read only from what they are: another activity, or another tool's answer, is neither", () => {
    expect(readSubagentLaunched(launched.content as string)).not.toBeNull();
    expect(readSubagentLaunched(JSON.stringify(answer))).toBeNull();
    expect(readSubagentLaunched("Found 3 pages.")).toBeNull();
    expect(readSubagentDone(done as never)).toMatchObject({ toolCallId: CALL });
    expect(
      readSubagentDone({
        role: "activity",
        activityType: "a2ui-surface",
        content: { toolCallId: CALL, result: answer },
      }),
    ).toBeNull();
    expect(
      readSubagentDone({
        role: "activity",
        activityType: SUBAGENT_DONE_ACTIVITY,
        content: { toolCallId: CALL, result: { nothing: true } },
      }),
    ).toBeNull();
  });
});
