import { QueryClientProvider } from "@tanstack/react-query";
import {
  createBrowserHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { createRoot } from "react-dom/client";
import { AdminSidebar } from "@/components/admin/admin-sidebar";
import { ArtifactPolicyPage } from "@/components/artifacts/admin/artifact-policy-page";
import { ArtifactShareBody } from "@/components/artifacts/share/artifact-share-body";
import { ShareDialog as ViewerShareDialog } from "@/components/artifacts/share/share-dialog";
import { DetailPanel } from "@/components/layout/detail-panel";
import { SidebarShell } from "@/components/layout/sidebar-shell";
import { Button } from "@/components/ui/button";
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

/**
 * The viewer's own Share dialog, opened from an artifact in a conversation's detail panel as the
 * viewer opens it: beside the conversation in a wide window, and in the panel's sheet (a dialog of
 * its own) at a phone's width, which is where a dialog inside another lost its backdrop.
 */
function ShareFromThePanel() {
  const [open, setOpen] = useState(true);
  const title = "Coffee subscription launch plan";
  return (
    <div className="h-svh bg-background text-foreground">
      <DetailPanel
        detail={
          <div className="flex flex-col gap-3 p-4">
            <div className="flex justify-end">
              <Button
                onClick={() => setOpen(true)}
                size="sm"
                type="button"
                variant="outline"
              >
                Share
              </Button>
            </div>
            <h1 className="font-heading font-semibold text-2xl">{title}</h1>
            <p className="text-sm">
              Set targets based on your available budget and capacity. Track
              results weekly against these measures.
            </p>
            <ViewerShareDialog
              artifactId="6Qm2vX9kLp4Rt8Wz1Nc7Hb"
              onOpenChange={setOpen}
              open={open}
              title={title}
            />
          </div>
        }
        // The artifact panel's width (ARTIFACT_PANEL_WIDTH in components/artifacts/artifact-panel).
        detailWidth={560}
        onClose={() => undefined}
        open
        title={title}
      >
        <main className="flex flex-col gap-3 p-6 text-sm">
          <p>Make one small change to that launch plan.</p>
          <p>Updated the plan. The artifact now has a third version.</p>
        </main>
      </DetailPanel>
    </div>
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
      path: "/share-panel",
      component: ShareFromThePanel,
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
