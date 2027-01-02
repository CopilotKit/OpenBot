import { useQuery } from "@tanstack/react-query";
import { type AnyRoute, createRoute } from "@tanstack/react-router";
import { BotKeyPage } from "@/components/bot-profile/key-page";
import { SetupSections } from "@/components/bot-profile/setup";
import { BotSetupFieldPage } from "@/components/bot-profile/setup-fields";
import { agentQueryOptions } from "@/lib/agents/queries";
import {
  getGetDeploymentMockHandler,
  getGetDeploymentResponseMock,
} from "@/lib/api/generated/organization-settings/organization-settings.msw";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { queryClient } from "@/query-client";

/** Setup's Save checks which Bot fields the server requires before sending the change. */
export function setupDeployment(format: "full" | "partial") {
  return getGetDeploymentMockHandler({
    ...getGetDeploymentResponseMock(),
    partialBotChanges: format === "partial" ? true : undefined,
  });
}

/** The app frame loads the deployment before opening Setup. These tests mount Setup directly. */
export async function loadSetupDeployment() {
  await queryClient.fetchQuery(deploymentCapabilitiesQueryOptions());
}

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
