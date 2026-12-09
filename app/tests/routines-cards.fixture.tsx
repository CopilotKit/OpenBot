import { QueryClientProvider } from "@tanstack/react-query";
import {
  type AnyRoute,
  createBrowserHistory,
  createRootRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { TooltipProvider } from "@/components/ui/tooltip";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { Route as BotRoutinesRoute } from "@/routes/_authed/_app/bots.$agentId.routines";
import { Route as RoutinesRoute } from "@/routes/_authed/_app/routines";
import { Route as RoutineRoute } from "@/routes/_authed/_app/routines_.schedules.$routineId";
import { ME_PATH, meBody, PREFERENCES_PATH } from "./accounts-api";
import { answerBotsList, botPath, botResponse } from "./bots-api";
import {
  answerScheduleLists,
  ROUTINES_PATH,
  routineRunsPath,
} from "./schedules-api";

/**
 * Routines, the real pages, for routines-cards-browser.test.tsx to bundle and load in a browser:
 * the Routines page, a Bot's own Routines page and a routine's page, wired as the generated route
 * tree wires them. The server is this file's `fetch`: two Bots, each with one routine, the Personal
 * Assistant's on and Feedback Digest's paused. A run started is a run open on the routine, a delete
 * takes the routine off the list, and every write is kept in `window.writes` for the test to read.
 */
setCurrentOrganization("default");

const HOUR = 3_600_000;
const ahead = (ms: number) => new Date(Date.now() + ms).toISOString();

function bot(id: string, name: string) {
  return {
    assignedToMe: false,
    runsOnOpenBotModel: false,
    keyFromOpenBot: false,
    id,
    name,
    title: "",
    roleDescription: "",
    avatarSeed: name,
    visibility: "private",
    endpoint: null,
    builtIn: true,
    hasAuth: false,
    hasCallbackToken: false,
    isolated: false,
    isolationActive: false,
    isolationOffReason: null,
    hidden: false,
    pinned: false,
    systemOwned: false,
    canManage: true,
    mine: true,
    lastConversationAt: ahead(-HOUR),
  };
}

const BOTS = [
  bot("pa", "Personal Assistant"),
  bot("digest", "Feedback Digest"),
];

let routines = [
  {
    id: "leads",
    botId: "pa",
    schedule: "Weekdays at 09:00",
    cron: "0 9 * * 1-5",
    timezone: "Europe/Berlin",
    instruction: "Send me a summary of yesterday's new leads",
    title: "Morning leads",
    conversation: { id: "c-leads", name: null, title: "Leads", gone: false },
    enabled: true,
    nextRunAt: ahead(72 * HOUR),
    lastRun: null as { at: string | null; status: string | null } | null,
    goalId: null,
    createdAt: ahead(-240 * HOUR),
  },
  {
    id: "feedback",
    botId: "digest",
    schedule: "Fridays at 16:00",
    cron: "0 16 * * 5",
    timezone: "Europe/Berlin",
    instruction: "Group this week's feedback into themes",
    title: "Weekly feedback",
    conversation: {
      id: "c-feedback",
      name: null,
      title: "Feedback themes",
      gone: false,
    },
    enabled: false,
    nextRunAt: ahead(96 * HOUR),
    lastRun: null as { at: string | null; status: string | null } | null,
    goalId: null,
    createdAt: ahead(-240 * HOUR),
  },
];

const writes: string[] = [];
(window as unknown as { writes: string[] }).writes = writes;

window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input), location.href);
  const method = (init?.method ?? "GET").toUpperCase();
  if (method !== "GET") {
    writes.push(`${method} ${url.pathname}`);
    // `/routines/<id>` deletes it, `/routines/<id>/run` runs it now.
    const [, id, verb] = url.pathname.slice(ROUTINES_PATH.length).split("/");
    if (method === "POST" && verb === "run") {
      routines = routines.map((each) =>
        each.id === id
          ? { ...each, lastRun: { at: new Date().toISOString(), status: null } }
          : each,
      );
      return Response.json({ accepted: true, runId: "run-1" }, { status: 202 });
    }
    if (method === "DELETE" && id && !verb) {
      routines = routines.filter((each) => each.id !== id);
      return new Response(null, { status: 204 });
    }
    return Response.json({ detail: "Not served." }, { status: 404 });
  }
  const listed =
    answerBotsList(url, init, { visible: BOTS }) ??
    answerScheduleLists(url, init, { routines });
  if (listed) return listed;
  const one = BOTS.find((each) => url.pathname === botPath(each.id));
  if (one) return botResponse(one);
  if (routines.some((each) => url.pathname === routineRunsPath(each.id)))
    return Response.json({ runs: [], nextCursor: null });
  if (url.pathname === ME_PATH)
    return Response.json(
      meBody({
        user: {
          id: "dana",
          name: "Dana Whitfield",
          email: "dana@example.com",
          role: "user",
          onboarding: null,
        } as never,
      }),
    );
  if (url.pathname === PREFERENCES_PATH)
    return Response.json({ proactive: "on" });
  return Response.json({ detail: "Not found." }, { status: 404 });
}) as typeof fetch;

const rootRoute = createRootRoute({
  component: () => (
    <main className="h-svh overflow-auto">
      <Outlet />
    </main>
  ),
  notFoundComponent: () => <p>Somewhere else in OpenBot</p>,
});
// Wired the way the generated route tree wires a file route (app/src/routeTree.gen.ts).
const wire = (
  route: { update: (options: never) => unknown },
  path: string,
): AnyRoute =>
  route.update({
    id: path,
    path,
    getParentRoute: () => rootRoute,
  } as never) as AnyRoute;
const routeTree = rootRoute.addChildren([
  wire(RoutinesRoute, "/routines"),
  wire(BotRoutinesRoute, "/bots/$agentId/routines"),
  wire(RoutineRoute, "/routines/schedules/$routineId"),
]);
const router = createRouter({
  history: createBrowserHistory(),
  context: { queryClient },
  routeTree,
});

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <RouterProvider router={router as never} />
      </TooltipProvider>
    </QueryClientProvider>,
  );
