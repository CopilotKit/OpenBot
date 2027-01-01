import { QueryClientProvider } from "@tanstack/react-query";
import {
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { SidebarToggleBar } from "@/components/layout/sidebar-toggle";
import { HeadSearchButton } from "@/components/navigation/head-search-button";
import { RedesignFrame } from "@/components/redesign-shell/frame";
import { WorkspaceButton } from "@/components/workspace/workspace";
import { queryClient } from "@/query-client";
import { OrganizationsServed } from "./organizations-served";

/**
 * Home in the new design's frame, for bots-panel-layout.test.tsx to bundle and load in a real
 * browser: the real frame (`RedesignFrame`) around Home's head with its Workspace button, against a stand-in server that
 * answers what Workspace and Explore Bots read: the person's Bots, one pinned and one hidden.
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

const LISTED = [
  BOT,
  {
    ...BOT,
    id: "sales",
    name: "Sales",
    roleDescription: "Opportunities, accounts and pipeline",
    avatarSeed: "sales",
    pinned: true,
  },
  {
    ...BOT,
    id: "engineering",
    name: "Engineering",
    roleDescription: "Code and reliability",
    avatarSeed: "engineering",
  },
  {
    ...BOT,
    id: "research",
    name: "Research",
    roleDescription: "Finds and summarizes sources",
    avatarSeed: "research",
    mine: false,
    systemOwned: true,
    builtIn: true,
  },
];
const HIDDEN = [
  {
    ...BOT,
    id: "operations",
    name: "Operations",
    roleDescription: "Vendors and purchasing",
    avatarSeed: "operations",
    hidden: true,
  },
];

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
  // The person's Bots, asked by section as Explore Bots asks: each in the one section the server
  // puts it in, and the hidden ones apart.
  if (method === "GET" && path === `${org}/bots`) {
    const group = url.searchParams.get("group");
    const search = url.searchParams.get("search")?.toLowerCase();
    const groupOf = (bot: (typeof LISTED)[number]) =>
      bot.pinned
        ? "pinned"
        : bot.systemOwned
          ? "included"
          : bot.mine === false
            ? "shared"
            : "mine";
    return Response.json({
      bots: (url.searchParams.get("hidden") === "true" ? HIDDEN : LISTED)
        .filter((bot) => !group || groupOf(bot) === group)
        .filter((bot) => !search || bot.name.toLowerCase().includes(search)),
      nextCursor: null,
    });
  }
  if (method === "GET" && path === `${org}/bot-order`)
    return Response.json({
      entries: LISTED.map((bot) => ({
        kind: "bot",
        bot: { botId: bot.id, pinned: bot.pinned, placed: true },
      })),
    });
  if (method === "GET" && path === `${org}/conversations`)
    return Response.json({ conversations: [], nextCursor: null });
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
  ]),
});

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={frameRouter as never} />
    </QueryClientProvider>,
  );
