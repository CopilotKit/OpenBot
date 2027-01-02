import {
  DisconnectGithubEventsApproval,
  DisconnectGithubEventsCard,
  ListGithubEventSourcesCard,
  RunTriggerSampleApproval,
  RunTriggerSampleCard,
  UpdateTriggerApproval,
  UpdateTriggerCard,
} from "./goal-trigger-tool-cards";
import type { SettingsApprovalBodies, SettingsToolCards } from "./registry";
import {
  DeleteCheckInApproval,
  DeleteCheckInCard,
  DeleteGoalApproval,
  DeleteGoalCard,
  ListCheckInsCard,
  RunRoutineApproval,
  RunRoutineCard,
  UpdateCheckInCard,
} from "./routines-tool-cards";

/**
 * The cards for the Routines app's tools that do what a Routines screen does: `run_routine`,
 * `delete_goal`, `list_check_ins`, `update_check_in` and `delete_check_in`. Keyed by the tool's own
 * name, under the Routines app (`mcp__routines__<tool>`, `routines/<tool>`), not OpenBot settings'.
 */
export const routinesToolCards: SettingsToolCards = {
  run_routine: (props) => <RunRoutineCard {...props} />,
  delete_goal: (props) => <DeleteGoalCard {...props} />,
  list_check_ins: (props) => <ListCheckInsCard {...props} />,
  update_check_in: (props) => <UpdateCheckInCard {...props} />,
  delete_check_in: (props) => <DeleteCheckInCard {...props} />,
  update_trigger: (props) => <UpdateTriggerCard {...props} />,
  run_trigger_sample: (props) => <RunTriggerSampleCard {...props} />,
  list_github_event_sources: (props) => (
    <ListGithubEventSourcesCard {...props} />
  ),
  disconnect_github_events: (props) => (
    <DisconnectGithubEventsCard {...props} />
  ),
};

/**
 * The deletes draw their own body on the approval card: what goes with the goal, or what the
 * check-in was, and that it can't be undone. Run now draws what the run does, which changes nothing
 * about the routine. A check-in's change uses the shared rows.
 */
export const routinesApprovalBodies: SettingsApprovalBodies = {
  run_routine: RunRoutineApproval,
  delete_goal: DeleteGoalApproval,
  delete_check_in: DeleteCheckInApproval,
  update_trigger: UpdateTriggerApproval,
  run_trigger_sample: RunTriggerSampleApproval,
  disconnect_github_events: DisconnectGithubEventsApproval,
};
