import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createBrowserHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
  useParams,
} from "@tanstack/react-router";
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { DriverBar } from "@/components/main-chat/driver-bar";
import { MainChatHeading } from "@/components/main-chat/main-chat-heading";
import { MainChatStack } from "@/components/main-chat/main-chat-stack";
import { SendScopeLine } from "@/components/main-chat/send-scope-line";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { AgentChannel } from "@/lib/channels/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import { finishAttributes } from "@/lib/finish";
import type { DividerLabel } from "@/lib/main-chat/unread-divider";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";

/**
 * A Bot's main chat and its subthreads as the conversation screen draws them in the new design, for
 * main-chat-layout.test.tsx to load in a browser: the heading, the transcript with its unread line,
 * the stack above the message box with the line that says what Send will do, and the bar of a
 * subthread its Bot drives. The message box itself is A1's glass box; a box of its size stands in.
 *
 * Every part is the app's own component, with the conversation in its Bot's finish.
 */
setCurrentOrganization("default");
document.documentElement.dataset.redesign = "";

queryClient.setDefaultOptions({ queries: { retry: false } });
queryClient.setQueryData(deploymentKeys.redesign("default"), true);
queryClient.setQueryData(deploymentKeys.capabilities(), {
  generativeUi: true,
  selfHostBanner: false,
  localEvaluation: true,
  edition: "team",
  mainConversations: true,
});

const original = window.fetch.bind(window);
window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(
    input instanceof Request ? input.url : String(input),
    location.origin,
  );
  if (!url.pathname.startsWith("/api/")) return original(input, init);
  return Response.json({ detail: "Not found." }, { status: 404 });
}) as typeof fetch;

const LEDGER = { id: "ledger", name: "Ledger", seed: "ledger", finish: null };
const BOTS = new Map([
  [LEDGER.id, LEDGER],
  ["scout", { id: "scout", name: "Scout", seed: "scout", finish: null }],
  ["atlas", { id: "atlas", name: "Atlas", seed: "atlas", finish: null }],
]);

const MAIN: AgentChannel = {
  id: "main-ledger",
  name: "Ledger",
  agentIds: [LEDGER.id],
  threadId: "thread-main",
  active: true,
  lastMessageAt: null,
  main: true,
} as AgentChannel;

const SUBTHREAD: AgentChannel = {
  id: "sub-pricing",
  name: "Pricing page draft for the spring launch",
  agentIds: [LEDGER.id, "scout"],
  threadId: "thread-sub",
  active: true,
  lastMessageAt: null,
  originConversationId: MAIN.id,
} as AgentChannel;

const MESSAGES: Message[] = [
  { id: "m1", role: "user", content: "Can you draft the pricing page?" },
  {
    id: "m2",
    role: "assistant",
    content:
      "On it. I'll start a subthread for the draft and report back here.",
  },
  { id: "m3", role: "user", content: "Keep the enterprise tier short." },
  {
    id: "m4",
    role: "assistant",
    content:
      "The draft is ready: three tiers, the enterprise one in two lines. Open the subthread to read it.",
  },
];

type Scene = {
  channel: AgentChannel;
  divider?: DividerLabel;
  stack?: ReactNode;
  inPlace?: ReactNode;
};

const SCENES: Record<string, Scene> = {
  // A main chat, back after a while, with Scout tagged: Send asks its Bot to work with Scout.
  main: {
    channel: MAIN,
    divider: "since-you-left",
    stack: (
      <SendScopeLine
        bots={BOTS}
        scope={{ action: "hand-off", botIds: ["scout"] }}
      />
    ),
  },
  // A subthread the person drives, with Atlas tagged: Send adds it.
  subthread: {
    channel: SUBTHREAD,
    divider: "new-messages",
    stack: (
      <SendScopeLine bots={BOTS} scope={{ action: "add", botIds: ["atlas"] }} />
    ),
  },
  // A subthread its Bot drives: the bar in place of the box.
  takeover: {
    channel: SUBTHREAD,
    inPlace: (
      <DriverBar
        bot={LEDGER}
        onTakeOver={() => undefined}
        waiting={{ kind: "none" }}
      />
    ),
  },
  // The Bot waits on the person there: Review in the Bot's colour, Take over quiet.
  ask: {
    channel: SUBTHREAD,
    inPlace: (
      <DriverBar
        bot={LEDGER}
        onReview={() => undefined}
        onTakeOver={() => undefined}
        waiting={{ kind: "approval" }}
      />
    ),
  },
};

function Conversation() {
  const { scene } = useParams({ strict: false }) as { scene: string };
  const shown = SCENES[scene];
  if (!shown) return null;
  const { channel } = shown;
  return (
    <div
      className="flex h-svh flex-col bg-background text-foreground"
      data-slot="conversation"
      {...finishAttributes(LEDGER.seed, LEDGER.finish)}
    >
      <div
        className="@container/conversation-header sticky top-0 flex min-h-12 flex-row items-center justify-between gap-2 px-3 py-2 md:min-h-14 md:px-5"
        data-slot="conversation-header"
      >
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <MainChatHeading bot={LEDGER} channel={channel} />
        </div>
      </div>
      <div className="flex min-h-0 flex-1">
        <ChatTranscript
          busy={false}
          label={
            channel.main
              ? `Chat with ${LEDGER.name}`
              : `Subthread, ${channel.name}`
          }
          messages={MESSAGES}
          restoring={false}
          {...(shown.divider
            ? { divider: { at: "m3", label: shown.divider } }
            : {})}
        />
      </div>
      <div className="mx-auto w-full max-w-[896px] px-3 pb-3">
        <MainChatStack announcement="">{shown.stack}</MainChatStack>
        {shown.inPlace ?? (
          <div
            className="h-[54px] rounded-composer border border-border"
            data-slot="composer-stand-in"
          />
        )}
      </div>
    </div>
  );
}

const rootRoute = createRootRoute({ component: () => <Outlet /> });
const router = createRouter({
  history: createBrowserHistory(),
  routeTree: rootRoute.addChildren([
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/scene/$scene",
      component: Conversation,
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/channel/$channelId",
      component: () => null,
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/bots/$agentId/settings",
      component: () => null,
    }),
  ]),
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
