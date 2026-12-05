import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, waitFor } from "@testing-library/react";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { forgetOpenedLines } from "@/components/channels/tool-line";
import { queryClient } from "@/query-client";
import { approvalInboxResponse } from "./approvals-api";
import { settleReactWork } from "./settle-react-work";

/**
 * While a Bot is working, the transcript says so, whether the work is a tool or the model.
 *
 * Reported from the Desktop: a Bot fetching email showed a folded "Used Gmail" line with four
 * "Fetch emails" steps and a "Fetch message by thread id", every one of them drawn still. The
 * person "thought it may have been dead". Two gaps: a step that was still running looked like the
 * finished ones above it, and once every step had its answer and the model was reading them, nothing
 * at all said the Bot was still going.
 */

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
      {
        const approvals = approvalInboxResponse(url.pathname, {
          enabled: false,
          requests: [],
          rules: [],
          teamRules: [],
          questions: [],
        });
        if (approvals) return approvals;
      }
      return Response.json({ error: "not served" }, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
});

afterEach(() => {
  cleanup();
  // A line a test opened is remembered for the page: the next test's starts folded.
  forgetOpenedLines();
  queryClient.clear();
});

afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

const EMAILS = '{"messages":[{"subject":"Quarterly numbers"}]}';

/** One Gmail call through Composio, answered unless `result` is left out. */
function gmail(n: number, tool: string, result?: string): Message[] {
  const id = `call-${n}`;
  return [
    {
      id: `a-${n}`,
      role: "assistant",
      content: "",
      toolCalls: [
        {
          id,
          type: "function",
          function: {
            name: `mcp__composio-gmail__${tool}`,
            arguments: JSON.stringify({ page: n }),
          },
        },
      ],
    },
    ...(result === undefined
      ? []
      : [
          {
            id: `t-${n}`,
            role: "tool" as const,
            toolCallId: id,
            content: result,
          },
        ]),
  ];
}

/** The run from the report: four fetches answered, then the thread read, answered or not yet. */
function run(lastAnswered: boolean): Message[] {
  return [
    {
      id: "u1",
      role: "user",
      content: "Summarize my five most recent unread emails.",
    },
    ...gmail(1, "GMAIL_FETCH_EMAILS", EMAILS),
    ...gmail(2, "GMAIL_FETCH_EMAILS", EMAILS),
    ...gmail(3, "GMAIL_FETCH_EMAILS", EMAILS),
    ...gmail(4, "GMAIL_FETCH_EMAILS", EMAILS),
    ...gmail(
      5,
      "GMAIL_FETCH_MESSAGE_BY_THREAD_ID",
      lastAnswered ? EMAILS : undefined,
    ),
  ];
}

function transcript(messages: Message[], busy: boolean) {
  return (
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider>
        <ChatTranscript busy={busy} messages={messages} restoring={false} />
      </CopilotKitProvider>
    </QueryClientProvider>
  );
}

const SHIMMER = "tool-line-running";

/** What a row says, as read: its icon is drawn, not read. */
function said(row: HTMLElement): string {
  const copy = row.cloneNode(true) as HTMLElement;
  for (const hidden of copy.querySelectorAll("[aria-hidden]")) hidden.remove();
  return copy.textContent ?? "";
}

/** The turn's line (`TurnLine`): what it says, as read. */
function turnLine(): HTMLElement {
  const summary = document.querySelector<HTMLElement>(
    '[data-slot="turn-line"] > summary',
  );
  if (!summary) throw new Error("no turn line");
  return summary;
}

test("the running app step shimmers in the turn's open line, beside the steps already done, until it has an answer", async () => {
  const view = render(transcript(run(false), true));

  // While it works, the turn's line says which app it is using, shimmering, and is open: the step
  // under way is in view without opening anything.
  const running = await view.findByText("Fetch thread messages");
  expect(said(turnLine())).toContain("Using Gmail…");
  expect(turnLine().querySelector(`.${SHIMMER}`)).not.toBeNull();
  expect(running.classList.contains(SHIMMER)).toBe(true);
  // Named as the app's page names it, not in its stored order ("Fetch message by thread id"). Its row
  // says what the finished rows say, in the same order, and that it is under way, and draws its app's
  // logo from its first frame, as every row in the line does.
  const row = running.parentElement as HTMLElement;
  expect(said(row)).toBe("Fetch thread messagesIn progress");
  expect(row.querySelector('[role="img"]')).not.toBeNull();
  // The steps already answered look as they always have.
  const finished = view.getAllByText("Fetch emails");
  expect(finished).toHaveLength(4);
  for (const step of finished) {
    expect(step.classList.contains(SHIMMER)).toBe(false);
    expect(step.parentElement?.className).toBe(row.className);
  }

  // Answered: the step stays where it is, its progress indicator goes, and the line says the Bot is
  // thinking again.
  view.rerender(transcript(run(true), true));
  await waitFor(() => expect(said(turnLine())).toContain("Thinking…"));
  expect(
    view.getByText("Fetch thread messages").classList.contains(SHIMMER),
  ).toBe(false);
  expect(
    said(view.getByText("Fetch thread messages").parentElement as HTMLElement),
  ).toBe("Fetch thread messages");
  expect(view.queryByRole("list", { name: "Working now" })).toBeNull();
});

test("once every step has its answer and the model is still going, the turn's line says it is thinking", async () => {
  const view = render(transcript(run(true), true));

  // The turn's own line says it, shimmering, and tells a screen reader, which hears no shimmer: no
  // second line of its own says it again under the steps.
  await view.findByText("Fetch thread messages");
  expect(said(turnLine())).toContain("Thinking…");
  expect(turnLine().querySelector(`.${SHIMMER}`)).not.toBeNull();
  const statuses = view.getAllByRole("status");
  expect(statuses.map((status) => status.textContent)).toEqual(["Thinking…"]);

  // The turn ends: nothing says it is still working.
  view.rerender(transcript(run(true), false));
  expect(view.queryByText(/Thinking/)).toBeNull();
  expect(document.querySelector(`.${SHIMMER}`)).toBeNull();
});
