import { createFileRoute } from "@tanstack/react-router";
import { PROACTIVITY_PAGE_WORDS } from "@/components/bot-proactivity/page-words";
import { ProactivityScreen } from "@/components/bot-proactivity/proactivity-screen";
import { LearnedNote } from "@/components/suggestions/proactivity-page";
import { toBotSettings } from "./-bot-settings-address";

/**
 * What a Bot has learned is and isn't worth raising for the person, on a screen of its own: a
 * free-text note gets one. Opened from its Proactivity tab.
 */
export const Route = createFileRoute(
  "/_authed/_app/bots/$agentId/proactivity_/learned",
)({
  // In the new design: this page of the Bot's Proactivity, in its plan panel beside its chat.
  beforeLoad: ({ context, params }) =>
    toBotSettings(context.queryClient, params.agentId, "/proactivity/learned"),
  component: LearnedPage,
});

function LearnedPage() {
  const { agentId } = Route.useParams();
  return (
    <ProactivityScreen agentId={agentId} {...PROACTIVITY_PAGE_WORDS.learned}>
      {(agent) => <LearnedNote agentId={agent.id} titled={false} />}
    </ProactivityScreen>
  );
}
