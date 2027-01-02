import { appToolName, connectorName, humanise } from "./tool-name";
import { lowerFirst } from "./tool-name-words";

/**
 * What an Activity or Audit row is about, in words: the What column, where the trail's own names
 * (`mcp.tools_discovered`, `computer_write_file`) used to show as they are stored.
 *
 * Every phrase is what was asked for, not what came of it ("Save a file", not "Saved a file"),
 * because the Decision beside it says what came of it, and an action that was blocked or failed
 * must not read as done. That is why a computer's actions have their own words here rather than
 * the conversation's past-tense step labels. An app's tool keeps the words a conversation gives it
 * (`appToolName`), which are already the action itself.
 *
 * The stored names are not lost: the CSV export carries them unchanged, the search box finds a row
 * by them, and Admin shows one on hover.
 */

/** A computer's or this computer's actions, by the tool name an action row records. */
const ACTIONS: Readonly<Record<string, string>> = {
  computer_navigate: "Open a page",
  computer_read: "Read a page",
  computer_snapshot: "Inspect a page",
  computer_click: "Click on a page",
  computer_type: "Fill in a field",
  computer_key: "Press a key",
  computer_scroll: "Scroll a page",
  computer_screenshot: "Take a screenshot",
  computer_list_files: "List files",
  computer_read_file: "Read a file",
  computer_write_file: "Save a file",
  computer_run_command: "Run a command",
  computer_download_file: "Download a file",
  computer_send_file: "Send a file",
  computer_handoff: "Hand the computer to a person",
  computer_request_help: "Ask a person for help",
  computer_request_secret: "Ask a person to fill in a field",
  computer_request_sign_in: "Ask a person to sign in",
  host_list_folders: "Check your folders",
  host_list_files: "List files",
  host_read_file: "Read a file",
  host_write_file: "Save a file",
  host_run_command: "Run a command",
  "bot/message_bot": "Ask another Bot",
  "openbot/share_private_information": "Share private information",
};

/**
 * Every event the trail records, by the type it is stored under. The server's own test
 * fails on a type the server registers without words here, so a new one cannot reach the screen as
 * its stored name.
 */
