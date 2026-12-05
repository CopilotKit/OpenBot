import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { toVisibleChatItems } from "@/components/channels/chat-messages";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { dropRepeatedAppCards } from "@/components/channels/tool-activity";
import { CodingTools } from "@/lib/copilot/coding-tools";
import { readableTurns } from "@/lib/copilot/thread-messages";
import { asText, forDisplay } from "@/lib/plugins/tool-result";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

/**
 * A connected Bot's tool result that is a list of parts, not a string.
 *
 * AG-UI 1.0 allows both (`ToolMessageSchema`), and the stock `ag_ui_claude_sdk` adapter sends a list
 * whenever a Claude tool result is anything but one plain text block: Read on a picture or a PDF, or
 * an MCP tool that answered in several parts. The transcript read every result as a string, and one
 * `.trim()` on the list threw inside `ChatTranscript`'s render and blanked the whole page. A history
 * holding one could not be opened again.
 */

const originalFetch = globalThis.fetch;

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  globalThis.fetch = Object.assign(
    async () => Response.json({ error: "not served" }, { status: 404 }),
    { preconnect: originalFetch.preconnect },
  );
});

afterEach(() => {
  cleanup();
  queryClient.clear();
});

afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

/** One turn: the person asks, the Bot calls `name`, the call answers `content`, the Bot replies. */
function storedTurn(name: string, args: string, content: unknown): unknown[] {
  return [
    { id: "u1", role: "user", content: "Look at model2.png" },
    {
      id: "a1",
      role: "assistant",
      toolCalls: [
        {
          id: "toolu_01",
          type: "function",
          function: { name, arguments: args },
        },
      ],
    },
    { id: "toolu_01-result", role: "tool", toolCallId: "toolu_01", content },
    { id: "a2", role: "assistant", content: "It is a ribbon diagram." },
  ];
}

/**
 * The tool message `ag_ui_claude_sdk` 0.2.4 puts in its snapshot for Claude Code's Read of a picture,
 * printed by running the adapter's own `build_agui_tool_message` on the `ToolResultBlock` Claude
 * Code hands it (one base64 image block). Its TOOL_CALL_RESULT carries the same `content`.
 */
const PICTURE_BLOCK = {
  type: "image",
  source: { type: "base64", data: "iVBORw0KGgo=", media_type: "image/png" },
};
const READ_OF_A_PICTURE = storedTurn(
  "Read",
  '{"file_path":"/workspace/model2.png"}',
  [
    {
      type: "image",
      source: { type: "data", value: "iVBORw0KGgo=", mimeType: "image/png" },
      metadata: { claude: { block: PICTURE_BLOCK, isError: false } },
    },
  ],
);

/** The same adapter's tool message for an MCP tool that answered in two text blocks. */
const textPart = (text: string) => ({
  type: "text",
  text,
  metadata: { claude: { block: { type: "text", text }, isError: false } },
});
const TWO_TEXT_PARTS = storedTurn("mcp__docs__search", '{"q":"ribbon"}', [
  textPart("Found 2 pages"),
  textPart("Ribbon diagrams\nProtein folds"),
]);

function resultOf(messages: readonly Message[]): string | undefined {
  const items = dropRepeatedAppCards(toVisibleChatItems(messages));
  const step = items.find((item) => item.kind === "tool");
  return step?.kind === "tool" ? step.result : undefined;
}

function draw(messages: readonly Message[]) {
  return render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider>
        <CodingTools />
        <ChatTranscript
          busy={false}
          messages={messages as Message[]}
          restoring={false}
        />
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
}

test("a stored Read of a picture opens, and draws the Read step and the reply", async () => {
  const read = readableTurns(READ_OF_A_PICTURE);
  expect(read.unreadable).toBe(0);
  // The projection is what threw: `cardApp` -> `asText` -> `.trim()` on the list.
  expect(resultOf(read.messages)).toBe("Returned an image.");

  const view = draw(read.messages);
  expect(await view.findByText("It is a ribbon diagram.")).toBeTruthy();
  // The finished turn's work is folded; opened, as a person does, it shows the Read step.
  fireEvent.click(view.getByText(/^worked through 1 step$/i));
  expect(await view.findByText("model2.png")).toBeTruthy();
  expect(view.getByText("Read")).toBeTruthy();
  expect(view.getByText("Returned an image.")).toBeTruthy();
});

test("a result in several text parts reads as those parts, a paragraph each", async () => {
  const read = readableTurns(TWO_TEXT_PARTS);
  expect(read.unreadable).toBe(0);
  expect(resultOf(read.messages)).toBe(
    "Found 2 pages\n\nRibbon diagrams\nProtein folds",
  );

  const view = draw(read.messages);
  expect(await view.findByText("It is a ribbon diagram.")).toBeTruthy();
  fireEvent.click(view.getByText(/^worked through 1 step$/i));
  // An app's step in the line is a row that opens to its answer, as a person opens it.
  fireEvent.click(await view.findByText("Search"));
  // Each part its own paragraph: run together, they read "Found 2 pages Ribbon diagrams …".
  expect(view.getByText("Found 2 pages").tagName).toBe("P");
  expect(view.getByText("Ribbon diagrams Protein folds").tagName).toBe("P");
});

test("a live result that is a JSON object is drawn as JSON", async () => {
  // Not a shape the schema lets a stored history keep, so it comes the way a live run hands it over.
  const live = storedTurn("lookup_rows", "{}", {
    rows: 2,
    names: ["a", "b"],
  }) as Message[];
  expect(resultOf(live)).toBe('{"rows":2,"names":["a","b"]}');

  const view = draw(live);
  expect(await view.findByText("It is a ribbon diagram.")).toBeTruthy();
  fireEvent.click(view.getByText(/^worked through 1 step$/i));
  // A step of the turn's line, which opens to what it was given and what came back (`StepRow`).
  fireEvent.click(await view.findByText("Lookup rows"));
  await waitFor(() =>
    expect(view.container.textContent).toContain('"rows": 2'),
  );
});

test("the result readers take a list of parts as text", () => {
  const parts = [
    { type: "text", text: "Refused. Not allowed here." },
    { type: "document", source: { type: "url", value: "https://x/y.pdf" } },
  ];
  expect(asText(parts)).toBe(
    "Refused. Not allowed here.\n\nReturned a document.",
  );
  expect(forDisplay(parts)).toBe(
    "Refused. Not allowed here.\n\nReturned a document.",
  );
  expect(asText(null)).toBe("null");
  expect(asText(undefined)).toBe("");
});

test("one message that cannot be drawn leaves the rest of the conversation", async () => {
  const broken = {
    id: "a-broken",
    role: "assistant",
    content: "",
    get toolCalls(): never {
      throw new TypeError("not what anybody expected");
    },
  };
  const messages = [
    { id: "u1", role: "user", content: "Hello" },
    broken,
    { id: "a2", role: "assistant", content: "Still here." },
  ] as unknown as Message[];
  const errors = console.error;
  console.error = () => {};
  try {
    const view = draw(messages);
    expect(await view.findByText("Still here.")).toBeTruthy();
    expect(view.getByText("Hello")).toBeTruthy();
  } finally {
    console.error = errors;
  }
});
