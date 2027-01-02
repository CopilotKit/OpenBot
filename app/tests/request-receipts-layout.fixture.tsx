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
import { useRequestDock } from "@/components/channels/requests/request-dock";
import { InboxPage } from "@/components/inbox/inbox-page";
import { TooltipProvider } from "@/components/ui/tooltip";
import type {
  BotRequest,
  BotRequestReceipt,
  TaskListEntry,
} from "@/lib/api/generated/model";
import { deploymentKeys } from "@/lib/deployment/queries";
import { finishAttributes } from "@/lib/finish";
import { inboxKeys } from "@/lib/inbox/queries";
import { applyHint } from "@/lib/live/apply-hints";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { requestKeys } from "@/lib/requests/queries";
import { queryClient } from "@/query-client";
import { Route as InboxFileRoute } from "@/routes/_authed/_app/inbox";

/**
 * Requests that closed somewhere else, as a page of their own for request-receipts-layout.test.tsx to
 * load in a real browser: a Bot's conversation with its decision dock above the message box, and
 * Inbox. The server is this page's own fake, answering as the API does (api/openapi/requests.yaml).
 *
 * The dock starts with three requests open. `window.closeElsewhere()` closes two of them the way the
 * server does when they are answered elsewhere (one allowed on a phone, its outcome corrected later,
 * one answered in Slack), or, with `true`, all three, and says requests changed, as the socket does:
 * they leave the dock, which holds only what still waits.
 * Inbox lists rows whose requests closed: one allowed in Teams that didn't go through, one closed by a
 * standing rule, one still listed as waiting whose request closed when its work was stopped.
 */
setCurrentOrganization("default");
document.documentElement.dataset.redesign = "";

const ORG = "default";
queryClient.setDefaultOptions({ queries: { retry: false } });
queryClient.setQueryData(deploymentKeys.redesign(ORG), true);
queryClient.setQueryData(requestKeys.served(ORG), true);
queryClient.setQueryData(inboxKeys.offers(ORG), {
  inbox: true,
  later: true,
  restore: true,
});

const BOT = { id: "ledger", name: "Ledger", seed: "ledger", finish: null };
const HERE = "conv-ledger";
const ME = "sam";
const NOW = Date.now();
const at = (minutesAgo: number) =>
  new Date(NOW - minutesAgo * 60_000).toISOString();

function request(over: Partial<BotRequest> & { id: string }): BotRequest {
  return {
    version: 1,
    kind: "question",
    state: "open",
    botId: BOT.id,
    askingBotId: BOT.id,
    conversationId: HERE,
    askedFor: ME,
    canAnswer: true,
    answeredIn: "here",
    subject: "",
    message: null,
    options: [],
    raisedAt: at(40),
    updatedAt: at(40),
    expiresAt: null,
    interruptId: null,
    toolCallId: null,
    responseSchema: null,
    source: { kind: "question", id: over.id },
    job: null,
    later: null,
    receipt: null,
    ...over,
  };
}

function closedCopy(
  was: BotRequest,
  receipt: BotRequestReceipt,
  state: BotRequest["state"] = "answered",
): BotRequest {
  return {
    ...was,
    state,
    canAnswer: false,
    options: [],
    updatedAt: receipt.correctedAt ?? receipt.closedAt,
    receipt,
  };
}

const SEND = request({
  id: "a-send",
  kind: "approval",
  subject: "Send the March invoice to Acme",
  message: "Gmail · billing@acme.com",
  allowedDecisions: ["allow_once", "allow_always", "deny"],
  source: { kind: "approval", id: "a-send" },
});
const DRAFTS = request({
  id: "q-drafts",
  subject: "Include draft invoices in the report?",
  options: ["Yes", "No"],
});
const QUARTER = request({
  id: "q-quarter",
  subject: "Which quarter should the report cover?",
  options: ["Q1", "Q2"],
});

let open: BotRequest[] = [SEND, DRAFTS, QUARTER];

const SENT = closedCopy(SEND, {
  closedAt: at(12),
  answeredBy: ME,
  via: "app",
  answer: { decision: "allow_once" },
  version: 1,
  reason: null,
  outcome: "done",
  message: "Gmail sent it after the work was stopped.",
  actionId: "act-send",
  correctedAt: at(3),
});
const ANSWERED = closedCopy(DRAFTS, {
  closedAt: at(6),
  answeredBy: ME,
  via: "slack",
  answer: { response: "Yes" },
  version: 1,
  reason: null,
  outcome: "pending",
  message: null,
});
const QUARTER_ANSWERED = closedCopy(QUARTER, {
  closedAt: at(4),
  answeredBy: "alex",
  via: "teams",
  answer: { response: "Q1" },
  version: 1,
  reason: null,
  outcome: "done",
  message: null,
});

/** Inbox's rows whose requests closed. */
function entry(
  id: string,
  kind: "approval" | "question",
  state: TaskListEntry["state"],
  title: string,
  minutesAgo: number,
): TaskListEntry {
  return {
    id: `${kind}:${id}`,
    kind,
    sourceId: id,
    state,
    speed: "today",
    rank: 0,
    title,
    detail: null,
    ask: kind,
    bots: [
      {
        id: BOT.id,
        name: BOT.name,
        avatarSeed: BOT.seed,
        role: "holder",
      },
    ],
    taskId: null,
    conversationId: HERE,
    link: null,
    sourceApp: null,
    waitingOn: null,
    looksDone: null,
    returnedAt: null,
    raisedAt: at(minutesAgo + 30),
    updatedAt: at(minutesAgo),
    doneAt: state === "done" ? at(minutesAgo) : null,
    pausedRun: null,
    feedback: null,
  } as TaskListEntry;
}

