/**
 * THE PHONE SAYS WHICH CARDS IT DRAWS, AND THEY ARE THE ONES IT DRAWS.
 *
 * The phone sends its messages and Carry on through the API, so the server starts the Bot's turn, and a turn
 * that names no cards was told no card is shown: a Bot whose app needed connecting spelled the step out beside the
 * access card the phone had drawn. The phone now names its cards on every request (src/drawn-cards.ts,
 * `OpenBot-Cards`). Held here to the header the server reads, and to the cards app/conversation.tsx draws, so a
 * card added there without being declared fails here.
 */
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  DRAWN_CARDS_PROP,
  DRAWN_CARDS_HEADER as SERVER_READS,
} from "../../shared/drawn-cards";
import { appPromptOf } from "../src/app-access";
import {
  DRAWN_CARDS_HEADER,
  PHONE_DRAWN_CARDS,
  PHONE_DRAWN_CARDS_VALUE,
} from "../src/drawn-cards";
import { SUGGEST_NEXT_STEP_TOOL, suggestedItemOf } from "../src/proactivity";

const source = (...path: string[]) =>
  readFileSync(join(import.meta.dir, "..", ...path), "utf8");

test("the header is the one the server reads, with the JSON a web run sends as its cards", () => {
  expect(DRAWN_CARDS_HEADER).toBe(SERVER_READS);
  expect(DRAWN_CARDS_PROP).toBe("openbotCards");
  expect(JSON.parse(PHONE_DRAWN_CARDS_VALUE)).toEqual({
    tools: [SUGGEST_NEXT_STEP_TOOL],
    appAccess: true,
  });
});

test("every request names them, whether or not the build names a release", () => {
  expect(source("src", "release.ts")).toContain(
    "[DRAWN_CARDS_HEADER]: PHONE_DRAWN_CARDS_VALUE,",
  );
});

test("what it declares is what the conversation draws as a card, and nothing more", () => {
  // The conversation draws a step's answer as a card where one of these reads it, and nowhere else.
  expect(source("app", "conversation.tsx")).toContain(
    "Boolean(appPromptOf(text) || suggestedItemOf(text))",
  );
  // An app the Bot couldn't use: the access card, from whichever tool's answer carries it.
  const connect = `[connect-app]${JSON.stringify({ serverId: "composio-gmail", title: "Gmail", agentId: "b1" })} Connect Gmail.`;
  expect(appPromptOf(connect)).toBeTruthy();
  expect(PHONE_DRAWN_CARDS.appAccess).toBe(true);
  // An item a Bot raised: the item's card, from `suggest_next_step`'s answer.
  expect(suggestedItemOf(JSON.stringify({ suggested: "item-1" }))).toBe(
    "item-1",
  );
  expect(PHONE_DRAWN_CARDS.tools).toEqual([SUGGEST_NEXT_STEP_TOOL]);
});
