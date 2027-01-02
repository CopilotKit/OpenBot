import { expect, test } from "bun:test";
import {
  DELEGATE_TOOL,
  FOLLOW_UP_TOOL,
  readTaskReport,
  taskReportMessageId,
} from "@openbot/shared/orchestration";
import type { TranscriptItem } from "@/components/channels/tool-activity";
import {
  reportsUnderTheirCards,
  steerLines,
} from "@/components/tasks/report-under-card";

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

/*
 * FOUND ON STAGING (1.5 candidate 358): "You told it: Carry on." sat under the job's card, above the
 * take-over notice it came after. It is drawn at the job's latest steer, where it was said.
 */
test("what the person told a task is drawn at its latest steer, once per task, where it was said", () => {
  const items = [
    card("a"),
    report("failed", "a"),
    said(taskReportMessageId("steer", "a", "first")),
    report("result", "a"),
    said(taskReportMessageId("steer", "b", "only")),
    said(taskReportMessageId("steer", "a", "latest")),
  ];
  expect([...steerLines(items)].sort()).toEqual(
    [
      taskReportMessageId("steer", "a", "latest"),
      taskReportMessageId("steer", "b", "only"),
    ].sort(),
  );
  // Before the later steer was said, the first one is the line, after the notice.
  expect([...steerLines(items.slice(0, 3))]).toEqual([
    taskReportMessageId("steer", "a", "first"),
  ]);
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
