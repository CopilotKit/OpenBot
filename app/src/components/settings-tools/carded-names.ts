/*
 * THE NAMES OF THE SETTINGS AND ROUTINES TOOLS THIS APP DRAWS AS A CARD, WITHOUT THE CARDS.
 *
 * Every run says which cards the app draws (lib/copilot/drawn-cards.ts), and the signed-in layout
 * starts every run, so what the declaration imports is loaded on every page. Read from the cards
 * themselves (settings-tool-card.tsx), it brought all of them, with their charts, into every page:
 * about 0.9 MB of script that only a conversation showing one of those cards draws. So the names are
 * written here, in the order the cards are registered, and tests/drawn-cards.test.ts holds them to
 * the cards, name for name: a card added without its name here fails there, saying which.
 */

import { routinesToolOf, settingsToolOf } from "./registry";

/** The settings app's half of a tool's ref (`openbot-settings/<tool>`). */
export const SETTINGS_REF_PREFIX = "openbot-settings/";
/** The Routines app's half of a tool's ref (`routines/<tool>`). */
export const ROUTINES_REF_PREFIX = "routines/";

/** Every settings tool drawn as a card, by name, as settings-tool-card.tsx registers them. */
export const CARDED_SETTINGS_TOOLS: readonly string[] = [
  "get_my_settings",
  "get_my_bots",
  "get_organization_settings",
  "get_openbot_update",
  "where_do_i_change",
  "how_do_i",
  "update_my_settings",
  "update_my_bot",
  "update_bot_apps",
  "add_custom_mcp",
  "update_organization_settings",
  "manage_people",
  "manage_teams",
  "manage_app_for_org",
  "manage_organization",
  "offer_model_choice",
  "offer_conversation_move",
  "manage_skills",
  "get_my_skills",
  "review_learned_skills",
  "get_learned_skills",
  "manage_memory",
  "get_my_memories",
  "edit_learned_skill",
  "forget_learned_skill",
  "move_learned_skill",
  "search_openbot_docs",
  "find_connectors",
  "manage_bot",
  "share_bot",
  "manage_bot_model_gateway",
  "manage_bot_access",
  "manage_approval_rules",
  "manage_boundaries",
  "check_what_if",
  "search_activity",
  "manage_my_connections",
  "manage_my_membership",
  "create_my_windows_computer",
  "manage_chief_of_staff",
  "get_usage",
  "get_run_usage",
  "get_plan_price",
  "manage_enterprise_history",
  "report_a_bug",
  "get_license",
  "ask_for_more_time",
  "create_bot",
  "write_skill",
  "get_code_from_github",
  "save_code_to_github",
  "get_proactivity_activity",
  "raise_held_back_item",
  "manage_conversation",
  "arrange_my_bots",
  "list_conversation_files",
  "manage_shared_conversation",
  "manage_tasks_list",
  "manage_agents",
  "manage_event_wake_ups",
  "manage_bot_routines",
  "build_bot_routine",
  "manage_bot_folders",
  "edit_bot_determined_file",
  "set_bot_models",
  "manage_bot_sharing",
  "bot_shared_conversations",
  "set_bot_connector_levels",
  "add_bot_connector",
  "list_bot_app_requests",
  "approve_bot_app_request",
  "decline_bot_app_request",
  "get_bot_usage",
  "manage_bot_spend_limit",
  "get_bot_audit_log",
  "manage_support_access",
  "stop_jobs",
];

/** Every Routines tool drawn as a card, by name (settings-tool-cards-routines.tsx). */
export const CARDED_ROUTINES_TOOLS: readonly string[] = [
  "run_routine",
  "delete_goal",
  "list_check_ins",
  "update_check_in",
  "delete_check_in",
  "update_trigger",
  "run_trigger_sample",
  "list_github_event_sources",
  "disconnect_github_events",
];

/** The license's cards (settings-tool-cards-licence.tsx), declared only where OpenBot has a license of its own. */
export const LICENCE_CARDED_TOOLS: readonly string[] = [
  "get_license",
  "ask_for_more_time",
];

/** The settings tools whose approval card draws a body of their own, by name (settings-tool-card.tsx). */
export const SETTINGS_TOOLS_WITH_APPROVAL_BODIES: readonly string[] = [
  "add_custom_mcp",
  "update_my_bot",
  "update_organization_settings",
  "manage_people",
  "manage_teams",
  "manage_app_for_org",
  "manage_organization",
  "manage_skills",
  "review_learned_skills",
  "manage_memory",
  "edit_learned_skill",
  "forget_learned_skill",
  "move_learned_skill",
  "manage_bot",
  "share_bot",
  "manage_bot_model_gateway",
  "manage_bot_access",
  "manage_approval_rules",
  "manage_boundaries",
  "manage_chief_of_staff",
  "manage_enterprise_history",
  "report_a_bug",
  "ask_for_more_time",
  "create_bot",
  "write_skill",
  "save_code_to_github",
  "raise_held_back_item",
  "manage_conversation",
  "manage_shared_conversation",
  "arrange_my_bots",
  "manage_tasks_list",
  "manage_agents",
  "manage_event_wake_ups",
  "manage_bot_routines",
  "build_bot_routine",
  "manage_bot_folders",
  "edit_bot_determined_file",
  "set_bot_models",
  "manage_bot_sharing",
  "set_bot_connector_levels",
  "add_bot_connector",
  "approve_bot_app_request",
  "decline_bot_app_request",
  "manage_support_access",
  "stop_jobs",
];

/** The Routines tools whose approval card draws a body of their own, by name. */
export const ROUTINES_TOOLS_WITH_APPROVAL_BODIES: readonly string[] = [
  "run_routine",
  "delete_goal",
  "delete_check_in",
  "update_trigger",
  "run_trigger_sample",
  "disconnect_github_events",
];

/** Whether the call by this name (`mcp__openbot-settings__<tool>`, `mcp__routines__<tool>`) has a card. */
export function hasSettingsToolCard(name: string): boolean {
  const settings = settingsToolOf(name);
  if (settings) return CARDED_SETTINGS_TOOLS.includes(settings);
  const routines = routinesToolOf(name);
  return routines !== null && CARDED_ROUTINES_TOOLS.includes(routines);
}

/** Whether the approval of the tool by this ref (`openbot-settings/<tool>`, `routines/<tool>`) has its own body. */
export function hasSettingsApprovalBody(toolRef: string): boolean {
  if (toolRef.startsWith(SETTINGS_REF_PREFIX))
    return SETTINGS_TOOLS_WITH_APPROVAL_BODIES.includes(
      toolRef.slice(SETTINGS_REF_PREFIX.length),
    );
  if (toolRef.startsWith(ROUTINES_REF_PREFIX))
    return ROUTINES_TOOLS_WITH_APPROVAL_BODIES.includes(
      toolRef.slice(ROUTINES_REF_PREFIX.length),
    );
  return false;
}

/**
 * Every settings and Routines tool drawn as a card here, by ref (`openbot-settings/add_custom_mcp`),
 * for the run to declare. A settings tool with no card is drawn as a plain line, and its result is
 * never said to have one.
 */
export function cardedToolRefs(): string[] {
  return [
    ...CARDED_SETTINGS_TOOLS.map((tool) => `${SETTINGS_REF_PREFIX}${tool}`),
    ...CARDED_ROUTINES_TOOLS.map((tool) => `${ROUTINES_REF_PREFIX}${tool}`),
  ];
}
