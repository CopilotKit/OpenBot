import {
  BOT_TEMPLATE_CATEGORIES,
  type BotTemplate,
  type BotTemplateCategory,
} from "@openbot/shared/bot-templates";
import * as icons from "@/components/icons";

/**
 * The Templates tab's rules, apart from how it is drawn: which templates a search and a category
 * leave, which categories it offers, and the mark each template is drawn with.
 *
 * Templates live in the front end (`shared/bot-templates.ts`), so the search runs here, on every
 * keystroke, with nothing to wait for.
 */

/**
 * The templates a search and a category leave, in the library's order with the ones whose name
 * matches first.
 *
 * Every word typed has to appear somewhere in the template: its name, its summary, its category or
 * one of its example questions. So "sales quarter" finds the template that answers "What were our
 * sales last quarter?", and each word narrows what the one before it found, as a search box does
 * in Glean's and Copilot Studio's template galleries.
 */
export function matchingTemplates(
  templates: readonly BotTemplate[],
  search: string,
  category: BotTemplateCategory | null,
): BotTemplate[] {
  const words = search.toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const kept = templates.filter(
    (template) =>
      (category === null || template.category === category) &&
      words.every((word) => searchedText(template).includes(word)),
  );
  if (words.length === 0) return kept;
  const named = (template: BotTemplate) =>
    words.every((word) => template.name.toLocaleLowerCase().includes(word));
  return [
    ...kept.filter(named),
    ...kept.filter((template) => !named(template)),
  ];
}

function searchedText(template: BotTemplate): string {
  return [
    template.name,
    template.summary,
    template.category,
    ...template.examples,
  ]
    .join("\n")
    .toLocaleLowerCase();
}

/** The categories that have a template, in the order the library lists categories. */
export function offeredCategories(
  templates: readonly BotTemplate[],
): BotTemplateCategory[] {
  const used = new Set(templates.map((template) => template.category));
  return BOT_TEMPLATE_CATEGORIES.filter((category) => used.has(category));
}

/**
 * The icon a template names, from the app's one icon set. A name the set doesn't export draws the
 * set's generic mark; `app/tests/bot-template-library.test.ts` fails on such a template first.
 */
export function templateIcon(name: string): icons.Icon {
  const found = (icons as Record<string, unknown>)[name];
  return isIcon(found) ? found : icons.IconSparkles;
}

/** Whether `name` is an icon the app's icon set exports. */
export function isTemplateIcon(name: string): boolean {
  return isIcon((icons as Record<string, unknown>)[name]);
}

function isIcon(value: unknown): value is icons.Icon {
  // Each icon is a forwardRef component: an object React renders, with a `render` function.
  return (
    typeof value === "object" &&
    value !== null &&
    "render" in value &&
    typeof (value as { render: unknown }).render === "function"
  );
}
