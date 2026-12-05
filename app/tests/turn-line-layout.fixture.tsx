import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ComputerTools } from "@/lib/copilot/computer-tools";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { approvalInboxResponse } from "./approvals-api";

// The organization the fake server answers for, as every test starts in (tests/preload.ts).
setCurrentOrganization("default");

/**
 * One conversation turn from the moment it is sent to its answer, as a page of its own for
 * turn-line-layout.test.tsx to bundle and load in a real browser, then step through.
 *
 * Asked what is on their calendar tomorrow, the Bot looked for a tool, said what day tomorrow is,
 * listed events on Google Calendar and answered: the run a person filmed when the turn was drawn one
 * way while it ran and rebuilt another way once it ended. `window.__moment(n)` draws the turn as it
 * stood at its nth moment; `window.__moments` says how many there are.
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
  content: "what's on my calendar tomorrow?",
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
  content: "Tomorrow is Sunday 2026-12-06 (Pacific, UTC-8).",
};
const LIST: Call = {
  id: "list",
  name: "mcp__googlecalendar__list_events",
  args: { timeMin: "2026-12-06T00:00:00-08:00" },
  result: { items: [{ summary: "Design review" }, { summary: "Focus block" }] },
};
const STARTED: Message = {
  id: "answer",
  role: "assistant",
  content: "Tomorrow",
};
const ANSWER: Message = {
  ...STARTED,
  content:
    "Tomorrow (Sunday, Dec 6) you have two events: a design review at 9:30 and a focus block at 6.",
};

/** The turn at each moment of its run, and whether the Bot was still working on it. */
const MOMENTS: { busy: boolean; messages: Message[] }[] = [
  // Sent, nothing back yet: "Thinking…".
  { busy: true, messages: [ASKED] },
  // Looking for a tool.
  {
    busy: true,
    messages: [ASKED, ...call(0, { ...SEARCH, result: undefined })],
  },
  // It found one, and the Bot is thinking.
  { busy: true, messages: [ASKED, ...call(0, SEARCH)] },
  // It said what day tomorrow is, and is listing events.
  {
    busy: true,
    messages: [
      ASKED,
      ...call(0, SEARCH),
      ON_THE_WAY,
      ...call(1, { ...LIST, result: undefined }),
    ],
  },
  // The events are in.
  {
    busy: true,
    messages: [ASKED, ...call(0, SEARCH), ON_THE_WAY, ...call(1, LIST)],
  },
  // The answer starts.
  {
    busy: true,
    messages: [
      ASKED,
      ...call(0, SEARCH),
      ON_THE_WAY,
      ...call(1, LIST),
      STARTED,
    ],
  },
  // Done.
  {
    busy: false,
    messages: [ASKED, ...call(0, SEARCH), ON_THE_WAY, ...call(1, LIST), ANSWER],
  },
];

declare global {
  interface Window {
    __moment?: (moment: number) => void;
    __moments?: number;
  }
}
window.__moments = MOMENTS.length;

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
  const [moment, setMoment] = useState(0);
  window.__moment = setMoment;
  const now = MOMENTS[moment] ?? MOMENTS[0];
  return (
    <main
      className="flex h-svh flex-col bg-background text-foreground"
      data-moment={moment}
    >
      <ChatTranscript
        busy={now?.busy ?? false}
        messages={now?.messages ?? []}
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
          {/* The app's own renderers, so the transcript knows which tools it draws itself. */}
          <ComputerTools />
          <Turn />
        </TooltipProvider>
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
