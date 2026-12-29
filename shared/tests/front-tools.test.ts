import { describe, expect, test } from "bun:test";
import { GUIDE_TOPICS, READ_GUIDE_DESCRIPTION, readGuide } from "../bot-guides";
import {
  HELPER_FRONT_TOOLS,
  MAIN_FRONT_TOOLS,
  staysInFrontByName,
  TOOL_GROUPS,
  toolGroupsGuidance,
} from "../front-tools";
import { LOAD_SKILL_TOOL } from "../load-skill";
import { researchRoleOfToolName } from "../research";

/**
 * Every tool a Bot's first call offered, as the product sent it on 12 Dec 2026 (the backend's
 * prefix-budget journey, personal edition, default engine): 101 tools, 28,518 tokens.
 */
const MEASURED = [
  "AGUISendStateDelta",
  "AGUISendStateSnapshot",
  "askApproval",
  "askChoice",
  "askForm",
  "ask_person",
  "cancel_follow_up",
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
  "computer_scroll",
  "computer_send_file",
  "computer_snapshot",
  "computer_type",
  "computer_write_file",
  "follow_up",
  "generateSandboxedUi",
  "generate_image",
  "host_list_folders",
  "link_to_thread",
  "list_bot_skills",
  "list_bots",
  "list_follow_ups",
  "list_skill_tools",
  "list_skills",
  "mcp__exa__web_fetch_exa",
  "mcp__exa__web_search_exa",
  "mcp__firecrawl__firecrawl_parse",
  "mcp__firecrawl__firecrawl_scrape",
  "mcp__firecrawl__firecrawl_search",
  "mcp__openbot-settings__add_custom_mcp",
  "mcp__openbot-settings__get_my_bots",
  "mcp__openbot-settings__get_my_settings",
  "mcp__openbot-settings__get_organization_settings",
  "mcp__openbot-settings__how_do_i",
  "mcp__openbot-settings__manage_people",
  "mcp__openbot-settings__manage_teams",
  "mcp__openbot-settings__update_bot_apps",
  "mcp__openbot-settings__update_my_bot",
  "mcp__openbot-settings__update_my_settings",
  "mcp__openbot-settings__update_organization_settings",
  "mcp__openbot-settings__where_do_i_change",
  "mcp__parallel__send_feedback",
  "mcp__parallel__web_fetch",
  "mcp__parallel__web_search",
  "mcp__routines__complete_goal",
  "mcp__routines__create_goal",
  "mcp__routines__create_routine",
  "mcp__routines__create_trigger",
  "mcp__routines__delete_routine",
  "mcp__routines__delete_trigger",
  "mcp__routines__list_goals",
  "mcp__routines__list_routines",
  "mcp__routines__list_triggers",
  "mcp__routines__pause_goal",
  "mcp__routines__pause_trigger",
  "mcp__routines__resume_goal",
  "mcp__routines__resume_trigger",
  "mcp__routines__run_goal",
  "mcp__routines__update_goal",
  "mcp__routines__update_routine",
  "message_bot",
  "offer_check_in",
  "openbot_current_time",
  "openbot_read_bot_findings",
  "openbot_read_in_flight",
  "read_bot",
  "read_result_part",
  "read_skill",
  "read_ui_guide",
  "recall_earlier_results",
  "render_ui",
  "report_refusal",
  "run_subagent",
  "save_bot",
  "save_skill",
  "schedule_follow_up",
  "search_tools",
  "send_file",
  "showActivityReport",
  "showAreaChart",
  "showBarChart",
  "showChecklist",
  "showLineChart",
  "showMetrics",
  "showNotice",
  "showPieChart",
  "showProgress",
  "showQuote",
  "showRecord",
  "showTable",
  "show_app_access",
  "stop",
  "update_plan",
];

