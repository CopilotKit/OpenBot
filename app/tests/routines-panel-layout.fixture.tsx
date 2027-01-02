import { QueryClientProvider } from "@tanstack/react-query";
import {
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { OpensInNewDesign } from "@/components/bot-settings/bots-address";
import { SidebarToggleBar } from "@/components/layout/sidebar-toggle";
import { HeadSearchButton } from "@/components/navigation/head-search-button";
import { RedesignFrame } from "@/components/redesign-shell/frame";
import { RoutinesHome } from "@/components/routines/routines-home";
import { WorkspaceButton } from "@/components/workspace/workspace";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { OrganizationsServed } from "./organizations-served";

/**
 * Home and today's Routines address in the new design's frame, for routines-panel-layout.test.tsx to
 * bundle and load in a real browser: the real frame (`RedesignFrame`), Home's head with Workspace,
 * and `/routines` as its route file draws it (`OpensInNewDesign` round today's page), against a
 * stand-in server with one Bot and no routines, goals or proactive checks yet.
 */
const ORG = { id: "org_acme", slug: "acme", name: "Acme" };
const ORGANIZATIONS = new OrganizationsServed([{ ...ORG, role: "owner" }], {
  canCreate: true,
});
const BOT = {
  id: "growth",
  name: "Growth Analyst",
  title: "",
  roleDescription: "Signups, activation and retention",
  instructions: "Compare equal periods.",
  avatarSeed: "growth-analyst",
  visibility: "private",
  hidden: false,
  pinned: false,
  systemOwned: false,
  endpoint: null,
  hasAuth: false,
  hasCallbackToken: false,
  isolated: false,
  canManage: true,
  mine: true,
  assignedToMe: false,
  builtIn: false,
  runsOnOpenBotModel: true,
  keyFromOpenBot: true,
  isolationActive: false,
  isolationOffReason: null,
};

// The person's organization, as the signed-in app sets it once its list answers: the new design is
// asked for by organization (`redesignQueryOptions`).
setCurrentOrganization(ORG.id);

function problem(status: number, code: string): Response {
  return new Response(JSON.stringify({ status, code, title: code }), {
    status,
    headers: { "content-type": "application/problem+json" },
  });
}

const realFetch = globalThis.fetch;
globalThis.fetch = Object.assign(answer, { preconnect: realFetch.preconnect });

async function answer(
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<Response> {
  const url = new URL(
    input instanceof Request ? input.url : String(input),
    location.origin,
  );
  const method = (
    init?.method ?? (input instanceof Request ? input.method : "GET")
  ).toUpperCase();
  const path = url.pathname;
  const listed = ORGANIZATIONS.answer(input, init);
  if (listed) return Response.json(listed);
  const org = `/api/v2/organizations/${ORG.id}`;
  if (path === "/api/v2/organizations/default/deployment")
    return Response.json({
      generativeUi: true,
      selfHostBanner: false,
      localEvaluation: false,
      edition: "team",
      partialBotChanges: true,
      redesign: true,
      personalOrder: true,
      listFilters: true,
    });
  if (path === "/api/v2/people/me/invitations")
    return Response.json({ invitations: [], nextCursor: null });
  if (path === `${org}/people/me`)
    return Response.json({
      person: {
        id: "dana",
        email: "dana@example.com",
        name: "Dana Fresh",
        needsName: false,
        image: null,
        role: "admin",
        onboarding: null,
      },
      openbotVersion: "main-20261231-1",
    });
  if (method === "GET" && path === `${org}/bots`)
    return Response.json({
      bots: url.searchParams.get("hidden") === "true" ? [] : [BOT],
      nextCursor: null,
    });
  if (method === "GET" && path === `${org}/bot-order`)
    return Response.json({
      entries: [
        { kind: "bot", bot: { botId: BOT.id, pinned: false, placed: true } },
      ],
    });
  if (method === "GET" && path === `${org}/conversations`)
    return Response.json({ conversations: [], nextCursor: null });
  // No routines, goals or proactive checks yet: Routines offers its examples. Asked under the
  // person's organization or the app's default one (schedules-api.ts), answered the same.
  const list = /^\/api\/v2\/organizations\/[^/]+\/([a-z-]+)$/.exec(path)?.[1];
  if (method === "GET" && list === "routines")
    return Response.json({ routines: [], nextCursor: null });
  if (method === "GET" && list === "goals")
    return Response.json({ goals: [], nextCursor: null });
  if (method === "GET" && list === "check-ins")
    return Response.json({ checkIns: [], allowed: true, nextCursor: null });
  if (method === "GET" && list === "check-in-items")
    return Response.json({ checkInItems: [], nextCursor: null });
  return problem(404, "NOT_FOUND");
}

/** No socket: nothing here answers one. */
class OfflineWebSocket extends EventTarget {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  readyState = 3;
  onclose = null;
  onerror = null;
  onmessage = null;
  onopen = null;
  close() {}
  send() {}
}
globalThis.WebSocket = OfflineWebSocket as unknown as typeof WebSocket;

/** Home's head as Home draws it (routes/_authed/_app/index.tsx): Workspace, then Search. */
function Home() {
  return (
    <div className="relative flex flex-1 min-h-0 w-full flex-col">
      <div className="absolute inset-x-0 top-0 z-10">
        <SidebarToggleBar>
          <WorkspaceButton />
          <HeadSearchButton />
        </SidebarToggleBar>
      </div>
      <main className="p-16 pt-24">
        <h1 id="home">OpenBot</h1>
      </main>
    </div>
  );
}

const frameRoot = createRootRoute({ component: RedesignFrame });
const frameRouter = createRouter({
  routeTree: frameRoot.addChildren([
    createRoute({
      getParentRoute: () => frameRoot,
      path: "/",
      component: Home,
    }),
    createRoute({
      getParentRoute: () => frameRoot,
      path: "/routines",
      component: () => (
        <OpensInNewDesign>
          <RoutinesHome />
        </OpensInNewDesign>
      ),
    }),
    // Today's other pages whose addresses the design opens in a panel, as their route files draw
    // them in the new design (routes/_authed/_app): a routine's, a goal's, and Bots (Explore Bots,
    // and New Bot with `?new`).
    ...[
      "/routines/schedules/$routineId",
      "/routines/goals/$goalId",
      "/bots",
    ].map((path) =>
      createRoute({
        getParentRoute: () => frameRoot,
        path,
        component: () => (
          <OpensInNewDesign>
            <h1>Today's page</h1>
          </OpensInNewDesign>
        ),
      }),
    ),
  ]),
});

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={frameRouter as never} />
    </QueryClientProvider>,
  );