export const AUDIT_EVENT_WORDS: Readonly<Record<string, string>> = {
  "ai_connection.replaced": "Change the AI provider",
  "ai_connection.removed": "Disconnect the AI provider",
  "personal_ai_connection.replaced": "Connect a personal AI",
  "personal_ai_connection.removed": "Remove a personal AI",
  "personal_ai_connection.signed_in": "Sign in to an AI provider",
  "ai_connection.default_changed": "Change the default AI",
  "ai_connection.signed_in": "Sign in to an AI provider for everyone",
  "personal_ai_connection.default_changed": "Change your default AI",
  "service_terms.accepted": "Agree to the terms",
  "support_access.turned_on": "Turn on support access",
  "support_access.changed": "Change when support access ends",
  "support_access.turned_off": "Turn off support access",
  "support_session.entered": "Enter as support",
  "support_session.exited": "Leave a support session",
  "support_session.refused": "Try something support can't do",
  "configuration.changed": "Change a setting",
  "credential.created": "Save a credential",
  "credential.rotated": "Replace a credential",
  "credential.rotation_refused": "Replace a credential",
  "credential.revoked": "Remove a credential",
  "channel.routed": "Choose a Bot for a message",
  "channel.deleted": "Delete a conversation",
  "delivery.received": "Receive a message",
  "delivery.sent": "Send a message",
  "delivery.opted_out": "Stop receiving messages",
  "delivery.failed": "Send a message",
  "delivery.linked": "Connect a messaging app",
  "delivery.unlinked": "Disconnect a messaging app",
  "agent.dial_refused": "Reach a Bot",
  "agent.stream_stalled": "Reply",
  "agent.tool_limit_refused": "Start a reply",
  "agent.handoff_offered": "Hand work to another Bot",
  "agent.handoff_refused": "Hand work to another Bot",
  "agent.handoff_delivered": "Hand work to another Bot",
  "agent.handoff_failed": "Hand work to another Bot",
  "agent.handoff_retried": "Hand work to another Bot",
  // A Bot giving part of its own work to a fresh run of itself: the chat's Subtask card.
  "agent.subagent_started": "Start a subtask",
  "agent.subagent_finished": "Do a subtask",
  "agent.subagent_handed_back": "Do a subtask",
  "agent.subagent_failed": "Do a subtask",
  "agent.escalated": "Pass work to a person",
  "agent.escalation_failed": "Pass work to a person",
  "agent.question_answered": "Answer a Bot's question",
  "agent.question_dismissed": "Answer a Bot's question",
  // A run that stopped at its step or spending limit, answered Keep going or Stop here.
  "agent.paused_run_answered": "Answer a Bot that paused",
  "mcp.tools_discovered": "Choose tools for a run",
  "mcp.call_succeeded": "Use a connector",
  "mcp.call_rejected": "Use a connector",
  "mcp.call_failed": "Use a connector",
  "mcp.callback_refused": "Use a connector",
  // A change a Bot admin's test of a routine counted as done without sending it.
  "mcp.call_simulated": "Try a connector in a routine test",
  // Said as what it is for: an app's sign-in, set up or read back. Admin hovers for the stored name.
  "mcp.oauth_client_registered": "Set up a connector's sign-in",
  "mcp.oauth_client_read_failed": "Check a connector's sign-in",
  "mcp.connection_verified": "Check a connection",
  "mcp.account_connected": "Connect an account",
  "mcp.authorization_unreconciled": "Finish connecting an account",
  "mcp.account_disconnected": "Disconnect an account",
  "mcp.authorization_cancelled": "Cancel connecting an account",
  "mcp.cancelled_grant_left_live": "Cancel connecting an account",
  "mcp.account_mode_changed": "Change whose account a connector uses",
  "shared_use.requested": "Ask to use a shared account",
  "shared_use.approved": "Approve a shared account",
  "shared_use.declined": "Decline a shared account",
  "shared_use.owner_approved": "Approve a shared account",
  "shared_use.owner_withdrawn": "Withdraw a shared account",
  "app_access.requested": "Ask for a connector",
  "app_access.cancelled": "Cancel a request for a connector",
  "app_access.approved": "Approve a request for a connector",
  "app_access.dismissed": "Dismiss a request for a connector",
  "app_access.superseded":
    "Close a request for a connector nobody needs to answer",
  "app_access.refused": "Ask for a connector",
  // A Bot's owner switching an app on or off for their own Bot: nothing is shared with anybody.
  "app_access.owner_granted": "Give a Bot a connector",
  "app_access.owner_revoked": "Take a connector from a Bot",
  "plugin.grants_translated": "Choose a Bot's actions from a description",
  "plugin.grants_changed": "Change a Bot's actions in a connector",
  // Bot admin's levels for an app's actions on one Bot: Allowed, Ask first or Off.
  "bot.action_levels_changed": "Change what a Bot may do in a connector",
  "computer.action_allowed": "Use the computer",
  "computer.action_refused": "Use the computer",
  "computer.action_failed": "Use the computer",
  "computer.action_stopped": "Use the computer",
  // A file a Bot pulled from its computer to send to the person, which never reached them.
  "file.send_refused": "Send a file",
  "file.send_failed": "Send a file",
  "computer.help_requested": "Ask a person for help",
  "computer.help_cancelled": "Cancel a request for help",
  "computer.control_taken": "Take control of the computer",
  "computer.control_released": "Hand the computer back",
  // A person's Windows computer, which they and their Bot take turns on.
  "computer.desktop_interference": "Use the Windows computer while the Bot was",
  "computer.desktop_unavailable": "Reach the Windows computer",
  "computer.desktop_recording_started":
    "Start recording on the Windows computer",
  "computer.desktop_recording_stopped":
    "Stop recording on the Windows computer",
  "computer.desktop_recording_gap": "Record on the Windows computer",
  "computer.desktop_connected": "Connect a Windows computer",
  "computer.desktop_connect_refused": "Connect a Windows computer",
  "computer.windows_created": "Create a Windows computer",
  "computer.windows_create_failed": "Windows computer creation failed",
  "computer.windows_removed": "Remove a Windows computer",
  "computer.windows_slept": "Put a Windows computer to sleep",
  "computer.windows_woken": "Wake a Windows computer",
  // Both are the removal of a Windows VM the cloud would not delete the first time: the first is
  // written when that removal first fails (the VM is still in the cloud), the second for every
  // successful removal, even one that worked on the first try, and for a VM found gone only after
  // an earlier removal had failed. The sweep and organization deletion both write it. Said as the
  // action asked for, as every phrase here is, so they share words and the Decision beside a row
  // says how it ended. The type filter shows one entry per type, so the two get their own filter
  // words in TYPE_WORDS below.
  "computer.windows_left_behind":
    "Remove a Windows VM left behind in the cloud",
  "computer.windows_left_behind_removed":
    "Remove a Windows VM left behind in the cloud",
  "computer.secret_requested": "Ask a person to fill in a field",
  "computer.secret_supplied": "Fill in a field for a Bot",
  "computer.sign_in_requested": "Ask a person to sign in",
  "computer.sign_in_code_requested": "Ask for a sign-in code",
  "computer.sign_in_completed": "Sign in on the computer",
  "computer.sign_in_failed": "Sign in on the computer",
  "computer.sign_in_cancelled": "Cancel a sign-in",
  "computer.sign_in_back_to_form": "Go back to the private sign-in",
  "computer.stopped": "Stop the computer",
  "computer.reset": "Reset the computer",
  "computer.browser_cleared": "Clear the browser",
  "computer.browser_signed_out": "Sign the browser out of a site",
  "computer.updated": "Update the computer",
  "computer.restore_requested": "Restore the computer from a saved copy",
  "computer.restore_finished": "Finish restoring the computer",
  "computer.suspended": "Turn off an idle computer",
  "computer.resumed": "Start a computer again",
  "computer.watched": "Watch the computer",
  "computer.replaced": "Replace a broken computer",
  "computer.network_refused": "Reach a site from the computer",
  "computer.terminal_command": "Run a command in the terminal",
  "computer.reports_dropped": "Keep a record of the computer",
  "computer.limit_reached": "Start a new computer",
  "computer.policy_loaded": "Start the computer",
  "computer.policy_changed": "Change the boundaries",
  "computer.policy_translated": "Write a boundary from a description",
  "computer.policy_converted": "Move a boundary to the new rule language",
  "computer.isolation_loaded": "Start the computer",
  "computer.terminated": "Shut down a computer",
  "computer.terminated_inactive": "Shut down an idle computer",
  "computer.removed_unused": "Remove an unused computer",
  "password.saved": "Save a login",
  "password.deleted": "Delete a login",
  "bot.declined": "Decline a request",
  "bot.created": "Create a Bot",
  "bot.updated": "Change a Bot",
  "bot.duplicated": "Duplicate a Bot",
  "bot.hidden": "Hide a Bot",
  "bot.unhidden": "Show a Bot",
  "bot.pinned": "Pin a Bot",
  "bot.unpinned": "Unpin a Bot",
  "bot.deleted": "Delete a Bot",
  "bot.callback_token_issued": "Issue a Bot's callback token",
  "bot.callback_token_revoked": "Revoke a Bot's callback token",
  "bot_folder.created": "Create a folder of Bots",
  "bot_folder.updated": "Rename or move a folder of Bots",
  "bot_folder.deleted": "Delete a folder of Bots",
  "bot.placed": "Move a Bot to a folder",
  "bot_agent.created": "Add an agent",
  "bot_agent.updated": "Change an agent",
  "bot_agent.deleted": "Delete an agent",
  "bot_agent.callback_token_issued": "Issue an agent's callback token",
  "bot_agent.callback_token_revoked": "Revoke an agent's callback token",
  "bot.delegation_changed": "Change how a Bot hands out work",
  // Bot Admin: its owner or an admin gave it to someone else, or its owner left and an admin took it.
  "bot.owner_transferred": "Give a Bot a new owner",
  "bot.isolation_refused": "Give a Bot its own computer",
  // A member opening a Bot that runs on their own server to everyone, which only an admin may do.
  "bot.share_refused": "Share a Bot with everyone",
  "bot.paused": "Pause a Bot",
  "bot.resumed": "Resume a Bot",
  "bot.reset": "Reset a Bot",
  "bot.notifications_changed": "Change a Bot's notifications",
  "bot.follow_up_scheduled": "Schedule a follow-up",
  "bot.follow_up_cancelled": "Cancel a follow-up",
  "bot.handoff_stopped": "Stop handing work on",
  // Started by OpenBot, not a person: nothing the Bot raised got an answer in 14 days.
  "bot.check_ins_paused": "Pause a Bot's check-ins that got no answer",
  "bot.access_granted": "Share a Bot",
  "bot.access_revoked": "Stop sharing a Bot",
  "bot_admin.routine_paused": "Pause a Bot's routine or trigger",
  "bot_admin.routine_resumed": "Resume a Bot's routine or trigger",
  // Bot admin's routine builder: a routine drafted from a description, changed, tested now, or made
  // to start from an app event.
  "bot_admin.routine_drafted": "Draft a Bot's routine",
  "bot_admin.routine_changed": "Change a Bot's routine",
  "bot_admin.routine_tested": "Test a Bot's routine",
  "bot_admin.routine_trigger_made":
    "Start a Bot's routine from a connector event",
  // A Bot's monthly spend limit, set, changed or removed by an admin.
  "bot.spend_limit_changed": "Change a Bot's spend limit",
  // Bot Admin sharing: a Bot's Share conversations and Share learning, and one person's or team's level.
  "bot.sharing_changed": "Change what a Bot shares",
  "bot.principal_sharing_changed": "Change what a Bot shares with someone",
  // An admin's change that gave them access to the Bot's conversations, told to the people affected.
  "bot.conversation_access_self_granted":
    "Give yourself access to a Bot's conversations",
  // Bot Admin's audit log and traces: an admin exporting one run's trace, or a Bot's compliance file.
  "bot.trace_exported": "Export a run's trace",
  "bot.compliance_exported": "Export a Bot's compliance file",
  // A Bot working a task thread for the person, from their conversation.
  "task.delegated": "Start a task",
  "task.followed_up": "Tell a task more",
  "task.stopped": "Stop a task",
  "task.delegate_refused": "Start a task",
  "task.follow_up_refused": "Tell a task more",
  "task.stop_refused": "Stop a task",
  "component.granted": "Give a component to a Bot",
  "component.revoked": "Take a component from a Bot",
  "component.published": "Publish a component",
  "component.unpublished": "Unpublish a component",
  "component.draft_saved": "Save a component draft",
  "component.description_updated": "Update a component's description",
  "component.refused": "Show a component",
  "component.function_granted": "Let a component read data",
  "component.function_revoked": "Stop a component reading data",
  "component.function_called": "Read data for a component",
  "component.function_refused": "Read data for a component",
  "component.function_failed": "Read data for a component",
  "person.role_changed": "Change a person's role",
  "person.access_revoked": "Remove a person's access",
  "person.access_restored": "Restore a person's access",
  "person.suspended": "Suspend a person",
  "person.reactivated": "Reactivate a person",
  "person.signed_out": "Sign a person out of their devices",
  "person.admin_by_configuration": "Make a person an admin",
  "person.provisioned": "Add a person",
  "person.deprovisioned": "Remove a person",
  "person.reprovisioned": "Add a person back",
  // What happened to an organization itself, each on that organization's own trail, so the row
  // needs no "in an organization" to say where. "Member" keeps them apart from the person.* rows.
  "organization.created": "Create an organization",
  "organization.renamed": "Rename an organization",
  "organization.member_invited": "Invite a person",
  "organization.invitation_canceled": "Cancel an invitation",
  "organization.member_joined": "Join an organization",
  "organization.member_removed": "Remove a member",
  "organization.member_role_changed": "Change a member's role",
  "organization.plan_canceled": "Cancel the plan",
  "organization.plan_kept": "Keep the plan",
  "organization.deleted": "Delete an organization",
  "team.created": "Create a team",
  "team.updated": "Change a team",
  "team.deleted": "Delete a team",
  "team.member_added": "Add a person to a team",
  "team.member_role_changed": "Change a person's role in a team",
  "team.member_removed": "Remove a person from a team",
  "team.models_changed": "Change a team's models",
  "artifact.created": "Create an artifact",
  "artifact.edited": "Edit an artifact",
  "artifact.renamed": "Rename an artifact",
  "artifact.restored": "Restore an artifact's version",
  "artifact.duplicated": "Duplicate an artifact",
  "artifact.deleted": "Delete an artifact",
  "audit.exported": "Export events",
  "audit.retention_swept": "Delete old activity",
  "audit.asked": "Ask the audit trail",
  "what_if.asked": "Ask what would happen",
  "what_if.checked": "Check what would happen",
  "session.signed_in": "Sign in",
  "session.refused": "Sign in",
  "session.break_glass": "Use emergency sign-in",
  "auth.sessions_revoked": "Sign a person out everywhere",
  "identity_provider.registered": "Add an identity provider",
  "identity_provider.updated": "Change an identity provider",
  "identity_provider.removed": "Remove an identity provider",
  // The ways in that last past a sign-in: a key a script holds, and OpenBot's own apps.
  "api_key.created": "Create an API key",
  "api_key.revoked": "Delete an API key",
  "app_sign_in.approved": "Let an OpenBot app sign in",
  "app_sign_in.declined": "Turn down an OpenBot app's sign-in",
  "app_sign_in.tokens_issued": "Sign in to an OpenBot app",
  "app_sign_in.revoked": "Sign out of an OpenBot app",
  "session.revoked": "End a session",
  "sign_in_method.added": "Add a way to sign in",
  "sign_in_method.removed": "Remove a way to sign in",
  "person.directory_updated": "Change a person's groups",
  "identity.linked": "Link an account",
  "identity.unlinked": "Unlink an account",
  "identity.link_retired": "Retire a linked account",
  "routines.dispatch_refused": "Run a routine",
  "routines.run_requested": "Run a routine",
  "routine.created": "Create a routine",
  "routine.updated": "Change a routine",
  "routine.deleted": "Delete a routine",
  "routine.enabled_changed": "Turn a routine on or off",
  "responsibility.triggered": "Work on a goal",
  "approval.evaluated": "Check an action",
  "approval.person_decided": "Decide on an action",
  "approval.withdrawn": "Withdraw a request",
  "approval.requested": "Ask before an action",
  "approval.not_carried_out": "Carry out an approved action",
  "approval.rule_changed": "Change an approval rule",
  "approval.rules_translated": "Write approval rules from a description",
  "approval.guidance_changed": "Change guidance for auto-review",
  "approval.settings_changed": "Change approval settings",
  "capability.changed": "Change a permission",
  "capability.changes_translated":
    "Write permission changes from a description",
  "enterprise.setting_changed": "Change an organization setting",
  "network_policy.changed": "Change the network policy",
  "network_policy.removed": "Remove a network policy",
  "network_policy.translated": "Write a network allowlist from a description",
  "model.refused": "Use a model",
  // A person deleting their own account. Each row is on an organization's trail and outlives them.
  "account.deletion_refused": "Delete an account",
  "account.deletion_started": "Delete an account",
  "account.deleted": "Finish deleting an account",
  // Moving to OpenBot Cloud: what was packed up here, and what was brought in there.
  "move.export_started": "Export your Bots to move them",
  "move.exported": "Finish exporting your Bots",
  "move.export_failed": "Export your Bots to move them",
  "move.import_started": "Bring in Bots from a move",
  "move.imported": "Finish bringing in Bots",
  "move.import_failed": "Bring in Bots from a move",
  // An organization's Claude Enterprise or ChatGPT Enterprise history, kept in step every hour.
  "import_sync.connected": "Connect an enterprise history sync",
  "import_sync.paused": "Pause an enterprise history sync",
  "import_sync.resumed": "Resume an enterprise history sync",
  "import_sync.disconnected": "Disconnect an enterprise history sync",
  "import_sync.run_requested": "Sync enterprise history now",
  "team_bot.published": "Publish a Team Bot",
  "team_bot.unpublished": "Unpublish a Team Bot",
  "team_bot.assigned": "Assign a Team Bot",
  "team_bot.unassigned": "Unassign a Team Bot",
  "team_bot.consent_changed": "Answer a Team Bot asking to use your account",
  "team_bot.consents_cleared": "Forget your answers to Team Bots",
  "conversation.created": "Start a conversation",
  "conversation.renamed": "Rename a conversation",
  "conversation.member_added": "Add a person to a conversation",
  "conversation.member_removed": "Remove a person from a conversation",
  "conversation.member_joined": "Join a conversation a Bot shares",
  "conversation.owner_changed": "Make someone else a conversation's owner",
  "conversation.member_access_changed":
    "Change what a person may do in a conversation",
  "conversation.audience_changed":
    "Keep a conversation private, or share it again",
  "conversation.model_changed": "Choose a conversation's model",
  "conversation.bot_changed": "Choose which Bot carries a conversation on",
  "conversation.bot_added": "Add a Bot to a conversation",
  "conversation.bot_removed": "Remove a Bot from a conversation",
  "attachment.deleted": "Remove a file from a message",
  // A person at the wheel of a Bot's browser: Activity says they drove it, never what they typed.
  "computer.browser_steered": "Use a Bot's browser",
  "delivery.link_refused": "Connect a messaging app",
  "recorder.bearer_refused": "Use the Recorder",
  "recorder.connected": "Connect the Recorder",
  "recorder.connect_refused": "Connect the Recorder",
  "recorder.revoked": "Disconnect the Recorder",
  "recorder.sign_out_failed": "Sign the Recorder out",
  "recorder.trajectory_refused": "Save a recording",
  "learning.sharing_changed": "Change what is shared for learning",
  "learning.skill_opened": "Open a skill for review",
  "learning.skill_closed": "Close a skill review",
  "learning.sharing_requested": "Ask to share a learned skill",
  "learning.sharing_decided": "Answer a request to share a learned skill",
  // A skill in a Bot's learned folder, from Bot admin: edited, forgotten, or kept as the Bot's own.
  "learning.learned_skill_edited": "Edit a learned skill",
  "learning.learned_skill_forgotten": "Forget a learned skill",
  "learning.learned_skill_moved": "Keep a learned skill as a Bot's own",
  "artifact.shared": "Share an artifact",
  "artifact.unshared": "Stop sharing an artifact",
  "artifact.visibility_changed": "Change who an artifact is open to",
  "artifact.invited": "Invite someone outside to an artifact",
  "artifact.invite_revoked": "Take back an artifact invitation",
  "artifact.invite_redeemed": "Open an artifact with an invitation",
  "artifact.access_requested": "Ask for access to an artifact",
  "artifact.access_request_dismissed": "Turn down a request for access",
  "artifact.policy_changed": "Change the artifact policy",
  "artifact.comment_created": "Comment on an artifact",
  "artifact.comment_deleted": "Delete a comment on an artifact",
  "artifact.comment_resolved": "Resolve a comment on an artifact",
  "artifact.comment_reopened": "Reopen a comment on an artifact",
  "artifact.comment_sent_to_bot": "Send a comment to a Bot",
  "artifact.page_permission_set": "Allow or refuse a page",
  "artifact.page_model_asked": "Ask the model from a page",
  "memory.remembered": "Remember something about you",
  "memory.confirmed": "Confirm a memory",
  "memory.declined": "Turn down a memory",
  "memory.updated": "Change a memory",
  "memory.forgotten": "Forget a memory",
  "memory.imported": "Read memories in from a connector",
};

