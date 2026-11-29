import {
  createFileRoute,
  Outlet,
  redirect,
  useRouterState,
} from "@tanstack/react-router";
import { AdminSidebar } from "@/components/admin/admin-sidebar";
import { ConnectionBanner } from "@/components/layout/connection-banner";
import { NativeShellPanel } from "@/components/layout/native-shell-frame";
import { DefaultPageBackProvider } from "@/components/layout/page-shell";
import { PlanBanner } from "@/components/layout/plan-banner";
import { SidebarShell } from "@/components/layout/sidebar-shell";
import { SidebarInset } from "@/components/ui/sidebar";
import { BotListScopeProvider } from "@/lib/agents/list-scope";
import { isOrganizationAdmin } from "@/lib/auth/roles";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { nativeNavigation } from "@/lib/native-shell/shell";
import { currentUserQueryOptions } from "../../../lib/auth/queries";

export const Route = createFileRoute("/_authed/admin")({
  /*
   * Admin is for an admin, in every edition. In the personal edition the one person is the admin:
   * single-user mode signs them in as one (`DEV_ACTOR` on the server).
   *
   * The edition is read first, though nothing here depends on it: a page that draws something else
   * in the personal edition (`components/edition/for-a-team.tsx`) then knows which on its first
   * frame. One that could not be read is the team edition, as everywhere else.
   */
  beforeLoad: async ({ context }) => {
    await context.queryClient
      .ensureQueryData(deploymentCapabilitiesQueryOptions())
      .catch(() => undefined);
    const user = await context.queryClient.ensureQueryData(
      currentUserQueryOptions(),
    );
    if (!isOrganizationAdmin(user?.role)) {
      throw redirect({ to: "/" });
    }
  },
  component: RouteComponent,
});

function RouteComponent() {
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  });
  /*
   * Inside the phone app's native shell, no sidebar (`NativeShellPanel`). Admin's first page lists
   * every Admin page already, and every other page leads back to it.
   */
  if (nativeNavigation()) {
    return (
      <NativeShellPanel>
        <ConnectionBanner />
        <PlanBanner />
        <DefaultPageBackProvider
          value={
            pathname === "/admin" || pathname === "/admin/"
              ? null
              : { label: "Admin", linkProps: { to: "/admin" } }
          }
        >
          <BotListScopeProvider scope="organization">
            <Outlet />
          </BotListScopeProvider>
        </DefaultPageBackProvider>
      </NativeShellPanel>
    );
  }
  return (
    // The same inset panel as the app's shell; see `_app.tsx`.
    <SidebarShell className="h-svh overflow-hidden">
      <AdminSidebar />
      <SidebarInset className="min-h-0 min-w-0 overflow-hidden">
        <ConnectionBanner />
        <PlanBanner />
        {/* Admin's screens list every Bot in the organization (lib/agents/list-scope.tsx). */}
        <BotListScopeProvider scope="organization">
          <Outlet />
        </BotListScopeProvider>
      </SidebarInset>
    </SidebarShell>
  );
}
