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
import { SetupSections } from "@/components/bot-profile/setup";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { TooltipProvider } from "@/components/ui/tooltip";
import { agentKeys } from "@/lib/agents/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { ME_PATH, meResponse, PREFERENCES_PATH } from "./accounts-api";
import { approvalInboxResponse } from "./approvals-api";
import { MODEL_CATALOGUE_PATH } from "./models-api";
import {
  CALLS,
  type Call,
  type Scene,
  waitingRequests,
} from "./settings-tool-cards-agents.calls";

/**
 * `manage_agents`'s cards in a real conversation, each scene beside the Bot's Setup page they
 * change, for settings-tool-cards-agents-layout.test.tsx to load in a browser. Side by side at a
 * laptop's width, one over the other at a phone's.
 *
 * Each conversation is the app's own transcript (`ChatTranscript`) given the messages a turn leaves:
 * a call still waiting on the person, drawn as the approval card from the approvals answered here,
 * and calls that ran or were refused, with the result the server wrote. That is the same transcript
 * a conversation draws live and after a reload. Every read is answered here as the API answers it.
 */
setCurrentOrganization("default");
queryClient.setDefaultOptions({
  queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
});
queryClient.setQueryData(deploymentKeys.capabilities(), {
  generativeUi: true,
  selfHostBanner: false,
  localEvaluation: false,
  edition: "team",
});

const SCOUT = {
  id: "bot_scout",
  name: "Scout",
  title: "Research",
  roleDescription: "Finds things out and writes them up.",
  avatarSeed: "scout-7",
  visibility: "private",
  hidden: false,
  pinned: false,
  systemOwned: false,
  packageBotId: null,
  endpoint: null,
  hasAuth: false,
  hasCallbackToken: false,
  isolated: false,
  canManage: true,
  mine: true,
  assignedToMe: false,
  builtIn: false,
  runsOnOpenBotModel: true,
  defaultModel: null,
  keyFromOpenBot: false,
  isolationActive: false,
  isolationOffReason: null,
};
queryClient.setQueryData(agentKeys.list(false), [SCOUT] as never);

const json = (body: unknown) => Response.json(body);

window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(
    input instanceof Request ? input.url : String(input),
    location.origin,
  );
  const method = init?.method ?? "GET";
  const path = url.pathname;
  if (path === ME_PATH)
    return meResponse({
      user: { id: "mo", name: "Mo Ahmed", role: "member" },
    });
  if (path === PREFERENCES_PATH)
    return json({
      messageListEmphasis: "thread",
      skin: "openbot",
      proactive: "on",
      dismissedNotices: [],
      noticesDue: [],
    });
  const inbox = approvalInboxResponse(path, { requests: waitingRequests() });
  if (inbox) return inbox;
  if (path === MODEL_CATALOGUE_PATH)
    return json({
      provider: "anthropic",
      source: "test",
      exposure: "all",
      default: "claude-sonnet-4-5",
      models: [
        {
          id: "claude-sonnet-4-5",
          label: "Claude Sonnet 4.5",
          vendor: "anthropic",
          efforts: ["low", "medium", "high"],
          defaultEffort: "medium",
        },
      ],
      available: true,
    });
  if (path === `/api/v2/organizations/default/bots/${SCOUT.id}/delegation`)
    return json({
      botId: SCOUT.id,
      mode: "orchestrate",
      model: null,
      effort: null,
      agents: [
        {
          id: "agent_research",
          name: "Research desk",
          description: "Deep research with sources.",
          kind: "openbot",
          available: true,
        },
      ],
      canManage: true,
    });
  console.log("unanswered", method, path);
  return new Response(JSON.stringify({ detail: "Not found." }), {
    status: 404,
    headers: { "content-type": "application/json" },
  });
}) as typeof fetch;

function turn(call: Call): Message[] {
  const messages: Message[] = [
    { id: `${call.id}-ask`, role: "user", content: call.ask },
    {
      id: `${call.id}-call`,
      role: "assistant",
      content: "",
      toolCalls: [
        {
          id: call.id,
          type: "function",
          function: {
            name: "mcp__openbot-settings__manage_agents",
            arguments: JSON.stringify(call.args),
          },
        },
      ],
    },
  ];
  if (call.result !== undefined)
    messages.push({
      id: `${call.id}-result`,
      role: "tool",
      toolCallId: call.id,
      content: call.result,
    });
  return messages;
}

const SCENES: Scene[] = ["delegation", "default", "change", "delete", "reads"];

function Page() {
  return (
    <main className="min-h-screen bg-background p-4 text-foreground">
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-10">
        {SCENES.map((scene) => (
          <div
            className="grid grid-cols-1 items-start gap-6 lg:grid-cols-2"
            data-pair={scene}
            key={scene}
          >
            <section aria-label="Conversation" data-side="card">
              <ChatTranscript
                busy={false}
                messages={CALLS.filter((call) => call.scene === scene).flatMap(
                  turn,
                )}
                restoring={false}
              />
            </section>
            <section aria-label="Setup" data-side="screen">
              <SetupSections agent={SCOUT as never} />
            </section>
          </div>
        ))}
      </div>
    </main>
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
      <CopilotKitProvider runtimeUrl="/api/copilotkit">
        <TooltipProvider>
          <RouterProvider router={router as never} />
        </TooltipProvider>
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