/**
 * An action as a row names it: a computer's or this computer's (`computer_write_file`,
 * `host/write_file`, the bare `click` one older row records), an app's tool (`gmail/send_email`),
 * one of OpenBot's own (`bot/message_bot`), or an app's whole account (`gmail/*`). A name this has
 * no words for is split into words, never shown as stored.
 */
export function auditActionWords(action: string): string {
  const known = [
    action,
    action.replace(/^host\//, "host_"),
    `computer_${action}`,
  ].find((name) => Object.hasOwn(ACTIONS, name));
  if (known && ACTIONS[known]) return ACTIONS[known];
  const slash = action.indexOf("/");
  const app = action.slice(0, slash);
  const tool = action.slice(slash + 1);
  if (slash <= 0 || !tool)
    return humanise(action.replace(/^(computer|host)_/, ""));
  return tool === "*"
    ? `Use ${connectorName(app)}`
    : appToolName(app, tool).label;
}

/**
 * A configuration row's change in words, read from the `change` its payload names: the plugin
 * store's own changes, which OpenBot makes by itself as well as a person does (it gives every Bot
 * Routines' tools at every start, and in the personal edition every app's tools). Any other change
 * answers nothing, and the row keeps "Change a setting".
 */
export function auditChangeWords(
  payload: Record<string, unknown>,
): string | undefined {
  const { change, kind } = payload;
  if (change === "plugin_granted") {
    if (kind === "skill") return "Give a Bot a skill";
    if (kind === "bot") return "Let a Bot ask another Bot";
    // One row names every tool a Bot was given at once; see `grantTools` on the server.
    return Array.isArray(payload.refs) && payload.refs.length > 1
      ? "Give a Bot tools"
      : "Give a Bot a tool";
  }
  if (change === "plugin_revoked") {
    if (kind === "skill") return "Take a skill from a Bot";
    if (kind === "bot") return "Stop a Bot asking another Bot";
    return "Take a tool from a Bot";
  }
  return typeof change === "string" && Object.hasOwn(CHANGES, change)
    ? CHANGES[change]
    : undefined;
}

const CHANGES: Readonly<Record<string, string>> = {
  mcp_server_added: "Turn on a connector",
  mcp_server_removed: "Turn off a connector",
  skill_installed: "Save a skill",
  skill_uninstalled: "Delete a skill",
  // A person's folders on their own computer, from Settings > Computer; see host-access/routes.ts.
  host_folder_granted: "Give a Bot a folder",
  host_folder_revoked: "Take a folder from a Bot",
  host_access_stopped: "Stop folder access",
  // OpenBot Desktop handing back the folders it still held after OpenBot restarted.
  host_folder_restored: "Give a Bot its folder back",
  // OpenBot choosing the Learning space every Bot learns into, at its first start.
  default_container_assigned_automatically: "Set up Learning",
  // An admin asking OpenBot by CopilotKit for longer, from Admin's License page, the bar or a Bot.
  licence_extension_requested: "Ask for more time on the license",
};

/**
 * Why a Bot's task action was refused, by the code its row records (`payload.reason` on
 * `task.delegate_refused`, `task.follow_up_refused` and `task.stop_refused`), in a person's words.
 * The row never holds the sentence the Bot was told: that one is written for the model.
 */
export const TASK_REFUSAL_WORDS: Readonly<Record<string, string>> = {
  missing_brief: "The Bot didn't say what the task should do.",
  missing_message: "The Bot didn't say what to tell the task.",
  missing_task: "The Bot didn't say which task to stop.",
  cap_reached: "The Bot had already started as many tasks as one reply can.",
  cannot_follow_up: "Tasks here can't be told more once they start.",
  no_tasks: "This conversation hasn't started any tasks.",
  no_match: "No task in this conversation matched.",
  unknown_agent: "The Bot named an agent it doesn't have.",
  unknown_model: "The Bot named a model that isn't connected.",
  several_match: "More than one task matched, so nothing changed.",
  words_fit_other:
    "The person's words fit a different task, so nothing was stopped.",
  already_over: "The task had already ended.",
  tag_unclear:
    "More than one of the person's Bots has the name they tagged, so the Bot asked which one.",
  reply_target:
    "The person was replying to a different task, so the Bot asked which they meant.",
};

/** A refused task action's reason in words, or nothing for a code this has no words for. */
export function taskRefusalWords(reason: unknown): string | undefined {
  return typeof reason === "string" && Object.hasOwn(TASK_REFUSAL_WORDS, reason)
    ? TASK_REFUSAL_WORDS[reason]
    : undefined;
}

/**
 * What each of a component's data functions reads, in a person's words. The server's own test
 * fails on a function the server ships without words here.
 */
export const DATA_FUNCTION_WORDS: Readonly<Record<string, string>> = {
  botActivity: "your Bots' activity",
  recentRefusals: "what was refused",
};

/**
 * The data a component was given or read, in words: "your Bots' activity and what was refused".
 * A function with no words of its own is split into words, never shown as stored.
 */
export function dataWords(functions: readonly string[]): string {
  const words = functions.map((name) =>
    Object.hasOwn(DATA_FUNCTION_WORDS, name)
      ? (DATA_FUNCTION_WORDS[name] as string)
      : humanise(name).toLowerCase(),
  );
  return words.length > 1
    ? `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`
    : (words[0] ?? "");
}

/** How many of an app's tools a row names one by one before it says how many more. */
const TOOLS_NAMED = 2;

/**
 * An app's tools, by their `app/tool` refs, in words with the app: "Send email on Gmail", "Create
 * goal, list goals and 5 more on Routines". What a row gave or took, for a page anybody
 * can open, where the refs themselves are never shown.
 */
export function appToolsWords(refs: readonly string[]): string {
  const first = refs[0] ?? "";
  const app = first.slice(0, Math.max(first.indexOf("/"), 0)) || first;
  const named = refs
    .slice(0, refs.length > TOOLS_NAMED + 1 ? TOOLS_NAMED : refs.length)
    .map((ref, index) => {
      const words = auditActionWords(ref);
      return index === 0 ? words : lowerFirst(words);
    });
  const more = refs.length - named.length;
  const list =
    more > 0
      ? `${named.join(", ")} and ${more} more`
      : named.length > 1
        ? `${named.slice(0, -1).join(", ")} and ${named.at(-1)}`
        : (named[0] ?? "");
  return `${list} on ${connectorName(app)}`;
}

/**
 * An event in words: its own entry above, or, for a type older rows carry that no longer has one,
 * its stored name split into words. Never the stored name as it is.
 */
export function auditEventWords(eventType: string): string {
  return Object.hasOwn(AUDIT_EVENT_WORDS, eventType)
    ? (AUDIT_EVENT_WORDS[eventType] as string)
    : humanise(
        eventType
          .replace(/^mcp\./, "connector.")
          .replace(/^agent\./, "bot.")
          .replace(/\./g, " "),
      );
}

/**
 * The stored names whose words, as a row's What says them, hold what somebody typed: what the
 * server's search of the trail (`search` on listAuditEvents) matches beside the stored text, so
 * "save a file" finds `computer_write_file` and `host/write_file` over the whole trail, as the search
 * box found them in the rows it had loaded. Ignoring case; blank names nothing.
 *
 * - `eventTypes`: types whose words hold it (`auditEventWords`).
 * - `actions`: action names as a row stores them in `action`, an approval's `tool` or an app call's
 *   target: `computer_write_file`, the bare `write_file` an older row records, `host/write_file`.
 * - `changes`: a `configuration.changed` row's `change` whose words hold it (`auditChangeWords`).
 */
export function storedNamesWorded(typed: string): {
  eventTypes: string[];
  actions: string[];
  changes: string[];
} {
  const wanted = typed.trim().toLowerCase();
  if (wanted === "") return { eventTypes: [], actions: [], changes: [] };
  const holds = (words: string | undefined) =>
    words?.toLowerCase().includes(wanted) === true;
  const eventTypes = Object.keys(AUDIT_EVENT_WORDS).filter((type) =>
    holds(auditEventWords(type)),
  );
  const actions = Object.keys(ACTIONS)
    .filter((name) => holds(ACTIONS[name]))
    .flatMap((name) =>
      name.startsWith("host_")
        ? [name, `host/${name.slice("host_".length)}`]
        : name.startsWith("computer_")
          ? [name, name.slice("computer_".length)]
          : [name],
    );
  // Every way a plugin change is said, by what it gave or took; the rest by their own words.
  const changes = ["plugin_granted", "plugin_revoked", ...Object.keys(CHANGES)]
    .filter((change) =>
      [
        { change },
        { change, kind: "skill" },
        { change, kind: "bot" },
        { change, refs: ["a/b", "a/c"] },
      ].some((payload) => holds(auditChangeWords(payload))),
    )
    .filter((change, index, all) => all.indexOf(change) === index);
  return { eventTypes, actions, changes };
}

/**
 * The rows an admin filters for most often, in the words the Audit page's views use: "Computer
 * actions" and "App calls", then how they ended. The event words above say what a
 * row was for a person reading one row ("Use the computer"); a filter is about a kind of row.
 */
const TYPE_WORDS: Record<string, string> = {
  "computer.action_allowed": "Computer actions, allowed",
  "computer.action_refused": "Computer actions, blocked",
  "computer.action_failed": "Computer actions, failed",
  "computer.action_stopped": "Computer actions, stopped",
  "mcp.call_succeeded": "Connector calls, done",
  "mcp.call_rejected": "Connector calls, blocked",
  "mcp.call_failed": "Connector calls, failed",
  "computer.windows_left_behind": "Left-behind Windows VM removals, failed",
  "computer.windows_left_behind_removed":
    "Left-behind Windows VM removals, done",
};

/** One event type as a filter names it: a kind of row, then how it ended where that matters. */
export function auditTypeWords(type: string): string {
  return TYPE_WORDS[type] ?? auditEventWords(type);
}

/**
 * BOT ADMIN'S AUDIT LOG, in the prototype's words: what follows the actor's name on one row of a
 * Bot's audit log ("Maya Chen changed RevOps from User to Bot admin"). Past tense, because a row of
 * a Bot's log says what happened, where the trail's rows above say what was asked for beside how it
 * ended. The server's Bot tool and the app say each row the same way from these.
 *
 * NEVER WHAT ANYBODY WROTE. A conversation event names who and whose conversation, never its title
 * or opening message: the leaders' audit logs keep message text out of every entry (Claude's audit
 * log and Compliance API activity feed, Microsoft Purview's Copilot records).
 */
export type BotAuditSentenceEntry = {
  eventType: string;
  conversation?: { ownerName: string | null } | null;
  details?: Record<string, unknown>;
};

/** The conversation events of a Bot's audit log, which the server reads from the Bot's runs. */
export const BOT_CONVERSATION_EVENT_TYPES = [
  "bot_conversation.started",
  "bot_conversation.replied",
  "bot_conversation.routine_started",
] as const;

/** A role on a Bot in words (Bot Admin's access model). */
export function botRoleWords(role: unknown): string {
  if (role === "owner") return "Owner";
  if (role === "bot_admin") return "Bot admin";
  if (role === "user") return "User";
  return typeof role === "string" && role ? humanise(role) : "no role";
}

/** A trace export's format in words. */
export function traceFormatWords(format: unknown): string {
  if (format === "opentelemetry") return "OpenTelemetry";
  if (format === "transcript") return "a readable transcript";
  return "JSON";
}

const BOT_LOG_WORDS: Readonly<Record<string, string>> = {
  "bot_conversation.started": "started a conversation",
  "bot_conversation.routine_started": "started a conversation",
  "bot.created": "created the Bot",
  "bot.updated": "changed the Bot's settings",
  "bot.duplicated": "duplicated the Bot",
  "bot.hidden": "hid the Bot",
  "bot.unhidden": "showed the Bot again",
  "bot.pinned": "pinned the Bot",
  "bot.unpinned": "unpinned the Bot",
  "bot.paused": "paused the Bot",
  "bot.resumed": "resumed the Bot",
  "bot.reset": "reset the Bot",
  "bot.deleted": "deleted the Bot",
  "bot.notifications_changed": "changed the Bot's notifications",
  "bot.delegation_changed": "changed how the Bot hands out work",
  "bot.owner_transferred": "changed the Bot's owner",
  "bot.callback_token_issued": "issued the Bot's callback token",
  "bot.callback_token_revoked": "revoked the Bot's callback token",
  "bot.compliance_exported": "exported the Bot's compliance file",
  "routine.created": "added a routine",
  "routine.updated": "changed a routine",
  "routine.deleted": "deleted a routine",
  "routine.enabled_changed": "turned a routine on or off",
  "team_bot.published": "published the Bot to the team",
  "team_bot.unpublished": "unpublished the Bot",
};

/** The name a change's details give for whom it was about, or a plain word for them. */
function principalWords(details: Record<string, unknown>): string {
  const name = details.principalName;
  if (typeof name === "string" && name.trim()) return name;
  return details.principalType === "team" ? "a team" : "someone";
}

/** What follows the actor's name on a row of a Bot's audit log. */
export function botAuditSentence(entry: BotAuditSentenceEntry): string {
  const details = entry.details ?? {};
  switch (entry.eventType) {
    case "bot_conversation.replied": {
      const owner = entry.conversation?.ownerName;
      return owner
        ? `replied in ${owner}’s conversation`
        : "replied in a shared conversation";
    }
    case "bot.access_granted": {
      const who = principalWords(details);
      return details.before
        ? `changed ${who} from ${botRoleWords(details.before)} to ${botRoleWords(details.after)}`
        : `shared the Bot with ${who} as ${botRoleWords(details.after)}`;
    }
    case "bot.access_revoked":
      return `stopped sharing the Bot with ${principalWords(details)}`;
    case "bot.trace_exported":
      return `exported a run’s trace as ${traceFormatWords(details.format)}`;
  }
  const known = BOT_LOG_WORDS[entry.eventType];
  if (known) return known;
  return `made a change: ${lowerFirst(auditEventWords(entry.eventType))}`;
}
