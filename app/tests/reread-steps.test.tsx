import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, within } from "@testing-library/react";
import { toVisibleChatItems } from "../src/components/channels/chat-messages";
import {
  groupToolSteps,
  ToolActivity,
  type ToolGroup,
} from "../src/components/channels/tool-activity";

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(() => GlobalRegistrator.unregister());

/*
 * A Bot that lost track of a long task read its cleared results back over and over: dozens of
 * "Reread an earlier result" lines in a row under one step, and no answer. These are the messages
 * such a turn leaves in its thread, read the way the transcript reads them on a reload and while
 * the turn streams in.
 */

const nothingDrawn = () => false;

function assistantCall(id: string, name: string, args: object): Message {
  return {
    id: `assistant-${id}`,
    role: "assistant",
    toolCalls: [
      {
        id,
        type: "function",
        function: { name, arguments: JSON.stringify(args) },
      },
    ],
  };
}

function toolResult(id: string, content: string): Message {
  return { id: `result-${id}`, role: "tool", toolCallId: id, content };
}

/** One reread of an earlier result: the call and, unless it is still running, what it read back. */
function reread(id: string, done = true): Message[] {
  return [
    assistantCall(id, "recall_earlier_results", { call_id: `earlier-${id}` }),
    ...(done ? [toolResult(id, `"Mail from earlier ${id}"`)] : []),
  ];
}

function rereads(prefix: string, count: number): Message[] {
  return Array.from({ length: count }, (_, index) =>
    reread(`${prefix}${index + 1}`),
  ).flat();
}

function fetchMail(id: string): Message[] {
  return [
    assistantCall(id, "mcp__composio-gmail__GMAIL_FETCH_EMAILS", {
      query: "is:unread",
    }),
    toolResult(id, '"3 unread emails"'),
  ];
}

/** The tool row the transcript draws for these messages, drawn as it would be. */
function drawRow(messages: Message[], active: boolean) {
  const items = toVisibleChatItems([
    { id: "ask", role: "user", content: "Sort out my inbox" },
    ...messages,
  ]);
  const rows = groupToolSteps(items, nothingDrawn);
  const group = rows.find((row) => row.kind === "tools") as ToolGroup;
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <ToolActivity active={active} group={group} />
    </QueryClientProvider>,
  );
}

/** Each line as read, top to bottom: an app's name over its run of steps, then each step's line. */
function lines(view: ReturnType<typeof drawRow>): (string | null)[] {
  return [...view.container.querySelectorAll("ol > li")].flatMap((row) => {
    const run = row.querySelector(":scope > ol");
    const shown = run
      ? run === row.firstElementChild
        ? null
        : row.firstElementChild
      : (row.querySelector("summary") ?? row);
    if (!shown) return [];
    const line = shown.cloneNode(true) as Element;
    for (const decoration of line.querySelectorAll("[aria-hidden]"))
      decoration.remove();
    return [line.textContent];
  });
}

test("a run of rereads is one row that counts them, and a different step between two runs splits them", () => {
  const view = drawRow(
    [
      ...fetchMail("mail"),
      ...rereads("a", 12),
      ...fetchMail("mail-2"),
      ...rereads("b", 3),
      ...fetchMail("mail-3"),
      ...reread("alone"),
    ],
    false,
  );
  // The folded line says what the run did, rereads counted once.
  expect(
    view.getByText("Used Gmail and reread 16 earlier results"),
  ).toBeDefined();
  fireEvent.click(view.getByText("Used Gmail and reread 16 earlier results"));
  // Opened, each run of rereads is one row; the Gmail step between them ends a run.
  expect(view.getByText("Reread 12 earlier results")).toBeDefined();
  expect(view.getByText("Reread 3 earlier results")).toBeDefined();
  // One on its own keeps its own words.
  expect(view.getAllByText("Reread an earlier result")).toHaveLength(1);
  // Each row's own line, as it reads with nothing opened: each Gmail step under the app's name.
  expect(lines(view)).toEqual([
    "Gmail",
    "Fetch emails",
    "Reread 12 earlier results",
    "Gmail",
    "Fetch emails",
    "Reread 3 earlier results",
    "Gmail",
    "Fetch emails",
    "Reread an earlier result",
  ]);
});

test("while the last reread runs, the one row says it is rereading", () => {
  const view = drawRow(
    [...fetchMail("mail"), ...rereads("a", 5), ...reread("a6", false)],
    true,
  );
  expect(view.getByText("Rereading earlier results…")).toBeDefined();
  // Opened, as a person's click opens it: the line's own rows say it, and once.
  const line = view
    .getByText("Rereading earlier results…")
    .closest("details") as HTMLDetailsElement;
  line.open = true;
  fireEvent(line, new Event("toggle"));
  expect(view.queryByRole("list", { name: "Working now" })).toBeNull();
  expect(view.getByText("Rereading earlier results")).toBeDefined();
  expect(
    within(view.getByRole("list", { name: "Tool steps" })).getByText(
      "In progress",
    ),
  ).toBeDefined();
  expect(view.queryByText("Reread an earlier result")).toBeNull();
  expect(lines(view)).toEqual([
    "Gmail",
    "Fetch emails",
    "Rereading earlier resultsIn progress",
  ]);
});
