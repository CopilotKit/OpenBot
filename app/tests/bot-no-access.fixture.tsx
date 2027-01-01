import { QueryClientProvider } from "@tanstack/react-query";
import {
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { RouteError } from "@/components/layout/route-error";
import { RedesignFrame } from "@/components/redesign-shell/frame";
import { ClientError } from "@/lib/client";
import { queryClient } from "@/query-client";
import { router } from "@/router";

/**
 * The new design's denied state, for bot-no-access.test.tsx to bundle and load in a real browser.
 *
 * `?frame=app` mounts the whole app as main.tsx does, on the real route tree, against a stand-in
 * server whose deployment offers the new design (or doesn't, with `&redesign=0`). The server refuses
 * this person, as OpenBot's API refuses one (403 `PERMISSION_DENIED`, a problem with a sentence),
 * the read of: the Bot `bot_locked`, the conversation `chan_locked`, the routines list, the Inbox
 * item `item_locked` and the artifact `art_locked`. `?frame=refused` mounts the real frame around a
 * page whose read throws that refusal, drawn by the app's own error screen (`RouteError`).
 */
const params = new URLSearchParams(location.search);
const redesign = params.get("redesign") !== "0";
const ORG = { id: "org_acme", slug: "acme", name: "Acme" };
const O = `/api/v2/organizations/${ORG.id}`;
const unanswered: string[] = [];
(window as unknown as { unanswered: string[] }).unanswered = unanswered;

const REFUSAL = {
  type: "https://open.bot/errors/permission-denied",
  title: "Permission denied.",
  status: 403,
  detail: "Permission denied.",
  code: "PERMISSION_DENIED",
  category: "permission",
  retryable: false,
};

function problem(status: number, code: string): Response {
  return new Response(JSON.stringify({ status, code, title: code }), {
    status,
    headers: { "content-type": "application/problem+json" },
  });
}

function refused(): Response {
  return new Response(JSON.stringify(REFUSAL), {
    status: 403,
    headers: { "content-type": "application/problem+json" },
  });
}

/** The reads this person may not make, by method and path. */
const LOCKED = new Set([
  `GET ${O}/bots/bot_locked`,
  `GET ${O}/conversations/chan_locked`,
  `GET ${O}/routines`,
  `GET ${O}/check-in-items/item_locked`,
  `GET ${O}/artifacts/art_locked`,
]);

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
  if (LOCKED.has(`${method} ${path}`)) return refused();
  if (path === "/api/v2/organizations/default/deployment")
    return Response.json({
      generativeUi: true,
      selfHostBanner: false,
      localEvaluation: false,
      edition: "team",
      ...(redesign ? { redesign: true, personalOrder: true } : {}),
    });
  if (path === "/api/v2/people/me/organizations")
    return Response.json({
      organizations: [{ ...ORG, role: "member", active: true }],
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
        role: "member",
        onboarding: null,
      },
      openbotVersion: "main-20261231-1",
    });
  if (method === "GET" && path === `${O}/people/me/preferences`)
    return Response.json({
      messageListEmphasis: "thread",
      selfHostBannerDismissed: false,
      dismissedNotices: [],
      narration: null,
      skin: "openbot",
      proactive: "on",
      modelPicker: null,
    });
  if (method === "GET" && path === `${O}/bots`)
    return Response.json({ bots: [], nextCursor: null });
  if (method === "GET" && path === `${O}/bot-order`)
    return Response.json({ entries: [] });
  if (method === "GET" && path === `${O}/conversations`)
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

/** A page whose read the server refused, thrown as the app's client throws it. */
function Refused(): never {
  throw new ClientError(
    REFUSAL.detail,
    403,
    REFUSAL.code,
    REFUSAL as unknown as Record<string, unknown>,
  );
}

const frameRoot = createRootRoute({ component: RedesignFrame });
const frameRouter = createRouter({
  defaultErrorComponent: RouteError,
  routeTree: frameRoot.addChildren([
    createRoute({
      getParentRoute: () => frameRoot,
      path: "/",
      component: Refused,
    }),
  ]),
});

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      {params.get("frame") === "refused" ? (
        <RouterProvider router={frameRouter as never} />
      ) : (
        <RouterProvider router={router} context={{ queryClient }} />
      )}
    </QueryClientProvider>,
  );
