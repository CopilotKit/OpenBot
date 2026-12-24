import { expect, test } from "bun:test";
import { CURRENT_TIME_TOOL } from "../clock";
import { OWN_TOOL_NAMES } from "../tool-name";

/**
 * EVERY TOOL OPENBOT ADDS FROM NOW ON IS NAMED IN OPENBOT'S OWN NAMESPACE, `openbot_`.
 *
 * OpenBot hands its tools to every Bot, connected ones included, beside the tools the Bot's own
 * framework already holds. A shared name breaks the run: Pydantic AI refuses one outright ("The AG-UI
 * frontend tools defines a tool whose name conflicts with existing tool from the agent:
 * 'current_time'"), and the AG-UI repository's own Pydantic AI example has a `current_time` tool, so
 * every run of a Bot built from it failed the day OpenBot's clock was called that. People bring tools
 * we have never seen, so a generic name can't be checked against a list of theirs. It can only be
 * kept out of theirs.
 *
 * The leaders name tools by where they come from: every MCP client prefixes a server's tools with
 * the server (Claude Code's `mcp__<server>__<tool>`), claude.ai names its own clock
 * `mcp__claude_ai__current_time`, Pydantic AI wraps a toolset in `PrefixedToolset` "to prevent tool
 * name conflicts between different toolsets", Agno's MCP tools take a `tool_name_prefix`, and the
 * OpenAI Agents SDK's `include_server_in_tool_names` does the same for MCP servers.
 *
 * Every name below was offered before this rule, and released apps draw and name a step by it, so it
 * keeps its name: renaming one would break those apps (docs/api-and-migrations.md). The list only
 * ever shrinks. A tool that is not on it needs a name starting `openbot_`. (Some names here are not
 * OpenBot's to rename at all: `ToolSearch` is Claude Code's, `copilotkit_*` are CopilotKit's.)
 */
const NAMED_BEFORE_THE_NAMESPACE: ReadonlySet<string> = new Set([
  "ToolSearch",
  "artifact_comment_reply",
  "artifact_comment_resolve",
  "artifact_comments_read",
  "artifact_create",
  "artifact_edit",
  "artifact_export",
  "artifact_list",
  "artifact_patch",
  "artifact_read",
  "artifact_rename",
  "artifact_restore",
  "artifact_rewrite",
  "artifact_share",
  "artifact_versions",
  "ask_agent",
  "ask_person",
  "call_found_tool",
  "cancel_follow_up",
  "clear_next_step",
  "complete_goal",
  "complete_responsibility",
  "computer_click",
  "computer_key",
  "computer_list_files",
  "computer_navigate",
  "computer_read",
  "computer_read_file",
  "computer_request_help",
  "computer_request_secret",
  "computer_request_sign_in",
  "computer_run_command",
  "computer_screenshot",
  "computer_scroll",
  "computer_send_file",
  "computer_snapshot",
  "computer_type",
  "computer_write_file",
  "copilotkit_load_skill",
  "copilotkit_read_skill_file",
  "create_goal",
  "create_responsibility",
  "delegate",
  "desktop_click",
  "desktop_focus_window",
  "desktop_key",
  "desktop_launch_app",
  "desktop_list_windows",
  "desktop_screenshot",
  "desktop_scroll",
  "desktop_snapshot",
  "desktop_type",
  "follow_up",
  "forget_personal_memory",
  "form_memory",
  "generate_image",
  "host_list_files",
  "host_list_folders",
  "host_read_file",
  "host_run_command",
  "host_write_file",
  "link_to_thread",
  "list_bot_skills",
  "list_bots",
  "list_follow_ups",
  "list_goals",
  "list_responsibilities",
  "list_skill_tools",
  "list_skills",
  "message_bot",
  "offer_check_in",
  "pause_goal",
  "pause_responsibility",
  "react",
  "read_attachment",
  "read_bot",
  "read_guide",
  "read_result_part",
  "read_skill",
  "read_ui_guide",
  "recall_earlier_results",
  "recall_personal_memory",
  "remember_personal_fact",
  "render_ui",
  "report_goal_progress",
  "report_refusal",
  "report_responsibility_progress",
  "resume_goal",
  "resume_responsibility",
  "run_goal",
  "run_responsibility",
  "run_subagent",
  "save_bot",
  "save_observed_memory",
  "save_skill",
  "schedule_follow_up",
  "search_tools",
  "send_file",
  "show_app_access",
  "stop",
  "suggest_next_step",
  "update_goal",
  "update_plan",
  "update_responsibility",
]);

const NAMESPACE = "openbot_";

test("every tool OpenBot names is in its own namespace, or was named before it and keeps its name", () => {
  const outside = OWN_TOOL_NAMES.filter(
    (name) =>
      !name.startsWith(NAMESPACE) && !NAMED_BEFORE_THE_NAMESPACE.has(name),
  );
  expect(outside).toEqual([]);
});

test("the list of names from before only shrinks: each is still a tool OpenBot names", () => {
  const gone = [...NAMED_BEFORE_THE_NAMESPACE].filter(
    (name) => !OWN_TOOL_NAMES.includes(name),
  );
  expect(gone).toEqual([]);
});

test("the clock, the first tool named under the rule, is in the namespace and not a framework's own name", () => {
  expect(CURRENT_TIME_TOOL.startsWith(NAMESPACE)).toBe(true);
  expect(OWN_TOOL_NAMES).toContain(CURRENT_TIME_TOOL);
  expect(OWN_TOOL_NAMES).not.toContain("current_time");
});
