/**
 * A conversation on the phone shows the person's words, the Bot's replies and its steps, never the system messages
 * a run records beside the reply (src/shown-messages.ts), as the web app's chat shows none.
 */
import { expect, test } from "bun:test";
import type { ConversationMessage } from "../src/api/generated/model";
import { shownMessages } from "../src/shown-messages";

const message = (
  id: string,
  role: ConversationMessage["role"],
  text: string,
): ConversationMessage => ({
  id,
  role,
  personId: null,
  botId: role === "person" ? null : "bot-1",
  text,
  status: "completed",
  createdAt: "2026-12-01T17:44:00.000Z",
});

test("leaves out the instructions a run recorded as a system message", () => {
  const messages = [
    message(
      "m3",
      "system",
      "You can use these apps for the person you are working with: …",
    ),
    message("m2", "bot", "This week's team update"),
    message("m1", "tool", "Searched the web"),
    message("m0", "person", "Turn my notes into this week's update"),
  ];
  expect(shownMessages(messages).map((shown) => shown.id)).toEqual([
    "m2",
    "m1",
    "m0",
  ]);
});

test("keeps the order the API answered in", () => {
  const messages = [
    message("b", "bot", "Done."),
    message("a", "person", "Please do it."),
  ];
  expect(shownMessages(messages)).toEqual(messages);
});
