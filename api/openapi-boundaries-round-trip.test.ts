import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import * as boundaries from "../app/src/lib/api/generated/boundaries/boundaries.zod";

/**
 * Boundaries read, then saved back as they were read.
 *
 * A client that changes one thing reads the boundaries, edits what it read and sends it back: the
 * read-modify-write every API that takes a whole object on PUT supports (Kubernetes ignores
 * `status` on a PUT; Google's AIP-203 ignores output-only fields a client sends). Since `rules`
 * joined the answer, a read gives each rule with fields only OpenBot sets (`language`,
 * `englishFrom`, `conversion`) and with `null` where a rule has none (`cedar` of a rule still in
 * CEL). The save has to take that answer as it is: refused, a client that saved back what it read
 * broke, though the same round trip worked before `rules` existed.
 *
 * What the save refuses is unchanged: a rule's text that isn't text, and a field the spec doesn't
 * name.
 */

type Example = { value?: unknown };
const spec = parse(
  readFileSync(join(import.meta.dir, "openapi.yaml"), "utf8"),
) as {
  components: {
    examples: Record<string, Example>;
    schemas: Record<string, { additionalProperties?: unknown }>;
  };
};

const read = boundaries.GetBoundariesResponse.parse(
  spec.components.examples.BoundariesExample?.value,
);

/** A rule OpenBot couldn't move to Cedar, as a read answers it: no Cedar, so null. */
const stillCel = {
  id: "r_0123456789abcdef",
  effect: "forbid",
  language: "cel",
  cedar: null,
  cel: 'contains(page.host, "example.com")',
  name: null,
  description: null,
  english: null,
  englishFrom: null,
  conversion: {
    tier: "none",
    status: "needs_rewrite",
    checked: 0,
    mismatches: 0,
    at: "2026-12-03T09:00:00.000Z",
  },
} as const;

test("what a read answers is a save the server takes, unchanged", () => {
  const saved = boundaries.ReplaceBoundariesBody.strict().safeParse(read);
  expect(saved.error).toBeUndefined();
  expect(saved.data?.rules).toEqual(read.rules);
});

test("a rule still in CEL, read with cedar null, is a save the server takes", () => {
  const answer = boundaries.GetBoundariesResponse.parse({
    ...read,
    rules: [stillCel, ...(read.rules ?? [])],
  });
  expect(answer.rules?.[0]?.cedar).toBeNull();
  const saved = boundaries.ReplaceBoundariesBody.strict().safeParse(answer);
  expect(saved.error).toBeUndefined();
  expect(saved.data?.rules?.[0]).toEqual(stillCel);
});

test("what a read answers can be tested as it is, as a save would take it", () => {
  const answer = { ...read, rules: [stillCel, ...(read.rules ?? [])] };
  const tested = boundaries.ReplayBoundariesBody.strict().safeParse({
    boundaries: answer,
  });
  expect(tested.error).toBeUndefined();
});

test("a save in the shape every released app sends is taken as before", () => {
  const lists = {
    mode: "enforce",
    deny: ['contains(page.host, "example.com")'],
    allow: ["true"],
    labels: {
      'contains(page.host, "example.com")': {
        name: "No example.com",
        description: "",
      },
    },
  };
  expect(boundaries.ReplaceBoundariesBody.strict().parse(lists)).toEqual(lists);
  const rules = {
    mode: "dry-run",
    rules: [
      { effect: "forbid", cel: 'contains(page.host, "example.com")' },
      {
        id: "rule_everything",
        effect: "permit",
        cedar: "permit (principal, action, resource);",
      },
    ],
  };
  expect(
    boundaries.ReplaceBoundariesBody.strict().safeParse(rules).error,
  ).toBeUndefined();
});

test("a rule whose text isn't text, or with a field the API doesn't know, is still refused", () => {
  const save = (rule: Record<string, unknown>) =>
    boundaries.ReplaceBoundariesBody.strict().safeParse({
      mode: "enforce",
      rules: [rule],
    }).success;
  expect(save({ effect: "forbid", cedar: 42 })).toBe(false);
  expect(save({ effect: "forbid", cel: ["true"] })).toBe(false);
  expect(save({ effect: "forbid", cedar: "" })).toBe(false);
  expect(save({ effect: "deny", cel: "true" })).toBe(false);
  // A field the API doesn't name is still refused: the read-only fields are named, not let in by
  // opening the rule to anything.
  expect(spec.components.schemas.BoundaryRuleInput?.additionalProperties).toBe(
    false,
  );
});
