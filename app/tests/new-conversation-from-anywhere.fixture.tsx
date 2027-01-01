import { QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { queryClient } from "@/query-client";
import { router } from "@/router";
import { OrganizationsServed } from "./organizations-served";

/**
 * The whole app as main.tsx mounts it, on the real route tree (app/src/routeTree.gen.ts), for
 * new-conversation-from-anywhere.test.tsx to bundle and load in a real browser. The server is a
 * stand-in that answers what the frame, the strip's pages and a new conversation read for a person
 * with one Bot; anything else is the API's plain not found, and its path is kept in
 * `window.unanswered` for the test to print.
 */
const ACME = { id: "org_acme", slug: "acme", name: "Acme" };
const ORGANIZATIONS = new OrganizationsServed([{ ...ACME, role: "owner" }], {
  canCreate: true,
});
const ORG = `/api/v2/organizations/${ACME.id}`;
const unanswered: string[] = [];
(window as unknown as { unanswered: string[] }).unanswered = unanswered;

function problem(status: number, code: string): Response {
  return new Response(JSON.stringify({ status, code, title: code }), {
    status,
    headers: { "content-type": "application/problem+json" },
  });
}

/** The person's one Bot, as the API's `Bot` has it. */
const BOT = {
  id: "research",
  name: "Research Bot",
  title: "Finds things out",
  roleDescription: "Finds things out",
  avatarSeed: "research",
  visibility: "private",
  hidden: false,
  pinned: false,
  systemOwned: false,
  endpoint: null,
  hasAuth: false,
  hasCallbackToken: false,
  isolated: false,
  instructions: "",
  canManage: true,
  mine: true,
  assignedToMe: false,
  lastConversationAt: null,
  builtIn: false,
  runsOnOpenBotModel: true,
  keyFromOpenBot: true,
  isolationActive: false,
  isolationOffReason: null,
};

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
  if (path === "/api/v2/organizations/default/deployment")
    return Response.json({
      generativeUi: true,
      selfHostBanner: false,
      localEvaluation: false,
      edition: "team",
    });
  if (path === "/api/v2/people/me/invitations")
    return Response.json({ invitations: [], nextCursor: null });
  if (path === `${ORG}/people/me`)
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
      openbotVersion: "main-20261208-1",
    });
  if (method === "GET" && path === `${ORG}/bots`)
    return Response.json({ bots: [BOT], nextCursor: null });
  if (method === "GET" && path === `${ORG}/bots/${BOT.id}`)
    return Response.json({ bot: BOT });
  if (method === "GET" && path === `${ORG}/conversations`)
    return Response.json({ conversations: [], nextCursor: null });
  if (method === "GET" && path === `${ORG}/members`)
    return Response.json({ members: [], nextCursor: null });
  if (method === "GET" && path === `${ORG}/people/me/bot-attention`)
    return Response.json({ attention: [], lastPingId: null, nextCursor: null });
  if (method === "GET" && path === `${ORG}/skills`)
    return Response.json({ skills: [], nextCursor: null });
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

/*
 * EVERY PAGE'S CODE ARRIVES LATE, as it can in the app's build, where each page's component is its
 * own chunk the router loads before it draws the page (app/vite.config.ts, `autoCodeSplitting`). The
 * test sets how late (`window.slowPageCodeMs`). A route's component says how to load it through
 * `preload`, which the router awaits before it draws the page, exactly as it awaits a chunk: the
 * first time it takes that long, and after that it is there.
 */
const slow = (window as unknown as { slowPageCodeMs?: number }).slowPageCodeMs;
if (slow)
  for (const route of Object.values(router.routesById)) {
    const component = (
      route as { options: { component?: { preload?: () => unknown } } }
    ).options.component;
    if (!component) continue;
    let arrived: Promise<void> | null = null;
    let here = false;
    component.preload = () => {
      if (here) return undefined;
      arrived ??= new Promise<void>((resolve) =>
        setTimeout(() => {
          here = true;
          resolve();
        }, slow),
      );
      return arrived;
    };
  }

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} context={{ queryClient }} />
    </QueryClientProvider>,
  );
