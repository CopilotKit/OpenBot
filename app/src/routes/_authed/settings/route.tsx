import { createFileRoute, Outlet } from "@tanstack/react-router";
import { ConnectionBanner } from "@/components/layout/connection-banner";
import { PlanBanner } from "@/components/layout/plan-banner";
import { SupportSessionBanner } from "@/components/layout/support-session-banner";
import { SidebarShell } from "@/components/layout/sidebar-shell";
import { SettingsSidebar } from "@/components/settings/settings-sidebar";
import { SidebarInset } from "@/components/ui/sidebar";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_authed/settings")({
  component: RouteComponent,
});

function RouteComponent() {
  return (
    // The same inset panel as the app's shell; see `_app.tsx`.
    <SidebarShell className="h-svh overflow-hidden">
      <SettingsSidebar />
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
        <Outlet />
      </SidebarInset>
    </SidebarShell>
  );
}
