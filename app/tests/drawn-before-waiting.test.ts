import { describe, expect, setDefaultTimeout, test } from "bun:test";
import {
  readTaskReport,
  taskReportMessageId,
} from "@openbot/shared/orchestration";
import {
  drawnBeforeWaitingId,
  withoutDockQuestions,
} from "@/lib/requests/drawn-once";

setDefaultTimeout(15_000);

/*
 * WHAT A JOB DREW BEFORE IT STOPPED TO WAIT ON THE PERSON STAYS IN THE CHAT THAT ASKED FOR IT, WHERE
 * THE DOCK SAYS THE WAIT.
 *
 * The server relays a job's "needs you" line with what its step drew under it: each drawing's call on
 * the line, and its answer after it (handoff-delivery's relay, the same for every Bot). Where the dock
 * owns the person's questions the line's words are the dock's to say. FOUND ON STAGING (1.5): the
 * drawing went with the line, so a table a job drew beside its request for the person's help was
 * never shown where the job was asked for.
 */

const TASK = "task-seats";
const NEEDS = taskReportMessageId("needs", TASK, "run-1");
const CALL = "call_5eed5eed5eed5eed5eed5eed_0";

const asked = [
  { id: "u1", role: "user", content: "Compare tonight's seats" },
  { id: "a1", role: "assistant", content: "I'll get that started." },
];
const needsLine = {
  id: NEEDS,
  role: "assistant",
  content: "This needs you in the Bot's browser",
  toolCalls: [
    {
      id: CALL,
      type: "function",
      function: {
        name: "showTable",
        arguments: JSON.stringify({ title: "Seats left tonight" }),
      },
    },
  ],
};
const answer = {
  id: `${CALL}:result`,
  role: "tool",
  toolCallId: CALL,
  content: "The sortable table is now on screen for the person.",
};
const result = {
  id: taskReportMessageId("result", TASK, "run-2"),
  role: "assistant",
  content: "Row F has the most seats left tonight: 14.",
};

describe("A job's needs-you line, where the dock says what it waits for", () => {
  test("keeps what it drew, with its answer, where the line was, as no task's report, and drops its words", () => {
    const shown = withoutDockQuestions(
      [...asked, needsLine, answer, result],
      true,
    );
    expect(shown.map((message) => message.id)).toEqual([
      "u1",
      "a1",
      drawnBeforeWaitingId(NEEDS),
      `${CALL}:result`,
      result.id,
    ]);
    const drawing = shown[2] as Partial<typeof needsLine> | undefined;
    expect(drawing?.content).toBe("");
    expect(drawing?.toolCalls).toEqual(needsLine.toolCalls);
    expect(readTaskReport(drawing?.id ?? "")).toBeNull();
  });

  test("a line that drew nothing is left out whole", () => {
    const { toolCalls: _drew, ...wordsOnly } = needsLine;
    expect(
      withoutDockQuestions([...asked, wordsOnly, result], true).map(
        (message) => message.id,
      ),
    ).toEqual(["u1", "a1", result.id]);
  });

  test("where there is no dock, the line stays as it came", () => {
    const all = [...asked, needsLine, answer, result];
    expect(withoutDockQuestions(all, false)).toBe(all);
  });
});
