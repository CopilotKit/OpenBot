import {
  ApproveBotAppRequestCard,
  BotAppRequestApproval,
  DeclineBotAppRequestCard,
  ListBotAppRequestsCard,
} from "./bot-app-request-cards";
import type { SettingsApprovalBodies, SettingsToolCards } from "./registry";

/**
 * The cards for a Bot's app requests (Bot admin): `list_bot_app_requests`,
 * `approve_bot_app_request` and `decline_bot_app_request`, drawn as the Connectors tab's Requests
 * section draws a request.
 */
export const botAppRequestSettingsToolCards: SettingsToolCards = {
  list_bot_app_requests: (props) => <ListBotAppRequestsCard {...props} />,
  approve_bot_app_request: (props) => <ApproveBotAppRequestCard {...props} />,
  decline_bot_app_request: (props) => <DeclineBotAppRequestCard {...props} />,
};

/** Their approval card's body: what the decision does, the app, and a decline's note. */
export const botAppRequestSettingsApprovalBodies: SettingsApprovalBodies = {
  approve_bot_app_request: BotAppRequestApproval,
  decline_bot_app_request: BotAppRequestApproval,
};
