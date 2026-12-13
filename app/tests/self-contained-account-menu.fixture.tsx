import { QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { queryClient } from "@/query-client";
import { router } from "@/router";

/**
 * The whole app as main.tsx mounts it, on the real route tree (app/src/routeTree.gen.ts), for
 * self-contained-account-menu.test.tsx to bundle and load in a real browser. The server is a
 * stand-in for OpenBot on this computer, as OpenBot Desktop runs it: one person, nobody signed in
 * (`localEvaluation`), whose email is the server's stand-in `dev@openbot.local`. The desktop app is
 * the test's `__TAURI_INTERNALS__`. Anything else the server is asked is the API's plain not found,
 * and its path is kept in `window.unanswered` for the test to print.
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
  if (path === `${ORGANIZATION}/deployment`)
    return Response.json({
      generativeUi: true,
      selfHostBanner: false,
      localEvaluation: true,
      edition: "personal",
    });
  if (path === `${ORGANIZATION}/people/me`)
    return Response.json({
      person: {
        id: "dev-local-user",
        email: "dev@openbot.local",
        name: "Sofía",
        needsName: false,
        image: null,
        role: "admin",
        onboarding: { completedAt: "2026-11-01T00:00:00.000Z", step: 0 },
      },
      openbotVersion: "v1.2.8",
    });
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
