import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render } from "@testing-library/react";
import type { VisibleChatItem } from "../src/components/channels/chat-messages";
import { ServerToolLine } from "../src/components/channels/chat-transcript";
import { stepDetails } from "../src/components/channels/tool-activity";
import { forgetOpenedLines } from "../src/components/channels/tool-line";
import { settingsResult } from "../src/components/settings-tools/registry";
import { endedWithout } from "../src/lib/copilot/unanswered";
import {
  notRunReason,
  UNOFFERED_TOOL_SENTENCE,
} from "../src/lib/plugins/tool-result";
import { settleReactWork } from "./settle-react-work";

/**
 * A CALL THE SERVER TURNED AWAY BEFORE IT RAN IS DRAWN AS ONE THAT DIDN'T RUN, ON EVERY KIND OF CARD.
 *
 * Found on staging: a task's Bot called `askApproval`, which a turn the server runs doesn't hold. The
 * server answered "Refused: you hold no tool named askApproval, so nothing ran. ...", and the card said
 * "Not answered", as if the person had let it go by. The same answer on any other tool was drawn as a
 * step that worked, with the sentence written for the Bot as its result, and on a settings card as
 * that sentence. The server gives every Bot this answer, built-in or at its own address, so each
 * reading is held here against its exact words (the server's `notAToolYouHold`, and the tool search's
 * answer for a name it can't call).
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(() => {
  cleanup();
  forgetOpenedLines();
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

type ToolItem = Extract<VisibleChatItem, { kind: "tool" }>;

const NOT_HELD = (name: string) =>
  `Refused: you hold no tool named ${name}, so nothing ran. If you hold more tools than you were shown, find the one you need with search_tools and call it by the name it returns; otherwise do this another way or say you could not.`;
const HELD_ELSEWHERE = (name: string) =>
  `Refused: you hold no tool named ${name}, so nothing ran. You hold save_note. Call it by that name.`;
const NOT_CALLABLE = (name: string) =>
  `Refused: you hold no tool named ${name}, or its arguments were not the JSON text of an object, so nothing ran. Find it with search_tools and call call_found_tool with the exact name it returns and its arguments as JSON text.`;

/** Each way the answer reaches the page. */
const ARRIVALS: [string, (answer: string) => string][] = [
  ["as it was sent", (answer) => answer],
  ["encoded once more", (answer) => JSON.stringify(answer)],
  ["after the runtime's Error:", (answer) => `Error: ${answer}`],
  [
    "in the Claude Agent SDK harness's wrapper",
    (answer) => JSON.stringify({ error: true, content: answer }),
  ],
];

const ANSWERS: [string, (name: string) => string][] = [
  ["not held", NOT_HELD],
  ["held under another name", HELD_ELSEWHERE],
  ["not callable through the search", NOT_CALLABLE],
];

const MODEL_WORDS = "you hold no tool";

for (const [kind, answerFor] of ANSWERS)
  for (const [how, arrive] of ARRIVALS) {
    test(`a call ${kind}, ${how}, didn't run, in the person's words`, () => {
      const result = arrive(answerFor("askApproval"));
      expect(notRunReason(result)).toBe(UNOFFERED_TOOL_SENTENCE);
      // A card that waits on the person: turned away, never unanswered.
      expect(endedWithout(result)).toEqual({
        ended: "not-run",
        reason: UNOFFERED_TOOL_SENTENCE,
      });
    });

    test(`a settings card whose call was ${kind}, ${how}, is not changed, in the person's words`, () => {
      expect(settingsResult(arrive(answerFor("manage_bot")))).toEqual({
        state: "refused",
        output: null,
        reason: UNOFFERED_TOOL_SENTENCE,
      });
    });

    test(`a step whose call was ${kind}, ${how}, didn't work, and never shows the words for the Bot`, () => {
      const result = arrive(answerFor("save_note"));
      const item: ToolItem = {
        kind: "tool",
        id: "note",
        toolCall: {
          id: "note",
          type: "function",
          function: { name: "save_note", arguments: "{}" },
        },
        result,
      };
      const step = stepDetails(item);
      expect(step.failed).toBe(true);
      expect(step.output).toBe(UNOFFERED_TOOL_SENTENCE);
      const view = render(
        <QueryClientProvider client={new QueryClient()}>
          <ServerToolLine args="{}" name="save_note" result={result} />
        </QueryClientProvider>,
      );
      expect(view.container.textContent ?? "").not.toContain(MODEL_WORDS);
      view.unmount();
    });
  }

test("a result that isn't a refusal is not read as one", () => {
  expect(notRunReason(undefined)).toBeUndefined();
  expect(notRunReason('{"decision":"approved"}')).toBeUndefined();
  expect(
    notRunReason(
      "Not run: no result came back for this call before the conversation moved on. Run it again if you still need it, or say in your answer that you could not get it.",
    ),
  ).toBeUndefined();
  expect(endedWithout("Forwarded to client").ended).toBe("not-answered");
});
