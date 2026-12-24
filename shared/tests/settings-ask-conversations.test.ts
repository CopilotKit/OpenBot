import { expect, test } from "bun:test";
import { approvalPhrase } from "../tool-name";

/**
 * `manage_conversation`'s changes, as the approval card titles them on the app, in Slack and on the
 * phone: in the words the conversation's menu and a group's People list use, never the tool's own
 * name on "OpenBot settings" (settings-ask-v3.test.ts says why).
 */
const asks = (action: string) =>
  approvalPhrase({
    toolRef: "openbot-settings/manage_conversation",
    scope: "openbot-settings",
    args: { action },
  });

test("each change to a conversation says what it does", () => {
  expect(asks("rename")).toBe("rename a conversation");
  expect(asks("pin")).toBe("pin a conversation to the top of your list");
  expect(asks("unpin")).toBe("unpin a conversation");
  expect(asks("delete")).toBe("delete a conversation");
  expect(asks("add_person")).toBe("add someone to a group conversation");
  expect(asks("remove_person")).toBe(
    "take someone out of a group conversation",
  );
  expect(asks("leave")).toBe("leave a group conversation");
  for (const action of [
    "rename",
    "pin",
    "unpin",
    "delete",
    "add_person",
    "remove_person",
    "leave",
  ])
    expect(asks(action)).not.toMatch(/OpenBot settings|_/);
});
