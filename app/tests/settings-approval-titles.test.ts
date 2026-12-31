import { expect, test } from "bun:test";
import { settingsToolsWithApprovalBodies } from "@/components/settings-tools/settings-tool-card";
import { approvalPhrase } from "../../shared/tool-name";

/**
 * Every settings tool that asks on the approval card says what it asks to do, in the person's words.
 * A tool with no phrase of its own is named as any app's tool is, its own name then the app's:
 * Bot Admin's `manage_bot_routines` asked "Manage bot routines on OpenBot settings" (found in the
 * browser screenshots, 16 Dec 2026), as `manage_enterprise_history` once did. This test, written
 * then, found `manage_event_wake_ups` and `raise_held_back_item` asking the same way. So every tool
 * the app draws an approval body for is held to a phrase here, and a new one can't ship without it.
 */
test("every settings tool with an approval body has a title of its own, never its name on OpenBot settings", () => {
  const tools = settingsToolsWithApprovalBodies();
  expect(tools).toContain("manage_bot_routines");
  expect(tools).toContain("build_bot_routine");
  const named = tools.filter((tool) =>
    /OpenBot settings|_/.test(
      approvalPhrase({
        toolRef: `openbot-settings/${tool}`,
        scope: "openbot-settings",
        args: {},
      }),
    ),
  );
  expect(named).toEqual([]);
});

/**
 * The Inbox's actions went through `manage_tasks_list` with no words of their own, so a Bot's dismiss
 * asked "change your Tasks list" (found on the card screenshots, 31 Dec 2026). Every action that
 * changes the list says what it does; only a read has nothing to ask.
 */
test("every action that changes the Tasks list or Inbox asks in words of its own", () => {
  const actions = [
    "mark_done",
    "keep_open",
    "reopen",
    "retry",
    "stop",
    "dismiss",
    "restore",
    "put_off_request",
    "bring_back_request",
  ];
  const vague = actions.filter(
    (action) =>
      approvalPhrase({
        toolRef: "openbot-settings/manage_tasks_list",
        scope: "openbot-settings",
        args: { action },
      }) === "change your Tasks list",
  );
  expect(vague).toEqual([]);
});

test("pausing and resuming a Bot's routine or trigger say so, naming the Bot", () => {
  const asks = (action: string) =>
    approvalPhrase({
      toolRef: "openbot-settings/manage_bot_routines",
      scope: "openbot-settings",
      args: { action },
      target: { change: { bot: { id: "sales-desk", name: "Sales desk" } } },
    });
  expect(asks("pause")).toBe("pause a routine or trigger on Sales desk");
  expect(asks("resume")).toBe("turn on a routine or trigger on Sales desk");
});
