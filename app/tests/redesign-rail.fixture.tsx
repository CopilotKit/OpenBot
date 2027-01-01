import { QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import type { Conversation } from "@/lib/api/generated/model";
import { applyGroupMove, applyPlace } from "@/lib/sidebar-layout/rail-order";
import type {
  BotOrder,
  PlaceBotInOrderRequest,
} from "@/lib/sidebar-layout/types";
import { queryClient } from "@/query-client";
import { router } from "@/router";

/**
 * The whole app as main.tsx mounts it, on the real route tree, for redesign-rail.test.tsx to load in
 * a real browser: a server that offers the new design and keeps each person's own order, for a person
 * with six Bots in one plain list (the design's measured rail). A move is applied to the order as the
 * server keeps it and the new order answered. Every write is kept in `window.sent`; anything else is
 * the API's plain not found, kept in `window.unanswered`.
 */
/*
 * Opened with `?in=own`, as on OpenBot Cloud's staging: Dana works in their own organization,
 * under the name it was given ("Dana Fresh's organization"), with Acme to switch to, and Cloud
 * offers OpenBot for Business in the account menu.
 */
const OWN = new URLSearchParams(location.search).get("in") === "own";
const ACME = OWN
  ? {
      id: "org_acme",
      slug: "dana",
      name: "Dana Fresh's organization",
      personal: true,
    }
  : { id: "org_acme", slug: "acme", name: "Acme" };
const OTHER = { id: "org_other", slug: "acme", name: "Acme" };
let workingIn = ACME.id;
/*
 * Opened with `?as=out`, nobody is signed in: the server refuses everything but the deployment as
 * a signed-out browser is refused. Otherwise Dana is signed in, with one invitation waiting, from
 * Northwind, which accepting makes one of their organizations.
 */
const SIGNED_OUT = new URLSearchParams(location.search).get("as") === "out";
const NORTHWIND = { id: "org_north", slug: "northwind", name: "Northwind" };
let joinedNorthwind = false;
const INVITATION = {
  id: "inv_north",
  organization: { id: NORTHWIND.id, name: NORTHWIND.name },
  role: "member",
  status: "pending",
  invitedBy: { name: "Sam Reed", email: "sam@northwind.example" },
  createdAt: "2026-12-30T09:00:00.000Z",
  expiresAt: "2027-01-06T09:00:00.000Z",
};
// Only for an invitation's link: the rail's own tests see no invitation.
let invitationWaits = location.pathname === "/accept-invite";
const ORG = `/api/v2/organizations/${ACME.id}`;
const NAMES = ["Atlas", "Juniper", "Ledger", "Scout", "Harbor", "Quill"];
// At ?many there are 1,000 visible Bots and the Chief of Staff, in pages of up to 100.
const MANY = new URLSearchParams(location.search).has("many");
if (MANY) {
  for (let n = 7; n <= 1000; n++) NAMES.push(`Studio${n}`);
}
const BOTS = NAMES.map((name) => ({
  id: name.toLowerCase(),
  name,
  title: `${name} helps`,
  avatarSeed: name.toLowerCase(),
  roleDescription: "",
  hidden: false,
  mine: true,
}));

/*
 * The person's Chief of Staff, a Bot of theirs that the server lists and keeps in their order like
 * any other. In the new design it is Checks across Bots, not a Bot, so the rail never draws it
 * (`useListedBot`): the rail's six places are the six Bots above.
 */
const CHIEF = {
  id: "cos",
  name: "Chief of Staff",
  title: "Looks across your Bots",
  avatarSeed: "cos",
  mine: true,
};
const CHIEF_STATE = {
  botId: "cos",
  name: "Chief of Staff",
  conversationId: "main-cos",
  checkInId: "chk_cos",
  createdAt: "2026-12-01T09:00:00.000Z",
  lastRun: null,
  nextSweepAt: "2026-12-31T16:00:00.000Z",
  intervalMinutes: 240,
  covered: 6,
  apps: 0,
  paused: false,
  hasLooked: true,
  builtIn: true,
};

let order: BotOrder = {
  entries: [...BOTS, CHIEF].map((bot) => ({
    kind: "bot" as const,
    bot: { botId: bot.id, pinned: false, placed: true },
  })),
};

if (MANY) {
  order.entries.splice(0, 2, {
    kind: "group",
    group: {
      id: "research",
      name: "Research",
      folded: false,
      bots: BOTS.slice(0, 2).map((bot) => ({
        botId: bot.id,
        pinned: false,
        placed: true,
      })),
      createdAt: "2026-12-30T09:00:00.000Z",
      updatedAt: "2026-12-30T09:00:00.000Z",
    },
  });
}

function pageOf<T>(url: URL, items: T[]) {
  const start = Number(url.searchParams.get("cursor") ?? 0);
  const end = start + Number(url.searchParams.get("limit") ?? 50);
  return {
    page: items.slice(start, end),
    nextCursor: end < items.length ? String(end) : null,
  };
}

type Sent = { method: string; path: string; body: unknown };
const sent: Sent[] = [];
const unanswered: string[] = [];
// Every request the app made, in order, for a test that has to say what a page waited on.
const asked: string[] = [];
Object.assign(window, { sent, unanswered, asked });

function problem(status: number, code: string): Response {
  return new Response(JSON.stringify({ status, code, title: code }), {
    status,
    headers: { "content-type": "application/problem+json" },
  });
}

const attention = BOTS.map((bot, i) => ({
  botId: bot.id,
  name: bot.name,
  // Juniper asks something; Ledger has two unread.
  questions: i === 1 ? 1 : 0,
  approvals: 0,
  handoffs: 0,
  unread: i === 2 ? 2 : 0,
  paused: false,
  notify: "all",
  items: 0,
  tasks: { needsInput: 0, failed: 0, replies: 0 },
  waitingIn: [],
}));

/** A Bot's main chat with Dana, as getConversation and openMainConversation return it. */
function mainChat(botId: string): Conversation {
  return {
    id: `main-${botId}`,
    name: BOTS.find((bot) => bot.id === botId)?.name ?? botId,
    botIds: [botId],
    threadId: `thread-main-${botId}`,
    active: true,
    lastMessageAt: null,
    main: true,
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
  const text =
    init?.body ??
    (input instanceof Request ? await input.clone().text() : null);
  const body = typeof text === "string" && text ? JSON.parse(text) : null;
  asked.push(`${method} ${path}`);
  if (method !== "GET" && /\/(bot-order|bot-groups)(\/|$)/.test(path))
    sent.push({ method, path, body });

  if (path.endsWith("/deployment"))
    return Response.json({
      generativeUi: true,
      selfHostBanner: false,
      localEvaluation: false,
      edition: "team",
      redesign: true,
      personalOrder: true,
      // The way in, as every deployment answers it (pages outside sign-in read it).
      authProviders: ["google"],
      ssoConfigured: false,
      ssoRequired: false,
      redesignBeforeSignIn: true,
      ...(OWN ? { hostedSignIn: true } : {}),
    });
  if (SIGNED_OUT)
    return new Response(
      JSON.stringify({
        status: 401,
        code: "UNAUTHENTICATED",
        detail: "Sign in to OpenBot.",
      }),
      {
        status: 401,
        headers: { "content-type": "application/problem+json" },
      },
    );
  if (path === "/api/v2/people/me/organizations")
    return Response.json({
      organizations: [
        { ...ACME, role: "owner", active: workingIn === ACME.id },
        ...(OWN
          ? [{ ...OTHER, role: "member", active: workingIn === OTHER.id }]
          : []),
        ...(joinedNorthwind
          ? [
              {
                ...NORTHWIND,
                role: "member",
                active: workingIn === NORTHWIND.id,
              },
            ]
          : []),
      ],
      canCreate: true,
      nextCursor: null,
    });
  // Answering the invitation: accepted, Northwind is one of Dana's; either way it waits no more.
  const replied = path.match(
    /^\/api\/v2\/people\/me\/invitations\/([^/]+)\/(accept|decline)$/,
  );
  if (method === "POST" && replied) {
    sent.push({ method, path, body });
    invitationWaits = false;
    if (replied[2] === "decline") return new Response(null, { status: 204 });
    joinedNorthwind = true;
    return Response.json({
      organization: { ...NORTHWIND, role: "member", active: false },
    });
  }
  // A switch: the server works in the organization asked for from now on.
  if (method === "POST" && path === "/api/auth/organization/set-active") {
    sent.push({ method, path, body });
    workingIn = (body as { organizationId: string }).organizationId;
    return Response.json({});
  }
  if (path === "/api/v2/people/me/invitations")
    return Response.json({
      invitations: invitationWaits ? [INVITATION] : [],
      nextCursor: null,
    });
  // Dana, in whichever organization they work in.
  if (/^\/api\/v2\/organizations\/[^/]+\/people\/me$/.test(path))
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
  if (method === "GET" && path === `${ORG}/bots`) {
    const { page, nextCursor } = pageOf(
      url,
      url.searchParams.get("hidden") === "true" ? [] : [...BOTS, CHIEF],
    );
    return Response.json({ bots: page, nextCursor });
  }
  // It looked this week, so the app knows it is there and reads which Bot it is.
  if (method === "GET" && path === `${ORG}/people/me/proactivity/usage`)
    return Response.json({
      looksPerDay: 24,
      timeZone: "Europe/London",
      today: {
        from: "2026-12-31T00:00:00.000Z",
        to: "2026-12-31T12:00:00.000Z",
        looks: 1,
        checkedNotWoken: 0,
        byBot: [],
        byWake: [],
      },
      week: {
        from: "2026-12-24T00:00:00.000Z",
        to: "2026-12-31T12:00:00.000Z",
        looks: 3,
        checkedNotWoken: 0,
        byBot: [
          {
            bot: {
              id: CHIEF.id,
              name: CHIEF.name,
              avatarSeed: CHIEF.avatarSeed,
            },
            chiefOfStaff: true,
            looks: 3,
            inRounds: 0,
            runNow: 0,
            skipped: 0,
            allowanceUsed: 3,
          },
        ],
        byWake: [],
      },
    });
  if (method === "GET" && path === `${ORG}/people/me/chief-of-staff`)
    return Response.json({ chiefOfStaff: CHIEF_STATE, off: null });
  if (method === "GET" && path === `${ORG}/conversations`)
    return Response.json({ conversations: [], nextCursor: null });
  if (method === "GET" && path === `${ORG}/people/me/bot-attention`) {
    const { page, nextCursor } = pageOf(url, attention);
    return Response.json({ attention: page, lastPingId: null, nextCursor });
  }
  if (method === "PATCH" && path === `${ORG}/bot-groups/research`) {
    order = applyGroupMove(order, "research", body);
    return Response.json({ group: order.entries[0]?.group, order });
  }
  if (method === "GET" && path === `${ORG}/bot-order`)
    return Response.json(order);
  // A Bot opens to its main chat: the server's one per person and Bot, started on first open.
  const main = path.match(/\/bots\/([^/]+)\/main-conversation$/);
  if (method === "POST" && main)
    return Response.json({
      conversation: mainChat(decodeURIComponent(main[1] ?? "")),
      created: false,
    });
  const opened = path.match(/\/conversations\/main-([^/]+)$/);
  if (method === "GET" && opened)
    return Response.json(mainChat(decodeURIComponent(opened[1] ?? "")));
  const placed = path.match(/\/bot-order\/bots\/([^/]+)$/);
  if (method === "PUT" && placed) {
    order = applyPlace(
      order,
      decodeURIComponent(placed[1] ?? ""),
      body as PlaceBotInOrderRequest,
    );
    return Response.json(order);
  }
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
