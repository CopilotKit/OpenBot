import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { TooltipProvider } from "@/components/ui/tooltip";
import { CodingTools } from "@/lib/copilot/coding-tools";
import { ComputerTools } from "@/lib/copilot/computer-tools";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { TASK_TURN, TURN } from "./answer-before-a-later-step.replay";
import { approvalInboxResponse } from "./approvals-api";

// The organization the fake server answers for, as every test starts in (tests/preload.ts).
setCurrentOrganization("default");

/**
 * A turn that answers, takes one more step and ends on a correction
 * (`answer-before-a-later-step.replay.ts`), as a page of its own for
 * answer-before-a-later-step-layout.test.tsx to bundle and load in a real browser: the transcript
 * the app draws, through the renderers the app registers.
 */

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
        <ComputerTools />
        <CodingTools />
        <TooltipProvider>
          <main className="flex h-svh flex-col bg-background text-foreground">
            <ChatTranscript
              busy={false}
              // `?task` draws the same turn in a task's thread, which opens with the Bot's brief.
              messages={
                new URLSearchParams(location.search).has("task")
                  ? TASK_TURN
                  : TURN
              }
              restoring={false}
              threadId="thread-1"
            />
          </main>
        </TooltipProvider>
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
