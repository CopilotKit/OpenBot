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
import { noteLeftOrganization } from "@/lib/organizations/left";
import { queryClient } from "@/query-client";
import { router } from "@/router";
import { answerNewDesignReads } from "./new-design-api";
import { OrganizationsServed } from "./organizations-served";

/**
 * The new design's whole-page states and banner strip, for edges-frame-states.test.tsx to bundle
 * and load in a real browser.
 *
 * `?frame=app` mounts the whole app as main.tsx does, on the real route tree, against a stand-in
 * server whose deployment offers the new design, or doesn't with `&redesign=0`. `&banners=1` has two
 * banners up: the server offers help self-hosting (which this person never closed), and the person
 * has just been moved out of an organization. `?frame=error` mounts the real frame around a page
 * that throws, drawn by the app's own error screen (`RouteError`).
 */
const params = new URLSearchParams(location.search);
const redesign = params.get("redesign") !== "0";
const banners = params.get("banners") === "1";
const ORG = { id: "org_acme", slug: "acme", name: "Acme" };
const ORGANIZATIONS = new OrganizationsServed([{ ...ORG, role: "owner" }], {
  canCreate: true,
});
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
  const listed = ORGANIZATIONS.answer(input, init);
  if (listed) return Response.json(listed);
  if (
    path === "/api/v2/organizations/default/deployment" ||
    path === `/api/v2/organizations/${ORG.id}/deployment`
  )
    return Response.json({
      generativeUi: true,
      selfHostBanner: banners,
      localEvaluation: false,
      edition: "team",
      ...(redesign ? { redesign: true, personalOrder: true } : {}),
    });
  const frame = answerNewDesignReads(url, redesign, ORG.id);
  if (frame) return frame;
  if (path === "/api/v2/people/me/invitations")
    return Response.json({ invitations: [], nextCursor: null });
  if (path === `/api/v2/organizations/${ORG.id}/people/me`)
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
  if (
    method === "GET" &&
    path === `/api/v2/organizations/${ORG.id}/people/me/preferences`
  )
    return Response.json({
      messageListEmphasis: "thread",
      selfHostBannerDismissed: false,
      dismissedNotices: [],
      narration: null,
      skin: "openbot",
      proactive: "on",
      modelPicker: null,
    });
  if (method === "GET" && path === `/api/v2/organizations/${ORG.id}/bots`)
    return Response.json({ bots: [], nextCursor: null });
  if (method === "GET" && path === `/api/v2/organizations/${ORG.id}/bot-order`)
    return Response.json({ entries: [] });
  if (
    method === "GET" &&
    path === `/api/v2/organizations/${ORG.id}/conversations`
  )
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

if (banners)
  noteLeftOrganization({
    leftName: "Globex",
    nowId: ORG.id,
    nowName: ORG.name,
  });

function Broken(): never {
  throw new Error("The page threw while it was drawn.");
}

const frameRoot = createRootRoute({ component: RedesignFrame });
const frameRouter = createRouter({
  defaultErrorComponent: RouteError,
  routeTree: frameRoot.addChildren([
    createRoute({
      getParentRoute: () => frameRoot,
      path: "/",
      component: Broken,
    }),
  ]),
});

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      {params.get("frame") === "error" ? (
        <RouterProvider router={frameRouter as never} />
      ) : (
        <RouterProvider router={router} context={{ queryClient }} />
      )}
    </QueryClientProvider>,
  );
