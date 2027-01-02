import { QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { getGetBotResponseMock } from "@/lib/api/generated/bots/bots.msw";
import type { VoiceSession } from "@/lib/api/generated/model";
import { queryClient } from "@/query-client";
import { router } from "@/router";
import {
  createArtifactsServer,
  DANA,
  ORGANIZATION_PATH,
  seedArtifacts,
} from "./artifacts-api";
import {
  MY_ORGANIZATIONS_PATH,
  OrganizationsServed,
} from "./organizations-served";
import { budgetArtifact, PREVIOUS_CALL } from "./stand-in-agent-words";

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
 * artifacts server's (artifacts-api.ts), its seeded ones and the one the stand-in agent makes.
 *
 * A BOT CONNECTED OVER PLAIN AG-UI RUNS AS THE SERVER RUNS ONE: a run the app asks of the runtime is
 * sent, as it came, to the address the Bot was made with, and its stream of events is the answer.
 * The seeded Bot runs on `?agent=<address>`; a Bot made with an address runs on that one, and the
 * connection test sends the server's own probe there first. What is at the address is the test's
 * (stand-in-agent.ts, a stock AG-UI agent). The page can't reach another origin, so the request goes
 * to `/stand-in-agent` with the address in `x-agent-address`, and the test carries it there.
 */
const params = new URLSearchParams(location.search);
const slow = Number(params.get("slow") ?? "0");
const newDesign = params.get("design") !== "old";
const agentAddress = params.get("agent");
const artifacts = createArtifactsServer({
  me: DANA,
  artifacts: [...seedArtifacts(), budgetArtifact("main-ledger")],
});
/*
 * Who is signed in, and where: Dana in Acme unless `?person=` or `?org=` names another, so a test can
 * open the same browser as somebody else, or in another organization, as a shared computer or a
 * switch elsewhere would.
 */
const orgId = params.get("org") ?? "org_acme";
const ORG = { id: orgId, slug: orgId.replace(/^org_/, ""), name: "Acme" };
const personId = params.get("person") ?? "dana";
/** Signed out here (`POST /api/auth/sign-out`): OpenBot says nobody is signed in from then on. */
let signedOut = false;
/** The one organization the person is in, as the server lists it (organizations-served.ts). */
const ORGANIZATIONS = new OrganizationsServed([{ ...ORG, role: "owner" }], {
  canCreate: true,
});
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
/** Where each Bot connected over AG-UI runs: the address it was made with. */
const ENDPOINTS = new Map<string, string>(
  agentAddress ? [["ledger", agentAddress]] : [],
);

/** A request to the agent at `address`, carried there by the test (`/stand-in-agent`). */
function toAgent(address: string, body: string): Promise<Response> {
  return realFetch("/stand-in-agent", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "text/event-stream",
      "x-agent-address": address,
    },
    body,
  });
}

/**
 * A fresh id. Not `crypto.randomUUID`: the page is served from http://openbot.test, which is not a
 * secure context, and there the browser has no randomUUID.
 */
function freshId(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

/**
 * The server's connection test (testBotConnection), as the server makes it: its own short run sent
 * to the address (the backend's `agentProbe`), and the AG-UI event types that came back.
 */
async function testConnection(address: string): Promise<Response> {
  const probe = {
    threadId: `openbot-connection-test-${freshId()}`,
    runId: `openbot-connection-test-${freshId()}`,
    messages: [
      {
        id: freshId(),
        role: "user",
        content:
          "This is an automated connection test from OpenBot. Reply with one short word.",
      },
    ],
    tools: [],
    context: [],
    state: {},
    forwardedProps: {},
  };
  const failed = (reason: string) =>
    Response.json({ ok: false, events: [], reason });
  const answered = await toAgent(address, JSON.stringify(probe)).catch(
    () => null,
  );
  if (!answered) return failed("This server could not reach that address.");
  if (!answered.ok)
    return failed(
      `The agent answered ${answered.status}. An AG-UI endpoint answers a POST with a stream of events.`,
    );
  const events = (await answered.text())
    .split("\n")
    .filter((line) => line.startsWith("data:"))
    .map((line) => (JSON.parse(line.slice(5)) as { type?: string }).type)
    .filter((type): type is string => typeof type === "string");
  if (events.length === 0)
    return failed("The address answered, but not with AG-UI events.");
  return Response.json({ ok: true, events, reason: null });
}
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
  held: number;
  releaseHeld: () => void;
  deploymentRefused: number;
  answerDeployment: () => void;
};
/*
 * `?deployment=503`: THE DEPLOYMENT READ ANSWERS 503 until the test lets it answer
 * (`window.answerDeployment()`), as the end-to-end run on staging build 311 had it: a plain 503, no
 * sentence of OpenBot's and no Retry-After, as a proxy in front of a server that is down answers.
 * `window.deploymentRefused` counts the refusals, so a test sees the app ask again.
 */
