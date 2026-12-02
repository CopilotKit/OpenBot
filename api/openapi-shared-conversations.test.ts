import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";

/**
 * The operations a shared conversation adds, held to what its design promises: each says it is for a
 * shared conversation, an approval there has no standing answer, and a wait's kind can grow.
 */

type Operation = { operationId?: string; description?: string };
type Schema = {
  properties?: Record<
    string,
    { enum?: string[]; "x-extensible-enum"?: string[] }
  >;
};
const spec = parse(
  readFileSync(join(import.meta.dir, "openapi.yaml"), "utf8"),
) as {
  paths: Record<string, Record<string, Operation>>;
  components: { schemas: Record<string, Schema> };
};
const operations = Object.values(spec.paths).flatMap((path) =>
  Object.values(path).filter(
    (value): value is Operation =>
      typeof value === "object" && value !== null && "operationId" in value,
  ),
);
const schemas = spec.components.schemas;

const NEW = [
  "stopConversationTurn",
  "addConversationBot",
  "removeConversationBot",
  "listConversationWaits",
  "respondToConversationQuestion",
  "decideConversationApproval",
];

test("each shared conversation operation exists once and says it is for shared conversations", () => {
  for (const id of NEW) {
    const found = operations.filter(
      (operation) => operation.operationId === id,
    );
    expect(found).toHaveLength(1);
    expect(found[0]?.description).toContain("shared conversation");
  }
});

test("an approval in a shared conversation cannot be answered with a standing rule", () => {
  expect(
    schemas.DecideConversationApprovalRequest?.properties?.decision?.enum,
  ).toEqual(["allow", "deny"]);
});

test("a wait's kind can grow", () => {
  const kind = schemas.ConversationWait?.properties?.kind;
  expect(kind?.["x-extensible-enum"]).toEqual(["question", "approval"]);
  expect(kind?.enum).toBeUndefined();
});
