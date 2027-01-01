import { QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { queryClient } from "@/query-client";
import { router } from "@/router";
import { OrganizationsServed } from "./organizations-served";

/**
 * The whole app as main.tsx mounts it, on the real route tree (app/src/routeTree.gen.ts), with the
 * new design on, for connectors-in-settings-browser.test.tsx to bundle and load in a real browser.
 * The server is a stand-in for a company's own OpenBot, the team edition, with Tyler signed in as an
 * admin. What it doesn't answer (the connectors themselves) is the API's plain not found, its path
 * kept in `window.unanswered`: the test is about where the pages are drawn, not what they list.
 */
const ORGANIZATION = "/api/v2/organizations/default";
const unanswered: string[] = [];
(window as unknown as { unanswered: string[] }).unanswered = unanswered;

function problem(status: number, code: string): Response {
  return new Response(JSON.stringify({ status, code, title: code }), {
    status,
    headers: { "content-type": "application/problem+json" },
  });
}

const realFetch = globalThis.fetch;
const ORGANIZATIONS = new OrganizationsServed(
  [
    {
      id: "default",
      slug: "northstar",
      name: "Northstar",
      role: "admin",
    },
  ],
  { canCreate: true },
);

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
  if (path === `${ORGANIZATION}/deployment`)
    return Response.json({
      generativeUi: true,
      selfHostBanner: false,
      localEvaluation: false,
      edition: "team",
      authProviders: [],
      ssoConfigured: false,
      ssoRequired: false,
      hostedSignIn: false,
      redesign: true,
    });
  if (path === `${ORGANIZATION}/people/me`)
    return Response.json({
      person: {
        id: "tyler",
        email: "tyler@example.com",
        name: "Tyler Reed",
        needsName: false,
        image: null,
        role: "admin",
        onboarding: { completedAt: "2026-11-01T00:00:00.000Z", step: 0 },
      },
      openbotVersion: "v1.2.14",
    });
  if (path === "/api/v2/people/me/invitations")
    return Response.json({ invitations: [], nextCursor: null });
  if (method === "GET" && path === `${ORGANIZATION}/bots`)
    return Response.json({ bots: [], nextCursor: null });
  if (method === "GET" && path === `${ORGANIZATION}/conversations`)
    return Response.json({ conversations: [], nextCursor: null });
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
