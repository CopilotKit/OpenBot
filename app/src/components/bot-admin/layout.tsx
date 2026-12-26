import { useQuery } from "@tanstack/react-query";
import { Navigate, Outlet, useParams } from "@tanstack/react-router";
import { AdminSidebar } from "@/components/admin/admin-sidebar";
import { ConfigurationFrame } from "@/components/layout/configuration-frame";
import { ConnectionBanner } from "@/components/layout/connection-banner";
import { NativeShellPanel } from "@/components/layout/native-shell-frame";
import { DefaultPageBackProvider } from "@/components/layout/page-shell";
import { PlanBanner } from "@/components/layout/plan-banner";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { isOrganizationAdmin } from "@/lib/auth/roles";
import { botAdminQueryOptions } from "@/lib/deployment/queries";
import { nativeShell } from "@/lib/native-shell/shell";
import { BotAdminSidebar, useBotAdminNavigation } from "./bot-admin-sidebar";

/**
 * Organization admins keep the same settings navigation across Bot admin pages. The Bot tree
 * sits on the Bot admin home page. Delegated Bot admins have the tree beside their pages.
 */
export function BotAdminFrame() {
  const navigation = useBotAdminNavigation();
  const botId = useParams({ strict: false }).botId;
  /*
   * Switched off while open (the server refused with BOT_ADMIN_OFF, or the next read said no): the
   * pages go at once, to Bots, as the address would have opened before.
   */
  const offered = useQuery(botAdminQueryOptions()).data;
  const role = useQuery(currentUserQueryOptions()).data?.role;
  if (offered === false) return <Navigate replace to="/bots" />;
  if (isOrganizationAdmin(role)) {
    /*
     * Inside the phone app's native shell, no sidebar (`NativeShellPanel`), as Admin's own pages
     * have none there (`routes/_authed/admin/route.tsx`): the page alone, and it leads back to
     * Admin, whose first page lists Bots.
     */
    if (nativeShell()) {
      return (
        <NativeShellPanel>
          <ConnectionBanner />
          <PlanBanner />
          <DefaultPageBackProvider
            value={{ label: "Admin", linkProps: { to: "/admin" } }}
          >
            <Outlet />
          </DefaultPageBackProvider>
        </NativeShellPanel>
      );
    }
    return (
      <ConfigurationFrame sidebar={<AdminSidebar />}>
        <Outlet />
      </ConfigurationFrame>
    );
  }
  return (
    <div className="flex min-h-0 min-w-0 flex-1">
      <BotAdminSidebar currentBotId={botId} {...navigation} />
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <Outlet />
      </div>
    </div>
  );
}
