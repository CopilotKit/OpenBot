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
  "listConversationPresence",
  "joinConversationPresence",
  "leaveConversationPresence",
  "sendConversationTyping",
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

// biome-ignore lint/suspicious/noExplicitAny: a parsed YAML spec, read by key at any depth
type Json = Record<string, any>;
const raw = parse(
  readFileSync(join(import.meta.dir, "openapi.yaml"), "utf8"),
) as Json;
const asyncRaw = parse(
  readFileSync(join(import.meta.dir, "asyncapi.yaml"), "utf8"),
) as Json;
function resolve(root: Json, node: Json): Json {
  let current = node;
  while (current?.$ref) {
    const path = String(current.$ref).replace(/^#\//, "").split("/");
    current = path.reduce((at: Json, key) => at?.[key], root);
  }
  return current;
}
const schemaOf = (node: Json) => resolve(raw, node);
const schema = (name: string) => schemaOf(raw.components.schemas[name]);
const asyncSchema = (name: string) =>
  resolve(asyncRaw, asyncRaw.components.schemas[name]);
function operation(id: string): Json {
  for (const path of Object.values(raw.paths) as Json[]) {
    for (const value of Object.values(path) as Json[]) {
      if (value?.operationId === id) {
        return {
          ...value,
          requestBody: value.requestBody && resolve(raw, value.requestBody),
        };
      }
    }
  }
  throw new Error(`no operation ${id}`);
}

test("a join token can name the Bot whose turn to join", () => {
  const op = operation("createConversationJoinToken");
  const body = schemaOf(op.requestBody.content["application/json"].schema);
  expect(body.required ?? []).not.toContain("botId");
  expect(body.properties.botId.maxLength).toBe(200);
  expect(op.requestBody.required ?? false).toBe(false);
});

test("a transcript line says its run and the steps it took", () => {
  const line = schema("ConversationMessage");
  expect(line.properties.runId.type).toBe("string");
  expect(line.properties.steps.maxItems).toBe(100);
  expect(schemaOf(line.properties.steps.items).required).toEqual(["name"]);
  expect(line.required).not.toContain("runId");
});

test("the events socket says when a turn changes, as an open list of states", () => {
  const turn = resolve(
    asyncRaw,
    asyncSchema("ConversationTurn").properties.turn,
  );
  const status = resolve(asyncRaw, turn.properties.status);
  expect(status["x-extensible-enum"]).toEqual([
    "queued",
    "running",
    "waiting",
    "completed",
    "failed",
    "stopped",
    "withdrawn",
  ]);
  expect(status.enum).toBeUndefined();
});

test("presence and typing reach the socket as their own messages", () => {
  expect(asyncSchema("ConversationPresenceFrame").required).toContain(
    "present",
  );
  expect(asyncSchema("ConversationTypingFrame").required).toContain("typing");
});

test("who answers a message that names nobody is not a setting: OpenBot picks", () => {
  for (const name of [
    "Conversation",
    "UpdateConversationRequest",
    "UpdatedConversation",
  ])
    expect(schema(name).properties.whenNobodyNamed).toBeUndefined();
  const send = JSON.stringify(
    spec.paths[
      "/api/v2/organizations/{organizationId}/conversations/{conversationId}/messages"
    ]?.post,
  );
  expect(send).toContain("one Bot, which OpenBot picks");
});
