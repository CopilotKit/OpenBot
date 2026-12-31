import { useQuery } from "@tanstack/react-query";
import { Navigate, Outlet, useParams } from "@tanstack/react-router";
import { AdminSidebar } from "@/components/admin/admin-sidebar";
import { ConfigurationFrame } from "@/components/layout/configuration-frame";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { isOrganizationAdmin } from "@/lib/auth/roles";
import { botAdminQueryOptions } from "@/lib/deployment/queries";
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
