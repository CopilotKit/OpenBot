import { QueryClientProvider } from "@tanstack/react-query";
import {
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { openBotPage } from "@/components/bot-settings/bot-settings-panel";
import { RedesignFrame } from "@/components/redesign-shell/frame";
import { useSidePanel } from "@/components/redesign-shell/side-panel/side-panel";
import type {
  BotAccess,
  BotAccessCheck,
  TeamBot,
} from "@/lib/api/generated/model";
import { queryClient } from "@/query-client";
import { OrganizationsServed } from "./organizations-served";

/**
 * Bot settings' Sharing page in the new design's frame, for bot-settings-sharing.test.tsx to bundle
 * and load in a real browser, against a stand-in server that keeps what the page writes, as the
 * server does (api/openapi: getBotAccess, putBotAccessGrant, deleteBotAccessGrant,
 * transferBotOwnership (PUT), checkBotAccess, listTeamBots, assignTeamBot, unassignTeamBot, updateBot,
 * getBotSharing, updateBotSharing). Every write is kept in `window.sharingWrites` for the test to read.
 *
 * The reader, Dana, owns the Bot and is the organization's admin; Bot Admin is on. The Bot is shared
 * with Ana as a User and the Sales team as Bot admins, published to one person, and assigned to Sales.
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
  builtIn: true,
  runsOnOpenBotModel: true,
  keyFromOpenBot: true,
  isolationActive: false,
  isolationOffReason: null,
  viewerAccess: {
    role: "owner",
    canEdit: true,
    canDelete: true,
    canShare: true,
    canManageAccess: true,
    canTransferOwnership: true,
    canSeeAudit: true,
  },
};

const PEOPLE = [
  ["dana", "Dana Fresh", "dana@example.com"],
  ["ana", "Ana Ruiz", "ana@example.com"],
  ["bo", "Bo Lind", "bo@example.com"],
  ["lee", "Lee Park", "lee@example.com"],
] as const;

const person = (id: string) => {
  const found = PEOPLE.find((one) => one[0] === id);
  if (!found) throw new Error(`no person ${id}`);
  return { id: found[0], name: found[1], email: found[2], image: null };
};

const TEAMS = [
  ["team-sales", "Sales", 12],
  ["team-growth", "Growth", 5],
] as const;

const teamOf = ([id, name, memberCount]: (typeof TEAMS)[number]) => ({
  id,
  name,
  description: null,
  parentTeamId: null,
  source: "openbot",
  memberCount,
  role: null,
  canManage: false,
  canMove: false,
  canDelete: false,
  createdAt: "2026-11-02T09:00:00Z",
});

const grantOf = (
  principal: BotAccess["grants"][number]["principal"],
  role: string,
) => ({
  principal,
  role,
  source: principal.type === "team" ? "team" : "direct",
  grantedBy: "dana",
  grantedAt: "2026-12-01T09:00:00.000Z",
});

const access: BotAccess = {
  botId: BOT.id,
  owner: person("dana"),
  grants: [
    grantOf({ type: "user", ...person("ana") }, "user"),
    grantOf(
      { type: "team", id: "team-sales", name: "Sales", memberCount: 12 },
      "bot_admin",
    ),
  ],
  openToEveryone: false,
  shareConversations: true,
  shareLearning: false,
  defaultConversationLevel: "read",
  defaultLearning: { teaches: false, benefits: false },
  people: [],
};

const published: TeamBot = {
  botId: BOT.id,
  name: BOT.name,
  title: "",
  roleDescription: BOT.roleDescription,
  mine: true,
  audience: "people",
  publishedAt: "2026-12-01T09:00:00Z",
  assigned: false,
  visibleToTeam: true,
  people: ["lee@example.com"],
  teams: [],
  groups: [],
  assignedGroups: ["team:team-sales"],
};

const sharing = {
  botId: BOT.id,
  shareConversations: true,
  shareLearning: false,
  conversationAudience: "everyone",
  defaultConversationLevel: "read",
  defaultLearning: { teaches: false, benefits: false },
  principals: [],
};

declare global {
  interface Window {
    sharingWrites: { method: string; path: string; body: unknown }[];
  }
}
window.sharingWrites = [];

/*
 * The page is served from a plain http:// test address, where the browser offers no clipboard (it is
 * for secure pages only). The app runs on https or this computer, where it does, so the page gets the
 * same writeText and readText, kept in the page.
 */
if (!navigator.clipboard) {
  let copied = "";
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: {
      writeText: async (text: string) => {
        copied = text;
      },
      readText: async () => copied,
    },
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
  const text =
    typeof init?.body === "string"
      ? init.body
      : input instanceof Request
        ? await input.clone().text()
        : "";
  const body: unknown = text ? JSON.parse(text) : undefined;
  // The path under the organization, whichever id the client names it by.
  const path = url.pathname.replace(/^\/api\/v2\/organizations\/[^/]+/, "");
  const listed = ORGANIZATIONS.answer(input, init);
  if (listed) return Response.json(listed);
  if (method !== "GET") window.sharingWrites.push({ method, path, body });

  if (url.pathname === "/api/v2/organizations/default/deployment")
    return Response.json({
      generativeUi: true,
      selfHostBanner: false,
      localEvaluation: false,
      edition: "team",
      partialBotChanges: true,
      redesign: true,
      personalOrder: true,
      listFilters: true,
      botAdmin: true,
    });
  if (url.pathname === "/api/v2/people/me/invitations")
    return Response.json({ invitations: [], nextCursor: null });
  if (path === "/people/me")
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

  const bot = `/bots/${BOT.id}`;
  if (path === bot && method === "GET") return Response.json({ bot: BOT });
  if (path === bot && (method === "PATCH" || method === "PUT")) {
    Object.assign(BOT, body);
    return Response.json({ bot: BOT });
  }

  // Bot Admin's access: who it is shared with, each change kept.
  if (path === `${bot}/access` && method === "GET")
    return Response.json(access);
  const grant = path.match(
    new RegExp(`^${bot}/access/grants/(user|team)/([^/]+)$`),
  );
  if (grant) {
    const [, type, id] = grant;
    const at = access.grants.findIndex(
      (one) => one.principal.type === type && one.principal.id === id,
    );
    if (method === "DELETE") access.grants.splice(at, 1);
    else if (method === "PUT") {
      const role = (body as { role: string }).role;
      const existing = access.grants[at];
      if (existing) existing.role = role;
      else {
        const team = TEAMS.find((one) => one[0] === id);
        access.grants.push(
          grantOf(
            team
              ? { type: "team", id, name: team[1], memberCount: team[2] }
              : { type: "user", ...person(String(id)) },
            role,
          ),
        );
      }
    }
    return Response.json(access);
  }
  if (path === `${bot}/access/owner` && method === "PUT") {
    const next = person((body as { userId: string }).userId);
    const before = access.owner;
    access.owner = next;
    access.grants = access.grants.filter(
      (one) => !(one.principal.type === "user" && one.principal.id === next.id),
    );
    if (before)
      access.grants.push(grantOf({ type: "user", ...before }, "bot_admin"));
    return Response.json(access);
  }
  if (path === `${bot}/access/check`) {
    const userId = url.searchParams.get("userId") ?? "";
    const check: BotAccessCheck =
      userId === "ana"
        ? {
            userId,
            role: "user",
            sources: [{ source: "shared_directly", role: "user" }],
            conversationLevel: "read",
            learning: { teaches: false, benefits: false },
          }
        : {
            userId,
            role: null,
            sources: [],
            conversationLevel: "none",
            learning: { teaches: false, benefits: false },
          };
    return Response.json(check);
  }

  // Share conversations.
  if (path === `${bot}/sharing`) {
    if (method !== "GET") Object.assign(sharing, body);
    return Response.json(sharing);
  }

  // Who it is published to, and the teams an admin assigned it to.
  if (path === "/team-bots" && method === "GET")
    return Response.json({ teamBots: [published], nextCursor: null });
  const assignment = path.match(
    new RegExp(`^/team-bots/${BOT.id}/group-assignments/([^/]+)$`),
  );
  if (assignment) {
    const group = decodeURIComponent(assignment[1] ?? "");
    const groups = published.assignedGroups ?? [];
    published.assignedGroups =
      method === "DELETE"
        ? groups.filter((one) => one !== group)
        : [...groups, group];
    if (method === "DELETE") return new Response(null, { status: 204 });
    return Response.json({
      teamBot: published,
      sharedApps: { approved: [], needsApproval: [] },
    });
  }

  // The organization's people, found as a name or address is typed, and its teams.
  if (path === "/members") {
    const typed = (url.searchParams.get("search") ?? "").toLowerCase();
    return Response.json({
      members: PEOPLE.map((one) => person(one[0]))
        .filter(
          (one) =>
            one.name.toLowerCase().includes(typed) || one.email.includes(typed),
        )
        .map((one) => ({
          ...one,
          role: "member",
          joinedAt: "2026-11-01T09:00:00.000Z",
          removable: true,
          assignableRoles: [],
        })),
      nextCursor: null,
    });
  }
  if (path === "/teams")
    return Response.json({
      teams: TEAMS.map(teamOf),
      canCreate: false,
      nextCursor: null,
    });
  const oneTeam = path.match(/^\/teams\/([^/]+)$/);
  if (oneTeam) {
    const found = TEAMS.find((one) => one[0] === oneTeam[1]);
    return found
      ? Response.json({ team: teamOf(found) })
      : new Response(
          JSON.stringify({
            status: 404,
            code: "NOT_FOUND",
            title: "NOT_FOUND",
          }),
          {
            status: 404,
            headers: { "content-type": "application/problem+json" },
          },
        );
  }
  if (path === "/bots") return Response.json({ bots: [BOT], nextCursor: null });
  return new Response(
    JSON.stringify({ status: 404, code: "NOT_FOUND", title: "NOT_FOUND" }),
    { status: 404, headers: { "content-type": "application/problem+json" } },
  );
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

function Page() {
  const panel = useSidePanel();
  return (
    <main className="p-16">
      <button
        id="open-sharing"
        onClick={() =>
          openBotPage(panel, { botId: BOT.id, chatId: null }, "sharing")
        }
        type="button"
      >
        Sharing
      </button>
    </main>
  );
}

const frameRoot = createRootRoute({ component: RedesignFrame });
const frameRouter = createRouter({
  routeTree: frameRoot.addChildren([
    createRoute({
      getParentRoute: () => frameRoot,
      path: "/",
      component: Page,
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
