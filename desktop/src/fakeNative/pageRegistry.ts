/*
 * Every Desktop page command the OpenBot app can call when OpenBot Desktop shows it: the commands
 * of desktop_page.rs, the two of the notification plugin, and the event plugin's listen and
 * unlisten, which the app asks to hear the window's own focus and blur
 * (lib/desktop/window-attention.ts) and does without when the shell refuses them.
 * pageRegistry.test.ts keeps this list in step with the Rust source and with the app.
 */
export const PAGE_PLUGIN = "plugin:openbot-desktop";

export const PAGE_COMMANDS = [
  "plugin:event|listen",
  "plugin:event|unlisten",
  "plugin:notification|is_permission_granted",
  "plugin:notification|request_permission",
  "plugin:openbot-desktop|agent_sync",
  "plugin:openbot-desktop|ai_connection",
  "plugin:openbot-desktop|ai_providers",
  "plugin:openbot-desktop|appearance",
  "plugin:openbot-desktop|await_sign_in_redirect",
  "plugin:openbot-desktop|back_to_cloud",
  "plugin:openbot-desktop|begin_plan_sign_in",
  "plugin:openbot-desktop|begin_provider_sign_in",
  "plugin:openbot-desktop|begin_sign_in_redirect",
  "plugin:openbot-desktop|cancel_plan_sign_in",
  "plugin:openbot-desktop|cancel_provider_sign_in",
  "plugin:openbot-desktop|cancel_sign_in_redirect",
  "plugin:openbot-desktop|change_ai_connection",
  "plugin:openbot-desktop|change_connection",
  "plugin:openbot-desktop|check_update",
  "plugin:openbot-desktop|connection",
  "plugin:openbot-desktop|dismiss_update",
  "plugin:openbot-desktop|earlier_openbot",
  "plugin:openbot-desktop|finish_plan_sign_in",
  "plugin:openbot-desktop|finish_provider_sign_in",
  "plugin:openbot-desktop|install_update",
  "plugin:openbot-desktop|intelligence",
  "plugin:openbot-desktop|licence",
  "plugin:openbot-desktop|licence_sign_in",
  "plugin:openbot-desktop|licence_terms",
  "plugin:openbot-desktop|move_to_cloud",
  "plugin:openbot-desktop|notify",
  "plugin:openbot-desktop|onepassword_available",
  "plugin:openbot-desktop|onepassword_fill",
  "plugin:openbot-desktop|open_earlier",
  "plugin:openbot-desktop|open_in_browser",
  "plugin:openbot-desktop|open_logs",
  "plugin:openbot-desktop|prepare_ai_connection",
  "plugin:openbot-desktop|quit",
  "plugin:openbot-desktop|record_problem",
  "plugin:openbot-desktop|remove_earlier",
  "plugin:openbot-desktop|renew_licence",
  "plugin:openbot-desktop|restart",
  "plugin:openbot-desktop|save_download",
  "plugin:openbot-desktop|save_logs",
  "plugin:openbot-desktop|set_agent_sync",
  "plugin:openbot-desktop|set_organization",
  "plugin:openbot-desktop|set_usage_data",
  "plugin:openbot-desktop|settle_ai_connection",
  "plugin:openbot-desktop|show_download",
  "plugin:openbot-desktop|sign_in_refused",
  "plugin:openbot-desktop|sign_in_with_browser",
  "plugin:openbot-desktop|sign_out",
  "plugin:openbot-desktop|speech_abort",
  "plugin:openbot-desktop|speech_available",
  "plugin:openbot-desktop|speech_start",
  "plugin:openbot-desktop|speech_stop",
  "plugin:openbot-desktop|status",
  "plugin:openbot-desktop|sync_agents_now",
  "plugin:openbot-desktop|stop",
  "plugin:openbot-desktop|stop_earlier",
  "plugin:openbot-desktop|update_offer",
  "plugin:openbot-desktop|usage_data",
  "plugin:openbot-desktop|window_sign_in_failed",
  "plugin:openbot-desktop|window_signed_in",
  "plugin:openbot-desktop|zoom",
] as const;

export type PageCommand = (typeof PAGE_COMMANDS)[number];

/**
 * A resolved call to one of these sends the real window back to the setup screens
 * (app/src/lib/desktop/mutations.ts). `sign_in_refused` resolves only when the sign-in has ended;
 * it refuses, and the window stays, while the sign-in is kept. `window_sign_in_failed` puts the
 * setup window back at the connect screen, saying why. (`sign_in_with_browser` is not one: once
 * the browser signs in, the window goes on to OpenBot's own page, not to setup.)
 */
export const HANDBACK_COMMANDS = [
  "plugin:openbot-desktop|change_ai_connection",
  "plugin:openbot-desktop|change_connection",
  "plugin:openbot-desktop|move_to_cloud",
  "plugin:openbot-desktop|sign_in_refused",
  "plugin:openbot-desktop|sign_out",
  "plugin:openbot-desktop|stop",
  "plugin:openbot-desktop|window_sign_in_failed",
] as const;
