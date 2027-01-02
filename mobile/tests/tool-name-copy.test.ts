/**
 * The phone's copy of the web app's words for a tool call (src/shared-copy/tool-name.js, written by
 * scripts/generate-mobile-shared.ts from shared/tool-name.ts) says what the original says: a step a Bot takes reads
 * on the phone as it does in the web app. When this fails, run `bun run mobile:shared` and commit the copy.
 */
import { expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { toolNameFile } from "../../scripts/generate-mobile-shared";
import { readToolName as original } from "../../shared/tool-name";
import { readToolName as copy } from "../src/shared-copy/tool-name";

setDefaultTimeout(15_000);

const shared = readFileSync(
  join(import.meta.dir, "..", "..", "shared", "tool-name.ts"),
  "utf8",
);

/** Every tool OpenBot names in words of its own: the keys of the table in shared/tool-name.ts. */
const ownTools = [
  ...new Set(
    [...shared.matchAll(/^ {2}([A-Za-z_][A-Za-z0-9_]*): \{$/gm)].map(
      (match) => match[1] as string,
    ),
  ),
];

const others = [
  "web_search",
  "webSearch",
  "showBarChart",
  "mcp__composio-gmail__GMAIL_SEND_EMAIL",
  "mcp__composio-googlesheets__GOOGLESHEETS_UPDATE_DIMENSI_82883606",
  "mcp__github__create_issue",
  "mcp__routines__create_goal",
  "mcp__openbot-settings__update_setting",
  // A shared conversation's and a conversation's own jobs, which the phone draws as a step line, not a card.
  "mcp__openbot-settings__manage_shared_conversation",
  "mcp__openbot-settings__manage_conversation",
  "listAPIs",
  "x",
  "",
  "___",
];

/*
 * The copy is what the script writes now, byte for byte, so nothing added to shared/ is left out of it: the checks
 * below cover only the tool table, and a settings tool's approval words were added to shared/ with no copy written,
 * so the phone's card read "arrange my bots on OpenBot settings" where the web's read "arrange your Bots" (FOUND
 * FUSING 1.5).
 */
test("the copy is what `bun run mobile:shared` writes from shared/ now", async () => {
  expect(
    readFileSync(
      join(import.meta.dir, "..", "src", "shared-copy", "tool-name.js"),
      "utf8",
    ),
  ).toBe(await toolNameFile());
}, 60_000);

test("the table of OpenBot's own tools was found, so the copy is held to all of it", () => {
  expect(ownTools.length).toBeGreaterThan(20);
});

test("the copy names every tool as shared/tool-name.ts does, running and over", () => {
  for (const name of [...ownTools, ...others])
    for (const running of [true, false])
      expect({ name, running, said: copy(name, running) }).toEqual({
        name,
        running,
        said: original(name, running),
      });
});

test("a step reads in the present while it runs and in the past once it is over", () => {
  expect(copy("ask_person", true).label).toBe("Asking you");
  expect(copy("ask_person").label).toBe("Asked you");
  expect(copy("mcp__composio-gmail__GMAIL_SEND_EMAIL")).toEqual({
    label: "Send email",
    detail: "Gmail",
  });
});

test("the copy reads an app's card from a step's answer as shared/connect-prompt.ts does", async () => {
  const shared = await import("../../shared/connect-prompt");
  const copied = await import("../src/shared-copy/tool-name");
  expect(copied.SHOW_APP_ACCESS_TOOL).toBe(shared.SHOW_APP_ACCESS_TOOL);
  const answers = [
    shared.connectAppRefusal({
      serverId: "composio-gmail",
      title: "Gmail",
      message: "Connect Gmail.",
      agentId: "b1",
      reason: "tools",
      at: "2026-12-02T10:00:00.000Z",
      blocked: true,
      actions: ["composio-gmail/GMAIL_SEND_EMAIL"],
      need: "send an email",
    }),
    shared.anotherAccountAnswer({
      serverId: "composio-gmail",
      title: "Gmail",
      message: "Another.",
      held: 2,
    }),
    "[connect-app]{not json",
    "Searched the web",
    "",
  ];
  for (const answer of answers) {
    expect(copied.readConnectPrompt(answer)).toEqual(
      shared.readConnectPrompt(answer),
    );
    expect(copied.readAnotherAccountPrompt(answer)).toEqual(
      shared.readAnotherAccountPrompt(answer),
    );
  }
});
