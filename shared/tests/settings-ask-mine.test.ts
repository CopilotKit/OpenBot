import { expect, test } from "bun:test";
import { approvalPhrase } from "../tool-name";

/**
 * The approval for a change to the person's own things (`manage_my_connections`,
 * `manage_my_membership`) says what it does in words a person would use, never the tool's name on
 * "OpenBot settings".
 */
const asks = (tool: string, args?: unknown, target?: unknown) =>
  approvalPhrase({
    toolRef: `openbot-settings/${tool}`,
    scope: "openbot-settings",
    ...(args === undefined ? {} : { args }),
    ...(target === undefined ? {} : { target }),
  });

test("cutting off one of your connections says which kind of thing goes", () => {
  const said: Record<string, string> = {
    disconnect_app: "disconnect one of your connectors",
    disconnect_account: "disconnect one of your accounts",
    default_account: "change which account your Bots use",
    remove_ai: "remove your own AI",
    default_ai: "change your default AI",
    revoke_api_key: "revoke an API key",
    revoke_vault_key: "remove a key from your Vault",
    delete_saved_login: "delete a saved login",
    disconnect_browser: "disconnect a browser from the Recorder",
    revoke_folder: "take a folder back from a Bot",
    stop_folders: "stop every Bot reading your folders",
    clear_my_browser: "clear your OpenBot browser",
  };
  for (const [action, words] of Object.entries(said))
    expect(asks("manage_my_connections", { action })).toBe(words);
  // An action this app doesn't know yet still reads as a change to what you connected.
  expect(asks("manage_my_connections", { action: "something_new" })).toBe(
    "change what you've connected",
  );
});

test("resetting a Bot's browser names the Bot its preview gives", () => {
  expect(
    asks(
      "manage_my_connections",
      { action: "reset_bot_browser", id: "Scout" },
      { change: { bot: { id: "bot-scout", name: "Scout" }, summary: "" } },
    ),
  ).toBe("reset Scout's browser");
  expect(asks("manage_my_connections", { action: "reset_bot_browser" })).toBe(
    "reset a Bot's browser",
  );
});

test("signing a Bot out of a site names the Bot its preview gives", () => {
  expect(
    asks(
      "manage_my_connections",
      { action: "sign_out_of_site", bot: "Scout", id: "github.com" },
      { change: { bot: { id: "bot-scout", name: "Scout" }, summary: "" } },
    ),
  ).toBe("sign Scout out of a site");
  expect(asks("manage_my_connections", { action: "sign_out_of_site" })).toBe(
    "sign a Bot out of a site",
  );
});

test("joining, declining, leaving and making an organization say so", () => {
  expect(
    asks("manage_my_membership", { action: "accept_invitation", id: "Acme" }),
  ).toBe("join an organization");
  expect(asks("manage_my_membership", { action: "decline_invitation" })).toBe(
    "decline an invitation",
  );
  expect(asks("manage_my_membership", { action: "leave_organization" })).toBe(
    "leave this organization",
  );
  expect(
    asks("manage_my_membership", {
      action: "create_organization",
      name: "Acme Labs",
    }),
  ).toBe("make a new organization");
});
