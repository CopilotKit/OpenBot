/**
 * WHICH TOOLS A BOT IS SENT UP FRONT, AND HOW IT IS TOLD ABOUT THE REST.
 *
 * Every model call re-sends every tool it offers, before anything the person said. Measured on
 * 12 Dec 2026 in the real product (the backend's prefix-budget journey): a Bot's first call offered
 * 101 tools, 28,518 of its 41,110 tokens; a subagent's 68 tools. Most were never called.
 *
 * The leaders load only a small core and find the rest when it is needed (read 11-12 Dec 2026):
 * - Anthropic, tool search: selection "degrades once you exceed 30-50 available tools"; use search
 *   with "10 or more tools" or definitions over 10K tokens; "Keep your 3-5 most frequently used
 *   tools non-deferred" (platform.claude.com/docs/en/agents-and-tools/tool-use/tool-search-tool).
 * - OpenAI, function calling: "Keep the number of initially available functions small for higher
 *   accuracy", "Aim for fewer than 20 functions available at the start of a turn ... a soft
 *   suggestion", and tool search "to defer large or infrequently used parts of your tool surface"
 *   (developers.openai.com/api/docs/guides/function-calling).
 * - Codex: "MCP tools are always deferred when tool_search is available" (codex-rs features).
 * - Claude Code defers connector tools and keeps the first request's list for the conversation
 *   (code.claude.com/docs/en/mcp, /prompt-caching); Cursor moved connector tool descriptions to
 *   files read on demand (cursor.com/blog/dynamic-context-discovery).
 * - Anthropic's tip, the same in the Agent SDK: "Add a system prompt section describing available
 *   tool categories" ({@link toolGroupsGuidance}).
 *
 * So a run is sent the core below, by name, and everything else waits behind `search_tools`, named
 * by group in its instructions. The grant is unchanged: every tool the Bot holds is still held, found
 * by a search and run as itself (`call_found_tool`). This module says WHICH; how a tool waits is the
 * server's and the engines' (the deferred-tools mechanism).
 */

import { LOAD_SKILL_TOOL } from "./load-skill";

/** `search_tools` and `call_found_tool`, which every run that has anything waiting is sent. */
const SEARCH_PAIR = ["search_tools", "call_found_tool"] as const;

/**
 * The tools every run used most in the 20 measured tasks (11 Dec 2026, staging): the plan, reading a
 * long result's next part, and the time now, besides the research tools. Anthropic: keep the most
 * frequently used tools non-deferred, so they are called without a search first.
 */
const MOST_USED = ["update_plan", "read_result_part", "openbot_current_time"];

/**
 * OpenBot settings' way in: the screen guide, which also names every settings tool that loads on
 * demand (so with it behind the search, a Bot asked to work on a GitHub pull request was never
 * offered the tool that gets the code), giving a Bot an app, and adding an MCP server by its
 * address, each a finding where a Bot that had to search first answered that it couldn't.
 */
const SETTINGS_WAY_IN = [
  "mcp__openbot-settings__how_do_i",
  "mcp__openbot-settings__update_bot_apps",
  "mcp__openbot-settings__add_custom_mcp",
];

/**
 * What a person's run is sent up front. The research search and fetch tools are named by their role,
 * not here (`research.ts`), because their names depend on the provider.
 */
export const MAIN_FRONT_TOOLS: readonly string[] = Object.freeze([
  ...SEARCH_PAIR,
  ...MOST_USED,
  "ask_person",
  "read_guide",
  /*
   * The Bot's skills, listed in its description. Claude Code keeps its Skill tool loaded on every
   * request, main run and subagent alike, beside its shell and file tools: a skill found only by a
   * search would be a skill the Bot never knew it had.
   */
  LOAD_SKILL_TOOL,
  "render_ui",
  "read_ui_guide",
  "run_subagent",
  "artifact_create",
  ...SETTINGS_WAY_IN,
]);

/** What a subagent's run is sent up front: it asks nobody, draws nothing and hands nothing on. */
export const HELPER_FRONT_TOOLS: readonly string[] = Object.freeze([
  ...SEARCH_PAIR,
  ...MOST_USED.filter((name) => name !== "update_plan"),
  "read_guide",
  LOAD_SKILL_TOOL,
]);

/** Whether a tool is sent up front on this kind of run (besides the research search and fetch). */
export function staysInFrontByName(
  name: string,
  run: "main" | "helper",
): boolean {
  return (run === "helper" ? HELPER_FRONT_TOOLS : MAIN_FRONT_TOOLS).includes(
    name,
  );
}

