import type { Message } from "@ag-ui/core";
import {
  CopilotChatConfigurationProvider,
  CopilotKitProvider,
} from "@copilotkit/react-core/v2";
import { subagentThreadId } from "@openbot/shared/subagent";
import { QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { TooltipProvider } from "@/components/ui/tooltip";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { approvalInboxResponse } from "./approvals-api";
import { answered } from "./subagent.fixture";

// The organization the fake server answers for, as every test starts in (tests/preload.ts).
setCurrentOrganization("default");

/**
 * A turn whose Bot started four subtasks in one step, and the person stopped it: one had finished,
 * one failed on its own, one was stopped while it worked, and one never started. As a page of its
 * own for subtask-endings-layout.test.tsx to bundle and load in a real browser, through the
 * transcript the app draws. Each subagent's thread is served as the store serves it, and the one
 * that never started has none (404).
 */
export const PARENT = answered.parentThreadId;

const STOPPED = JSON.stringify({
  status: "stopped",
  reason: "stop_requested",
  message: "Run stopped by user",
});

const call = (id: string, task: string) => ({
  id,
  type: "function" as const,
  function: {
    name: "run_subagent",
    arguments: JSON.stringify({ task, answer: "A short summary." }),
  },
});

const TASKS = {
  finished:
    "For customer account Birch Labs, summarise the account and its open tickets.",
  failed:
    "For customer account Quill & Co, summarise the account and its open tickets.",
  stopped:
    "For customer account Acme Robotics, summarise the account and its open tickets.",
  notStarted:
    "For customer account Northwind, summarise the account and its open tickets.",
};

async function turn(): Promise<Message[]> {
  const thread = (id: string) => subagentThreadId(PARENT, id);
  return [
    {
      id: "ask",
      role: "user",
      content: "Which of my accounts needs attention first?",
    },
    {
      id: "calls",
      role: "assistant",
      content: "I'll look at each account on its own.",
      toolCalls: [
        call("sub-finished", TASKS.finished),
        call("sub-failed", TASKS.failed),
        call("sub-stopped", TASKS.stopped),
        call("sub-not-started", TASKS.notStarted),
      ],
    },
    {
      id: "r-finished",
      role: "tool",
      toolCallId: "sub-finished",
      content: JSON.stringify(
        JSON.stringify({
          answer:
            "Birch Labs is healthy. One high-priority billing ticket is 9 days old.",
          threadId: await thread("sub-finished"),
          steps: 2,
        }),
      ),
    },
    {
      id: "r-failed",
      role: "tool",
      toolCallId: "sub-failed",
      content: JSON.stringify(
        JSON.stringify({
          error:
            "The subagent did not finish: Your model provider turned down the request. Try again, or ask an admin if it keeps happening.",
          threadId: await thread("sub-failed"),
          steps: 1,
        }),
      ),
    },
    {
      id: "r-stopped",
      role: "tool",
      toolCallId: "sub-stopped",
      content: STOPPED,
    },
    {
      id: "r-not-started",
      role: "tool",
      toolCallId: "sub-not-started",
      content: STOPPED,
    },
  ];
}

async function threads(): Promise<Map<string, unknown[]>> {
  const served = new Map<string, unknown[]>();
  served.set(await subagentThreadId(PARENT, "sub-finished"), answered.subagent);
  served.set(
    await subagentThreadId(PARENT, "sub-failed"),
    answered.subagent.slice(0, 2),
  );
  served.set(
    await subagentThreadId(PARENT, "sub-stopped"),
    answered.subagent.slice(0, 2),
  );
  return served;
}

async function main() {
  const served = await threads();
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
    const id = /^\/api\/copilotkit\/threads\/([^/]+)\/messages$/.exec(
      url.pathname,
    )?.[1];
    const messages = id ? served.get(decodeURIComponent(id)) : undefined;
    if (messages) return Response.json({ messages });
    if (url.origin === location.origin)
      return Response.json({ error: "not served" }, { status: 404 });
    return realFetch(input, init);
  }) as typeof fetch;

  const messages = await turn();
  const root = document.getElementById("root");
  if (root)
    createRoot(root).render(
      <QueryClientProvider client={queryClient}>
        <CopilotKitProvider
          runtimeUrl="/api/copilotkit"
          enableInspector={false}
        >
          <CopilotChatConfigurationProvider
            agentId="general-assistant"
            threadId={PARENT}
          >
            <TooltipProvider>
              <main className="flex h-svh flex-col bg-background text-foreground">
                <ChatTranscript
                  busy={false}
                  messages={messages}
                  restoring={false}
                  threadId={PARENT}
                />
              </main>
            </TooltipProvider>
          </CopilotChatConfigurationProvider>
        </CopilotKitProvider>
      </QueryClientProvider>,
    );
}

void main();
