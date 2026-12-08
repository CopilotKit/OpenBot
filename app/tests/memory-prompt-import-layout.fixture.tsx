import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { deploymentKeys } from "@/lib/deployment/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { Route as MemoryRoute } from "@/routes/_authed/_app/memory";
import { Route as ImportRoute } from "@/routes/_authed/_app/memory_.import";

/**
 * Memory and Bring memory from another assistant, as pages of their own for
 * memory-prompt-import-layout.test.tsx to bundle and load in a browser. `?view=memory` is the Memory
 * page with its new entry; `?view=import` the import screen, which the test fills in and submits
 * for real. `?edition=personal` is OpenBot Desktop, which keeps no memory. Every answer is the
 * server's own shape, from a stand-in for the API.
 */
const params = new URLSearchParams(location.search);
const view = params.get("view") ?? "import";
const edition = params.get("edition") === "personal" ? "personal" : "team";

const at = "2026-12-08T10:00:00.000Z";
const memory = (id: string, content: string, extra = {}) => ({
  id,
  content,
  provenance: "Imported from ChatGPT",
  sourceId: null,
  enabled: true,
  reviewState: "confirmed",
  formedBy: "import",
  formedByBotId: null,
  sourceApp: "ChatGPT",
  sourceLink: null,
  observedAt: at,
  createdAt: at,
  updatedAt: at,
  ...extra,
});

let live = [
  memory("m1", "Priya is a product designer at a fintech startup in Leeds."),
  memory("m2", "Has a dog called Biscuit."),
  memory("m3", "Is learning Portuguese for a trip to Lisbon in May."),
  memory("m4", "Uses Figma, Linear and Notion every day."),
];
const earlier = [
  memory("p1", "Prefers meetings after 10am.", {
    provenance: "You",
    formedBy: "person",
    sourceApp: null,
  }),
];

window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(
    String(input instanceof Request ? input.url : input),
    location.origin,
  );
  const path = url.pathname;
  const method = (init?.method ?? "GET").toUpperCase();
  if (path.endsWith("/people/me/memory-imports") && method === "POST")
    return Response.json({
      keptIn: edition === "personal" ? "instructions" : "memory",
      memories: edition === "personal" ? [] : live,
      added: 4,
      unchanged: 1,
      skipped: 0,
      instructions: "added",
      notes: [],
    });
  const forgotten = path.match(/\/people\/me\/memories\/([^/]+)$/)?.[1];
  if (forgotten && method === "DELETE") {
    live = live.filter((one) => one.id !== forgotten);
    return new Response(null, { status: 204 });
  }
  if (path.endsWith("/people/me/memories"))
    return Response.json({
      memories: view === "memory" ? earlier : [...live, ...earlier],
      nextCursor: null,
    });
  if (path.endsWith("/people/me/memory-sources"))
    return Response.json({ sources: [], nextCursor: null });
  if (path.endsWith("/bots"))
    return Response.json({ bots: [], nextCursor: null });
  return Response.json({});
}) as typeof fetch;

setCurrentOrganization("default");
queryClient.setDefaultOptions({ queries: { retry: false } });
queryClient.setQueryData(deploymentKeys.capabilities(), {
  dataChanged: [],
  generativeUi: true,
  selfHostBanner: false,
  localEvaluation: edition === "personal",
  edition,
});

/** The app's panel: the window's height, the page column scrolling inside it. */
const Panel = ({ children }: { children: ReactNode }) => (
  <div className="flex h-svh flex-col overflow-hidden bg-background text-foreground">
    {children}
  </div>
);
const MemoryPage = MemoryRoute.options.component as () => ReactNode;
const ImportPage = ImportRoute.options.component as () => ReactNode;

const rootRoute = createRootRoute({ component: Outlet });
const router = createRouter({
  routeTree: rootRoute.addChildren([
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/memory",
      component: () => (
        <Panel>
          <MemoryPage />
        </Panel>
      ),
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/memory/import",
      component: () => (
        <Panel>
          <ImportPage />
        </Panel>
      ),
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/settings",
      component: () => <p>Settings</p>,
    }),
  ]),
  history: createMemoryHistory({
    initialEntries: [view === "memory" ? "/memory" : "/memory/import"],
  }),
});

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
