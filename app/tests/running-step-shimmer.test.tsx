import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render } from "@testing-library/react";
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

test("the running app step shimmers, beside the steps already done, until it has an answer", async () => {
  const view = render(transcript(run(false), true));

  // While it works, the group is its app's line, shimmering, folded until it is opened.
  const line = await view.findByText("Using Gmail…");
  expect(line.closest(`.${SHIMMER}`)).not.toBeNull();
  expect((line.closest("details") as HTMLDetailsElement).open).toBe(false);
  fireEvent.click(line);

  // Named as the app's page names it, not in its stored order ("Fetch message by thread id").
  const running = await view.findByText("Fetch thread messages");
  expect(running.classList.contains(SHIMMER)).toBe(true);
  // Its row says what the finished rows say, in the same order, and that it is under way, beside
  // its app's logo, as every step's row is.
  const row = running.parentElement as HTMLElement;
  expect(said(row)).toBe("Fetch thread messagesIn progress");
  expect(row.querySelector('[role="img"]')?.getAttribute("aria-label")).toBe(
    "Gmail",
  );
  // The steps already answered look as they always have.
  const finished = view.getAllByText("Fetch emails");
  expect(finished).toHaveLength(4);
  for (const step of finished) {
    expect(step.classList.contains(SHIMMER)).toBe(false);
    expect(step.parentElement?.className).toBe(row.className);
  }

  // Answered, the Bot working out its next move: the step stays in the group, its progress
  // indicator goes, and the group's line says "Thinking". Once the Bot speaks, it reads its words.
  view.rerender(transcript(run(true), true));
  expect(await view.findByText("Thinking")).toBeTruthy();
  expect(
    view.getByText("Fetch thread messages").classList.contains(SHIMMER),
  ).toBe(false);
  expect(view.queryByText("In progress")).toBeNull();
  expect(view.queryByRole("list", { name: "Working now" })).toBeNull();
  view.rerender(
    transcript(
      [...run(true), { id: "said", role: "assistant", content: "Here." }],
      true,
    ),
  );
  expect((await view.findAllByText("Here.")).length).toBeGreaterThan(0);
});

test("once every step has its answer and the model is still going, the transcript says it is thinking", async () => {
  const view = render(transcript(run(true), true));

  // The run's own line says it, in place of "Used Gmail", beside Gmail's logo: not a line of its own.
  const thinking = await view.findByText("Thinking");
  expect(view.getAllByText("Thinking")).toHaveLength(1);
  expect(thinking.getAttribute("role")).toBe("status");
  expect(thinking.closest(`.${SHIMMER}`)).not.toBeNull();
  expect(
    thinking
      .closest("summary")
      ?.querySelector('[role="img"]')
      ?.getAttribute("aria-label"),
  ).toBe("Gmail");

  // The turn ends: nothing says it is still working.
  view.rerender(transcript(run(true), false));
  expect(view.queryByText("Thinking")).toBeNull();
  expect(document.querySelector(`.${SHIMMER}`)).toBeNull();
});
