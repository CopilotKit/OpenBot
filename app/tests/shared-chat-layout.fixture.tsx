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
import { GroupChat } from "@/components/channels/group-chat";
import { HereNow } from "@/components/channels/here-now";
import {
  BACK,
  BackFace,
  SubthreadHeading,
} from "@/components/main-chat/main-chat-heading";
import { RailsToggle } from "@/components/redesign-shell/rails-toggle";
import {
  ShellProvider,
  useShell,
} from "@/components/redesign-shell/shell-state";
import { SidePanelProvider } from "@/components/redesign-shell/side-panel/side-panel";
import { TooltipProvider } from "@/components/ui/tooltip";
import { collaborationSettingKeys } from "@/lib/artifacts/collaboration-settings/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { requestKeys } from "@/lib/requests/queries";
import { queryClient } from "@/query-client";
import { ME_PATH, meResponse } from "./accounts-api";
import {
  answerGroupRead,
  conversationPath,
  type GroupFixture,
  ORGANIZATION_PATH,
} from "./conversations-api";

/**
 * A shared conversation as the group screen draws it in the new design, for
 * shared-chat-layout.test.tsx to load in a browser: its heading with who else has it open, the
 * transcript (another person's run of messages with a file, a Bot's answer, the reader's own sent
 * bubble) and the message box, with the line saying which Bot is answering whom.
 *
 * Every part is the app's own component; the server is a stand-in answering as the API does.
 */
setCurrentOrganization("default");
document.documentElement.dataset.redesign = "";

queryClient.setDefaultOptions({ queries: { retry: false } });
queryClient.setQueryData(deploymentKeys.redesign("default"), true);
queryClient.setQueryData(deploymentKeys.sharedConversationAttachments(), true);
queryClient.setQueryData(collaborationSettingKeys.all, {
  presence: true,
  appsInPages: true,
});

const MORGAN = {
  userId: "morgan",
  email: "morgan@example.test",
  name: "Morgan Reyes",
  creator: true,
};
const INES = {
  userId: "ines",
  email: "ines@example.test",
  name: "Ines Duarte",
  creator: false,
};
const at = (minute: number) =>
  `2026-12-30T09:${String(minute).padStart(2, "0")}:00Z`;

const SCENES: Record<string, GroupFixture> = {
  team: {
    bots: [
      { id: "courier", name: "Courier" },
      { id: "atlas", name: "Atlas" },
    ],
    people: [MORGAN, INES],
    messages: [
      {
        id: "i1",
        ownerUserId: INES.userId,
        agentId: null,
        text: "Morning, @Morgan Reyes. The vendor list is in the shared folder.",
        status: "completed",
        createdAt: at(0),
      },
      {
        id: "i2",
        ownerUserId: INES.userId,
        agentId: null,
        text: "Here are the renewal dates I pulled last week.",
        status: "completed",
        createdAt: at(1),
        files: [
          {
            id: "f1",
            name: "vendor-renewals.csv",
            mimeType: "text/csv",
            sizeBytes: 18_432,
          },
        ],
      },
      {
        id: "m1",
        ownerUserId: MORGAN.userId,
        agentId: null,
        text: "Thanks. Use that date when you check whether to renew the old service contracts.",
        status: "completed",
        createdAt: at(2),
      },
      {
        id: "m1:courier",
        ownerUserId: MORGAN.userId,
        agentId: "courier",
        askedBy: MORGAN.userId,
        text: "I'll call out any vendor that needs notice before the move.",
        status: "completed",
        createdAt: at(3),
      },
      {
        id: "i3",
        ownerUserId: INES.userId,
        agentId: null,
        text: "@Atlas which of these renew before January 18?",
        status: "completed",
        createdAt: at(4),
      },
      {
        id: "i3:atlas",
        ownerUserId: INES.userId,
        agentId: "atlas",
        askedBy: INES.userId,
        text: "",
        status: "running",
        createdAt: at(5),
      },
    ],
  },
  // Courier stopped to ask Morgan something: the question waits in the dock above the box.
  asked: {
    bots: [
      { id: "courier", name: "Courier" },
      { id: "atlas", name: "Atlas" },
    ],
    people: [MORGAN, INES],
    messages: [
      {
        id: "m1",
        ownerUserId: MORGAN.userId,
        agentId: null,
        text: "@Courier draft the notice letters for the vendors that renew before the move",
        status: "completed",
        createdAt: at(0),
      },
      {
        id: "m1:courier",
        ownerUserId: MORGAN.userId,
        agentId: "courier",
        askedBy: MORGAN.userId,
        text: "",
        status: "waiting",
        createdAt: at(1),
      },
    ],
  },
  empty: {
    bots: [
      { id: "courier", name: "Courier" },
      { id: "atlas", name: "Atlas" },
    ],
    people: [MORGAN, INES],
    messages: [],
  },
};

