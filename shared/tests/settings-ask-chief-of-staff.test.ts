import { expect, test } from "bun:test";
import { approvalPhrase } from "../tool-name";

/**
 * The approval for a change to the person's checks across Bots (`manage_chief_of_staff`, the tool
 * keeps the Chief of Staff's name) says what it does in words a person would use, on the app's card,
 * in Slack and on the phone alike, never the tool's name on "OpenBot settings". In OpenBot 1.5 the
 * Chief of Staff became the Inbox, and what it did across the Bots is Checks across Bots
 * (docs/proactivity.md, "Where the Chief of Staff went").
 */
const asks = (args: unknown) =>
  approvalPhrase({
    toolRef: "openbot-settings/manage_chief_of_staff",
    scope: "openbot-settings",
    args,
  });

test("each change to the checks across Bots says what it changes", () => {
  expect(asks({ action: "set_up" })).toBe("set up your checks across Bots");
  expect(
    asks({
      action: "change_coverage",
      bots: [{ bot: "Scout", covered: false }],
    }),
  ).toBe("change which Bots your checks across Bots include");
  expect(asks({ action: "change_instructions", text: "Only urgent." })).toBe(
    "change what matters to you in your checks across Bots",
  );
  expect(asks({ action: "reset_instructions" })).toBe(
    "reset what matters to you in your checks across Bots",
  );
  // An action this app doesn't know yet still reads as a change to the checks across Bots.
  expect(asks({ action: "something_new" })).toBe(
    "change your checks across Bots",
  );
});

test("no approval a person reads names the Chief of Staff or the Tasks list", () => {
  const phrases = [
    asks({ action: "set_up" }),
    asks({ action: "something_new" }),
    approvalPhrase({
      toolRef: "openbot-settings/manage_tasks_list",
      scope: "openbot-settings",
      args: { action: "something_new" },
    }),
    approvalPhrase({
      toolRef: "openbot-settings/raise_held_back_item",
      scope: "openbot-settings",
      args: {},
    }),
  ];
  for (const phrase of phrases)
    expect(phrase).not.toMatch(/Chief of Staff|Tasks list|Needs you/);
});
