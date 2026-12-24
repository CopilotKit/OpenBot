import { CreateMyWindowsComputerCard } from "./create-my-windows-computer-card";
import { ManageMyConnectionsCard } from "./manage-my-connections-card";
import { ManageMyMembershipCard } from "./manage-my-membership-card";
import type { SettingsToolCards } from "./registry";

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