const ENTRIES: TaskListEntry[] = [
  entry(
    "q-stopped",
    "question",
    "needs_you",
    "Which customers should the renewal email go to?",
    8,
  ),
  entry("a-teams", "approval", "done", "Post the Q1 numbers in #finance", 20),
  entry("a-rule", "approval", "done", "Read the March statements", 35),
];

const CLOSED_FOR_INBOX: BotRequest[] = [
  closedCopy(
    request({
      id: "r-stopped",
      subject: "Which customers should the renewal email go to?",
      source: { kind: "question", id: "q-stopped" },
    }),
    {
      closedAt: at(8),
      answeredBy: null,
      via: null,
      version: null,
      reason: "stopped",
      outcome: "unknown",
      message: null,
    },
    "withdrawn",
  ),
  closedCopy(
    request({
      id: "r-teams",
      kind: "approval",
      subject: "Post the Q1 numbers in #finance",
      source: { kind: "approval", id: "a-teams" },
    }),
    {
      closedAt: at(20),
      answeredBy: ME,
      via: "teams",
      answer: { decision: "allow_once" },
      version: 1,
      reason: null,
      outcome: "not_done",
      message: "Slack said the channel is archived.",
    },
  ),
  closedCopy(
    request({
      id: "r-rule",
      kind: "approval",
      subject: "Read the March statements",
      source: { kind: "approval", id: "a-rule" },
    }),
    {
      closedAt: at(35),
      answeredBy: null,
      via: "rule",
      answer: { decision: "allow_always" },
      version: 1,
      reason: null,
      outcome: "done",
      message: null,
    },
  ),
];

let closed: BotRequest[] = [...CLOSED_FOR_INBOX];

declare global {
  interface Window {
    closeElsewhere: (all?: boolean) => void;
  }
}

window.closeElsewhere = (all = false) => {
  open = all ? [] : [QUARTER];
  closed = [
    ...(all ? [QUARTER_ANSWERED] : []),
    ANSWERED,
    SENT,
    ...CLOSED_FOR_INBOX,
  ];
  applyHint(queryClient, { changed: ["requests"] });
};

const API = `/api/v2/organizations/${ORG}`;
const realFetch = window.fetch.bind(window);
window.fetch = (async (
  input: Parameters<typeof fetch>[0],
  init?: RequestInit,
) => {
  const url = new URL(
    typeof input === "string"
      ? input
      : input instanceof URL
        ? input.href
        : input.url,
    location.origin,
  );
  if (url.origin !== location.origin) return realFetch(input, init);
  const path = url.pathname;
  if (path === `${API}/people/me/requests`) {
    const requests = url.searchParams.get("state") === "closed" ? closed : open;
    return Response.json({
      requests,
      counts: { open: open.length, later: 0 },
      nextCursor: null,
    });
  }
  if (path.startsWith(`${API}/people/me/requests/`)) {
    const id = decodeURIComponent(path.split("/").pop() ?? "");
    const found = [...open, ...closed].find((one) => one.id === id);
    return found
      ? Response.json(found)
      : Response.json({ detail: "Not found." }, { status: 404 });
  }
  if (path === `${API}/people/me/task-list`)
    return Response.json({
      entries: ENTRIES,
      counts: { needsYou: 1, beingHandled: 0, done: 2, now: 0 },
      unavailable: [],
      day: null,
      nextCursor: null,
    });
  if (path === `${API}/bots`)
    return Response.json({
      bots: [{ id: BOT.id, name: BOT.name }],
      nextCursor: null,
    });
  return Response.json({ detail: "Not found." }, { status: 404 });
}) as typeof fetch;

function Conversation() {
  const dock = useRequestDock({
    conversationId: HERE,
    botId: BOT.id,
    botName: BOT.name,
    savedFinishOf: () => null,
    active: true,
    onReplyMessage: async () => undefined,
  });
  return (
    <div
      className="flex h-svh flex-col bg-background text-foreground"
      data-slot="conversation"
      {...finishAttributes(BOT.seed, BOT.finish)}
    >
      <section
        aria-label={`Chat with ${BOT.name}`}
        className="min-h-0 flex-1"
      />
      <div className="mx-auto w-full max-w-[896px] px-3 pb-3">
        {dock.dock}
        <div
          className="h-[54px] rounded-composer border border-border"
          data-slot="composer-stand-in"
        />
      </div>
    </div>
  );
}

function Inbox() {
  const { tab } = inboxRoute.useSearch();
  return (
    <div className="h-svh bg-background text-foreground">
      <InboxPage tab={tab ?? "review"} />
    </div>
  );
}

const rootRoute = createRootRoute({ component: () => <Outlet /> });
const inboxRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/inbox",
  validateSearch: InboxFileRoute.options.validateSearch,
  search: InboxFileRoute.options.search,
  component: Inbox,
});
const router = createRouter({
  history: createBrowserHistory(),
  routeTree: rootRoute.addChildren([
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/channel/$channelId",
      component: Conversation,
    }),
    inboxRoute,
  ]),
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
