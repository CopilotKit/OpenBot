import { useQuery } from "@tanstack/react-query";
import { type AnyRoute, createRoute } from "@tanstack/react-router";
import { BotKeyPage } from "@/components/bot-profile/key-page";
import { SetupSections } from "@/components/bot-profile/setup";
import { BotSetupFieldPage } from "@/components/bot-profile/setup-fields";
import { agentQueryOptions } from "@/lib/agents/queries";

/**
 * A Bot's Setup and the screens under it, at the addresses the app's routes give them
 * (`routes/_authed/_app/bots.$agentId.setup*.tsx`), for a test's own route tree: the Setup sections
 * drawn from the Bot the server returns, its key's screen, and a text field's screen. Not the Setup
 * page's frame (`BotSubpage`), which none of them is about.
 */
export function botSetupRoutes(parent: AnyRoute) {
  const setup = createRoute({
    getParentRoute: () => parent,
    path: "/bots/$agentId/setup",
    component: function SetupPage() {
      const { agentId } = setup.useParams();
      const bot = useQuery(agentQueryOptions(agentId));
      return bot.data ? <SetupSections agent={bot.data} /> : null;
    },
  });
  const key = createRoute({
    getParentRoute: () => parent,
    path: "/bots/$agentId/setup/key",
    component: function KeyPage() {
      const { agentId } = key.useParams() as { agentId: string };
      return <BotKeyPage agentId={agentId} />;
    },
  });
  const field = createRoute({
    getParentRoute: () => parent,
    path: "/bots/$agentId/setup/$field",
    component: function FieldPage() {
      const params = field.useParams() as { agentId: string; field: string };
      return <BotSetupFieldPage agentId={params.agentId} slug={params.field} />;
    },
  });
  return [setup, key, field];
}