/** One group of tools that waits behind the search, as a Bot is told about it. */
export type ToolGroup = {
  /** What a Bot reads: the group, and what it is for. */
  line: string;
  /** Words a search for it finds the group by. */
  search: string;
  /** Whether a tool, by the name the model is offered it under, belongs to the group. */
  holds: (name: string) => boolean;
};

const named =
  (...names: string[]) =>
  (name: string) =>
    names.includes(name);
const prefixed =
  (...prefixes: string[]) =>
  (name: string) =>
    prefixes.some((prefix) => name.startsWith(prefix));

/**
 * The groups, in the order they are told. A tool in none of them that waits is an app's, and the
 * apps a Bot holds are told in its own section.
 */
export const TOOL_GROUPS: readonly ToolGroup[] = Object.freeze([
  {
    line: "Your computer's browser: open, read and act on web pages, ask the person to sign in or take over a page, and report a page you were refused.",
    search: "browser page",
    holds: (name: string) =>
      (name.startsWith("computer_") &&
        !/^computer_(run_command|list_files|read_file|write_file|send_file)$/.test(
          name,
        )) ||
      name === "report_refusal",
  },
  {
    line: "Your computer's shell: run a command or a script.",
    search: "run command",
    holds: named("computer_run_command"),
  },
  {
    line: "Files: your computer's workspace files, a file the person attached, and sending a file to the person.",
    search: "file",
    holds: named(
      "computer_list_files",
      "computer_read_file",
      "computer_write_file",
      "computer_send_file",
      "send_file",
      "read_attachment",
    ),
  },
  {
    line: "The person's own computer, where they let you use it: its shared folders, files, commands and desktop.",
    search: "my computer folder desktop",
    holds: prefixed("host_", "desktop_"),
  },
  {
    line: "Cards and forms drawn in the conversation: charts, tables, metrics, checklists, notices, and asking the person to choose, approve or fill in a form.",
    search: "chart card form",
    holds: (name: string) =>
      /^(show[A-Z]|ask(Form|Choice|Approval)$|generateSandboxedUi$)/.test(name),
  },
  {
    line: "Artifacts: read, change, export, share and version the documents, decks, sheets, dashboards and pages you made.",
    search: "artifact",
    holds: prefixed("artifact_", "openbot_artifact_"),
  },
  {
    line: "Routines and goals: do something later, on a schedule, or when something happens.",
    search: "routine schedule goal",
    holds: prefixed("mcp__routines__"),
  },
  {
    line: "OpenBot's own settings: showing the person a connector's card, and changing their settings, Bots, people and teams (how_do_i says where anything is in OpenBot).",
    search: "settings",
    holds: (name: string) =>
      name.startsWith("mcp__openbot-settings__") || name === "show_app_access",
  },
  {
    line: "Working with others: message another Bot, follow up or check in later, link or stop a thread, and read what other Bots found or are doing.",
    search: "follow up message bot",
    holds: (name: string) =>
      /^(message_bot|link_to_thread|stop|offer_check_in|delegate|react)$/.test(
        name,
      ) ||
      /follow_up/.test(name) ||
      (name.startsWith("openbot_read_") && name !== "openbot_read_attachment"),
  },
  {
    line: "Skills and Bots: list, read and save skills and Bots.",
    search: "skill",
    holds: named(
      "list_skills",
      "read_skill",
      "list_skill_tools",
      "save_skill",
      "list_bots",
      "read_bot",
      "list_bot_skills",
      "save_bot",
    ),
  },
  {
    line: "Images: make an image.",
    search: "image",
    holds: named("generate_image"),
  },
  {
    line: "Memory: what you remember about the person, and saving something to it.",
    search: "remember memory",
    holds: (name: string) =>
      /memory|remember/.test(name) && !name.startsWith("mcp__"),
  },
]);

/**
 * The groups of a run's waiting tools, one line each, for its instructions: Anthropic's "system
 * prompt section describing available tool categories". Only groups the run holds a tool of; empty
 * when nothing of OpenBot's own waits.
 */
export function toolGroupsGuidance(waiting: readonly string[]): string {
  const held = TOOL_GROUPS.filter((group) => waiting.some(group.holds));
  if (held.length === 0) return "";
  return [
    "Besides the tools in front of you, you hold these, found with search_tools (a few words of what you need, such as the words given) and then called:",
    ...held.map((group) => `- ${group.line} (search: "${group.search}")`),
  ].join("\n");
}
