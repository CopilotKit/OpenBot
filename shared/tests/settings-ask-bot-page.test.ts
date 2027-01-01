import { expect, test } from "bun:test";
import { approvalPhrase } from "../tool-name";

/**
 * Settings MCP v4: stopping a Bot's delegated task (its Activity page's Stop) and restoring its
 * computer from a saved copy (its Computer page's Restore) say what they do, by the Bot's name, on
 * the app's card, in Slack and on the phone alike: never the tool's own name, as an app's tool is
 * named.
 */
const asks = (args: unknown, bot?: string) =>
  approvalPhrase({
    toolRef: "openbot-settings/manage_bot",
    scope: "openbot-settings",
    args,
    ...(bot ? { target: { change: { bot: { id: "b1", name: bot } } } } : {}),
  });

test("stopping a delegated task, restoring a computer and turning one on say what they do, by the Bot's name", () => {
  expect(asks({ action: "stop_handed_work" }, "Scout")).toBe(
    "stop Scout's delegated task",
  );
  expect(asks({ action: "restore_computer" }, "Scout")).toBe(
    "restore Scout's computer from a saved copy",
  );
  expect(asks({ action: "turn_on_computer" }, "Scout")).toBe(
    "turn on Scout's computer",
  );
  for (const action of [
    "stop_handed_work",
    "restore_computer",
    "turn_on_computer",
  ])
    expect(asks({ action })).not.toMatch(/OpenBot settings|_/);
});
