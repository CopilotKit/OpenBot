import {
  createFileRoute,
  Outlet,
  useRouterState,
} from "@tanstack/react-router";
import { AdminSidebar } from "@/components/admin/admin-sidebar";
import { ConnectionBanner } from "@/components/layout/connection-banner";
import { NativeShellPanel } from "@/components/layout/native-shell-frame";
import { DefaultPageBackProvider } from "@/components/layout/page-shell";
import { PlanBanner } from "@/components/layout/plan-banner";
import { SupportSessionBanner } from "@/components/layout/support-session-banner";
import { SidebarShell } from "@/components/layout/sidebar-shell";
import { SidebarInset } from "@/components/ui/sidebar";
import { nativeShell } from "@/lib/native-shell/shell";
import { BotListScopeProvider } from "@/lib/agents/list-scope";
import { adminGate } from "@/lib/auth/admin-gate";
import { learningOfferedQueryOptions } from "@/lib/learning/queries";
import { loadFirstScreen } from "@/lib/route-data";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_authed/admin")({
  // Admin is for an admin of the organization the person works in (lib/auth/admin-gate.ts).
  beforeLoad: ({ context }) => adminGate(context.queryClient),
  /*
   * Whether the organization has Learning, warmed with the first page: the sidebar and the overview
   * leave Automatic learning out where it hasn't, and it would otherwise come and go.
   */
  loader: ({ context }) =>
    context.queryClient
      ? loadFirstScreen(context.queryClient, [learningOfferedQueryOptions()])
      : undefined,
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
  if (nativeShell()) {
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
      <SidebarInset
        className={cn(
          "min-h-0 min-w-0 overflow-hidden",
          // Beside the list, the page drops its left corners: the two are one card.
          "md:peer-data-[variant=inset]:peer-data-[state=expanded]:rounded-l-none",
        )}
      >
        <SupportSessionBanner />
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