/** Tools the run is sent by something other than OpenBot's tool plan: the runtime's and the engine's. */
const NOT_PLANNED = new Set([
  "AGUISendStateDelta",
  "AGUISendStateSnapshot",
  "recall_earlier_results",
]);

/** An app's own tool (not OpenBot's settings or Routines), told in the run's apps section. */
const appTool = (name: string) =>
  name.startsWith("mcp__") &&
  !name.startsWith("mcp__openbot-settings__") &&
  !name.startsWith("mcp__routines__");

const front = (name: string, run: "main" | "helper") =>
  staysInFrontByName(name, run) || researchRoleOfToolName(name) !== null;

describe("what a Bot is sent up front", () => {
  test("of the 101 tools a first call offered, a main run keeps about a dozen in front, a subagent fewer", () => {
    // Besides the research tools, which are one search and one fetch per provider the Bot holds
    // (three providers here: Exa, Firecrawl and Parallel).
    const ours = (run: "main" | "helper") =>
      MEASURED.filter(
        (name) => front(name, run) && researchRoleOfToolName(name) === null,
      );
    const main = ours("main");
    const helper = ours("helper");
    expect(main.length).toBeLessThanOrEqual(14);
    expect(helper.length).toBeLessThanOrEqual(5);
    expect(helper.length).toBeLessThan(main.length);
    // The search pair is in front wherever anything waits.
    for (const run of ["main", "helper"] as const) {
      expect(front("search_tools", run)).toBe(true);
      expect(front("call_found_tool", run)).toBe(true);
      expect(front("read_guide", run)).toBe(true);
      // The skills a Bot can use are listed in this tool's description: never behind a search.
      expect(front(LOAD_SKILL_TOOL, run)).toBe(true);
    }
    // A subagent asks nobody, draws nothing and hands nothing on.
    for (const name of ["ask_person", "render_ui", "run_subagent"])
      expect(front(name, "helper")).toBe(false);
  });

  test("every tool that waits is named in a group the Bot is told, unless it is an app's", () => {
    const waiting = MEASURED.filter(
      (name) => !front(name, "main") && !NOT_PLANNED.has(name),
    );
    const ungrouped = waiting.filter(
      (name) =>
        !appTool(name) && !TOOL_GROUPS.some((group) => group.holds(name)),
    );
    expect(ungrouped).toEqual([]);
    // No tool is in two groups: each is found by one group's words.
    for (const name of waiting)
      expect(
        TOOL_GROUPS.filter((group) => group.holds(name)).length,
      ).toBeLessThanOrEqual(1);
  });

  test("the groups line names only groups the run holds, each with words to search by", () => {
    const said = toolGroupsGuidance([
      "mcp__routines__create_routine",
      "showBarChart",
    ]);
    expect(said).toContain("search_tools");
    expect(said.split("\n- ")).toHaveLength(3);
    expect(said).toContain('(search: "routine schedule goal")');
    expect(toolGroupsGuidance([])).toBe("");
    // An app's tools are told with its apps, not as an OpenBot group.
    expect(toolGroupsGuidance(["mcp__composio-gmail__GMAIL_SEND_EMAIL"])).toBe(
      "",
    );
  });

  test("the lists name each tool once", () => {
    for (const list of [MAIN_FRONT_TOOLS, HELPER_FRONT_TOOLS])
      expect(new Set(list).size).toBe(list.length);
  });
});

describe("read_guide", () => {
  test("answers a topic with its guide, and an unknown one with the topics there are", () => {
    for (const topic of GUIDE_TOPICS) {
      const answer = readGuide(topic, { computer: true });
      expect(answer.isError).toBe(false);
      expect(answer.text.length).toBeGreaterThan(200);
      expect(READ_GUIDE_DESCRIPTION).toContain(`- ${topic}: `);
    }
    const unknown = readGuide("spreadsheets", { computer: true });
    expect(unknown.isError).toBe(true);
    for (const topic of GUIDE_TOPICS) expect(unknown.text).toContain(topic);
  });
});
