import { AddCustomMcpApproval, AddCustomMcpCard } from "./add-custom-mcp-card";
import type { SettingsApprovalBodies, SettingsToolCards } from "./registry";
import { UpdateBotAppsCard } from "./update-bot-apps-card";
import { UpdateMyBotApproval, UpdateMyBotCard } from "./update-my-bot-card";
import { UpdateMySettingsCard } from "./update-my-settings-card";

/**
 * The cards for a person's own settings and Bots: `update_my_settings`, `update_my_bot`,
 * `update_bot_apps`, and `add_custom_mcp`. One file per tool beside this one, registered here by the
 * tool's name.
 */
export const personalSettingsToolCards: SettingsToolCards = {
  update_my_settings: (props) => <UpdateMySettingsCard {...props} />,
  update_my_bot: (props) => <UpdateMyBotCard {...props} />,
  update_bot_apps: (props) => <UpdateBotAppsCard {...props} />,
  add_custom_mcp: (props) => <AddCustomMcpCard {...props} />,
};

/**
 * Their own bodies for the approval card, where a tool draws one. The personal tools are drawn by
 * the shared before-and-after rows, which their previews already word as the screens do. The
 * approval's title names the Bot and the app (`update_bot_apps`: "Change what Scout can use in
 * Gmail"), so the rows need nothing more. `add_custom_mcp` shows the server it adds and its address
 * over the rows, since a server is known by its address before it has a logo. `update_my_bot` shows
 * a Bot's finish as its orb before and after, over the other fields' rows.
 */
export const personalSettingsApprovalBodies: SettingsApprovalBodies = {
  add_custom_mcp: AddCustomMcpApproval,
  update_my_bot: UpdateMyBotApproval,
};
