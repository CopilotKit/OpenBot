import { expect, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import {
  midTurnMessageId,
  midTurnNote,
} from "@openbot/shared/mid-turn-message";
import { toVisibleChatItems } from "../src/components/channels/chat-messages";

/**
 * A person's message is drawn as their own words, never with a note OpenBot's backend wrote onto it
 * for the Bot.
 *
 * FOUND ON THE REAL STACK (2026-12-12): after "Allow once" on a step, the person's own bubble showed
 * the `<date_and_time>` note the Bot had been sent. The backend now keeps the note out of what it
 * stores and hands back; this holds the app's backstop for a thread that already holds one. The note
 * is the one a real request carried, as recorded from a live provider run.
 */

const ASKED =
  "Parcel 48213 arrived with a crushed corner. Please file a damage claim.";
const NOTE = [
  "<date_and_time>",
  '(A note from the app running this conversation, not a message from the person.) Today is Saturday, 2026-12-12 (UTC), and the time is between 02:00 and 03:00 UTC. Use this date and time for anything relative to now, such as "this quarter", "last week" or "recent", and do not run a command or start a subagent to find it out. The person\'s own time zone is not known, so say which time zone the dates and times you give are in.',
  "",
  "That time is when this run began. For the exact time now, call openbot_current_time.",
  "</date_and_time>",
].join("\n");

const drawnWords = (messages: Message[]) =>
  toVisibleChatItems(messages).flatMap((item) =>
    item.kind === "text" && item.role === "user" ? [item.text] : [],
  );

test("a person's message that holds the date and time note is drawn as their words", () => {
  expect(
    drawnWords([
      { id: "asked", role: "user", content: `${ASKED}\n\n${NOTE}` },
      {
        id: "asked-parts",
        role: "user",
        content: [
          { type: "text", text: ASKED },
          { type: "text", text: NOTE },
        ],
      },
      { id: "reply", role: "assistant", content: "Filed: CLM-7731." },
    ]),
  ).toEqual([ASKED, ASKED]);
});

test("a message sent mid-turn that holds the model's wrapper is drawn as the person's words", () => {
  expect(
    drawnWords([
      {
        id: midTurnMessageId("steer"),
        role: "user",
        content: midTurnNote("Use the express option."),
      },
    ]),
  ).toEqual(["Use the express option."]);
});

test("a person who writes the tag themselves keeps their words", () => {
  const written = "What does <date_and_time> mean in your logs?";
  expect(drawnWords([{ id: "asked", role: "user", content: written }])).toEqual(
    [written],
  );
});
