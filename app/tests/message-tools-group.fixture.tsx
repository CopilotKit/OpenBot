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
import { createRoot } from "react-dom/client";
import { GroupChat } from "@/components/channels/group-chat";
import { ShellProvider } from "@/components/redesign-shell/shell-state";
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
 * A shared conversation in the new design, as the group screen draws it, for
 * message-tools-group.test.tsx to load in a browser: lines over two days, a Bot's finished answer,
 * and the reader's own message. Scenes: `member`, where the reader may write, and `reader`, where
 * Bot Admin lets them only read, so no message box takes a quote; and `group`, the same lines in a
 * group (for chat-look-browser.test.tsx, whose reply tools sit where every transcript's do).
 *
 * The days are written off the page's clock at noon, so "Yesterday" and "Today" hold on any day.
 */
setCurrentOrganization("default");
document.documentElement.dataset.redesign = "";

queryClient.setDefaultOptions({ queries: { retry: false } });
queryClient.setQueryData(deploymentKeys.redesign("default"), true);
queryClient.setQueryData(deploymentKeys.botAdmin("default"), true);
queryClient.setQueryData(collaborationSettingKeys.all, {
  presence: false,
  appsInPages: true,
});
queryClient.setQueryData(requestKeys.served("default"), true);

const noon = new Date();
noon.setHours(12, 0, 0, 0);
const daysBack = (days: number, hour: number) => {
  const at = new Date(noon);
  at.setDate(noon.getDate() - days);
  at.setHours(hour);
  return at.toISOString();
};

const MORGAN = {
  userId: "morgan",
  email: "morgan@example.test",
  name: "Morgan Reyes",
  creator: false,
};
const INES = {
  userId: "ines",
  email: "ines@example.test",
  name: "Ines Duarte",
  creator: true,
};
const BOTS = [{ id: "courier", name: "Courier" }];
const MESSAGES: GroupFixture["messages"] = [
  {
    id: "i1",
    ownerUserId: INES.userId,
    agentId: null,
    text: "@Courier which vendors renew before the move?",
    status: "completed",
    createdAt: daysBack(1, 9),
  },
  {
    id: "i1:courier",
    ownerUserId: INES.userId,
    agentId: "courier",
    askedBy: INES.userId,
    text: "Three vendors renew before the move: the cleaners, the water delivery and the printer lease.\n\nEach needs 30 days' notice.",
    status: "completed",
    createdAt: daysBack(1, 9),
  },
  {
    id: "m1",
    ownerUserId: MORGAN.userId,
    agentId: null,
    text: "I'll send the notices this morning.",
    status: "completed",
    createdAt: daysBack(0, 10),
  },
];

const SCENES: Record<string, GroupFixture> = {
  member: {
    bots: BOTS,
    people: [{ ...MORGAN, access: "read_reply" }, INES],
    messages: MESSAGES,
  },
  reader: {
    bots: BOTS,
    people: [{ ...MORGAN, access: "read" }, INES],
    messages: MESSAGES,
  },
  // The same lines in a group rather than a shared conversation (`GroupChat` without `shared`).
  group: {
    bots: BOTS,
    people: [{ ...MORGAN, access: "read_reply" }, INES],
    messages: MESSAGES,
  },
};

const CHANNEL = "shared-tools";
const REQUESTS = `${ORGANIZATION_PATH}/people/me/requests`;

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
  if (url.pathname === conversationPath(CHANNEL, "/join-tokens"))
    return new Promise<Response>(() => {});
  if (url.pathname === REQUESTS && method === "GET")
    return Response.json({
      requests: [],
      counts: { open: 0, later: 0 },
      nextCursor: null,
    });
  if (scene) {
    const read = answerGroupRead(url, init, CHANNEL, scene);
    if (read) return read;
  }
  if (method !== "GET") return new Response(null, { status: 204 });
  return Response.json({ detail: "Not found." }, { status: 404 });
}) as typeof fetch;

function Conversation() {
  const { scene } = useParams({ strict: false }) as { scene: string };
  if (!SCENES[scene]) return null;
  return (
    <div
      className="flex h-svh flex-col bg-background text-foreground"
      data-slot="conversation"
    >
      <GroupChat channelId={CHANNEL} key={scene} shared={scene !== "group"} />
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
            <Conversation />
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
