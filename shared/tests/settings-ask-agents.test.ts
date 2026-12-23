import { expect, test } from "bun:test";
import { approvalPhrase } from "../tool-name";

/**
 * `manage_agents` (settings MCP v4, slice D): each change it asks for says what it does, naming the
 * agent and the Bot as its preview names them, on the app's card, in Slack and on the phone alike,
 * never as "Manage agents on OpenBot settings", the tool's own name then the app's.
 */
const asks = (args: unknown, change?: unknown) =>
  approvalPhrase({
    toolRef: "openbot-settings/manage_agents",
    scope: "openbot-settings",
    args,
    ...(change ? { target: { change } } : {}),
  });

test("each change names the agent or the Bot it changes", () => {
  expect(
    asks(
      { action: "change", name: "Research desk" },
      { before: { name: "Researcher" }, summary: "Rename." },
    ),
  ).toBe("change the agent Researcher");
  expect(
    asks(
      { action: "change", visibility: "public" },
      { before: { name: "Researcher" }, summary: "Share." },
    ),
  ).toBe("share the agent Researcher with everyone's Bots");
  expect(
    asks(
      { action: "delete" },
      { before: { agent: "a1", name: "Old helper" }, summary: "Remove." },
    ),
  ).toBe("remove the agent Old helper");
  expect(
    asks(
      { action: "set_delegation", agents: ["Researcher"] },
      { bot: { id: "b1", name: "Scout" }, summary: "Run Scout on Researcher." },
    ),
  ).toBe("change which agents Scout works with");
});

test("no change is named as a connector's tool on OpenBot settings, with or without its preview", () => {
  for (const action of ["change", "delete", "set_delegation"])
    expect(asks({ action })).not.toMatch(/OpenBot settings|_/);
});
