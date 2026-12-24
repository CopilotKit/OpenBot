import { QueryClientProvider } from "@tanstack/react-query";
import {
  createBrowserHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { Toaster } from "@/components/ui/toast";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { Bot } from "@/lib/api/generated/model";
import { authKeys } from "@/lib/auth/queries";
import { followHistory } from "@/lib/history-trail";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { Route as BotProfileRoute } from "@/routes/_authed/_app/bots.$agentId.index";
import { Route as BotSettingsRoute } from "@/routes/_authed/_app/bots.$agentId.settings";
import { Route as BotSetupRoute } from "@/routes/_authed/_app/bots.$agentId.setup";
import { Route as MadeRoute } from "@/routes/_authed/_app/chief-of-staff.made";
import { Route as ChiefSettingsRoute } from "@/routes/_authed/_app/chief-of-staff.settings.index";
import { Route as TasksRoute } from "@/routes/_authed/_app/chief-of-staff.tasks";
import { answerBotAttention, answerBotsList, botPath } from "./bots-api";
import { pathOf } from "./schedules-api";

/**
 * The pages drawn as tabs and a screen each opens, for tab-back.test.tsx to bundle and load in a
 * browser: a Bot's Overview and Settings tabs and Setup, which its Settings tab opens; the Chief of
 * Staff's Tasks and Made tabs and its Settings, which every tab opens. Each is the app's own route
 * file at its own address, under a browser-history router that the history trail follows, as the
 * app's router is (`router.tsx`). What the server answers is a stand-in for the API, in its shape.
 */
setCurrentOrganization("default");
queryClient.setQueryData(authKeys.currentUser(), {
  id: "alice",
  email: "alice@example.com",
  name: "Alice",
  role: "user",
});

const BOT: Bot = {
  id: "research",
  name: "Research Bot",
  title: "Research",
  roleDescription: "Reads the week's papers and tells you what matters.",
  avatarSeed: "research",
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
  withheld: false,
  assignedToMe: false,
  builtIn: false,
  runsOnOpenBotModel: false,
  keyFromOpenBot: false,
  isolationActive: false,
  isolationOffReason: null,
};

const CHIEF_OF_STAFF = {
  chiefOfStaff: {
    botId: "cos",
    name: "Chief of Staff",
    conversationId: "conv_cos",
    checkInId: "chk_cos",
    createdAt: "2026-12-07T09:00:00Z",
    lastRun: null,
    nextSweepAt: null,
    intervalMinutes: 240,
    covered: 1,
    apps: 0,
    paused: false,
    hasLooked: true,
    builtIn: true,
  },
  off: null,
};

const notFound = () => Response.json({ detail: "Not found." }, { status: 404 });

window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const path = pathOf(input);
  const bots = answerBotsList(input, init, { visible: [BOT] });
  if (bots) return bots;
  const attention = answerBotAttention(input, init, { bots: [] });
  if (attention) return attention;
  if (path === botPath(BOT.id)) return Response.json({ bot: BOT });
  if (path.endsWith("/people/me/chief-of-staff"))
    return Response.json(CHIEF_OF_STAFF);
  if (path.endsWith("/people/me/task-list"))
    return Response.json({
      entries: [],
      counts: { needsYou: 0, beingHandled: 0, done: 0, now: 0 },
      nextCursor: null,
    });
  if (path.endsWith("/chief-of-staff/made"))
    return Response.json({ made: [], nextCursor: null });
  if (path.endsWith("/chief-of-staff/coverage"))
    return Response.json({ coverage: [], nextCursor: null });
  if (path.endsWith("/chief-of-staff/apps"))
    return Response.json({ apps: [], nextCursor: null });
  if (path.endsWith("/chief-of-staff/closed-items"))
    return Response.json({ items: [], nextCursor: null });
  return notFound();
}) as typeof fetch;

const rootRoute = createRootRoute({ component: () => <Outlet /> });

/** A page of the app scrolls in the window's own panel, as the app's frame gives it. */
const appRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: "_app",
  component: () => (
    <div className="flex h-svh flex-col overflow-y-auto bg-background text-foreground">
      <Outlet />
    </div>
  ),
});

/** One of the app's file routes, placed under the frame at its own address. */
const placed = (route: unknown, path: string) =>
  (route as { update: (options: unknown) => never }).update({
    id: path,
    path,
    getParentRoute: () => appRoute,
  });

/** A page these screens link to and that the test never opens. */
const elsewhere = (path: string) =>
  createRoute({
    getParentRoute: () => appRoute,
    path,
    component: () => null,
  });

const router = createRouter({
  history: createBrowserHistory(),
  context: { queryClient },
  routeTree: rootRoute.addChildren([
    appRoute.addChildren([
      placed(BotProfileRoute, "/bots/$agentId/"),
      placed(BotSettingsRoute, "/bots/$agentId/settings"),
      placed(BotSetupRoute, "/bots/$agentId/setup"),
      placed(TasksRoute, "/chief-of-staff/tasks"),
      placed(MadeRoute, "/chief-of-staff/made"),
      placed(ChiefSettingsRoute, "/chief-of-staff/settings"),
      elsewhere("/bots"),
      elsewhere("/bots/$agentId/proactivity"),
      elsewhere("/bots/$agentId/routines"),
      elsewhere("/bots/$agentId/skills"),
      elsewhere("/bots/$agentId/apps"),
      elsewhere("/bots/$agentId/approvals"),
      elsewhere("/bots/$agentId/memory"),
      elsewhere("/bots/$agentId/computer"),
      elsewhere("/bots/$agentId/sharing"),
      elsewhere("/bots/$agentId/reach"),
      elsewhere("/chief-of-staff"),
    ]),
  ]),
});

followHistory(router);

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <RouterProvider router={router as never} />
        <Toaster />
      </TooltipProvider>
    </QueryClientProvider>,
  );
