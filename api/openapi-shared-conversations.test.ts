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

test("who answers a message that names nobody is not a setting", () => {
  for (const name of [
    "Conversation",
    "UpdateConversationRequest",
    "UpdatedConversation",
  ])
    expect(schema(name).properties.whenNobodyNamed).toBeUndefined();
});

/** The problem codes an operation's response for a status can answer, from its examples. */
function codes(id: string, status: string): string[] {
  const response = resolve(raw, operation(id).responses[status] ?? {});
  const examples = response?.content?.["application/problem+json"]?.examples;
  return Object.values((examples ?? {}) as Json).map(
    (example) => resolve(raw, example).value.code,
  );
}

test("every shared conversation operation refuses a person it isn't offered to, with its own code", () => {
  for (const id of NEW)
    expect(codes(id, "403")).toContain("SHARED_CONVERSATIONS_OFF");
});

test("only the person who asked a Bot may stop its turn, answer it or decide for it", () => {
  for (const id of [
    "stopConversationTurn",
    "respondToConversationQuestion",
    "decideConversationApproval",
  ])
    expect(codes(id, "403")).toContain("CONVERSATION_ONLY_ASKER");
  const wait = schema("ConversationWait");
  expect(wait.required).toContain("askedFor");
  expect(wait.properties.askedFor.type).toBe("string");
});

test("a second answer to a wait is a conflict with its own code, not a server error", () => {
  for (const id of [
    "respondToConversationQuestion",
    "decideConversationApproval",
  ])
    expect(codes(id, "409")).toEqual(["CONVERSATION_WAIT_ANSWERED"]);
});

test("a wait without a line in the transcript is still a valid wait", () => {
  // The server can't name a line for every wait (a question asked mid-turn has none): the
  // contract must take null rather than fail the whole list.
  const messageId = schema("ConversationWait").properties.messageId;
  expect(messageId.type).toEqual(["string", "null"]);
});

test("waits and decisions answer the same shaped approval and question every other operation does", () => {
  const wait = schema("ConversationWait");
  expect(wait.properties.approval.$ref).toBe("#/components/schemas/Approval");
  expect(wait.properties.question.$ref).toBe("#/components/schemas/Question");
  const decided = operation("decideConversationApproval").responses["200"]
    .content["application/json"].schema;
  expect(decided.$ref).toBe("#/components/schemas/Approval");
});

test("the deployment says whether shared conversations are offered, and an admin can switch them off", () => {
  const deployment = schema("Deployment");
  expect(deployment.properties.sharedConversations.type).toBe("boolean");
  expect(deployment.required ?? []).not.toContain("sharedConversations");
  // Released apps read the organization's settings with a closed schema: the switch has its own address.
  expect(
    schema("OrganizationSettingValues").properties.sharedConversations,
  ).toBeUndefined();
  const read = operation("getSharedConversationsSetting");
  expect(read["x-openbot-singleton"]).toBe(true);
  expect(read.responses["200"].content["application/json"].schema.$ref).toBe(
    "#/components/schemas/SharedConversationsSetting",
  );
  const write = operation("updateSharedConversationsSetting");
  expect(codes("updateSharedConversationsSetting", "403")).toContain(
    "PERMISSION_DENIED",
  );
  const body = schemaOf(write.requestBody.content["application/json"].schema);
  expect(body.required ?? []).not.toContain("enabled");
  expect(schema("SharedConversationsSetting").required).toEqual(["enabled"]);
});

test("a shared conversation is started new, optionally from a group's people and Bots", () => {
  const body = schemaOf(
    operation("createConversation").requestBody.content["application/json"]
      .schema,
  );
  for (const field of ["shared", "people", "startedFrom"])
    expect(body.required ?? []).not.toContain(field);
  expect(body.properties.startedFrom.type).toBe("string");
  // Adding a person to a group takes nothing new: a group is never made shared in place.
  const add = schemaOf(
    operation("addConversationMember").requestBody.content["application/json"]
      .schema,
  );
  expect(Object.keys(add.properties)).toEqual(["email"]);
});

test("a change to who is in it is a line of its own, with an action that can grow", () => {
  const line = schema("ConversationMessage");
  expect(line.required).not.toContain("event");
  const event = schemaOf(line.properties.event);
  expect(event.required).toEqual(["action", "actorId"]);
  expect(event.properties.action["x-extensible-enum"]).toEqual([
    "added",
    "removed",
    "left",
    "bot_added",
    "bot_removed",
    "started_from",
    // Bot admin: a person joins a conversation its Bot shares with them (joinSharedConversation).
    "joined",
    // The owner hands the conversation over to another member (makeSharedConversationOwner).
    "owner_changed",
    // A person takes over a shared conversation from whoever was driving it (takeOverConversation).
    "took_over",
  ]);
  expect(event.properties.action.enum).toBeUndefined();
});

test("a message may mention people, and leaving them out changes nothing", () => {
  const body = schemaOf(
    operation("sendConversationMessage").requestBody.content["application/json"]
      .schema,
  );
  expect(body.required ?? []).not.toContain("mentions");
  expect(body.properties.mentions.maxItems).toBe(20);
  expect(body.properties.mentions.uniqueItems).toBe(true);
});
