import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import {
  ListConversationThreadMessagesQueryParams,
  ListConversationThreadMessagesResponse,
} from "../app/src/lib/api/generated/conversations/conversations.zod";
import { GetDeploymentResponse } from "../app/src/lib/api/generated/organization-settings/organization-settings.zod";

/**
 * A thread read whole, or only what was added since an app last read it.
 *
 * Opening a long conversation read its whole thread every time, 33 MB for the longest one tested, so
 * a conversation somebody had open a minute ago came down again in full. A cursor the server answers
 * for the thread up to its last message lets the app ask, next time, for only what came after it.
 * What these tests pin: the cursor is optional, so an app that sends none reads the thread whole as
 * before; a message's own fields come through untouched, since the app reads them as AG-UI does; and
 * the deployment says whether the server reads a thread this way at all, absent meaning it does not.
 */

type Example = { value?: unknown; $ref?: string };
type Media = { schema: unknown; examples?: Record<string, Example> };
type Operation = {
  operationId: string;
  security?: Record<string, string[]>[];
  responses: Record<string, { $ref?: string; content?: Record<string, Media> }>;
};

const spec = parse(
  readFileSync(join(import.meta.dir, "openapi.yaml"), "utf8"),
) as {
  paths: Record<string, Record<string, Operation>>;
  components: { examples: Record<string, Example> };
};

const MESSAGES =
  "/api/v2/organizations/{organizationId}/conversation-threads/{threadId}/messages";
const read = spec.paths[MESSAGES]?.get;

function exampleValue(example: Example): unknown {
  if (!example.$ref) return example.value;
  return spec.components.examples[
    example.$ref.replace("#/components/examples/", "")
  ]?.value;
}

test("a thread is read with conversations:read, and a missing one is a 404", () => {
  expect(read?.operationId).toBe("listConversationThreadMessages");
  expect(read?.security).toContainEqual({ appOAuth: ["conversations:read"] });
  expect(read?.responses["404"]?.$ref).toContain("ThreadNotFound");
});

test("with no cursor and no limit the whole thread is asked for, so an app that sends neither reads it as before", () => {
  const asked = ListConversationThreadMessagesQueryParams.parse({});
  expect(asked.cursor).toBeUndefined();
  expect(asked.limit).toBe(10_000);
  expect(
    ListConversationThreadMessagesQueryParams.safeParse({ cursor: "a b" })
      .success,
  ).toBe(false);
});

test("every answer the spec shows parses, whole and only what is new, and a message keeps fields the spec does not name", () => {
  const answers = Object.values(
    read?.responses["200"]?.content?.["application/json"]?.examples ?? {},
  ).map(exampleValue) as { continues: boolean }[];
  expect(answers.map((answer) => answer.continues).sort()).toEqual([
    false,
    true,
  ]);
  for (const answer of answers)
    expect(
      ListConversationThreadMessagesResponse.safeParse(answer).success,
    ).toBe(true);

  const toolCall = {
    id: "msg-2",
    role: "assistant",
    toolCalls: [{ id: "call-1", name: "search", args: { q: "shoes" } }],
  };
  const parsed = ListConversationThreadMessagesResponse.parse({
    messages: [toolCall],
    continues: false,
    cursor: "abc",
    nextCursor: null,
  });
  expect(parsed.messages[0]).toEqual(toolCall);
});

test("a deployment that says nothing about thread cursors still parses, and reads as not offering them", () => {
  const before = {
    edition: "team",
    localEvaluation: false,
    generativeUi: true,
    selfHostBanner: false,
    transcription: false,
    voice: false,
    durableHistory: true,
    authProviders: [],
    ssoConfigured: false,
    ssoRequired: false,
    builtInBots: true,
    isolatedBots: false,
    botComputers: false,
  };
  const parsed = GetDeploymentResponse.parse(before);
  expect(parsed.threadMessageCursors).toBeUndefined();
  expect(
    GetDeploymentResponse.parse({ ...before, threadMessageCursors: true })
      .threadMessageCursors,
  ).toBe(true);
});
