/**
 * The settings tools behind Bot Admin, by name: the ones the server marks `feature: botAdmin` and
 * offers only where Bot Admin is (bot-admin/gate.ts, the deployment's test group).
 *
 * WHY A LIST HERE. Anything of Bot Admin that goes into a run where it is off changes what every Bot
 * there is sent. FOUND IN THE END-TO-END TEST (17 Dec 2026): the web app declared the cards it draws
 * for Bot Admin's tools in every run's `forwardedProps` (`openbotCards`), in every organization, so a
 * stock AG-UI agent in one without Bot Admin was sent 20 names it had never been sent, 788 bytes on
 * every message. The app names a Bot Admin card only where Bot Admin is offered
 * (`app/src/lib/copilot/drawn-cards.ts`), so everyone else's runs are what they were, byte for byte.
 *
 * The server's test holds this list to the tools it marks `botAdmin`, both ways
 * (`server/tests/bot-admin-tools-listed.test.ts`), so a Bot Admin tool added there without being named
 * here fails before it ships.
 */
export const BOT_ADMIN_SETTINGS_TOOLS: readonly string[] = Object.freeze([
  "manage_bot_access",
  "list_bot_app_requests",
  "approve_bot_app_request",
  "decline_bot_app_request",
  "get_bot_audit_log",
  "set_bot_connector_levels",
  "add_bot_connector",
  "edit_bot_determined_file",
  "set_bot_models",
  "manage_bot_folders",
  "build_bot_routine",
  "manage_bot_routines",
  "manage_bot_sharing",
  "bot_shared_conversations",
  "manage_bot_spend_limit",
  "get_bot_usage",
  "edit_learned_skill",
  "forget_learned_skill",
  "move_learned_skill",
  "manage_support_access",
]);

const BOT_ADMIN = new Set(BOT_ADMIN_SETTINGS_TOOLS);

/** The settings app's half of a tool's ref (`openbot-settings/<tool>`). */
const SETTINGS_REF_PREFIX = "openbot-settings/";

/** Whether a tool's ref (`openbot-settings/<tool>`) is one of Bot Admin's. */
export function isBotAdminSettingsRef(ref: string): boolean {
  return (
    ref.startsWith(SETTINGS_REF_PREFIX) &&
    BOT_ADMIN.has(ref.slice(SETTINGS_REF_PREFIX.length))
  );
}
