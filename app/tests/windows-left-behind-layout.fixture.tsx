import { QueryClientProvider } from "@tanstack/react-query";
import {
  createBrowserHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import {
  LeftBehindWindowsVmsSection,
  WindowsComputersSection,
} from "@/components/admin/controls/computer-sections";
import { PageShell } from "@/components/layout/page-shell";
import { TooltipProvider } from "@/components/ui/tooltip";
import { deploymentKeys } from "@/lib/deployment/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";

/**
 * Admin, Computers' Windows computers and, under them, the VMs OpenBot couldn't delete, as a page of
 * its own for windows-left-behind-layout.test.tsx to bundle and load in a browser. Three VMs: one
 * for a named person with a long provider reason, one for a person known only by a long address, and one
 * with no person on record, with a long name. The first page points at a second, so Show more stays on
 * screen (the layout test never presses it). This page plays the server.
 *
 * `?theme=dark` draws it dark. `?creation=unavailable` is an OpenBot that can't manage Windows
 * computers on Azure anymore.
 */
setCurrentOrganization("default");

const params = new URLSearchParams(location.search);
if (params.get("theme") === "dark")
  document.documentElement.classList.add("dark");
const creation =
  params.get("creation") === "unavailable" ? "unavailable" : "available";

const ORGANIZATION = "/api/v2/organizations/default";
const hoursAgo = (hours: number) =>
  new Date(Date.now() - hours * 3_600_000).toISOString();

const VMS = [
  {
    vm: "openbot-win-3f9c2a71",
    person: { email: "ada@example.com", name: "Ada Lovelace" },
    since: "2026-12-02T09:00:00.000Z",
    lastTriedAt: hoursAgo(2),
    error:
      "Azure could not delete the VM (AuthorizationFailed): The client does not have authorization to perform action 'Microsoft.Compute/virtualMachines/delete' over scope '/subscriptions/0000/resourceGroups/rg-openbot-windows/providers/Microsoft.Compute/virtualMachines/openbot-win-3f9c2a71'.",
  },
  {
    vm: "openbot-win-81d07e4b",
    // One long address and no name: the line it is on wraps, inside the row.
    person: {
      email:
        "samantha.lee-operations.platform.engineering@subsidiary.example.com",
      name: null,
    },
    since: "2026-11-24T14:30:00.000Z",
    lastTriedAt: hoursAgo(5),
    error: "The Windows computer couldn't be removed.",
  },
  {
    vm: "openbot-win-0a6b5c4d3e2f1a0b9c8d7e6f5a4b3c2d1e0f9a8b",
    since: "2026-10-30T08:15:00.000Z",
    lastTriedAt: hoursAgo(26),
    error: "Azure could not delete the VM (ResourceGroupBeingDeleted).",
  },
];

const original = window.fetch.bind(window);
window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input), location.origin);
  const path = url.pathname;
  if (!path.startsWith("/api/")) return original(input, init);
  if (path === `${ORGANIZATION}/windows-computers/left-behind`)
    return url.searchParams.get("cursor")
      ? Response.json({ items: [], nextCursor: null })
      : Response.json({ items: VMS, nextCursor: "page-1" });
  if (path === `${ORGANIZATION}/windows-computers`)
    return Response.json({
      machines: [
        {
          personId: "ada",
          provider: "azure",
          state: "ready",
          stateSince: "2026-12-20T09:12:00.000Z",
          error: null,
          createdAt: "2026-12-20T09:00:00.000Z",
          createdBy: null,
          person: { email: "ada@example.com", name: "Ada Lovelace" },
        },
      ],
      nextCursor: null,
      creation,
    });
  return Response.json({ error: "Not found." }, { status: 404 });
}) as typeof fetch;

queryClient.setDefaultOptions({
  queries: { retry: false, staleTime: Infinity },
});
queryClient.setQueryData(deploymentKeys.capabilities(), {
  generativeUi: true,
  selfHostBanner: false,
  localEvaluation: false,
  edition: "team",
  managedWindowsComputers: true,
});

const router = createRouter({
  routeTree: createRootRoute({
    component: () => (
      <div className="min-h-svh bg-background text-foreground">
        <PageShell title="Computers">
          <WindowsComputersSection />
          <LeftBehindWindowsVmsSection />
        </PageShell>
      </div>
    ),
  }),
  history: createBrowserHistory(),
});

const mount = document.getElementById("root");
if (mount) {
  createRoot(mount).render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <RouterProvider router={router as never} />
      </TooltipProvider>
    </QueryClientProvider>,
  );
}
