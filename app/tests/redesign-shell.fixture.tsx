import { QueryClientProvider } from "@tanstack/react-query";
import {
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { RedesignFrame } from "@/components/redesign-shell/frame";
import { useSidePanel } from "@/components/redesign-shell/side-panel/side-panel";
import { queryClient } from "@/query-client";
import { router } from "@/router";

/**
 * The new design's frame for redesign-shell.test.tsx to bundle and load in a real browser.
 *
 * `?frame=app` mounts the whole app as main.tsx does, on the real route tree, against a stand-in
 * server whose deployment offers the new design (`redesign`, `personalOrder`), or doesn't with
 * `&redesign=0`: the switch. Any other address mounts the real frame (`RedesignFrame`) around a page
 * with two buttons that open side panels, one from inside the other, so the panel, its Back and
 * the rails toggle can be measured without a screen that opens a panel yet.
 */
const params = new URLSearchParams(location.search);
const redesign = params.get("redesign") !== "0";
const ORG = { id: "org_acme", slug: "acme", name: "Acme" };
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
      organizations: [{ ...ORG, role: "owner", active: true }],
      canCreate: true,
      nextCursor: null,
    });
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

const place = (name: string) => ({ name, chat: null, bot: null });

/** A panel's rows, as a panel lists things. */
function Rows({ names }: { names: string[] }) {
  return (
    <div>
      {names.map((name) => (
        <button
          className="side-panel-row"
          id={`row-${name}`}
          key={name}
          type="button"
        >
          {name}
        </button>
      ))}
    </div>
  );
}

function Settings() {
  const panel = useSidePanel();
  return (
    <div>
      <Rows
        names={["Setup", "Memory", "Connectors", "Computer", "Approvals"]}
      />
      <button
        className="side-panel-row"
        id="row-skills"
        onClick={() =>
          panel.open(
            place("skills"),
            "Skills",
            <Rows names={["Summarize", "Draft update"]} />,
          )
        }
        type="button"
      >
        Skills
      </button>
    </div>
  );
}

function Page() {
  const panel = useSidePanel();
  return (
    <main className="p-16">
      <button
        id="open-panel"
        onClick={() =>
          panel.open(place("settings"), "Bot settings", <Settings />)
        }
        type="button"
      >
        Open settings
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
      {params.get("frame") === "app" ? (
        <RouterProvider router={router} context={{ queryClient }} />
      ) : (
        <RouterProvider router={frameRouter as never} />
      )}
    </QueryClientProvider>,
  );
