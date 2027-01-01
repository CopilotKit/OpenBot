import { QueryClientProvider } from "@tanstack/react-query";
import {
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { openBotSettings } from "@/components/bot-settings/bot-settings-panel";
import { RedesignFrame } from "@/components/redesign-shell/frame";
import { useSidePanel } from "@/components/redesign-shell/side-panel/side-panel";
import { queryClient } from "@/query-client";

/**
 * Bot settings in the new design's frame, for bot-settings-panel-layout.test.tsx to bundle and load
 * in a real browser: the real frame (`RedesignFrame`) around a page with one button that opens Bot
 * settings for a stand-in Bot, against a stand-in server that answers what the panel reads.
 */
const ORG = { id: "org_acme", slug: "acme", name: "Acme" };
const BOT = {
  id: "growth",
  name: "Growth Analyst",
  title: "",
  roleDescription: "Signups, activation and retention",
  instructions:
    "Compare equal periods. Exclude test accounts and duplicates. Report the absolute change alongside the percentage.",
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

/** The sites the Bot's browser is signed in to. */
let signIns = [
  { site: "https://folio.example", signedInAt: new Date().toISOString() },
];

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
      botComputers: true,
      botBrowserSignIns: true,
      conversationFiles: true,
    });
  // Its computer, for Computer settings: up and idle, the person's own to pause, its browser signed
  // in to one site until it is signed out, one login saved for it, and no saved copies (the design's
  // frame of the page).
  const computer = `${org}/computers/${BOT.id}`;
  if (method === "GET" && path === computer)
    return Response.json({
      botId: BOT.id,
      state: "ready",
      activity: { state: "idle", since: null, conversation: null },
      pausable: true,
      paused: false,
    });
  if (method === "GET" && path === `${org}/people/me/saved-logins`)
    return Response.json({
      savedLogins: [
        {
          id: "login-1",
          origin: "https://ledger.example",
          username: "dana@acme.example",
          createdAt: "2026-12-20T10:00:00Z",
          updatedAt: "2026-12-20T10:00:00Z",
          lastUsedAt: null,
        },
      ],
      passwordManager: true,
      nextCursor: null,
    });
  if (method === "GET" && path === `${computer}/browser/sign-ins`)
    return Response.json({ signIns });
  if (method === "POST" && path === `${computer}/browser/sign-ins/sign-out`) {
    signIns = [];
    return Response.json({ signIns });
  }
  // What today's Computer page has beyond the design's frame: this OpenBot inside OpenBot Desktop
  // with one folder the Bot reads, the person's Windows computer, the computer losing its files in
  // five days, and (the reader is an admin) the Bot's computer in Admin.
  if (method === "GET" && path === `${org}/people/me/host-access`)
    return Response.json({
      connected: true,
      desktop: true,
      grants: [
        {
          id: "grant-1",
          botId: BOT.id,
          actorId: "dana",
          displayName: "Reports",
          ownerName: "Dana Fresh",
        },
      ],
      pending: [],
    });
  if (method === "GET" && path === `${org}/windows-computer`)
    return Response.json({
      available: true,
      connected: true,
      enrolled: true,
      control: null,
      recording: { active: false },
    });
  if (method === "GET" && path === `${computer}/retention`)
    return Response.json({
      computer: `bot:${BOT.id}`,
      removeUnusedAfterDays: 30,
      unusedSince: new Date(Date.now() - 25 * 86_400_000).toISOString(),
      removesAt: new Date(Date.now() + 5 * 86_400_000).toISOString(),
      removedAt: null,
    });
  if (method === "GET" && path === `${org}/computers`)
    return Response.json({
      computers: [
        {
          computer: `bot:${BOT.id}`,
          kind: "bot",
          botId: BOT.id,
          running: true,
          startedAt: new Date().toISOString(),
        },
      ],
      isolation: "per-person",
      nextCursor: null,
    });
  if (method === "GET" && path === `${org}/conversations/chat-1/files`)
    return Response.json({ items: [], nextCursor: null });
  if (method === "GET" && path === `${computer}/workspace-snapshots`)
    return Response.json({
      computer: "person:dana",
      available: true,
      canRestore: true,
      snapshots: [],
      restore: null,
    });
  if (path === "/api/v2/people/me/organizations")
    return Response.json({
      organizations: [{ ...ORG, role: "owner", active: true }],
      canCreate: true,
      nextCursor: null,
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
  if (method === "GET" && path === `${org}/bots/${BOT.id}`)
    return Response.json({ bot: BOT });
  if (method === "GET" && path === `${org}/bots/${BOT.id}/lifecycle`)
    return Response.json({
      botId: BOT.id,
      paused: false,
      pausedAt: null,
      notify: "all",
    });
  // What it may use, for its Skills page: two skills.
  if (method === "GET" && path === `${org}/bots/${BOT.id}/grants`)
    return Response.json({
      grants: [
        ["weekly-signups", "Weekly signups", "Count signups by channel."],
        ["churn-check", "Churn check", "Compare cancellations with renewals."],
      ].map(([slug, title, summary]) => ({
        id: `skill:${slug}`,
        kind: "skill",
        ref: slug,
        action: null,
        skill: { slug, title, summary },
      })),
      nextCursor: null,
    });
  // The person's Bots, for Explore Bots: three in their list, one pinned, and one they hid.
  if (method === "GET" && path === `${org}/bots`)
    return Response.json({
      bots: url.searchParams.get("hidden") === "true" ? HIDDEN : LISTED,
      nextCursor: null,
    });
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

function Page() {
  const panel = useSidePanel();
  return (
    <main className="p-16">
      <button
        id="open-bot-settings"
        onClick={() => openBotSettings(panel, { botId: BOT.id, chatId: null })}
        type="button"
      >
        Bot settings
      </button>
      <button
        id="open-bot-settings-in-chat"
        onClick={() =>
          openBotSettings(panel, { botId: BOT.id, chatId: "chat-1" })
        }
        type="button"
      >
        Bot settings, from a conversation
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
