import { QueryClientProvider } from "@tanstack/react-query";
import {
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { Composer } from "@/components/channels/composer/composer";
import { conversationDraftKey } from "@/components/channels/composer/saved-draft";
import { ConversationOptions } from "@/components/main-chat/conversation-options";
import { PlanHeadingButtons } from "@/components/planning/plan-heading";
import {
  useWorkPanelsDrawn,
  WorkLane,
  WorkPanelsToggle,
} from "@/components/planning/work-panels";
import { RedesignFrame } from "@/components/redesign-shell/frame";
import {
  SMALL_SCREEN,
  useMedia,
} from "@/components/redesign-shell/shell-state";
import { type AuthenticatedUser, authKeys } from "@/lib/auth/queries";
import type { AgentChannel } from "@/lib/channels/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { OrganizationsServed } from "./organizations-served";
import { BOT, ENTRIES, GOALS, ROUTINES, SALES } from "./work-panels.data";

/**
 * A Bot's main chat with its work panels, for work-panels-browser.test.ts to bundle and load in a real
 * browser: the real frame (`RedesignFrame`) around the chat's head and body as the conversation's
 * route draws them (its Tasks, Routines and Goals, Show work panels, its options; the chat in
 * `WorkLane`), against a stand-in server that answers each read as the API does and keeps every write
 * it was sent in `window.sent`.
 */
const ORG = { id: "org_acme", slug: "acme", name: "Acme" };
const ORGANIZATIONS = new OrganizationsServed([{ ...ORG, role: "owner" }], {
  canCreate: true,
});
setCurrentOrganization(ORG.id);
queryClient.setQueryDefaults(authKeys.currentUser(), { staleTime: Infinity });
queryClient.setQueryData(authKeys.currentUser(), {
  id: "dana",
  name: "Dana Fresh",
  email: "dana@example.com",
} as AuthenticatedUser);
const sent: string[] = [];
const unanswered: string[] = [];
Object.assign(window, { sent, unanswered });

const MAIN_CHAT = {
  id: "main_growth",
  title: "Chat with Growth Analyst",
  botIds: [BOT.id],
  work: [],
  main: true,
  createdAt: new Date(Date.now() - 86_400_000).toISOString(),
  updatedAt: new Date(Date.now() - 3_600_000).toISOString(),
};

const QUESTIONS = [
  {
    id: "q_budget",
    botId: BOT.id,
    conversationBotId: BOT.id,
    threadId: "thr_budget",
    channelId: null,
    question: "Which budget should the campaign use?",
    createdAt: new Date(Date.now() - 25 * 60_000).toISOString(),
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
  if (method !== "GET") sent.push(`${method} ${path.replace(org, "")}`);
  if (path === "/api/v2/organizations/default/deployment")
    return Response.json({
      generativeUi: true,
      selfHostBanner: false,
      localEvaluation: false,
      edition: "team",
      redesign: true,
      personalOrder: true,
      mainConversations: true,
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
          : [
              { ...BOT, mine: true, systemOwned: false },
              { ...SALES, mine: true, systemOwned: false },
            ],
      nextCursor: null,
    });
  if (method === "GET" && path === `${org}/bot-order`)
    return Response.json({ entries: [] });
  if (method === "GET" && path === `${org}/conversations`)
    return Response.json({ conversations: [], nextCursor: null });
  if (method === "GET" && path === `${org}/people/me/task-list`)
    return Response.json({
      entries: ENTRIES,
      counts: { needsYou: 3, beingHandled: 2, done: 1, now: 0 },
      nextCursor: null,
    });
  if (method === "GET" && path === `${org}/people/me/questions`)
    return Response.json({ questions: QUESTIONS, nextCursor: null });
  if (method === "GET" && path === `${org}/people/me/approvals`)
    return Response.json({ approvals: [], nextCursor: null });
  if (method === "GET" && path === `${org}/routines`)
    return Response.json({ routines: ROUTINES, nextCursor: null });
  if (method === "GET" && path === `${org}/goals`)
    return Response.json({ goals: GOALS, nextCursor: null });
  if (method === "GET" && /\/bots\/[^/]+\/lifecycle$/.test(path))
    return Response.json({
      botId: BOT.id,
      paused: false,
      pausedAt: null,
      notify: "all",
    });
  if (method === "GET" && /\/(routines|goals)\/[^/]+\/runs$/.test(path))
    return Response.json({ runs: [], nextCursor: null });
  if (method === "POST" && /\/routines\/[^/]+\/run$/.test(path))
    return Response.json({ accepted: true, runId: "run_now" }, { status: 202 });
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

const CHANNEL = {
  id: MAIN_CHAT.id,
  name: BOT.name,
  agentIds: [BOT.id],
  threadId: "thread",
  active: true,
  lastMessageAt: null,
  main: true,
} as AgentChannel;

/**
 * The Bot's main chat, as the conversation's route draws it: the head's buttons in its order, and the
 * chat in its lane, on a phone without the panels.
 */
function Chat() {
  const bot = { id: BOT.id, name: BOT.name };
  const phone = useMedia(SMALL_SCREEN);
  const drawn = useWorkPanelsDrawn() && !phone;
  const body = (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="mx-auto flex w-full max-w-[688px] flex-1 flex-col gap-4 overflow-auto px-4 py-6 text-sm">
        <p className="ml-auto max-w-[80%] rounded-lg bg-muted px-3 py-2">
          How did signups do last week?
        </p>
        <p>
          Signups rose 12% week over week, to 1,140. The pricing page drove most
          of the lift, and trial starts from it doubled.
        </p>
      </div>
      <div className="mx-auto w-full max-w-[846px] px-4 pb-4">
        <Composer
          channelId={MAIN_CHAT.id}
          draftKey={conversationDraftKey(MAIN_CHAT.id)}
          onSubmit={async () => {}}
        />
      </div>
    </div>
  );
  return (
    <div className="work-conversation flex min-h-0 flex-1 flex-col">
      <div
        className="@container/conversation-header sticky top-0 flex min-h-12 flex-row items-center justify-between gap-2 px-3 py-2 md:min-h-14 md:px-5"
        data-slot="conversation-header"
        data-work-panels={drawn ? "shown" : undefined}
      >
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <span className="truncate font-medium text-sm">{BOT.name}</span>
        </div>
        <div className="conversation-head-tools flex shrink-0 flex-row items-center gap-1.5">
          <PlanHeadingButtons bot={bot} chat={MAIN_CHAT.id} />
          {phone ? null : <WorkPanelsToggle />}
          <ConversationOptions bot={bot} channel={CHANNEL} />
        </div>
      </div>
      {phone ? (
        body
      ) : (
        <WorkLane bot={bot} chat={MAIN_CHAT.id}>
          {body}
        </WorkLane>
      )}
    </div>
  );
}

const frameRoot = createRootRoute({ component: RedesignFrame });
const frameRouter = createRouter({
  routeTree: frameRoot.addChildren([
    createRoute({
      getParentRoute: () => frameRoot,
      path: "/channel/$channelId",
      component: Chat,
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
