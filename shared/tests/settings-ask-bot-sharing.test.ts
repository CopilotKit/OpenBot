import { expect, test } from "bun:test";
import { approvalPhrase } from "../tool-name";

/**
 * Bot Admin's sharing tools say what they ask to do, by the Bot's name, on the app's card, in Slack
 * and on the phone alike: never the tool's own name with "on OpenBot settings" after it, as an app's
 * tool is named.
 */
const asks = (tool: string, args: unknown, bot?: string) =>
  approvalPhrase({
    toolRef: `openbot-settings/${tool}`,
    scope: "openbot-settings",
    args,
    ...(bot ? { target: { change: { bot: { id: "b1", name: bot } } } } : {}),
  });

test("a change to a Bot's sharing, and to a shared conversation, says what it does", () => {
  expect(asks("manage_bot_sharing", { action: "update" }, "Atlas")).toBe(
    "change Atlas's sharing",
  );
  expect(asks("manage_bot_sharing", { action: "set_for" }, "Atlas")).toBe(
    "change someone's sharing on Atlas",
  );
  expect(asks("manage_bot_sharing", { action: "update" })).toBe(
    "change a Bot's sharing",
  );
  expect(asks("bot_shared_conversations", { action: "join" })).toBe(
    "join a shared conversation",
  );
  expect(asks("bot_shared_conversations", { action: "set_private" })).toBe(
    "change who can see a conversation",
  );
  for (const [tool, action] of [
    ["manage_bot_sharing", "update"],
    ["manage_bot_sharing", "set_for"],
    ["bot_shared_conversations", "join"],
    ["bot_shared_conversations", "set_private"],
  ])
    expect(asks(tool, { action })).not.toMatch(/OpenBot settings|_/);
});
