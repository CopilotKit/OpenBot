import { expect, test } from "bun:test";
import { approvalPhrase } from "../tool-name";

/**
 * The approval for a change to the person's Chief of Staff (`manage_chief_of_staff`) says what it
 * does in words a person would use, on the app's card, in Slack and on the phone alike, never the
 * tool's name on "OpenBot settings".
 */
const asks = (args: unknown) =>
  approvalPhrase({
    toolRef: "openbot-settings/manage_chief_of_staff",
    scope: "openbot-settings",
    args,
  });

test("each change to the Chief of Staff says what it changes", () => {
  expect(asks({ action: "set_up" })).toBe("set up your Chief of Staff");
  expect(
    asks({
      action: "change_coverage",
      bots: [{ bot: "Scout", covered: false }],
    }),
  ).toBe("change which Bots your Chief of Staff hears from");
  expect(asks({ action: "change_instructions", text: "Only urgent." })).toBe(
    "change your Chief of Staff's instructions",
  );
  expect(asks({ action: "reset_instructions" })).toBe(
    "reset your Chief of Staff's instructions",
  );
  // An action this app doesn't know yet still reads as a change to the Chief of Staff.
  expect(asks({ action: "something_new" })).toBe("change your Chief of Staff");
});
