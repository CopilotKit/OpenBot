import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render } from "@testing-library/react";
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
 * A Bot reads a large attached file part by part with `read_attachment`, which the server answers in
 * the run. These are the messages such a turn leaves in its thread, drawn as the transcript draws
 * them: the reads of one file are one row naming the file, and the folded line says a file was read.
 */

const nothingDrawn = () => false;
const FILE_ID = "6f1c2d4e-0000-4000-8000-000000000001";

function call(id: string, name: string, args: object): Message {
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

/** One part of the file read: the call, and the server's answer, unless it is still running. */
function readPart(id: string, offset: number, done = true): Message[] {
  return [
    call(id, "read_attachment", { attachment_id: FILE_ID, offset }),
    ...(done
      ? [
          {
            id: `result-${id}`,
            role: "tool" as const,
            toolCallId: id,
            content: JSON.stringify({
              attachment_id: FILE_ID,
              name: "survey-export.txt",
              offset,
              text: "row,value\n",
              next_offset: offset + 50_000,
              total_length: 512_000,
            }),
          },
        ]
      : []),
  ];
}

function draw(messages: Message[], active: boolean) {
  const items = toVisibleChatItems([
    { id: "ask", role: "user", content: "Quote the last line of the file" },
    ...messages,
  ]);
  const group = groupToolSteps(items, nothingDrawn).find(
    (row) => row.kind === "tools",
  ) as ToolGroup;
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <ToolActivity active={active} group={group} />
    </QueryClientProvider>,
  );
}

test("reads of one attached file are one row naming the file and its parts", () => {
  const view = draw(
    [
      ...readPart("a", 120_000),
      ...readPart("b", 170_000),
      ...readPart("c", 220_000),
    ],
    false,
  );
  // The folded line says one file was read, however many parts it took.
  expect(view.getByText("Read 1 file")).toBeDefined();
  fireEvent.click(view.getByText("Read 1 file"));
  // Opened, the three reads are one row, with the file's name and how many parts.
  expect(view.getAllByText("Read an attached file")).toHaveLength(1);
  expect(view.getByText("survey-export.txt, in 3 parts")).toBeDefined();
  expect(view.container.querySelectorAll("ol > li")).toHaveLength(1);
  // What the Bot was handed is the person's own file, and the row does not open to it.
  expect(view.container.textContent).not.toContain("row,value");
});

test("while a part is being read, the line says the Bot is reading an attached file", () => {
  const view = draw(
    [...readPart("a", 120_000), ...readPart("b", 170_000, false)],
    true,
  );
  expect(view.getByText("Reading an attached file…")).toBeDefined();
});
