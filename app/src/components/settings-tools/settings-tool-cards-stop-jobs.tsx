import type { SettingsApprovalBodies, SettingsToolCards } from "./registry";
import { StopJobsApproval, StopJobsCard } from "./stop-jobs-card";

/**
 * The card for "stop everything", `stop_jobs`: the jobs of this conversation a Bot stops at once,
 * asked once for the whole set, then each as the stop left it, drawn from the tool's structured
 * output and each job's live read, so it is the same live and after a reload.
 */
export const stopJobsSettingsToolCards: SettingsToolCards = {
  stop_jobs: (props) => <StopJobsCard {...props} />,
};

/** Its own body for the approval card: the set, one job under another, as each stands now. */
export const stopJobsSettingsApprovalBodies: SettingsApprovalBodies = {
  stop_jobs: ({ args, change }) => (
    <StopJobsApproval args={args} change={change} />
  ),
};