let deploymentDown = params.get("deployment") === "503";
seen.deploymentRefused = 0;
seen.answerDeployment = () => {
  deploymentDown = false;
};
/*
 * `?hold=1`: EVERY /api/ ANSWER IS HELD UNTIL THE TEST LETS THEM GO (`window.releaseHeld()`), as the
 * end-to-end run on staging holds them for 5 s: what the page draws while it knows nothing is on
 * screen for as long as the test looks. `window.held` counts the requests held so far.
 */
const holding = params.get("hold");
let letGo: () => void = () => {};
const released = new Promise<void>((resolve) => {
  letGo = resolve;
});
seen.held = 0;
seen.releaseHeld = () => letGo();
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
      if (
        (holding === "1" && url.pathname.startsWith("/api/")) ||
        (holding === "design" && url.pathname === `${O}/deployment`)
      ) {
        seen.held += 1;
        await released;
      }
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
  const listed = ORGANIZATIONS.answer(url, { method });
  // Better Auth's sign-out, as the server answers it; from then on every signed-in read is refused.
  if (method === "POST" && path === "/api/auth/sign-out") {
    signedOut = true;
    return Response.json({ success: true });
  }
  if (signedOut && (path === MY_ORGANIZATIONS_PATH || path.startsWith(O)))
    return problem(401, "UNAUTHORIZED");
  if (listed) return Response.json(listed);
  if (
    path === "/api/v2/organizations/default/deployment" ||
    path === `${O}/deployment`
  ) {
    if (deploymentDown) {
      seen.deploymentRefused += 1;
      return new Response("Service Unavailable", {
        status: 503,
        headers: { "content-type": "text/plain", "x-unserved": "down" },
      });
    }
    return Response.json({
      generativeUi: true,
      selfHostBanner: false,
      localEvaluation: false,
      edition: "team",
      redesign: newDesign,
      personalOrder: newDesign,
      mainConversations: newDesign,
    });
  }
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
  if (path === "/api/v2/people/me/invitations")
    return Response.json({ invitations: [], nextCursor: null });
  if (path === `${O}/people/me`)
    return Response.json({
      person: {
        id: personId,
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
  if (method === "POST" && path === `${O}/bots/test-connection`) {
    const asked = JSON.parse(String(init?.body ?? "{}")) as {
      endpoint?: string;
    };
    return testConnection(asked.endpoint ?? "");
  }
  if (method === "POST" && path === `${O}/bots`) {
    const asked = JSON.parse(String(init?.body ?? "{}")) as {
      name?: string;
      endpoint?: string;
      harness?: string;
    };
    const connected = Boolean(asked.endpoint);
    const made = {
      ...bot(`bot-${BOTS.length + 1}`, asked.name ?? "New Bot"),
      // Made with an address: an agent connected over AG-UI, which runs there and not on a model.
      endpoint: connected ? (asked.endpoint ?? null) : null,
      builtIn: !connected,
      runsOnOpenBotModel: !connected,
      ...(asked.harness ? { framework: asked.harness } : {}),
    };
    if (asked.endpoint) ENDPOINTS.set(made.id, asked.endpoint);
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
  // The runtime reads the same empty history as the conversation and its join.
  // The turns sent here come through the live stream.
  if (
    method === "GET" &&
    CONVERSATIONS.some(
      (one) => path === `/api/copilotkit/threads/${one.threadId}/messages`,
    )
  )
    return Response.json({ messages: [] });
  const callsOf = CONVERSATIONS.find(
    (one) => path === `${O}/conversations/${one.id}/voice-sessions`,
  );
  if (method === "GET" && callsOf) {
    const sessions: VoiceSession[] = [];
    if (callsOf.id === "main-ledger" && params.get("called") === "1")
      sessions.push({
        id: "trip-call",
        conversationId: callsOf.id,
        anchorMessageId: null,
        startedAt: "2026-12-30T09:59:00.000Z",
        endedAt: "2026-12-30T10:00:00.000Z",
        durationSeconds: 60,
        transcript: [{ id: "question", role: "user", text: PREVIOUS_CALL }],
        summary: PREVIOUS_CALL,
        summaryStatus: "ready",
      });
    return Response.json({ sessions, nextCursor: null });
  }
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
  // A run of a Bot connected over AG-UI: its input, as it came, to the Bot's address.
  const runOf = path.match(/^\/api\/copilotkit\/agent\/([^/]+)\/run$/);
  const endpoint = runOf ? ENDPOINTS.get(decodeURIComponent(runOf[1])) : null;
  if (method === "POST" && endpoint)
    return toAgent(endpoint, String(init?.body ?? "{}"));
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
