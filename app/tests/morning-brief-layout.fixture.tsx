import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { MorningBrief } from "@/lib/api/generated/model";
import {
  MORNING_BRIEF_TOOL,
  MorningBriefTool,
} from "@/lib/copilot/morning-brief-tool";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { approvalInboxResponse } from "./approvals-api";

// The organization the fake server answers for, as every test starts in (tests/preload.ts).
setCurrentOrganization("default");
queryClient.setDefaultOptions({ queries: { retry: false } });

/**
 * The Chief of Staff's conversation with two briefs and a look's steps, as a page of its own for
 * morning-brief-layout.test.tsx to bundle and load in a real browser: a brief this OpenBot holds,
 * with what needs the person and what is being handled, and one it no longer holds, drawn from what
 * was said with it; and the look's OpenBot steps before them, opened, in words.
 */

const SALES = { id: "sales", name: "Sales", avatarSeed: null, role: "holder" };
const SUPPORT = {
  id: "support",
  name: "Support",
  avatarSeed: null,
  role: "holder",
};
export const HELD = "brief-held";
export const GONE = "brief-gone";
export const SUMMARY =
  "One decision on the Acme renewal is waiting on you, and Support is working through the three duplicate refunds.";
const COUNTS = { needsYou: 1, beingHandled: 1, done: 0, now: 1 };

function entry(
  id: string,
  title: string,
  state: "needs_you" | "being_handled",
  bots: (typeof SALES)[],
) {
  return {
    id,
    kind: "approval" as const,
    sourceId: id,
    state,
    speed: "now" as const,
    rank: 1,
    title,
    detail: null,
    ask: "Approval",
    bots,
    taskId: null,
    conversationId: "conv_sales",
    link: null,
    sourceApp: null,
    waitingOn: null,
    looksDone: null,
    returnedAt: null,
    raisedAt: "2026-12-11T15:00:00Z",
    updatedAt: "2026-12-11T15:00:00Z",
    doneAt: null,
  };
}

const BRIEF: MorningBrief = {
  id: HELD,
  botId: "cos",
  conversationId: "conv_cos",
  localDate: "2026-12-11",
  summary: SUMMARY,
  counts: COUNTS,
  needsYou: [
    {
      entryId: "approval:1",
      title: "Send the Acme renewal to Dana Whitfield for signature by Friday",
      speed: "now",
      bots: [SALES],
      firstStep:
        "Hi Dana, the renewal is attached with the two changes you asked for. Can you sign by Friday?",
      current: entry(
        "approval:1",
        "Send the Acme renewal to Dana Whitfield for signature by Friday",
        "needs_you",
        [SALES],
      ),
    },
  ],
  beingHandled: [
    {
      entryId: "task:2",
      title: "Refund the three duplicate charges",
      speed: "today",
      bots: [SUPPORT],
      firstStep: null,
      current: entry(
        "task:2",
        "Refund the three duplicate charges",
        "being_handled",
        [SUPPORT],
      ),
    },
  ],
  createdAt: "2026-12-11T16:00:00.000Z",
};

/** A quiet morning: the read says nothing needs the person, and nothing is under way. */
export const QUIET = "brief-quiet";
const QUIET_BRIEF: MorningBrief = {
  ...BRIEF,
  id: QUIET,
  summary:
    "Nothing new needs you this morning. Your Personal Assistant has no open items, and nothing is stalled or waiting on you.",
  counts: { needsYou: 0, beingHandled: 0, done: 0, now: 0 },
  needsYou: [],
  beingHandled: [],
};

function said(id: string, briefId: string): Message[] {
  return [
    {
      id: `answer:cos:${id}`,
      role: "assistant",
      content: "Here's your morning brief.",
      toolCalls: [
        {
          id: `call_${id}`,
          type: "function",
          function: {
            name: MORNING_BRIEF_TOOL,
            arguments: JSON.stringify({ briefId }),
          },
        },
      ],
    },
    {
      id: `call_${id}:result`,
      role: "tool",
      toolCallId: `call_${id}`,
      content: JSON.stringify({
        brief: briefId,
        summary: SUMMARY,
        counts: COUNTS,
      }),
    },
  ];
}

export const LOOK_ANSWER = "Nothing new needs you right now.";

const MESSAGES: Message[] = [
  { id: "ask", role: "user", content: "Anything need me?" },
  {
    id: "look",
    role: "assistant",
    content: "",
    toolCalls: [
      {
        id: "found",
        type: "function",
        function: { name: "openbot_read_bot_findings", arguments: "{}" },
      },
    ],
  },
  {
    id: "found:result",
    role: "tool",
    toolCallId: "found",
    content: JSON.stringify({
      findings: [
        { bot: { id: "personal-assistant", name: "Personal Assistant" } },
      ],
    }),
  },
  { id: "look-said", role: "assistant", content: LOOK_ANSWER },
  ...said("one", GONE),
  ...said("two", HELD),
  { id: "next-day", role: "user", content: "And today?" },
  ...said("three", QUIET),
];

/** The server, as far as this conversation asks it: one brief it holds, approvals off. */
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
  if (url.pathname.endsWith(`/morning-briefs/${HELD}`))
    return Response.json(BRIEF);
  if (url.pathname.endsWith(`/morning-briefs/${QUIET}`))
    return Response.json(QUIET_BRIEF);
  if (url.pathname.includes("/morning-briefs/"))
    return Response.json(
      {
        type: "about:blank",
        title: "Not found",
        status: 404,
        code: "NOT_FOUND",
      },
      {
        status: 404,
        headers: { "content-type": "application/problem+json" },
      },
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

function Page() {
  return (
    <CopilotKitProvider runtimeUrl="/api/copilotkit" enableInspector={false}>
      <MorningBriefTool />
      <TooltipProvider>
        <main className="flex h-svh flex-col bg-background text-foreground">
          <ChatTranscript
            busy={false}
            messages={MESSAGES}
            restoring={false}
            threadId="thread-cos"
          />
        </main>
      </TooltipProvider>
    </CopilotKitProvider>
  );
}

const router = createRouter({
  routeTree: createRootRoute({ component: Page }),
  history: createMemoryHistory({ initialEntries: ["/"] }),
});

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
