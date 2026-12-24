import {
  ManageTasksListApproval,
  ManageTasksListCard,
} from "./manage-tasks-list-card";
import type { SettingsApprovalBodies, SettingsToolCards } from "./registry";

/**
 * The card for the person's Tasks list, `manage_tasks_list` (settings MCP v4, slice B): the list
 * read, and Reopen, Try again, Stop, Mark done and Keep open, each drawn from the tool's structured
 * output alone, so it is the same live and after a reload.
 */
export const tasksListSettingsToolCards: SettingsToolCards = {
  manage_tasks_list: (props) => <ManageTasksListCard {...props} />,
};

/** Its own body for the approval card: the task's before and after, before anything changes. */
export const tasksListSettingsApprovalBodies: SettingsApprovalBodies = {
  manage_tasks_list: ({ change }) => (
    <ManageTasksListApproval change={change} />
  ),
};
