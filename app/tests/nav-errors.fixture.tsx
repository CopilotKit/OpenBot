import { QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { getGetBotResponseMock } from "@/lib/api/generated/bots/bots.msw";
import { queryClient } from "@/query-client";
import { router } from "@/router";
import {
  createArtifactsServer,
  DANA,
  ORGANIZATION_PATH,
  seedArtifacts,
} from "./artifacts-api";

/**
 * The whole app, as main.tsx mounts it, on the real route tree, for nav-errors-browser.test.tsx:
 * against a stand-in server on the new design whose every answer comes `?slow=<ms>` late, the way a
 * loaded server answers. It answers what the app asks of an account with one Bot, its main chat and
 * a subthread, and makes a Bot when asked, as the server does.
 *
 * What the app asked and the stand-in doesn't serve is kept in `window.unanswered` (answered 404, as
 * a server without that part would), and every answer of 400 or more it gave to what it does serve in
 * `window.refused`: those are the server refusing the app, as the 409 on staging was.
 *
 * `?design=old` draws today's design, outside the new design's frame. Artifacts are the spec-checked
 * artifacts server's (artifacts-api.ts), its seeded ones.
 */
const params = new URLSearchParams(location.search);
const slow = Number(params.get("slow") ?? "0");
const newDesign = params.get("design") !== "old";
const artifacts = createArtifactsServer({
  me: DANA,
  artifacts: seedArtifacts(),
});
const ORG = { id: "org_acme", slug: "acme", name: "Acme" };
const O = `/api/v2/organizations/${ORG.id}`;

const bot = (id: string, name: string) => ({
  ...getGetBotResponseMock().bot,
  id,
  name,
  avatarSeed: id,
  finish: null,
  mine: true,
  canManage: true,
  systemOwned: false,
  hidden: false,
  visibility: "private" as const,
});
const BOTS = [bot("ledger", "Ledger")];
type Chat = {
  id: string;
  name: string;
  botIds: string[];
  main?: boolean;
  [more: string]: unknown;
};
const chat = (
  id: string,
  botId: string,
  name: string,
  more: Record<string, unknown> = {},
): Chat => ({
  id,
  name,
  botIds: [botId],
  threadId: `thread-${id}`,
  active: true,
  lastMessageAt: "2026-12-30T10:00:00.000Z",
  lastMessage: null,
  work: [],
  ...more,
});
const CONVERSATIONS = [
  chat("main-ledger", "ledger", "Ledger", { main: true }),
  chat("sub-ledger", "ledger", "Quarter close checklist", {
    originConversationId: "main-ledger",
  }),
];

const seen = window as unknown as {
  unanswered: string[];
  refused: string[];
  writes: string[];
  inFlight: number;
};
/** Requests asked and not yet answered. */
seen.inFlight = 0;
seen.unanswered = [];
seen.refused = [];
/** Every write the app sent, with its Idempotency-Key: one navigation sends each write once. */
seen.writes = [];

function problem(status: number, code: string): Response {
  return new Response(JSON.stringify({ status, code, title: code }), {
    status,
    headers: { "content-type": "application/problem+json" },
  });
}

const later = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

const realFetch = globalThis.fetch;
globalThis.fetch = Object.assign(
  async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(
      input instanceof Request ? input.url : String(input),
      location.origin,
    );
    const method = (
      init?.method ?? (input instanceof Request ? input.method : "GET")
    ).toUpperCase();
    if (method !== "GET" && !url.pathname.endsWith("/app-errors")) {
      const key = new Headers(
        init?.headers ?? (input instanceof Request ? input.headers : undefined),
      ).get("idempotency-key");
      seen.writes.push(`${method} ${url.pathname} ${key ?? "(no key)"}`);
    }
    // As fetch does, a request whose signal aborted rejects with the signal's reason (here, once
    // its slow answer is due: the app's own wait gives up on it at once).
    const signal =
      init?.signal ?? (input instanceof Request ? input.signal : undefined);
    seen.inFlight += 1;
    try {
      if (slow > 0) await later(slow);
      signal?.throwIfAborted();
    } finally {
      seen.inFlight -= 1;
    }
    const answered = await answer(method, url, init);
    if (answered.status >= 400 && answered.headers.get("x-unserved") === null)
      seen.refused.push(`${answered.status} ${method} ${url.pathname}`);
    return answered;
  },
  { preconnect: realFetch.preconnect },
);

