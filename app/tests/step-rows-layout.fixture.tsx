import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { QueryClientProvider } from "@tanstack/react-query";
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
 * A Bot researching on the web, as a page of its own for step-rows-layout.test.tsx to bundle and
 * load in a real browser: the transcript the app draws, from a conversation as a channel has it.
 *
 * Asked about the IMF's outlook, the Bot searched the web and read two pages (one folded line),
 * said a line on the way, as Bots now do on a long job, and then read one more page on its own: a
 * single "Read web pages" line between the Bot's words. `?state=running`: that page is still being
 * read, in a turn that is still going. `?state=done`: it was read and the Bot answered.
 * `?state=tool-then-app`: another turn, which looked for a tool (a step that opens to nothing) and
 * then listed events on Google Calendar, and answered.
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

const OUTLOOK = "https://www.imf.org/en/Publications/WEO/Issues/2026/10/14";
const BLOG = "https://www.imf.org/en/Blogs/Articles/2026/10/14/global-outlook";
const PRESS = "https://www.imf.org/en/News/Articles/2026/10/14/pr26301";

const SEARCH = "mcp__parallel__web_search";
const FETCH = "mcp__parallel__web_fetch";

const page = (url: string, title: string, excerpt: string) => ({
  url,
  title,
  excerpts: [excerpt],
});

const ASKED: Message = {
  id: "u1",
  role: "user",
  content: "What did the IMF say about global growth this year?",
};

/** Searched, then read two pages: one folded line, as adjacent steps are. */
const RESEARCHED: Call[] = [
  {
    id: "search-1",
    name: SEARCH,
    args: { objective: "IMF World Economic Outlook October 2026 growth" },
    result: {
      search_id: "s-1",
      results: [
        page(OUTLOOK, "World Economic Outlook, October 2026", "Growth holds."),
        page(BLOG, "Global outlook: resilient, but slower", "A slower year."),
      ],
    },
  },
  {
    id: "fetch-1",
    name: FETCH,
    args: { urls: [OUTLOOK, BLOG] },
    result: {
      results: [
        page(OUTLOOK, "World Economic Outlook, October 2026", "3.1 percent."),
        page(BLOG, "Global outlook: resilient, but slower", "Trade weighs."),
      ],
    },
  },
];

/** A line the Bot says on the way, between its steps. */
const ON_THE_WAY: Message = {
  id: "on-the-way",
  role: "assistant",
  content:
    "The October outlook puts growth at 3.1 percent. I'll read the IMF's press release for what changed since April.",
};

/** One more page, read on its own: a single "Read web pages" line. */
const READ_ONE: Call = {
  id: "fetch-2",
  name: FETCH,
  args: { urls: [PRESS] },
  result: {
    results: [
      page(
        PRESS,
        "IMF lowers its 2026 forecast slightly",
        "Down 0.1 points since April.",
      ),
    ],
  },
};

const ANSWER: Message = {
  id: "answer",
  role: "assistant",
  content:
    "The IMF expects global growth of 3.1 percent this year, 0.1 points lower than it said in April, mostly because of weaker trade.",
};

const state = new URLSearchParams(location.search).get("state") ?? "done";

const before: Message[] = [
  ASKED,
  ...RESEARCHED.flatMap((step, index) => call(index, step)),
  ON_THE_WAY,
];

const messages: Message[] =
  state === "tool-then-app"
    ? [
        ASKED,
        ...call(20, {
          id: "search",
          name: "search_tools",
          args: {},
          result: "",
        }),
        ...call(21, {
          id: "list",
          name: "mcp__googlecalendar__list_events",
          args: { timeMin: "2026-12-06" },
          result: { events: [{ summary: "Design review" }] },
        }),
        ANSWER,
      ]
    : state === "running"
      ? [...before, ...call(10, { ...READ_ONE, result: undefined })]
      : [...before, ...call(10, READ_ONE), ANSWER];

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

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider runtimeUrl="/api/copilotkit" enableInspector={false}>
        <TooltipProvider>
          {/* The app's own renderers, so the transcript knows which tools it draws itself. */}
          <ComputerTools />
          <main
            className="flex h-svh flex-col bg-background text-foreground"
            data-state={state}
          >
            <ChatTranscript
              busy={state === "running"}
              messages={messages}
              restoring={false}
              threadId="thread-1"
            />
          </main>
        </TooltipProvider>
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
