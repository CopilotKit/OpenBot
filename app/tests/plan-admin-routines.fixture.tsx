import { QueryClientProvider } from "@tanstack/react-query";
import {
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { usePlanPanel } from "@/components/planning/openers";
import { RedesignFrame } from "@/components/redesign-shell/frame";
import { getGetBotRoutineResponseMock } from "@/lib/api/generated/bot-routine-drafts/bot-routine-drafts.msw";
import {
  getListBotRoutineOrTriggerRunsResponseMock,
  getListBotRoutinesAndTriggersResponseMock,
} from "@/lib/api/generated/bot-routines-and-triggers/bot-routines-and-triggers.msw";
import { queryClient } from "@/query-client";
import { OrganizationsServed } from "./organizations-served";

/**
 * Bot Admin's Routines & triggers and a goal's Starts in the plan panel, for
 * plan-admin-routines-browser.test.tsx to bundle and load in a real browser: the real frame around a
 * page whose buttons open the Bot's Routines and Goals as the chat's heading does, against a stand-in
 * server that answers each read as the API does (the spec's own examples for the Bot's routines and
 * triggers) and keeps every write it was sent in `window.sent`.
 */
const ORG = { id: "org_acme", slug: "acme", name: "Acme" };
const ORGANIZATIONS = new OrganizationsServed([{ ...ORG, role: "owner" }], {
  canCreate: true,
});
const BOT = { id: "sales-desk", name: "Sales desk", avatarSeed: "sales-seed" };
const sent: string[] = [];
const unanswered: string[] = [];
Object.assign(window, { sent, unanswered });

const ago = (minutes: number) =>
  new Date(Date.now() - minutes * 60_000).toISOString();

const GOAL = {
  id: "goal_queue",
  botId: BOT.id,
  conversationId: "conv_goal",
  threadId: "thr_goal",
  title: "Keep the deal desk queue under five",
  instruction: "Work the deal desk queue down whenever a request comes in.",
  successCriteria: "Fewer than five open requests.",
  status: "active",
  progress: "Three open requests",
  lastResult: null,
  running: false,
  subscriptions: [
    // Named wrong: no connector sends an event by this name, so it never starts the goal.
    { source: "connector", eventType: "gmail.new_message" },
    { source: "connector", eventType: "GMAIL_NEW_GMAIL_MESSAGE" },
  ],
  recurring: true,
  endsWhenMet: false,
  createdAt: ago(30_000),
  updatedAt: ago(60),
  completedAt: null,
};

const trigger = (over: Record<string, unknown> & { id: string }) => ({
  goalId: GOAL.id,
  hasSecret: true,
  enabled: true,
  path: `/api/events/triggers/${over.id}`,
  url: `https://openbot.acme.example/api/events/triggers/${over.id}`,
  address: null,
  createdAt: ago(20_000),
  updatedAt: ago(20_000),
  ...over,
});

const TRIGGERS = [
  trigger({
    id: "trg_webhook",
    kind: "webhook",
    config: { kind: "webhook", filter: { eventTypes: ["deal.updated"] } },
  }),
  trigger({
    id: "trg_github",
    kind: "github",
    enabled: false,
    config: {
      kind: "github",
      filter: { eventTypes: ["pull_request"] },
      repository: "acme/deal-desk",
    },
  }),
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
  if (method !== "GET") {
    const body = typeof init?.body === "string" ? init.body : "";
    sent.push(`${method} ${path.replace(org, "")} ${body}`.trim());
  }
  if (/\/api\/v2\/organizations\/[^/]+\/deployment$/.test(path))
    return Response.json({
      generativeUi: true,
      selfHostBanner: false,
      localEvaluation: false,
      edition: "team",
      redesign: true,
      botAdmin: true,
      personalOrder: true,
      triggerSamples: true,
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
      bots:
        url.searchParams.get("hidden") === "true"
          ? []
          : [{ ...BOT, mine: true, systemOwned: false, canManage: true }],
      nextCursor: null,
    });
  if (method === "GET" && path === `${org}/bots/${BOT.id}`)
    return Response.json({
      bot: {
        ...BOT,
        title: "Deal desk",
        roleDescription: "Works the deal desk.",
        visibility: "org",
        hidden: false,
        pinned: false,
        systemOwned: false,
        endpoint: null,
        hasAuth: false,
        hasCallbackToken: false,
        isolated: false,
        framework: "OpenBot",
        canManage: true,
        mine: true,
        assignedToMe: false,
        builtIn: false,
        runsOnOpenBotModel: true,
        keyFromOpenBot: false,
        isolationActive: false,
        isolationOffReason: null,
      },
    });
  if (method === "GET" && path === `${org}/bot-order`)
    return Response.json({ entries: [] });
  if (method === "GET" && path === `${org}/conversations`)
    return Response.json({ conversations: [], nextCursor: null });
  if (method === "GET" && path === `${org}/routines`)
    return Response.json({ routines: [], nextCursor: null });
  if (method === "GET" && path === `${org}/goals`)
    return Response.json({ goals: [GOAL], nextCursor: null });
  if (method === "GET" && path === `${org}/goals/${GOAL.id}/triggers`)
    return Response.json({ triggers: TRIGGERS, nextCursor: null });
  if (method === "GET" && path === `${org}/goals/${GOAL.id}/runs`)
    return Response.json({ runs: [], nextCursor: null });
  if (
    method === "GET" &&
    path === `${org}/bots/${BOT.id}/routines-and-triggers`
  )
    return Response.json(getListBotRoutinesAndTriggersResponseMock());
  if (
    method === "GET" &&
    /\/routines-and-triggers\/[^/]+\/[^/]+\/runs$/.test(path)
  )
    return Response.json(getListBotRoutineOrTriggerRunsResponseMock());
  // getBotRoutine: a routine's own details, its Posts in and Only if.
  if (
    method === "GET" &&
    new RegExp(`^${org}/bots/${BOT.id}/routines/[^/]+$`).test(path)
  ) {
    const routine = getGetBotRoutineResponseMock().routine;
    const id = path.slice(path.lastIndexOf("/") + 1);
    return Response.json({
      routine: { ...routine, item: { ...routine.item, id } },
    });
  }
  if (method === "POST" && /\/(pause|resume|enable|disable)$/.test(path))
    return Response.json({});
  // Edit trigger's Save and Add trigger: the trigger as saved, with what was sent.
  const saved = (id: string, body: string) => {
    const was: Record<string, unknown> =
      TRIGGERS.find((one) => one.id === id) ?? TRIGGERS[0] ?? {};
    const { config } = JSON.parse(body || "{}") as {
      config?: { kind?: string };
    };
    return {
      ...was,
      id,
      kind: config?.kind ?? was.kind,
      config: config ?? was.config,
    };
  };
  const body = typeof init?.body === "string" ? init.body : "";
  const patched = new RegExp(`^${org}/goals/${GOAL.id}/triggers/([^/]+)$`).exec(
    path,
  );
  if (method === "PATCH" && patched?.[1])
    return Response.json({ trigger: saved(patched[1], body) });
  if (method === "POST" && path === `${org}/goals/${GOAL.id}/triggers`)
    return Response.json(
      { trigger: saved("trg_new", body), secret: "whsec_new_key" },
      { status: 201 },
    );
  if (method === "POST" && /\/triggers\/[^/]+\/sample$/.test(path))
    return Response.json(
      { eventId: "evt_sample", duplicate: false, runIds: ["run_sample"] },
      { status: 202 },
    );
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

/** The conversation's heading, as far as the plan panel goes: its Routines and Goals. */
function Page() {
  const plan = usePlanPanel();
  const bot = { id: BOT.id, name: BOT.name };
  return (
    <main className="p-16">
      <button
        id="open-routines"
        onClick={() => plan.openRoutines(bot, { chat: "conv_home" })}
        type="button"
      >
        Routines
      </button>
      <button
        id="open-goals"
        onClick={() => plan.openGoals(bot, { chat: "conv_home" })}
        type="button"
      >
        Goals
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
