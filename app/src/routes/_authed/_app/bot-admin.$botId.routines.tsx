import { createFileRoute } from "@tanstack/react-router";
import { BotAdminBotPage } from "@/components/bot-admin/bot-page";
import { BotAdminRoutinesTab } from "@/components/bot-admin/routines-tab";
import { toBotSettingsPage } from "./-bot-settings-address";

/**
 * A Bot's Routines & triggers tab in Bot Admin: everything that starts it on its own, whoever set it
 * up, then what it watches and tells you about (its proactivity).
 *
 * In the new design it lives in the Bot's plan panel, under Routines (`adminRoutines`), so this
 * address, and every link to it, opens the Bot's chat with it there. Today's design keeps the tab.
 */
export const Route = createFileRoute("/_authed/_app/bot-admin/$botId/routines")(
  {
    beforeLoad: async ({ context, params }) => {
      await toBotSettingsPage(
        context.queryClient,
        params.botId,
        "adminRoutines",
      );
    },
    component: RoutinesTab,
  },
);

function RoutinesTab() {
  const { botId } = Route.useParams();
  return (
    <BotAdminBotPage botId={botId} tab="routines">
      {(agent) => <BotAdminRoutinesTab agent={agent} />}
    </BotAdminBotPage>
  );
}