const CHANNEL = "shared-layout";
const REQUESTS = `${ORGANIZATION_PATH}/people/me/requests`;
const ASKED = {
  id: "q1",
  version: 1,
  kind: "question",
  state: "open",
  botId: "courier",
  askingBotId: "courier",
  conversationId: CHANNEL,
  askedFor: MORGAN.userId,
  canAnswer: true,
  answeredIn: "here",
  subject: "Send the notices from your address or the office's?",
  message: "Three vendors need 30 days' notice before the move.",
  options: ["My address", "The office's"],
  raisedAt: at(1),
  updatedAt: at(1),
  expiresAt: null,
  interruptId: null,
  toolCallId: null,
  responseSchema: null,
  source: { kind: "question", id: "q1" },
  job: null,
  later: null,
  receipt: null,
};
queryClient.setQueryData(requestKeys.served("default"), true);

const original = window.fetch.bind(window);
window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(
    input instanceof Request ? input.url : String(input),
    location.origin,
  );
  if (!url.pathname.startsWith("/api/")) return original(input, init);
  const scene = SCENES[location.pathname.split("/").pop() ?? ""];
  const method = (init?.method ?? "GET").toUpperCase();
  if (url.pathname === ME_PATH)
    return meResponse({
      user: { id: MORGAN.userId, role: "user", email: MORGAN.email },
    });
  // Atlas's reply is still on its way: joining its live stream never finishes here.
  if (url.pathname === conversationPath(CHANNEL, "/join-tokens"))
    return new Promise<Response>(() => {});
  // Ines has it open too: who has it open, as saying so answers.
  if (
    url.pathname === conversationPath(CHANNEL, "/presence") &&
    method !== "DELETE"
  )
    return Response.json({
      people: [
        { personId: MORGAN.userId, name: MORGAN.name },
        { personId: INES.userId, name: INES.name },
      ],
      nextCursor: null,
    });
  // What waits on Morgan, as the requests API lists it: in the asked scene, Courier's question.
  if (url.pathname === REQUESTS && method === "GET") {
    const asked = scene === SCENES.asked;
    return Response.json({
      requests: asked ? [ASKED] : [],
      counts: { open: asked ? 1 : 0, later: 0 },
      nextCursor: null,
    });
  }
  if (scene) {
    const read = answerGroupRead(url, init, CHANNEL, scene);
    if (read) return read;
  }
  if (method !== "GET") return new Response(null, { status: 204 });
  return Response.json({ detail: "Not found." }, { status: 404 });
}) as typeof fetch;

/** The frame's page, with its rails toggle over the top left, as the new design's frame draws it. */
function Frame({ children }: { children: ReactNode }) {
  const shell = useShell();
  return (
    <div className="redesign-shell" data-small={shell.small ? "" : undefined}>
      <div className="shell-main">
        <RailsToggle />
        {children}
      </div>
    </div>
  );
}

function Conversation() {
  const { scene } = useParams({ strict: false }) as { scene: string };
  if (!SCENES[scene]) return null;
  return (
    <div
      className="flex h-svh flex-col bg-background text-foreground"
      data-slot="conversation"
    >
      {/* The group screen's own header (routes/_authed/_app/group/$channelId.tsx). */}
      <div
        className="@container/conversation-header sticky top-0 flex min-h-12 flex-row items-center gap-1.5 px-3 py-2 md:min-h-14 md:px-5"
        data-slot="conversation-header"
      >
        <SubthreadHeading
          back={
            <button aria-label="Back to Courier" className={BACK} type="button">
              <BackFace
                bot={{ name: "Courier", seed: "courier", finish: "cobalt" }}
              />
            </button>
          }
          title="Office move"
        />
        <div className="ml-auto flex shrink-0 flex-row items-center gap-1.5">
          <HereNow channelId={CHANNEL} enabled />
        </div>
      </div>
      <GroupChat channelId={CHANNEL} key={scene} shared />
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
      component: () => (
        <ShellProvider>
          <SidePanelProvider>
            <Frame>
              <Conversation />
            </Frame>
          </SidePanelProvider>
        </ShellProvider>
      ),
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/bots/$agentId",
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
