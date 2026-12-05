import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, within } from "@testing-library/react";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { forgetOpenedLines } from "@/components/channels/tool-line";
import { queryClient } from "@/query-client";
import { approvalInboxResponse } from "./approvals-api";
import { settleReactWork } from "./settle-react-work";

/**
 * A conversation's turn is drawn one way from send to done: what it showed while it ran is what it
 * keeps.
 *
 * Filmed through a real run ("what's on my calendar tomorrow?": a tool search, a sentence, a Google
 * Calendar call, the answer), the turn was drawn one way while the Bot worked and rebuilt when it
 * finished: its steps folded into one "Worked through 2 steps" line drawn where the first step was,
 * and "List events" jumped above the sentence the Bot had said before it. Every frame looked fine;
 * the turn read as two drawings of one answer.
 *
 * So a conversation's turn never folds. Its steps are rows from their first frame, in the order they
 * happened, with what the Bot said between them; "Thinking" is a row in the place the next step
 * takes; and when the run ends, nothing is drawn again.
 */

const originalFetch = globalThis.fetch;

const APP = {
  id: "googlecalendar",
  title: "Google Calendar",
  logo: "https://apps.example/google-calendar.svg",
};

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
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
      const approvals = approvalInboxResponse(url.pathname, {
        enabled: false,
        requests: [],
        rules: [],
        teamRules: [],
        questions: [],
      });
      if (approvals) return approvals;
      if (url.pathname === "/api/v2/organizations/default/apps")
        return Response.json({ apps: [APP], nextCursor: null });
      return Response.json({ error: "not served" }, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
});

afterEach(() => {
  cleanup();
  forgetOpenedLines();
  queryClient.clear();
});

afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

const ASKED: Message = {
  id: "u1",
  role: "user",
  content: "What's on my calendar tomorrow?",
};
const SAID_ON_THE_WAY = "Tomorrow is Sunday, December 6.";
const ANSWER = "Tomorrow you have a design review at 9:30.";

/** The run, as far as it has got: `stage` 1 has the tool search answered, 2 the calendar call, 3 the answer. */
function run(stage: 1 | 2 | 3): Message[] {
  return [
    ASKED,
    {
      id: "a1",
      role: "assistant",
      content: "",
      toolCalls: [
        {
          id: "search",
          type: "function",
          function: {
            name: "search_tools",
            arguments: '{"query":"calendar events","limit":5}',
          },
        },
      ],
    },
    {
      id: "t-search",
      role: "tool",
      toolCallId: "search",
      content: '[{"name":"GOOGLECALENDAR_EVENTS_LIST"}]',
    },
    ...(stage < 2
      ? []
      : ([
          {
            id: "a2",
            role: "assistant",
            content: SAID_ON_THE_WAY,
            toolCalls: [
              {
                id: "list",
                type: "function",
                function: {
                  name: "mcp__googlecalendar__list_events",
                  arguments: '{"calendarId":"primary"}',
                },
              },
            ],
          },
          {
            id: "t-list",
            role: "tool",
            toolCallId: "list",
            content: '{"items":[{"summary":"Design review"}]}',
          },
        ] satisfies Message[])),
    ...(stage < 3
      ? []
      : ([
          { id: "a3", role: "assistant", content: ANSWER },
        ] satisfies Message[])),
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

/** The turn's rows and words, in the order they are drawn, as a person reads them. */
function reading(container: HTMLElement): string[] {
  return [
    ...container.querySelectorAll(
      '[aria-label="Tool steps"] > li, [data-reply-prose]',
    ),
  ].map((row) => {
    const copy = row.cloneNode(true) as Element;
    for (const hidden of copy.querySelectorAll("[aria-hidden], .sr-only"))
      hidden.remove();
    // Each piece of a row read as its own word: "Google Calendar", then "List events".
    const words: string[] = [];
    const walk = document.createTreeWalker(copy, NodeFilter.SHOW_TEXT);
    for (let node = walk.nextNode(); node; node = walk.nextNode())
      if (node.textContent?.trim()) words.push(node.textContent.trim());
    return words.join(" ").replace(/\s+/g, " ");
  });
}

test("a finished turn keeps every row where it was, the same rows, when its run ends", async () => {
  const view = render(transcript(run(3), true));
  await view.findByText(ANSWER);
  const listed = view.getByText("List events").closest("li");
  const searched = view.getByText("Looked for a tool").closest("li");
  const before = reading(view.container);
  expect(before).toEqual([
    "Looked for a tool",
    SAID_ON_THE_WAY,
    "Google Calendar List events",
    ANSWER,
  ]);

  view.rerender(transcript(run(3), false));
  await view.findByText(ANSWER);

  // Nothing folds, nothing is reordered, and the rows are the very rows that were there.
  expect(view.queryByText(/Worked (through|for)/)).toBeNull();
  expect(reading(view.container)).toEqual(before);
  expect(view.getByText("List events").closest("li")).toBe(listed);
  expect(view.getByText("Looked for a tool").closest("li")).toBe(searched);
});

test("what the Bot said before a step it took is muted, and its answer is not", async () => {
  const view = render(transcript(run(3), false));
  await view.findByText(ANSWER);
  const muted = (text: string) =>
    (
      view.getByText(text).closest('[data-slot="bubble-content"]')?.className ??
      ""
    ).includes("text-muted-foreground");
  expect(muted(SAID_ON_THE_WAY)).toBe(true);
  expect(muted(ANSWER)).toBe(false);
});

test("Thinking is a row where the next step goes: under a run's answered steps, in their list", async () => {
  const view = render(transcript(run(1), true));
  const thinking = await view.findByRole("status");
  expect(thinking.textContent).toBe("Thinking");
  const steps = view.getByRole("list", { name: "Tool steps" });
  // In the run's own list, after its step: the row a step that joins the run takes.
  expect(within(steps).getByRole("status")).toBe(thinking);
  expect(
    [...steps.querySelectorAll(":scope > li")].map((row) => row.textContent),
  ).toEqual(["Looked for a tool", "Thinking"]);
});

test("Thinking is main's line, with no mark, its word where a step's words will be", async () => {
  const view = render(transcript([ASKED], true));
  const thinking = await view.findByRole("status");
  // The words, size, tone and shimmer it has on main and in a task, on the whole line.
  expect(thinking.tagName).toBe("P");
  expect(thinking.textContent).toBe("Thinking");
  for (const name of ["tool-line-running", "text-muted-foreground", "text-sm"])
    expect(thinking.classList.contains(name)).toBe(true);
  // No mark beside it (Atai: "I really hate that icon").
  expect(thinking.closest("li")?.querySelector("svg")).toBeNull();
  // Set in by the chevron's room (20px) and a mark's (16px and its 6px gap): where a step's words
  // start, so a step that takes its place leaves the word where it was.
  expect(thinking.classList.contains("pl-10.5")).toBe(true);
});
