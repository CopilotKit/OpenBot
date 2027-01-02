import { QueryClientProvider } from "@tanstack/react-query";
import {
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { useArtifactsPanel } from "@/components/artifacts/panel/artifacts-panel";
import { RedesignFrame } from "@/components/redesign-shell/frame";
import { queryClient } from "@/query-client";
import { ORGANIZATION, PLAN_ID } from "./artifacts-api";
import { server } from "./artifacts-browser";

/**
 * The artifacts panel in the new design's frame, for artifacts-panel-layout.test.tsx to bundle and
 * load in a real browser: the real frame (`RedesignFrame`) around a page with a button that opens
 * every artifact and one that opens the Q3 launch plan, against the spec-checked artifacts server
 * (artifacts-browser.ts). Around it, what the new design reads: the deployment offering it, with
 * per-Bot lists, and the conversation the plan was made in, for Show in conversation.
 */
const ORG_PATH = `/api/v2/organizations/${ORGANIZATION}`;
const answered = globalThis.fetch;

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
  if (method === "GET" && url.pathname === `${ORG_PATH}/deployment`)
    return Response.json({
      generativeUi: true,
      selfHostBanner: false,
      localEvaluation: false,
      edition: "team",
      redesign: true,
      listFilters: true,
      authProviders: [],
      ssoConfigured: false,
      ssoRequired: false,
    });
  if (method === "GET" && url.pathname === `${ORG_PATH}/conversations/launch`)
    return Response.json({
      conversation: {
        id: "launch",
        name: "Researcher",
        botIds: ["researcher"],
        threadId: "launch-thread",
        active: true,
        lastMessageAt: "2026-11-30T14:10:00.000Z",
        summary: "Q3 launch plan",
        opening: "Draft the Q3 launch plan",
        lastMessage: "Both are ready.",
        lastMessageBotId: "researcher",
        createdAt: "2026-11-30T09:00:00.000Z",
        pinned: false,
        lastReadAt: "2026-11-30T14:10:00.000Z",
        canRename: true,
        task: false,
        work: [],
      },
    });
  return answered(input, init);
}
globalThis.fetch = Object.assign(answer, { preconnect: answered.preconnect });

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

function Page() {
  const panel = useArtifactsPanel();
  return (
    <main className="p-16">
      <button
        id="open-artifacts"
        onClick={() => panel.openList()}
        type="button"
      >
        Artifacts
      </button>
      <button
        id="open-plan"
        onClick={() => panel.openArtifact(PLAN_ID, { title: "Q3 launch plan" })}
        type="button"
      >
        Q3 launch plan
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

// The server is the page's: kept reachable for the test, as the artifact screens keep it.
void server;

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={frameRouter as never} />
    </QueryClientProvider>,
  );
