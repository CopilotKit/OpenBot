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
import { CodingTools } from "@/lib/copilot/coding-tools";
import { ComputerTools } from "@/lib/copilot/computer-tools";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { approvalInboxResponse } from "./approvals-api";
import {
  LOOKUPS_TURN,
  REPLACED_TURN,
  ROUTINE_TURN,
  TURN,
  TWO_QUESTIONS_TURN,
} from "./card-after-steps.replay";

/**
 * Which turn the page draws: `?turn=lookups` for the Bot that looked things up before answering,
 * `?turn=routine` for the Bot that read the guide and then made the routine itself, `?turn=replaced`
 * for the Bot that asked the guide again, `?turn=two` for a person who asked two things.
 */
const TURNS = {
  lookups: LOOKUPS_TURN,
  routine: ROUTINE_TURN,
  replaced: REPLACED_TURN,
  two: TWO_QUESTIONS_TURN,
} as const;
const DRAWN =
  TURNS[
    (new URLSearchParams(location.search).get("turn") ??
      "") as keyof typeof TURNS
  ] ?? TURN;

// The organization the fake server answers for, as every test starts in (tests/preload.ts).
setCurrentOrganization("default");
queryClient.setDefaultOptions({ queries: { retry: false } });

/**
 * A finished turn with a card the Bot drew for the person among its steps
 * (`card-after-steps.replay.ts`), as a page of its own for card-after-steps-layout.test.tsx to
 * bundle and load in a real browser: the transcript the app draws, through the renderers the app
 * registers, inside a router as the app has it, since the card links to a screen.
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

function Page() {
  return (
    <CopilotKitProvider runtimeUrl="/api/copilotkit" enableInspector={false}>
      <ComputerTools />
      <CodingTools />
      <TooltipProvider>
        <main className="flex h-svh flex-col bg-background text-foreground">
          <ChatTranscript
            busy={false}
            messages={DRAWN}
            restoring={false}
            threadId="thread-1"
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
