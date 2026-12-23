import { expect, test } from "bun:test";
import { approvalPhrase } from "../tool-name";

/**
 * FOUND IN THE FUSED END-TO-END CHECK OF SETTINGS MCP v3: an admin asking her Bot to pause the
 * enterprise history sync got a card titled "Manage enterprise history on OpenBot settings": the
 * tool's own name, then the app, as any app's tool is named. Every change a settings tool asks for
 * says what it does, in the person's words, on the app's card, in Slack and on the phone alike.
 */
const asks = (tool: string, args: unknown) =>
  approvalPhrase({
    toolRef: `openbot-settings/${tool}`,
    scope: "openbot-settings",
    args,
  });

test("each change to enterprise history says what it does", () => {
  expect(asks("manage_enterprise_history", { action: "sync_now" })).toBe(
    "sync enterprise history now",
  );
  expect(asks("manage_enterprise_history", { action: "pause" })).toBe(
    "pause the hourly enterprise history sync",
  );
  expect(asks("manage_enterprise_history", { action: "resume" })).toBe(
    "resume the hourly enterprise history sync",
  );
  expect(asks("manage_enterprise_history", { action: "disconnect" })).toBe(
    "disconnect enterprise history",
  );
});

test("bringing memory over says so", () => {
  expect(asks("manage_memory", { action: "bring_over" })).toBe(
    "bring your memory over from another assistant",
  );
});

test("no settings MCP v3 change is named as a connector's tool on OpenBot settings", () => {
  const changes: [string, string][] = [
    ["manage_chief_of_staff", "set_up"],
    ["manage_chief_of_staff", "change_coverage"],
    ["manage_chief_of_staff", "change_instructions"],
    ["manage_chief_of_staff", "reset_instructions"],
    ["manage_bot", "teach_proactivity"],
    ["manage_bot", "rate_raised"],
    ["manage_bot", "turn_proactivity_back_on"],
    ["manage_bot", "from_template"],
    ["manage_my_connections", "sign_out_of_site"],
    ["manage_enterprise_history", "sync_now"],
    ["manage_enterprise_history", "pause"],
    ["manage_enterprise_history", "resume"],
    ["manage_enterprise_history", "disconnect"],
    ["manage_memory", "bring_over"],
    ["update_my_settings", "importReminder"],
    ["report_a_bug", "send"],
    ["ask_for_more_time", "send"],
  ];
  for (const [tool, action] of changes)
    expect(asks(tool, { action })).not.toMatch(/OpenBot settings|_/);
});
