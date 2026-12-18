import { useQuery } from "@tanstack/react-query";
import {
  Navigate,
  Outlet,
  useNavigate,
  useParams,
} from "@tanstack/react-router";
import { botAdminQueryOptions } from "@/lib/deployment/queries";
import { BotAdminSidebar } from "./bot-admin-sidebar";

/**
 * Bot Admin's folders and Bots beside its pages (`BotAdminSidebar`), and the page. The sidebar
 * opens home, a Bot, or the Bot it just added.
 *
 * A NEW BOT OPENS ON ITS SHARING TAB. It starts private to whoever made it, wherever it was put: a
 * folder only organizes and never gives anybody access. So the next step is choosing who can use it,
 * as Glean ("share the agent after creating it") and ChatGPT's workspace agents ("you must create
 * the agent before you can share it ... open the agent, select Share") both lead.
 */
export function BotAdminFrame() {
  const navigate = useNavigate();
  const botId = useParams({ strict: false }).botId;
  /*
   * Switched off while open (the server refused with BOT_ADMIN_OFF, or the next read said no): the
   * pages go at once, to Bots, as the address would have opened before.
   */
  const offered = useQuery(botAdminQueryOptions()).data;
  if (offered === false) return <Navigate replace to="/bots" />;
  const openBot = (id: string) =>
    void navigate({ to: "/bot-admin/$botId", params: { botId: id } });
  return (
    <div className="flex min-h-0 min-w-0 flex-1">
      <BotAdminSidebar
        currentBotId={botId}
        onHome={() => void navigate({ to: "/bot-admin" })}
        onNewBot={(id) =>
          void navigate({
            to: "/bot-admin/$botId/sharing",
            params: { botId: id },
          })
        }
        onPickBot={openBot}
      />
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <Outlet />
      </div>
    </div>
  );
}
