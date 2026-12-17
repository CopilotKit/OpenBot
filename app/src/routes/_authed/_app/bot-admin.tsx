import { useQuery } from "@tanstack/react-query";
import {
  createFileRoute,
  Navigate,
  Outlet,
  redirect,
  useNavigate,
  useParams,
} from "@tanstack/react-router";
import { BotAdminSidebar } from "@/components/bot-admin/bot-admin-sidebar";
import { botAdminOffered } from "@/lib/bot-admin/queries";
import { botAdminQueryOptions } from "@/lib/deployment/queries";

/**
 * Bot Admin: where the people who look after Bots set them up, share them and see how they are
 * used. Only where the organization has it (getDeployment's `botAdmin`); anywhere else its address
 * opens Bots, as it did before Bot Admin existed. Closed when unsure: a failed read is a no.
 */
export const Route = createFileRoute("/_authed/_app/bot-admin")({
  beforeLoad: async ({ context }) => {
    if (!(await botAdminOffered(context.queryClient)))
      throw redirect({ to: "/bots", replace: true });
  },
  component: BotAdminLayout,
});

/**
 * Bot Admin's folders and Bots beside its pages (`BotAdminSidebar`), and the page. The sidebar
 * opens home, a Bot, or the Bot it just added.
 */
function BotAdminLayout() {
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
        onNewBot={openBot}
        onPickBot={openBot}
      />
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <Outlet />
      </div>
    </div>
  );
}
