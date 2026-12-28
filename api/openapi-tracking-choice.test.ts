import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import { RecordTrackingChoiceBody } from "../app/src/lib/api/generated/product-events/product-events.zod";

/**
 * recordTrackingChoice, as the spec sets it out for its one sender, OpenBot's website: a closed body
 * with the choice and, when the website has one, its random (version 4) id; one answer, 204, whether
 * or not anything matched; refused from anywhere but the website.
 */
type Operation = {
  operationId: string;
  security?: unknown[];
  requestBody?: { required?: boolean };
  responses: Record<string, unknown>;
};
const spec = parse(
  readFileSync(join(import.meta.dir, "openapi.yaml"), "utf8"),
) as {
  paths: Record<string, Record<string, Operation>>;
  components: {
    schemas: Record<string, { additionalProperties?: boolean }>;
    examples: Record<string, { value: unknown }>;
  };
};
const item = spec.paths["/api/v2/attribution/tracking-choice"] ?? {};
const ID = "5c0e7f1a-2b64-4d39-8a17-6f3b9d20c4e5";
const takes = (body: unknown) =>
  RecordTrackingChoiceBody.strict().safeParse(body).success;

test("the address takes only POST, and its one success says nothing of what matched", () => {
  expect(Object.keys(item)).toEqual(["post"]);
  const { operationId, security, requestBody, responses } =
    item.post as Operation;
  expect(operationId).toBe("recordTrackingChoice");
  expect(security).toEqual([]);
  expect(requestBody?.required).toBe(true);
  expect(Object.keys(responses).filter((code) => code < "3")).toEqual(["204"]);
  expect(Object.keys(responses)).toEqual(
    expect.arrayContaining(["400", "403", "413", "429"]),
  );
  // No sign-in needed and nothing named, so no answer tells whether there is an account.
  for (const code of ["401", "404"])
    expect(Object.keys(responses)).not.toContain(code);
});

test("the body is the choice and a version 4 UUID, and nothing else", () => {
  expect(spec.components.schemas.TrackingChoice?.additionalProperties).toBe(
    false,
  );
  for (const name of ["TrackingChoiceWithdrawn", "TrackingChoiceAccepted"])
    expect(takes(spec.components.examples[name]?.value)).toBe(true);
  // The id is left out when the website has none.
  expect(takes({ choice: "withdrawn" })).toBe(true);
  for (const refused of [
    {},
    { choiceId: ID },
    { choice: "denied" },
    { choice: "withdrawn", choiceId: "not-a-uuid" },
    { choice: "withdrawn", choiceId: "6ba7b810-9dad-11d1-80b4-00c04fd430c8" },
    { choice: "withdrawn", email: "a@b.example" },
  ])
    expect(takes(refused)).toBe(false);
});
