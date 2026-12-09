import { createFileRoute } from "@tanstack/react-router";
import { BotSubpage } from "@/components/bot-profile/bot-subpage";
import { BotRoutines } from "@/components/routines/bot-routines";
import { NewRoutineButton } from "@/components/routines/new-routine-button";

/** This Bot's routines, goals and check-ins, as one list of cards, as the Routines page draws them. */
export const Route = createFileRoute("/_authed/_app/bots/$agentId/routines")({
  component: RoutinesPage,
});

function RoutinesPage() {
  const { agentId } = Route.useParams();
  return (
    <BotSubpage
      action={<NewRoutineButton agentId={agentId} />}
      agentId={agentId}
      description="This Bot works on its own: on a schedule, toward a goal, or by telling you when something changes. Pause, run or delete one here."
      title="Routines"
    >
      {(agent) => <BotRoutines agentId={agent.id} botName={agent.name} />}
    </BotSubpage>
  );
}
