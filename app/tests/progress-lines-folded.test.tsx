import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render } from "@testing-library/react";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { forgetOpenedLines } from "@/components/channels/tool-line";
import { CodingTools } from "@/lib/copilot/coding-tools";
import { ComputerTools } from "@/lib/copilot/computer-tools";
import { queryClient } from "@/query-client";
import { approvalInboxResponse } from "./approvals-api";
import { openWorkedFor } from "./open-folds";
import { settleReactWork } from "./settle-react-work";

/**
 * WHAT A BOT SAYS ABOUT ITS WORK IS A STATUS LINE IN THE TURN'S FOLD, NEVER ITS ANSWER.
 *
 * Found in dogfooding (16 Dec 2026): on Claude Sonnet 5.5, a progress update (the note a Claude
 * model writes before a tool call, summarized by Anthropic for the person watching) was drawn as the
 * Bot's own words. Once, the summary was the summarizing model declining to summarize ("The
 * narration you've sent is a general explanation ... I'll leave it at that rather than invent a
 * rewrite."), and that stood where the Bot's answer should have been. Every engine now sends a
 * progress update on AG-UI's reasoning channel, as any Bot connected over AG-UI can, and the
 * transcript draws reasoning text as a muted line among the steps, inside "Worked through", the way
 * Claude and ChatGPT keep what is said about the work apart from the answer.
 *
 * Drawn by the real transcript, through the renderers the app registers, from the turn as a reload
 * reads it back: the same messages a live run builds from its events.
 */

const ASK = "How much did we spend on travel last month? Chart it by week.";
const FIRST_LINE = "Reading last month's card transactions.";
const SECOND_LINE = "Found 14 travel charges; adding them up by week.";
const ANSWER = "Travel came to $2,340 last month, most of it in week 2.";

const TOOL = "mcp__expenses__EXPENSES_LIST_TRANSACTIONS";

const TURN: Message[] = [
  { id: "ask", role: "user", content: ASK },
  { id: "update-1", role: "reasoning", content: FIRST_LINE },
  {
    id: "bot-1",
    role: "assistant",
    content: "",
    toolCalls: [
      {
        id: "call-1",
        type: "function",
        function: { name: TOOL, arguments: '{"month":"2026-11"}' },
      },
    ],
  },
  {
    id: "result-1",
    role: "tool",
    toolCallId: "call-1",
    content: '{"transactions":14}',
  },
  { id: "update-2", role: "reasoning", content: SECOND_LINE },
  {
    id: "bot-2",
    role: "assistant",
    content: "",
    toolCalls: [
      {
        id: "call-2",
        type: "function",
        function: { name: TOOL, arguments: '{"month":"2026-11","by":"week"}' },
      },
    ],
  },
  {
    id: "result-2",
    role: "tool",
    toolCallId: "call-2",
    content: '{"weeks":[410,1220,380,330]}',
  },
  // Reasoning kept only to pass back to the model: nothing to show.
  { id: "kept-reasoning", role: "reasoning", content: "" },
  { id: "bot-3", role: "assistant", content: ANSWER },
];

const originalFetch = globalThis.fetch;

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  // Each line asks whether OpenBot is waiting on the person about its call; nothing is.
  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0]) => {
      const url = new URL(
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url,
        "http://localhost",
      );
      const approvals = approvalInboxResponse(url.pathname, { requests: [] });
      if (approvals) return approvals;
      return Response.json({ error: "not served" }, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  forgetOpenedLines();
});

afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

/** Whether an element is behind a closed fold: what a person sees without opening anything. */
function folded(element: Element): boolean {
  for (
    let fold = element.closest("details");
    fold;
    fold = fold.parentElement?.closest("details") ?? null
  )
    if (!fold.open) return true;
  return false;
}

function transcript(messages: Message[], busy: boolean) {
  return render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider>
        <ComputerTools />
        <CodingTools />
        <ChatTranscript busy={busy} messages={messages} restoring={false} />
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
}

test("a Bot's progress updates are status lines inside its turn's fold, and its answer stands alone", async () => {
  const view = transcript(TURN, false);
  await view.findByText(ASK);

  // The answer, in view, outside the fold.
  const answer = await view.findByText(ANSWER, { exact: false });
  expect(folded(answer)).toBe(false);
  expect(answer.closest('[data-slot="worked-for"]')).toBeNull();

  // One closed line for the turn's work; its status lines are behind it, not among the Bot's words.
  const lines = view.container.querySelectorAll('[data-slot="worked-for"]');
  expect(lines).toHaveLength(1);
  expect(view.queryByText(FIRST_LINE)).toBeNull();
  openWorkedFor(view.container);
  for (const said of [FIRST_LINE, SECOND_LINE]) {
    const line = view.getByText(said);
    expect(line.closest('[data-slot="progress-line"]')).not.toBeNull();
    expect(line.closest('[data-slot="worked-for"]')).not.toBeNull();
  }
  // Nothing drawn for reasoning with no words.
  expect(
    view.container.querySelectorAll('[data-slot="progress-line"]'),
  ).toHaveLength(2);
});

test("a line about its own input rather than the work, from any Bot, is shown nowhere", async () => {
  // As the summary read in dogfooding, sent here as a connected Bot or a saved turn would send it.
  const refused =
    "The narration you've sent is a general explanation of why people track monthly spending, not narration of my work on a task, so there is no tool output or next step to report. I'll leave it at that rather than invent a rewrite.";
  const turn = TURN.map(
    (message): Message =>
      message.id === "update-2"
        ? { id: message.id, role: "reasoning", content: refused }
        : message,
  );
  const view = transcript(turn, false);
  await view.findByText(ANSWER, { exact: false });
  openWorkedFor(view.container);
  expect(view.queryByText(refused, { exact: false })).toBeNull();
  expect(view.getByText(FIRST_LINE)).not.toBeNull();
});

test("while the turn runs, its line reads the newest progress update", async () => {
  const running = TURN.slice(
    0,
    TURN.findIndex((m) => m.id === "result-2"),
  );
  const view = transcript(running, true);
  await view.findByText(ASK);
  const line = view.container.querySelector('[data-slot="worked-for"]');
  expect(line).not.toBeNull();
  expect(line?.textContent).toContain(SECOND_LINE);
  // And no progress update is drawn as the Bot's words outside the fold.
  for (const said of view.queryAllByText(SECOND_LINE))
    expect(said.closest('[data-slot="worked-for"]')).not.toBeNull();
});
