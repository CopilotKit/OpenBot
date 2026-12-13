import { expect, test } from "bun:test";
import {
  BOT_TEMPLATE_CATEGORIES,
  BOT_TEMPLATES,
  type BotTemplate,
} from "@openbot/shared/bot-templates";
import {
  isTemplateIcon,
  matchingTemplates,
  offeredCategories,
} from "@/lib/bot-templates/library";

/**
 * The Templates tab's rules on the real library: every template is drawn with an icon the app's set
 * has, a search narrows by every word across name, summary, category and example questions, a
 * category keeps only its own, and the filters offer only categories that have a template.
 */
const ids = (templates: readonly BotTemplate[]) =>
  templates.map((template) => template.id);

test.each(BOT_TEMPLATES.map((template) => [template.id, template] as const))(
  "the %s template names an icon the app's icon set exports",
  (_, template) => {
    expect(isTemplateIcon(template.icon)).toBe(true);
  },
);

test("an empty search and no category list every template, in the library's order", () => {
  expect(ids(matchingTemplates(BOT_TEMPLATES, "  ", null))).toEqual(
    ids(BOT_TEMPLATES),
  );
});

test("a search matches the name, the summary, the category and the example questions, ignoring case", () => {
  expect(
    ids(matchingTemplates(BOT_TEMPLATES, "business INTELLIGENCE", null)),
  ).toEqual(["business-intelligence"]);
  // Only in an example question: "Which region sold the most last quarter?"
  expect(ids(matchingTemplates(BOT_TEMPLATES, "region sold", null))).toEqual([
    "business-intelligence",
  ]);
  // The category's own name.
  expect(ids(matchingTemplates(BOT_TEMPLATES, "analytics", null))).toEqual([
    "business-intelligence",
  ]);
  expect(matchingTemplates(BOT_TEMPLATES, "zzz-no-such-thing", null)).toEqual(
    [],
  );
});

test("each word narrows what the words before it found", () => {
  const one = matchingTemplates(BOT_TEMPLATES, "day", null);
  const two = matchingTemplates(BOT_TEMPLATES, "day focus", null);
  expect(one.length).toBeGreaterThan(0);
  expect(two.length).toBeLessThanOrEqual(one.length);
  for (const template of two) expect(one).toContain(template);
});

test("templates whose name matches come first", () => {
  const library: BotTemplate[] = [
    { ...BOT_TEMPLATES[0], id: "mentions", name: "Other", summary: "Plans" },
    { ...BOT_TEMPLATES[0], id: "named", name: "Plans", summary: "Other" },
  ];
  expect(ids(matchingTemplates(library, "plans", null))).toEqual([
    "named",
    "mentions",
  ]);
});

test("a category keeps only its own templates, and the search still applies", () => {
  for (const category of offeredCategories(BOT_TEMPLATES)) {
    const kept = matchingTemplates(BOT_TEMPLATES, "", category);
    expect(kept.length).toBeGreaterThan(0);
    for (const template of kept) expect(template.category).toBe(category);
  }
  expect(matchingTemplates(BOT_TEMPLATES, "region sold", "Research")).toEqual(
    [],
  );
});

test("the filters offer only the categories that have a template, in the library's order", () => {
  const offered = offeredCategories(BOT_TEMPLATES);
  expect(new Set(offered)).toEqual(
    new Set(BOT_TEMPLATES.map((template) => template.category)),
  );
  expect(offered).toEqual(
    BOT_TEMPLATE_CATEGORIES.filter((category) => offered.includes(category)),
  );
});
