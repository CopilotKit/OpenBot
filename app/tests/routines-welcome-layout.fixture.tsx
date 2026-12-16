import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { RoutinesHome } from "@/components/routines/routines-home";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { ME_PATH, meBody, PREFERENCES_PATH } from "./accounts-api";
import { answerBotsList } from "./bots-api";
import { ROUTE_PATH } from "./conversations-api";
import { answerScheduleLists } from "./schedules-api";

const READ_PATH = "/api/v2/organizations/default/routines/read";

/**
 * The Routines page of a person with no routines whose Bot watches for them, as everyone who uses a
 * Bot now has a Chief of Staff with checks: for routines-welcome-layout.test.tsx to bundle and load
 * in a browser. The person has two Bots, so the box's example and its line have to say which one
 * they mean. The server's answers come from a fetch here, as the API gives them.
 */
setCurrentOrganization("default");
queryClient.setDefaultOptions({ queries: { retry: false } });

const now = new Date().toISOString();
const CHECK_IN = {
  id: "watch",
  botId: "atlas",
  conversationId: "c-atlas",
  focus: null,
  subject: "",
  sourceLink: null,
  enabled: true,
  intervalMinutes: 240,
  nextRunAt: now,
  lastRunAt: null,
  lastStatus: "idle",
  lastError: null,
  createdAt: now,
  updatedAt: now,
  lastRun: null,
};

window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const path = new URL(String(input), location.origin).pathname;
  if (path === ME_PATH) return Response.json(meBody({ user: { id: "u1" } }));
  if (path === PREFERENCES_PATH) return Response.json({ proactive: "on" });
  // A sentence that names nobody goes to Scout, the person's own General Assistant, who can't read
  // it as a routine. The app picks Scout itself; a released app asked the route.
  if (path === ROUTE_PATH && init?.method === "POST")
    return Response.json({
      botId: "scout",
      name: "Scout",
      reason: "It reads your inbox.",
      fallback: false,
      viaMention: false,
    });
  if (path === READ_PATH && init?.method === "POST")
    return Response.json({ outcome: "notRoutine" });
  const bots = answerBotsList(input, init, {
    visible: [
      { id: "atlas", name: "Atlas", avatarSeed: "atlas", mine: true },
      {
        id: "scout",
        name: "Scout",
        avatarSeed: "scout",
        mine: true,
        packageBotId: "general-assistant",
      },
    ],
    hidden: [],
  });
  if (bots) return bots;
  const lists = answerScheduleLists(input, init, {
    routines: [],
    checkIns: [CHECK_IN] as never,
  });
  if (lists) return lists;
  return Response.json({ detail: "not served" }, { status: 404 });
}) as typeof fetch;

const root = createRootRoute();
const router = createRouter({
  history: createMemoryHistory({ initialEntries: ["/routines"] }),
  routeTree: root.addChildren([
    createRoute({
      getParentRoute: () => root,
      path: "/routines",
      component: () => (
        <div className="flex h-svh flex-col bg-background text-foreground">
          <RoutinesHome />
        </div>
      ),
    }),
  ]),
});

const mount = document.getElementById("root");
if (mount)
  createRoot(mount).render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
