import { expect, test } from "bun:test";
import { conversionLines, conversionOf } from "@/components/audit/audit-cells";
import type { AuditEvent, BoundaryRule } from "@/lib/api/generated/model";
import { ruleLabel } from "@/lib/boundaries/rules";

/**
 * The words Boundaries and Activity use for rules moved to Cedar, on the records a server answered
 * in the end-to-end run of the move (openbot-backend e2e, `cedar-boundaries.journey.ts`): a rule
 * named by the admin's own sentence, a rule nobody described that OpenBot read, and the conversion
 * rows of a rule moved exactly.
 */

function rule(fields: Partial<BoundaryRule>): BoundaryRule {
  return {
    id: "rule_e2e",
    effect: "forbid",
    language: "cedar",
    cedar: "forbid (principal, action, resource);",
    cel: null,
    name: null,
    description: null,
    english: null,
    englishFrom: null,
    conversion: null,
    ...fields,
  } as BoundaryRule;
}

test("a rule named by the sentence it was written from says it once", () => {
  expect(
    ruleLabel(
      rule({
        name: "Bots may only run ls.",
        description: null,
        english: "Bots may only run ls.",
        englishFrom: "authoring",
      }),
    ),
  ).toEqual({ name: "Bots may only run ls", description: "", code: null });
  // A different sentence under the name is still shown.
  expect(
    ruleLabel(
      rule({
        name: "No Facebook",
        english: "Never open Facebook's main site.",
        englishFrom: "authoring",
      }),
    ).description,
  ).toBe("Never open Facebook's main site.");
});

test("a rule nobody described is named by the first sentence of OpenBot's reading, the rest under it", () => {
  expect(
    ruleLabel(
      rule({
        english:
          "Stops a Bot opening a checkout page with an order number in its address. It matches any address with /checkout/ followed by digits.",
        englishFrom: "reading",
      }),
    ),
  ).toEqual({
    name: "Stops a Bot opening a checkout page with an order number in its address",
    description: "It matches any address with /checkout/ followed by digits.",
    code: null,
  });
  // A dot inside a name, as in a host, doesn't end the sentence.
  expect(
    ruleLabel(
      rule({
        english: "Stops a Bot opening example.org or its subdomains.",
        englishFrom: "reading",
      }),
    ).name,
  ).toBe("Stops a Bot opening example.org or its subdomains");
});

test("every title reads as a label: a named rule and a rule titled by its English alike, with no closing full stop", () => {
  const titles = [
    rule({ name: "Never submit a form" }),
    rule({
      name: "Never open Facebook's main site.",
      englishFrom: "authoring",
    }),
    rule({ english: "Bots may only run ls.", englishFrom: "authoring" }),
    rule({
      english:
        "Stops a Bot saving a file with secret in its name. Other files are not affected.",
      englishFrom: "reading",
    }),
    rule({ name: "Stop everything?" }),
    rule({ name: "Wait..." }),
  ].map((one) => ruleLabel(one).name);
  expect(titles).toEqual([
    "Never submit a form",
    "Never open Facebook's main site",
    "Bots may only run ls",
    "Stops a Bot saving a file with secret in its name",
    "Stop everything?",
    "Wait...",
  ]);
});

function converted(payload: Record<string, unknown>): AuditEvent {
  return {
    id: "evt_e2e",
    eventType: "computer.policy_converted",
    payload,
  } as unknown as AuditEvent;
}

test("a rule moved exactly isn't said to be written from words, and one action is one action", () => {
  const lines = conversionLines(
    conversionOf(
      converted({
        name: "No saving field notes",
        cel: 'intent == "write_tool" && mcp.tool == "save_field_note"',
        cedar: "forbid (principal, action, resource);",
        tier: "exact",
        english:
          "Stops a Bot saving a file with secret in its name. Other files are not affected.",
        englishFrom: "reading",
        checked: 258,
        mismatches: 0,
        caseOnly: 1,
        outcome: "converted",
      }),
    ) as NonNullable<ReturnType<typeof conversionOf>>,
  );
  expect(lines).toEqual([
    "Rule: No saving field notes",
    "It decided all 258 test actions as before.",
    "Capital letters no longer matter, so it also stops 1 test action it let through before.",
  ]);
});
