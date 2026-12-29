import { expect, test } from "bun:test";
import { approvalPhrase } from "../tool-name";

/**
 * Settings MCP v4: checking an app's key (manage_my_connections check_key) and turning off an
 * "Allow for this conversation" (manage_approval_rules remove_conversation_allow) each say what they
 * do on the approval card, in Slack and on the phone, rather than the tool's catch-all or its own
 * name on OpenBot settings.
 */
const asks = (tool: string, args: unknown) =>
  approvalPhrase({
    toolRef: `openbot-settings/${tool}`,
    scope: "openbot-settings",
    args,
  });

test("each v4 change in slice G says what it does, not the tool's catch-all", () => {
  const changes: [string, string][] = [
    ["manage_my_connections", "check_key"],
    ["manage_approval_rules", "remove_conversation_allow"],
  ];
  for (const [tool, action] of changes) {
    const said = asks(tool, { action });
    expect(said).not.toMatch(/OpenBot settings|_/);
    // Not the words every action of the tool falls back to.
    expect(said).not.toBe(asks(tool, { action: "not_an_action" }));
  }
});

test("Skip approvals says which way it goes, on the card, in Slack and on the phone", () => {
  const skip = (on?: boolean) =>
    asks("manage_approval_rules", {
      action: "skip_approvals",
      ...(on === undefined ? {} : { skip: { on } }),
    });
  expect(skip(true)).toBe("turn on Skip approvals");
  expect(skip(false)).toBe("turn off Skip approvals");
  // A model that left out which way is never read as either.
  expect(skip()).toBe("change Skip approvals");
});
