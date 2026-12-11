import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";

/**
 * What the spec says about starting a conversation, held to what the server does.
 *
 * The server makes a new conversation for every new Idempotency-Key, even when the caller already
 * has one with the same Bots; only a retry with the same key and body answers the first result.
 * The description once said a conversation with the same Bots was returned rather than made twice,
 * and an agent reading it started a fresh conversation every time it meant to resume one. It points
 * at listConversations with botId for that, so that filter has to stay there.
 */

type Parameter = { name?: string; in?: string };
type Operation = {
  operationId: string;
  description?: string;
  parameters?: Parameter[];
};

const spec = parse(
  readFileSync(join(import.meta.dir, "openapi.yaml"), "utf8"),
) as { paths: Record<string, Record<string, Operation>> };

const COLLECTION = "/api/v2/organizations/{organizationId}/conversations";
const create = spec.paths[COLLECTION]?.post;
const list = spec.paths[COLLECTION]?.get;

test("a new Idempotency-Key starts a new conversation, and no existing one is said to be returned", () => {
  expect(create?.operationId).toBe("createConversation");
  const description = create?.description ?? "";
  expect(description).toContain(
    "A request with a new `Idempotency-Key` creates a new conversation even if the caller already has one with the same Bots.",
  );
  expect(description).toContain(
    "A retry with the same `Idempotency-Key` and body returns the first result.",
  );
  expect(description).not.toMatch(/returned rather than made twice/);
});

test("resuming points at listConversations with botId, which the list still takes", () => {
  expect(create?.description).toContain(
    "call `listConversations` with `botId`",
  );
  expect(list?.operationId).toBe("listConversations");
  expect(list?.parameters).toContainEqual(
    expect.objectContaining({ name: "botId", in: "query" }),
  );
});
