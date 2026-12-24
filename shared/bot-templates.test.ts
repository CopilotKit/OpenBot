import { expect, test } from "bun:test";
import {
  BOT_TEMPLATE_CATEGORIES,
  BOT_TEMPLATES,
  botTemplate,
} from "./bot-templates";

/**
 * Every template makes a Bot the API accepts as it is: a name and instructions within the limits
 * createBot holds them to (api/openapi.yaml, BotName and BotRoleDescription), and skills whose slugs
 * replaceSkill takes (SkillId). The New Bot sheet sends them unchanged, so a template over a limit
 * would be refused when the person presses Create.
 */
test.each(BOT_TEMPLATES.map((template) => [template.id, template] as const))(
  "the %s template fits what createBot and replaceSkill accept",
  (_, template) => {
    expect(template.name.trim().length).toBeGreaterThan(0);
    expect(template.name.trim().length).toBeLessThanOrEqual(80);
    expect(template.instructions.trim().length).toBeGreaterThan(0);
    expect(template.instructions.trim().length).toBeLessThanOrEqual(5000);
    expect(template.id).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
    expect(template.summary.trim()).not.toBe("");
    expect(template.description.trim()).not.toBe("");
    expect(template.needs.trim()).not.toBe("");
    expect(BOT_TEMPLATE_CATEGORIES).toContain(template.category);
    expect(template.icon).toMatch(/^Icon[A-Z]\w+$/);
    expect(template.examples.length).toBeGreaterThanOrEqual(3);
    expect(template.examples.length).toBeLessThanOrEqual(4);
    for (const example of template.examples)
      expect(example.trim()).not.toBe("");
    expect(template.skills.length).toBeGreaterThan(0);
    for (const skill of template.skills) {
      expect(skill.slug).toMatch(/^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])$/);
      expect(skill.title.trim()).not.toBe("");
      expect(skill.instructions.trim()).not.toBe("");
    }
  },
);

test("template ids and skill slugs are unique", () => {
  const ids = BOT_TEMPLATES.map((template) => template.id);
  expect(new Set(ids).size).toBe(ids.length);
  const slugs = BOT_TEMPLATES.flatMap((template) =>
    template.skills.map((skill) => skill.slug),
  );
  expect(new Set(slugs).size).toBe(slugs.length);
});

/*
 * The Business Intelligence instructions carry the rules the Bot is held to (the build's "done
 * when"): fetch through the data app after reading what it holds, compute every figure in a query,
 * pick the visual by the question, show the source, dates, units and filters, update the same
 * surface on a follow-up, draw nothing when the data can't answer, and set no colours. A wording
 * change that drops one of them fails here before it reaches a model.
 */
test("the Business Intelligence instructions keep every rule the Bot is held to", () => {
  const text = botTemplate("business-intelligence")?.instructions ?? "";
  for (const rule of [
    "list the tables, describe the ones you need, and read the metric definitions",
    "Never guess a table or column name",
    "Every number you show must come from a query result",
    // Text has no variant: a heading is a Title (the browser refused "variant": "h2").
    'a Title with size "xl"',
    "KpiCard",
    'chartType "bar" and layout "horizontal", rows sorted largest first',
    'chartType "line"',
    "a Table",
    "SourceNote",
    "dateRange",
    "units",
    "update the same surface in place",
    "never a second createSurface",
    'target "canvas"',
    "draw nothing",
    "Set no colours",
  ]) {
    expect(text).toContain(rule);
  }
});
