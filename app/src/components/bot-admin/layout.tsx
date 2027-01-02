import { useQuery } from "@tanstack/react-query";
import { Navigate, Outlet, useParams } from "@tanstack/react-router";
import { AdminSidebar } from "@/components/admin/admin-sidebar";
import { ConfigurationFrame } from "@/components/layout/configuration-frame";
import { RedesignFrame } from "@/components/redesign-shell/frame";
import { SettingsFrame } from "@/components/settings-frame/settings-frame";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { isOrganizationAdmin } from "@/lib/auth/roles";
import { botAdminQueryOptions, useRedesign } from "@/lib/deployment/queries";
import { BotAdminSidebar, useBotAdminNavigation } from "./bot-admin-sidebar";

/**
 * Organization admins keep the same settings navigation across Bot admin pages. The Bot tree
 * sits on the Bot admin home page. Delegated Bot admins have the tree beside their pages.
 *
 * IN THE NEW DESIGN the same two frames, in the new design's parts: an organization admin's Bot
 * admin sits in Settings' frame, as its Bot admin section (Admin settings' Bots row opens it too);
 * anybody else who looks after Bots opens it from Settings' Bot admin and has the folder tree in the
 * frame's second column, where Settings has its navigation. `data-bot-admin` marks the pages for their danger colour and their own look
 * (bot-admin.css); it draws nothing.
 */
export function BotAdminFrame() {
  const navigation = useBotAdminNavigation();
  const botId = useParams({ strict: false }).botId;
  const redesign = useRedesign();
  /*
   * Switched off while open (the server refused with BOT_ADMIN_OFF, or the next read said no): the
   * pages go at once, to Bots, as the address would have opened before.
   */
  const offered = useQuery(botAdminQueryOptions()).data;
  const role = useQuery(currentUserQueryOptions()).data?.role;
  if (offered === false) return <Navigate replace to="/bots" />;
  if (redesign)
    return (
      <div data-bot-admin="">
        {isOrganizationAdmin(role) ? (
          <SettingsFrame />
        ) : (
          <RedesignFrame
            list={
              <div className="bot-admin-nav">
                <div className="bot-admin-nav-brand">Bot admin</div>
                <BotAdminSidebar currentBotId={botId} {...navigation} />
              </div>
            }
          />
        )}
      </div>
    );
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
