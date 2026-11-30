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
import { AdminSidebar } from "@/components/admin/admin-sidebar";
import { ArtifactPolicyPage } from "@/components/artifacts/admin/artifact-policy-page";
import { ArtifactShareBody } from "@/components/artifacts/share/artifact-share-body";
import { SidebarShell } from "@/components/layout/sidebar-shell";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { SidebarInset } from "@/components/ui/sidebar";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { Route as PermissionsRoute } from "@/routes/_authed/admin/permissions";

/**
 * Admin, Artifacts, and an artifact's Share dialog, as a page of their own for
 * artifact-sharing-screens-layout.test.tsx to bundle and load in a browser. Admin is drawn in
 * Admin's real frame, beside Admin, Permissions for comparison. The Share dialog's shell (title,
 * where it opens) is the viewer's; this draws the body in a plain dialog of the app's own, as the
 * viewer will. What the server answers comes from the test's routes.
 */
setCurrentOrganization("default");

const component = (route: { options: { component?: unknown } }) =>
  route.options.component as () => ReactNode;

const rootRoute = createRootRoute({ component: () => <Outlet /> });

const adminRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: "admin-frame",
  component: () => (
    <SidebarShell className="h-svh overflow-hidden">
      <AdminSidebar />
      <SidebarInset className="min-h-0 min-w-0 overflow-hidden">
        <Outlet />
      </SidebarInset>
    </SidebarShell>
  ),
});
const admin = (path: string, page: () => ReactNode) =>
  createRoute({ getParentRoute: () => adminRoute, path, component: page });

function ShareDialog() {
  return (
    <Dialog open>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Share Q4 board update</DialogTitle>
          <DialogDescription>
            Choose who can open it and who can change it.
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="mt-4 overflow-y-auto">
          <ArtifactShareBody
            artifactId="6Qm2vX9kLp4Rt8Wz1Nc7Hb"
            organizationId="default"
            organizationName="Northwind"
          />
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}

const router = createRouter({
  history: createBrowserHistory(),
  routeTree: rootRoute.addChildren([
    adminRoute.addChildren([
      admin("/admin/artifacts", ArtifactPolicyPage),
      admin("/admin/permissions", component(PermissionsRoute)),
    ]),
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/share",
      component: ShareDialog,
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/",
      component: () => null,
    }),
  ]),
});

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
