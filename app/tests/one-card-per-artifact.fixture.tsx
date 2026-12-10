import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  type AuthenticatedUser,
  currentUserQueryOptions,
} from "@/lib/auth/queries";
import { ArtifactTools } from "@/lib/copilot/artifact-tools";
import { PlanTool } from "@/lib/copilot/plan-tool";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { approvalInboxResponse } from "./approvals-api";
import {
  BRIEF,
  BRIEF_TURN,
  BRIEF_TURN_LIVE,
  EDIT_TURN,
  PLAN,
} from "./one-card-per-artifact.replay";

/**
 * Turns that draw the same artifact more than once (`one-card-per-artifact.replay.ts`), through the
 * real transcript and the renderers the app registers, as a page for one-card-per-artifact-browser
 * .test.tsx to bundle and load in a real browser.
 *
 * `?live`: the reported turn while it runs, its read-back on its way. `window.finishTurn()` then
 * hands the transcript the read's answer and the rest of the turn, as the stream does, and the turn
 * ends. Without `?live`, both turns as they are stored, as a conversation opened again draws them.
 */
const live = new URLSearchParams(location.search).has("live");

const ARTIFACT_READ =
  /^\/api\/v2\/organizations\/[^/]+\/artifacts\/([^/]+)(?:\/versions\/(\d+))?$/;

/** The server, as far as this conversation asks it anything: the artifacts, and no approvals. */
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
  const read = ARTIFACT_READ.exec(url.pathname);
  const known = read?.[1] === PLAN.id ? { ...PLAN, version: 2 } : BRIEF;
  if (read?.[2])
    return Response.json({
      version: {
        version: Number(read[2]),
        author: { kind: "bot", name: "Product Strategist", onBehalfOf: null },
        note: null,
        createdAt: "2026-12-09T19:53:35.000Z",
        restoredFrom: null,
      },
      content: {
        markdown:
          known.id === PLAN.id
            ? "# Q4 launch plan\n\nWe launch in week two, with onboarding first and the pricing page after it."
            : "# Pricing decision brief\n\nA team that clicks **Try in browser** can start a workspace, invite a colleague and set up billing. A team that clicks **For Business** is asked to join a waitlist. **Fix that first.**",
      },
    });
  if (read?.[1])
    return Response.json({
      artifact: {
        id: known.id,
        title: known.title,
        kind: known.kind,
        visibility: known.visibility,
        owner: { id: "person-dana", name: "Dana Whitfield" },
        source: null,
        pinned: false,
        canEdit: true,
        canDelete: true,
        canShare: true,
        createdAt: "2026-12-09T19:53:35.000Z",
        updatedAt: "2026-12-09T19:53:35.000Z",
        currentVersion: known.version,
      },
    });
  if (url.origin === location.origin)
    return Response.json({ error: "not served" }, { status: 404 });
  return realFetch(input, init);
}) as typeof fetch;

let state: { messages: Message[]; busy: boolean } = live
  ? { messages: BRIEF_TURN_LIVE, busy: true }
  : { messages: [...BRIEF_TURN, ...EDIT_TURN], busy: false };
const listeners = new Set<() => void>();

(window as unknown as { finishTurn: () => void }).finishTurn = () => {
  state = { messages: BRIEF_TURN, busy: false };
  for (const listener of listeners) listener();
};

function Conversation() {
  const { messages, busy } = useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => state,
  );
  return (
    <main className="flex h-svh flex-col bg-background text-foreground">
      <ChatTranscript
        busy={busy}
        messages={messages}
        restoring={false}
        threadId="thread-1"
      />
    </main>
  );
}

const router = createRouter({
  routeTree: createRootRoute({ component: Conversation }),
  history: createMemoryHistory({ initialEntries: ["/"] }),
});

setCurrentOrganization("default");
queryClient.setDefaultOptions({ queries: { retry: false } });
queryClient.setQueryData(currentUserQueryOptions().queryKey, {
  id: "person-dana",
  email: "dana@example.com",
  name: "Dana Whitfield",
  role: "member",
  onboarding: null,
} as unknown as AuthenticatedUser);

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider runtimeUrl="/api/copilotkit" enableInspector={false}>
        <ArtifactTools />
        <PlanTool />
        <TooltipProvider>
          <RouterProvider router={router as never} />
        </TooltipProvider>
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
