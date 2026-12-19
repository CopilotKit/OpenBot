import {
  AddBotConnectorCard,
  BotConnectorApproval,
  SetBotConnectorLevelsCard,
} from "./bot-connector-cards";
import type { SettingsApprovalBodies, SettingsToolCards } from "./registry";

/**
 * The cards for what a Bot's Connectors tab does (Bot admin): `set_bot_connector_levels` and
 * `add_bot_connector`, drawn as the tab draws a connector.
 */
export const botConnectorSettingsToolCards: SettingsToolCards = {
  set_bot_connector_levels: (props) => <SetBotConnectorLevelsCard {...props} />,
  add_bot_connector: (props) => <AddBotConnectorCard {...props} />,
};

/** Their approval card's body: the app, and each action's level before and after. */
export const botConnectorSettingsApprovalBodies: SettingsApprovalBodies = {
  set_bot_connector_levels: BotConnectorApproval,
  add_bot_connector: BotConnectorApproval,
};
