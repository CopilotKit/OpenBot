import { ManageAgentsApproval, ManageAgentsCard } from "./manage-agents-card";
import type { SettingsApprovalBodies, SettingsToolCards } from "./registry";

/**
 * The card for the agents a person's Bots work on or hand work to, and which of them a Bot works
 * with: `manage_agents`. Its own file, registered here by the tool's name.
 */
export const agentSettingsToolCards: SettingsToolCards = {
  manage_agents: (props) => <ManageAgentsCard {...props} />,
};

/**
 * Its own body for the approval card: a Bot's agents before and after, in order; an agent's removal
 * and who stops; any other change row by row.
 */
export const agentSettingsApprovalBodies: SettingsApprovalBodies = {
  manage_agents: ManageAgentsApproval,
};
