import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { QueryClientProvider } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { TooltipProvider } from "@/components/ui/tooltip";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { approvalInboxResponse } from "./approvals-api";

// The organization the fake server answers for, as every test starts in (tests/preload.ts).
setCurrentOrganization("default");

/**
 * One conversation turn, stage by stage, as a page of its own for turn-line-layout.test.tsx to
 * bundle and load in a real browser: the transcript the app draws, from the messages a run has sent
 * so far. `window.stage(n)` draws stage `n`.
 *
 * The run is a real one, its words changed: asked what is on the calendar tomorrow, the Bot looked
 * for a tool, said what day tomorrow is, listed the day's events on Google Calendar and answered.
 */

type Call = { id: string; name: string; args: unknown; result?: unknown };

function call(index: number, { id, name, args, result }: Call): Message[] {
  return [
    {
      id: `a-${index}`,
      role: "assistant",
      content: "",
      toolCalls: [
        {
          id,
          type: "function",
          function: { name, arguments: JSON.stringify(args) },
        },
      ],
    },
    ...(result === undefined
      ? []
      : [
          {
            id: `t-${index}`,
            role: "tool" as const,
            toolCallId: id,
            content:
              typeof result === "string" ? result : JSON.stringify(result),
          },
        ]),
  ];
}

const ASKED: Message = {
  id: "u1",
  role: "user",
  content: "What's on my calendar tomorrow?",
};
const SEARCH: Call = {
  id: "search",
  name: "search_tools",
  args: { query: "google calendar find events", limit: 5 },
  result: '[{"name":"GOOGLECALENDAR_EVENTS_LIST"}]',
};
const ON_THE_WAY: Message = {
  id: "on-the-way",
  role: "assistant",
  content: "Tomorrow is Sunday, December 6.",
};
const LIST: Call = {
  id: "list",
  name: "mcp__googlecalendar__list_events",
  args: { calendarId: "primary", timeMin: "2026-12-06T00:00:00-08:00" },
  result: { items: [{ summary: "Design review" }, { summary: "Focus block" }] },
};
const ANSWER: Message = {
  id: "answer",
  role: "assistant",
  content:
    "Tomorrow you have two events: a design review at 9:30 AM and a focus block at 6 PM.",
};

/** What the run has sent at each stage, and whether it is still going. */
const STAGES: { messages: Message[]; busy: boolean }[] = [
  { messages: [ASKED], busy: true },
  {
    messages: [ASKED, ...call(0, { ...SEARCH, result: undefined })],
    busy: true,
  },
  { messages: [ASKED, ...call(0, SEARCH)], busy: true },
  { messages: [ASKED, ...call(0, SEARCH), ON_THE_WAY], busy: true },
  {
    messages: [
      ASKED,
      ...call(0, SEARCH),
      ON_THE_WAY,
      ...call(1, { ...LIST, result: undefined }),
    ],
    busy: true,
  },
  {
    messages: [ASKED, ...call(0, SEARCH), ON_THE_WAY, ...call(1, LIST)],
    busy: true,
  },
  {
    messages: [ASKED, ...call(0, SEARCH), ON_THE_WAY, ...call(1, LIST), ANSWER],
    busy: true,
  },
  {
    messages: [ASKED, ...call(0, SEARCH), ON_THE_WAY, ...call(1, LIST), ANSWER],
    busy: false,
  },
];

declare global {
  interface Window {
    stage: (n: number) => void;
    stages: number;
  }
}

/** The server, as far as this conversation asks it anything: no approvals are waiting. */
const realFetch = window.fetch.bind(window);
window.fetch = (async (
  input: Parameters<typeof fetch>[0],
  init?: RequestInit,
) => {
  const url = new URL(
    typeof input === "string"
      ? input
      : input instanceof URL
        ? input.href
        : input.url,
    location.origin,
  );
  const approvals = approvalInboxResponse(url.pathname, {
    enabled: false,
    requests: [],
    rules: [],
    teamRules: [],
    questions: [],
  });
  if (approvals) return approvals;
  if (url.origin === location.origin)
    return Response.json({ error: "not served" }, { status: 404 });
  return realFetch(input, init);
}) as typeof fetch;

function Turn() {
  const [at, setAt] = useState(0);
  useEffect(() => {
    window.stage = setAt;
    window.stages = STAGES.length;
  }, []);
  const stage = STAGES[at] ?? STAGES[0];
  return (
    <main
      className="flex h-svh flex-col bg-background text-foreground"
      data-stage={at}
    >
      <ChatTranscript
        busy={stage?.busy ?? false}
        messages={stage?.messages ?? []}
        restoring={false}
        threadId="thread-1"
      />
    </main>
  );
}

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider runtimeUrl="/api/copilotkit" enableInspector={false}>
        <TooltipProvider>
          <Turn />
        </TooltipProvider>
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
