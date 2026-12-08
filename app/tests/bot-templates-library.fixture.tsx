import { QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import type { AgentChannel } from "@/lib/channels/queries";
import { queryClient } from "@/query-client";
import { router } from "@/router";
import { appsSettingResponse } from "./admin-settings-api";
import {
  type AppsFixture,
  answerAppsApi,
  type TodayDirectoryApp,
  type TodayServer,
} from "./apps-api";
import { appAccessRequestsResponse } from "./bot-grants-api";
import { connectionPage, connectionsCall } from "./connections-api";
import {
  CONVERSATIONS_PATH,
  conversationOf,
  conversationPath,
  ROUTE_PATH,
} from "./conversations-api";

/**
 * The whole app as main.tsx mounts it, on the real route tree (app/src/routeTree.gen.ts), for
 * bot-templates-library.test.tsx to bundle and load in a real browser: the Bots page and its
 * Templates tab, a template's details, New Bot, the Bot it makes, and the Apps page to compare.
 *
 * The server is a stand-in that answers as the API does (api/openapi.yaml) for one person in one
 * organization: a create keeps the Bot it was sent and lists it under the person's Bots, a skill
 * saved and granted is kept, and the person has one data app to give. Every write is kept in
 * `window.writes` for the test to read, and anything else is the API's plain not found, its path
 * kept in `window.unanswered`. The organization is the one the apps helpers answer for (apps-api.ts
 * and its neighbours), so the Apps page is drawn whole beside the Templates tab it is compared with.
 */
const ORG = { id: "default", slug: "acme", name: "Acme" };
const BASE = `/api/v2/organizations/${ORG.id}`;

/** Two apps added, one of them connected, and a directory with categories, for the Apps pages. */
function directoryApp(
  slug: string,
  name: string,
  description: string,
  categories: string[],
): TodayDirectoryApp {
  return {
    slug,
    name,
    description,
    logo: null,
    categories,
    actionCount: 24,
    connection: { kind: "consent" },
  };
}
const DIRECTORY: TodayDirectoryApp[] = [
  directoryApp("notion", "Notion", "Organize notes and documents.", [
    "Productivity",
  ]),
  directoryApp("slack", "Slack", "Send and read messages.", ["Communication"]),
  directoryApp("hubspot", "HubSpot", "Read and update your CRM.", ["Sales"]),
  directoryApp("linear", "Linear", "Track issues and projects.", [
    "Developer tools",
  ]),
];
function added(slug: string): TodayServer {
  return {
    id: `composio-${slug}`,
    title: DIRECTORY.find((app) => app.slug === slug)?.name ?? slug,
    vendor: "composio",
    url: `composio://${slug}`,
    summary: DIRECTORY.find((app) => app.slug === slug)?.description ?? "",
    docsUrl: "",
    provenance: "composio",
    hasCredential: false,
    toolsRefreshedAt: null,
    lastError: null,
    addedBy: "dana@example.com",
    dynamicClient: false,
    authScheme: "OAUTH2",
    tools: [],
    withdrawn: [],
    accountMode: "personal",
  };
}
const APPS: AppsFixture = {
  servers: [added("notion"), added("slack")],
  directory: DIRECTORY,
  composioConfigured: true,
  provider: "composio",
  botsMayCallBack: true,
};
const unanswered: string[] = [];
type Write = { method: string; path: string; body: unknown };
const writes: Write[] = [];
Object.assign(window, { unanswered, writes });

function problem(status: number, code: string): Response {
  return new Response(JSON.stringify({ status, code, title: code }), {
    status,
    headers: { "content-type": "application/problem+json" },
  });
}

type Bot = Record<string, unknown> & { id: string; name: string };
const bots: Bot[] = [];
const conversations: AgentChannel[] = [];
type Skill = {
  slug: string;
  title: string;
  summary: string;
  instructions: string;
  tools: string[];
  ownerId: string | null;
  botIds: string[];
  usableOnYourBots: boolean;
};
/**
 * What the organization already has before the page loads, set by the test (`window.seed`): skills
 * such as the example package's /whats-changed, and Bots by name, for the Bots panel to list. With
 * `holdGives`, giving a new Bot an app never answers.
 */
const seed = (
  window as unknown as {
    seed?: { skills?: Skill[]; bots?: string[]; holdGives?: boolean };
  }
).seed;
const skills: Skill[] = [...(seed?.skills ?? [])];

function botOf(id: string, body: Record<string, unknown>): Bot {
  return {
    assignedToMe: false,
    runsOnOpenBotModel: true,
    keyFromOpenBot: true,
    id,
    name: String(body.name),
    title: body.title ?? "",
    roleDescription: body.roleDescription,
    avatarSeed: id,
    visibility: body.visibility ?? "private",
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
    framework: "OpenBot",
  };
}

for (const [index, name] of (seed?.bots ?? []).entries())
  bots.push(botOf(`agent_seed_${index + 1}`, { name }));

function grantOf(skill: Skill) {
  return {
    id: `skill:${skill.slug}`,
    kind: "skill",
    ref: skill.slug,
    action: null,
    skill: { slug: skill.slug, title: skill.title, summary: skill.summary },
  };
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
  const raw =
    init?.body ?? (input instanceof Request ? await input.text() : undefined);
  const body =
    typeof raw === "string" && raw !== "" ? JSON.parse(raw) : undefined;
  if (method !== "GET") writes.push({ method, path, body });

  if (path.endsWith("/deployment"))
    return Response.json({
      generativeUi: true,
      selfHostBanner: false,
      localEvaluation: false,
      edition: "team",
      builtInBots: true,
      isolatedBots: false,
    });
  if (path === "/api/v2/people/me/organizations")
    return Response.json({
      organizations: [{ ...ORG, role: "owner", active: true }],
      canCreate: true,
      nextCursor: null,
    });
  if (path === "/api/v2/people/me/invitations")
    return Response.json({ invitations: [], nextCursor: null });
  if (path === `${BASE}/people/me/capabilities`)
    return Response.json({
      capabilities: { isolatedComputers: true },
      enforced: true,
    });
  if (path === `${BASE}/people/me`)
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
      openbotVersion: "main-20261207-1",
    });

  // Bots: made here, listed under the person's own.
  if (path === `${BASE}/bots` && method === "POST") {
    const bot = botOf(`agent_${bots.length + 1}`, body);
    bots.push(bot);
    return Response.json({ bot }, { status: 201 });
  }
  if (path === `${BASE}/bots` && method === "GET") {
    const group = url.searchParams.get("group");
    const hidden = url.searchParams.get("hidden") === "true";
    return Response.json({
      bots: !hidden && (group === null || group === "mine") ? bots : [],
      nextCursor: null,
    });
  }
  const one = new RegExp(`^${BASE}/bots/([^/]+)$`).exec(path);
  const known = one ? bots.find((bot) => bot.id === one[1]) : undefined;
  if (one && method === "GET")
    return known ? Response.json({ bot: known }) : problem(404, "NOT_FOUND");

  // Skills: saved as the person's own, then granted to a Bot.
  if (path === `${BASE}/skills` && method === "GET")
    return Response.json({ skills, nextCursor: null });
  const skillPath = new RegExp(`^${BASE}/skills/([^/]+)$`).exec(path);
  if (skillPath && method === "PUT") {
    const slug = decodeURIComponent(skillPath[1] ?? "");
    // The slug is the skill: saving under one that is there rewrites it, keeping whose it is.
    const there = skills.findIndex((each) => each.slug === slug);
    const skill: Skill = {
      slug,
      title: body.title,
      summary: body.summary,
      instructions: body.instructions,
      tools: body.tools,
      ownerId: there === -1 ? "dana" : (skills[there]?.ownerId ?? null),
      botIds: there === -1 ? [] : (skills[there]?.botIds ?? []),
      usableOnYourBots: there === -1 ? true : !!skills[there]?.usableOnYourBots,
    };
    if (there === -1) skills.push(skill);
    else skills[there] = skill;
    return Response.json(skill);
  }
  const grant = new RegExp(`^${BASE}/bots/([^/]+)/grants/([^/]+)$`).exec(path);
  if (grant && method === "PUT") {
    const slug = decodeURIComponent(grant[2] ?? "").replace(/^skill:/, "");
    const skill = skills.find((each) => each.slug === slug);
    if (!skill) return problem(404, "NOT_FOUND");
    skill.botIds.push(grant[1] ?? "");
    return Response.json(grantOf(skill));
  }
  const grants = new RegExp(`^${BASE}/bots/([^/]+)/grants$`).exec(path);
  if (grants && method === "GET")
    return Response.json({
      grants: skills
        .filter((skill) => skill.botIds.includes(grants[1] ?? ""))
        .map(grantOf),
      nextCursor: null,
    });

  // One data app the person can give a new Bot.
  if (path.endsWith("/giveable-apps"))
    return Response.json({
      apps: [
        {
          id: "sales-data",
          title: "Sales data",
          logo: null,
          account: "personal",
        },
      ],
      nextCursor: null,
    });
  if (/\/apps\/[^/]+\/give$/.test(path) && method === "POST")
    // Held when asked, so New Bot's created view stays to be looked at: it hands over once given.
    return seed?.holdGives
      ? new Promise<Response>(() => {})
      : Response.json({ given: [] });

  if (path === CONVERSATIONS_PATH) {
    if (method === "GET")
      return Response.json({
        conversations: conversations.map(conversationOf),
        nextCursor: null,
      });
    if (method === "POST") {
      const id = `template-chat-${conversations.length + 1}`;
      const channel: AgentChannel = {
        id,
        name:
          bots.find((bot) => bot.id === body.botIds[0])?.name ??
          "New conversation",
        threadId: id,
        agentIds: body.botIds,
        active: true,
        lastMessageAt: null,
      };
      conversations.push(channel);
      return Response.json(
        { conversation: conversationOf(channel) },
        { status: 201 },
      );
    }
  }
  if (method === "GET") {
    const knownChannel = conversations.find(
      ({ id }) => path === conversationPath(id),
    );
    if (knownChannel)
      return Response.json({ conversation: conversationOf(knownChannel) });
  }
  if (path === ROUTE_PATH && method === "POST") {
    const bot = bots.find(({ id }) => id === body.botId);
    if (!bot) return problem(404, "NOT_FOUND");
    return Response.json({
      botId: bot.id,
      name: bot.name,
      reason: "Selected Bot",
      fallback: false,
      viaMention: false,
    });
  }

  // The Apps pages: open to everyone, Notion connected.
  if (path === `${BASE}/settings/apps`) return appsSettingResponse(false);
  if (path === `${BASE}/app-access-requests`)
    return appAccessRequestsResponse([]);
  if (connectionsCall(input, init)?.operation === "list")
    return connectionPage([
      { serverId: "composio-notion", connectedAt: "2026-12-01T00:00:00.000Z" },
    ]);
  if (path === `${BASE}/people/me/linked-accounts`)
    return Response.json({ linkedAccounts: [], nextCursor: null });
  if (path === `${BASE}/linked-account-providers`)
    return Response.json({ linkedAccountProviders: [], nextCursor: null });
  const apps = answerAppsApi(input, init, APPS);
  if (apps) return apps;

  unanswered.push(`${method} ${path}`);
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

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} context={{ queryClient }} />
    </QueryClientProvider>,
  );
