import { CreateMyWindowsComputerCard } from "./create-my-windows-computer-card";
import { RequestToJoinApproval } from "./join-request-cards";
import { ManageMyConnectionsCard } from "./manage-my-connections-card";
import { ManageMyMembershipCard } from "./manage-my-membership-card";
import type { SettingsApprovalBodies, SettingsToolCards } from "./registry";
import { SettingsChangeRows } from "./settings-change-card";

/**
 * The cards for the person's own things (settings MCP v2, "the person's own"):
 * `manage_my_connections`, `manage_my_membership` and `create_my_windows_computer`. Their approvals draw the shared
 * before-and-after rows, which the previews already word as the screens do, under a title that says
 * what goes ("Revoke an API key", `settingsAsk` in shared/tool-name.ts). The additions to
 * `update_my_settings` are drawn by its own card (`update-my-settings-card.tsx`).
 */
export const mineSettingsToolCards: SettingsToolCards = {
  manage_my_connections: (props) => <ManageMyConnectionsCard {...props} />,
  manage_my_membership: (props) => <ManageMyMembershipCard {...props} />,
  create_my_windows_computer: (props) => (
    <CreateMyWindowsComputerCard {...props} />
  ),
};

/**
 * Asking to join an organization draws its own body: what the person will send, and never anything
 * about the organization, whatever the preview holds (its before and after would name the link's
 * id). Every other change to the person's organizations draws the shared rows, as before.
 */
export const mineSettingsApprovalBodies: SettingsApprovalBodies = {
  manage_my_membership: ({ args, change }) =>
    args.action === "request_to_join" ? (
      <RequestToJoinApproval args={args} />
    ) : (
      <div className="flex flex-col gap-2">
        <p className="text-sm">{change.summary}</p>
        <SettingsChangeRows change={change} state="waiting" />
      </div>
    ),
};
