/**
 * The phone's copy of the web app's words for a tool call (src/shared-copy/tool-name.js, written by
 * scripts/generate-mobile-shared.ts from shared/tool-name.ts) says what the original says: a step a Bot takes reads
 * on the phone as it does in the web app. When this fails, run `bun run mobile:shared` and commit the copy.
 */
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { readToolName as original } from "../../shared/tool-name";
import { readToolName as copy } from "../src/shared-copy/tool-name";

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
  "listAPIs",
  "x",
  "",
  "___",
];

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