async function answer(
  method: string,
  url: URL,
  init?: RequestInit,
): Promise<Response> {
  const path = url.pathname;
  if (
    path === "/api/v2/organizations/default/deployment" ||
    path === `${O}/deployment`
  )
    return Response.json({
      generativeUi: true,
      selfHostBanner: false,
      localEvaluation: false,
      edition: "team",
      redesign: newDesign,
      personalOrder: newDesign,
      mainConversations: newDesign,
    });
  // Artifacts, from the artifacts server, which serves one organization under its own path.
  if (path.startsWith(`${O}/artifacts`)) {
    const served = new URL(url);
    served.pathname = ORGANIZATION_PATH + path.slice(O.length);
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((value, key) => {
      headers[key] = value;
    });
    const text = typeof init?.body === "string" ? init.body : undefined;
    const given = artifacts.answer(
      method,
      served,
      headers,
      text ? JSON.parse(text) : undefined,
    );
    if (given)
      return new Response(
        given.text ??
          (given.json === undefined ? null : JSON.stringify(given.json)),
        {
          status: given.status,
          headers: {
            ...(given.text === undefined
              ? { "content-type": "application/json" }
              : {}),
            ...given.headers,
          },
        },
      );
  }
  if (path === "/api/v2/people/me/organizations")
    return Response.json({
      organizations: [{ ...ORG, role: "owner", active: true }],
      canCreate: true,
      nextCursor: null,
    });
  if (path === "/api/v2/people/me/invitations")
    return Response.json({ invitations: [], nextCursor: null });
  if (path === `${O}/people/me`)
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
      openbotVersion: "main-20270101-1",
    });
  if (method === "GET" && path === `${O}/bots`)
    return Response.json({ bots: BOTS, nextCursor: null });
  if (method === "POST" && path === `${O}/bots`) {
    const asked = JSON.parse(String(init?.body ?? "{}")) as { name?: string };
    const made = bot(`bot-${BOTS.length + 1}`, asked.name ?? "New Bot");
    BOTS.push(made);
    return Response.json({ bot: made }, { status: 201 });
  }
  const oneBot = BOTS.find((one) => path === `${O}/bots/${one.id}`);
  if (method === "GET" && oneBot) return Response.json({ bot: oneBot });
  // A Bot's main chat, made the first time it is opened, as the server makes it.
  const mainOf = path.match(
    new RegExp(`^${O}/bots/([^/]+)/main-conversation$`),
  );
  if (mainOf) {
    let main = CONVERSATIONS.find(
      (one) => one.main === true && one.botIds[0] === mainOf[1],
    );
    const created = !main;
    if (!main) {
      main = chat(`main-${mainOf[1]}`, mainOf[1], "New chat", {
        main: true,
        lastMessageAt: null,
      });
      CONVERSATIONS.push(main);
    }
    return Response.json({ conversation: main, created });
  }
  if (method === "GET" && path === `${O}/bot-order`)
    return Response.json({ entries: [] });
  if (method === "GET" && path === `${O}/conversations`)
    return Response.json({ conversations: CONVERSATIONS, nextCursor: null });
  const conversation = CONVERSATIONS.find(
    (one) => path === `${O}/conversations/${one.id}`,
  );
  if (method === "GET" && conversation) return Response.json({ conversation });
  const messagesOf = CONVERSATIONS.find(
    (one) => path === `${O}/conversations/${one.id}/messages`,
  );
  if (method === "GET" && messagesOf)
    return Response.json({ messages: [], nextCursor: null });
  // Nothing has run in any of them: no run going, and no last run.
  const statusOf = CONVERSATIONS.find(
    (one) => path === `${O}/conversations/${one.id}/run-status`,
  );
  if (method === "GET" && statusOf)
    return Response.json({ runId: null, lastRun: null });
  if (method === "POST" && path === `${O}/app-errors`) return Response.json({});
  // The conversation runtime, as the server answers: the Bots it runs, and nothing to join.
  if (method === "GET" && path === "/api/copilotkit/info")
    return Response.json({
      version: "fixture",
      agents: Object.fromEntries(
        BOTS.map((one) => [
          one.id,
          { description: one.name, capabilities: {} },
        ]),
      ),
      mode: "sse",
      telemetryDisabled: true,
    });
  // A join of a conversation nothing has run in: its history, empty, as the runtime streams it.
  if (
    method === "POST" &&
    path.startsWith("/api/copilotkit/") &&
    path.endsWith("/connect")
  ) {
    const asked = JSON.parse(String(init?.body ?? "{}")) as {
      threadId?: string;
    };
    const threadId = asked.threadId ?? "thread";
    const events = [
      { type: "RUN_STARTED", threadId, runId: "history" },
      { type: "MESSAGES_SNAPSHOT", messages: [] },
      { type: "RUN_FINISHED", threadId, runId: "history" },
    ];
    return new Response(
      events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""),
      { headers: { "content-type": "text/event-stream" } },
    );
  }
  seen.unanswered.push(`${method} ${path}`);
  const unserved = problem(404, "NOT_FOUND");
  unserved.headers.set("x-unserved", "1");
  return unserved;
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

// The test moves between pages as a link does: through the app's own router.
(window as unknown as { router: typeof router }).router = router;

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} context={{ queryClient }} />
    </QueryClientProvider>,
  );
