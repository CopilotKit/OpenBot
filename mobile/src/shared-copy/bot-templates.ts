/**
 * Written by scripts/generate-mobile-shared.ts from shared/bot-templates.ts, word for word. Do not edit: change shared/
 * and run `bun run mobile:shared`.
 */
import { BUSINESS_INTELLIGENCE_TEMPLATE } from "./bot-templates/business-intelligence";
import { DEEP_RESEARCH_TEMPLATE } from "./bot-templates/deep-research";
import { MEETING_BRIEFING_TEMPLATE } from "./bot-templates/meeting-briefing";
import { PLAN_MY_DAY_TEMPLATE } from "./bot-templates/plan-my-day";
import { STATUS_UPDATE_TEMPLATE } from "./bot-templates/status-update";

/**
 * Templates a person can start a new Bot from, listed on the Templates tab of the Bots page.
 *
 * A template is a starting point and nothing more, as Microsoft's Agent Builder, Glean's agent
 * library and Slack's agent templates treat theirs: it fills in the New Bot form (a name, the
 * instructions, the skills it brings) and the person changes any of it before the Bot exists. What
 * Create makes is an ordinary Bot, through the ordinary API (createBot, then a skill saved and
 * granted like any other). Nothing remembers which template a Bot came from, and nothing a template
 * sets is out of reach of a Bot made by hand, or of a Bot somebody runs themselves and connects over
 * AG-UI: the instructions are its role, which every run carries (docs/agent-frameworks.md, "What
 * your agent is sent"), and the components it draws are the catalog every Bot is offered.
 *
 * A template never brings data or an app. The person gives the new Bot the apps that hold their own
 * data, on the same form; `needs` says which kind.
 *
 * `name`, `summary`, `description`, `needs` and `examples` are read by a person (the openbot-copy
 * skill applies). `instructions` and each skill's `instructions` are prompts, written for a model.
 *
 * ONE FILE PER TEMPLATE, under `bot-templates/`, named by its id. Adding one is an import here and
 * an entry in `BOT_TEMPLATES`; the Templates tab, its search and its category filters take it from
 * there.
 */
export type BotTemplate = {
  /** Stable, kebab-case: the template's address on the Templates tab. Never sent to the server. */
  id: string;
  /** The new Bot's name, which the person may change, and the card's title. */
  name: string;
  /** One sentence on the card: what a Bot made from it does. */
  summary: string;
  /** Two to four sentences on its details page: what it does and how it answers. */
  description: string;
  category: BotTemplateCategory;
  /** A name exported from the app's `components/icons`, such as "IconCalendarEvent". */
  icon: string;
  /**
   * The orb colour a Bot made from it starts in, in the new design: one of the colour finishes
   * (tokens/src/finishes.ts), never Marble or a metal. The person may choose another before Create.
   */
  finish: BotTemplateFinish;
  /** What the person still has to give it, such as "Give it your calendar and email apps." */
  needs: string;
  /** Three or four things a person would ask it, on its details page. */
  examples: readonly string[];
  /** The Bot's instructions: its role description, which every run carries. At most 5,000 characters. */
  instructions: string;
  /** Skills it brings, each saved as the person's own and offered on the new Bot. At least one. */
  skills: readonly BotTemplateSkill[];
};

/**
 * The colour finishes a template may start a Bot in, by their names in tokens/src/finishes.ts
 * (app/tests/bot-maker-logic.test.ts holds the two to each other).
 */
export type BotTemplateFinish =
  | "ruby"
  | "red"
  | "orange"
  | "yellow"
  | "citron"
  | "mint"
  | "teal"
  | "sky"
  | "cobalt"
  | "lilac"
  | "pink";

/** What a template is for, as the Templates tab filters by it. */
export type BotTemplateCategory =
  | "Analytics"
  | "Productivity"
  | "Meetings"
  | "Projects"
  | "Research"
  | "Sales"
  | "Support"
  | "Engineering"
  | "HR"
  | "Marketing"
  | "Writing";

/** Every category, in the order the filters list them. */
export const BOT_TEMPLATE_CATEGORIES: readonly BotTemplateCategory[] = [
  "Analytics",
  "Productivity",
  "Meetings",
  "Projects",
  "Research",
  "Sales",
  "Support",
  "Engineering",
  "HR",
  "Marketing",
  "Writing",
];

export type BotTemplateSkill = {
  /** What a person types after /. 2 to 40 characters. */
  slug: string;
  title: string;
  /** One line in the / menu. */
  summary: string;
  /** What the Bot is told when the skill runs. */
  instructions: string;
};

export { BUSINESS_INTELLIGENCE_INSTRUCTIONS } from "./bot-templates/business-intelligence";

/** In the order the design lists them, everywhere a list of templates is shown. */
export const BOT_TEMPLATES: readonly BotTemplate[] = [
  MEETING_BRIEFING_TEMPLATE,
  PLAN_MY_DAY_TEMPLATE,
  DEEP_RESEARCH_TEMPLATE,
  STATUS_UPDATE_TEMPLATE,
  BUSINESS_INTELLIGENCE_TEMPLATE,
];

/** The template with this id, or undefined. */
export function botTemplate(id: string): BotTemplate | undefined {
  return BOT_TEMPLATES.find((template) => template.id === id);
}
