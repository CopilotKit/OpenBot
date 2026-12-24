import { expect, test } from "bun:test";
import {
  DELEGATE_TOOL,
  FOLLOW_UP_TOOL,
  readTaskReport,
  taskReportMessageId,
} from "@openbot/shared/orchestration";
import type { TranscriptItem } from "@/components/channels/tool-activity";
import { reportsUnderTheirCards } from "@/components/tasks/report-under-card";

/**
 * Which of a conversation's task results sit directly under their own task's card, and so lead
 * without the chip that names the task again (task-report-chip.test.tsx draws it in a browser).
 */
const card = (taskId: string, name = DELEGATE_TOOL): TranscriptItem => ({
  kind: "tool",
  id: `call-${taskId}-${name}`,
  toolCall: {
    id: `call-${taskId}-${name}`,
    type: "function",
    function: { name, arguments: "{}" },
  },
  // The runtime may carry the answer encoded once more, as it does here.
  result: JSON.stringify(
    JSON.stringify({ taskId, channelId: `c-${taskId}`, title: taskId }),
  ),
});
const said = (id: string, role: "user" | "assistant" = "assistant") =>
  ({ kind: "text", id, role, text: "words" }) as TranscriptItem;
const report = (
  kind: "result" | "needs" | "failed" | "steer",
  taskId: string,
) => said(taskReportMessageId(kind, taskId, `run-${kind}`));

/*
 * FOUND IN THE PRODUCT (2026-12-09): a task OpenBot stopped reported its line directly under its
 * card, and that line carried an Open thread under the card's own. Every report a conversation draws
 * is under its card or not by the same rule, never only a result.
 */
test("every report under its own card, past that task's own lines, is under its card; a steer is never drawn as one", () => {
  const items = [
    card("a"),
    report("needs", "a"),
    report("steer", "a"),
    report("failed", "a"),
    card("b"),
    report("failed", "c"),
  ];
  expect([...reportsUnderTheirCards(items)].sort()).toEqual(
    [
      taskReportMessageId("needs", "a", "run-needs"),
      taskReportMessageId("failed", "a", "run-failed"),
    ].sort(),
  );
});

test("a result under its own card, past that task's own lines, is under its card; anything else between is not", () => {
  const items = [
    said("u1", "user"),
    card("a"),
    report("needs", "a"),
    report("steer", "a"),
    report("result", "a"),
    // Under another task's card.
    card("b"),
    report("result", "c"),
    // After the person said something else.
    card("d"),
    said("u2", "user"),
    said("reply"),
    report("result", "d"),
    // Under the card a follow-up draws.
    card("e", FOLLOW_UP_TOOL),
    report("result", "e"),
  ];
  expect(
    [...reportsUnderTheirCards(items)]
      .filter((id) => readTaskReport(id)?.kind === "result")
      .sort(),
  ).toEqual(
    [
      taskReportMessageId("result", "a", "run-result"),
      taskReportMessageId("result", "e", "run-result"),
    ].sort(),
  );
});
