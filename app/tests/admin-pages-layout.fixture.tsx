import { QueryClientProvider } from "@tanstack/react-query";
import {
  createBrowserHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import {
  ArtifactPolicyPage,
  ArtifactTurnOffPage,
} from "@/components/artifacts/admin/artifact-policy-page";
import { SettingsFrame } from "@/components/settings-frame/settings-frame";
import { ThemeProvider } from "@/components/theme-provider";
import { TooltipProvider } from "@/components/ui/tooltip";
import { artifactSharingKeys } from "@/lib/artifacts/sharing/queries";
import { authKeys } from "@/lib/auth/queries";
import { computerKeys } from "@/lib/computers/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import { historySyncKeys } from "@/lib/import-sync/queries";
import { organizationInstructionsKeys } from "@/lib/organization-instructions/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { organizationKeys } from "@/lib/organizations/queries";
import { queryClient } from "@/query-client";
import { Route as BoundariesRoute } from "@/routes/_authed/admin/boundaries";
import { Route as HistorySyncRoute } from "@/routes/_authed/admin/history-sync";
import { Route as InstructionsRoute } from "@/routes/_authed/admin/instructions";

/**
 * Admin settings' pages in the new design, for admin-pages-layout.test.tsx to load in a browser:
 * the app's own pages in Settings' frame, inside Admin's mark (data-admin-pages) as the admin route
 * draws them. The server answers nothing; what each page reads is already in the cache. The person
 * is an admin of "Northstar".
 */
setCurrentOrganization("default");
document.documentElement.dataset.redesign = "";

queryClient.setDefaultOptions({
  queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
});
queryClient.setQueryData(deploymentKeys.redesign("default"), true);
queryClient.setQueryData(deploymentKeys.capabilities(), {
  generativeUi: true,
  selfHostBanner: false,
  localEvaluation: true,
  edition: "team",
  organizationInstructions: true,
});
queryClient.setQueryData(authKeys.currentUser(), {
  id: "u1",
  name: "Avery Chen",
  email: "avery@northstar.example",
  role: "admin",
});
queryClient.setQueryData(organizationKeys.mine(), {
  currentId: "default",
  organizations: [{ id: "default", name: "Northstar" }],
});
queryClient.setQueryData(
  organizationInstructionsKeys.saved("default"),
  "Write in British English. Sign off every email with 'Regards, Northstar'.",
);
queryClient.setQueryData(historySyncKeys.list(), []);
queryClient.setQueryData(computerKeys.policy(), {
  mode: "enforce",
  rules: [],
  deny: [],
  allow: [],
});
queryClient.setQueryData(artifactSharingKeys.policy(), {
  publicLinks: true,
  outsideInvites: true,
  connectedApps: true,
  retentionDays: null,
  publicLinksAvailable: true,
});

const original = window.fetch.bind(window);
window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(
    input instanceof Request ? input.url : String(input),
    location.origin,
  );
  if (!url.pathname.startsWith("/api/")) return original(input, init);
  return Response.json({ detail: "Not found." }, { status: 404 });
}) as typeof fetch;

const drawn = (route: { options: { component?: unknown } }) =>
  route.options.component as () => ReactNode;

/** Admin's mark around Settings' frame, as routes/_authed/admin/route.tsx draws it. */
function AdminFrame() {
  return (
    <div data-admin-pages="">
      <SettingsFrame />
    </div>
  );
}

const rootRoute = createRootRoute({ component: Outlet });
const frame = createRoute({
  getParentRoute: () => rootRoute,
  id: "admin",
  component: AdminFrame,
});
const page = (path: string, component: () => ReactNode) =>
  createRoute({ getParentRoute: () => frame, path, component });
const router = createRouter({
  history: createBrowserHistory(),
  routeTree: rootRoute.addChildren([
    frame.addChildren([
      page("/admin", () => null),
      page("/admin/instructions", drawn(InstructionsRoute)),
      page("/admin/history-sync", drawn(HistorySyncRoute)),
      page("/admin/boundaries", drawn(BoundariesRoute)),
      page("/admin/artifacts", ArtifactPolicyPage),
      page("/admin/artifacts/turn-off/public-links", () => (
        <ArtifactTurnOffPage setting="publicLinks" />
      )),
      page("/settings", () => null),
    ]),
  ]),
});

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <TooltipProvider>
          <RouterProvider router={router as never} />
        </TooltipProvider>
      </ThemeProvider>
    </QueryClientProvider>,
  );
