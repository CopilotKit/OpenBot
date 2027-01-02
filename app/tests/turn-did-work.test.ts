import { expect, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import { turnDidWork } from "@/lib/channels/turn-did-work";

/*
 * WHAT A FAILED TURN DID IS WHAT CAME AFTER ITS OWN MESSAGE. A send nothing answered hands its words
 * back to the box only when the turn did nothing; one that worked keeps its message as sent. Earlier
 * messages can land on the conversation while a send is out (its history read in, a reply finished
 * away), and they were counted as the failed turn's work: the message was kept as sent and its words
 * never came back to the box. Seen in real use, in WebKit.
 */

const earlier: Message[] = [
  { id: "ask-1", role: "user", content: "What is on today?" },
  { id: "answer-1", role: "assistant", content: "Two meetings." },
];
const mine: Message = {
  id: "mine",
  role: "user",
  content: "Send the plan to Ana",
};

test("history that lands ahead of the turn's message is not the turn's work", () => {
  // The send began before the history was read in: only its own message was known.
  const before = new Set<string>();
  expect(turnDidWork([...earlier, mine], before, mine.id)).toBe(false);
});

test("a reply or a step after the turn's message is its work", () => {
  const before = new Set(earlier.map(({ id }) => id));
  expect(
    turnDidWork(
      [
        ...earlier,
        mine,
        { id: "reply", role: "assistant", content: "Looking it up." },
      ],
      before,
      mine.id,
    ),
  ).toBe(true);
  expect(
    turnDidWork(
      [
        ...earlier,
        mine,
        {
          id: "step",
          role: "assistant",
          toolCalls: [
            {
              id: "call-1",
              type: "function",
              function: { name: "search", arguments: "{}" },
            },
          ],
        },
      ],
      before,
      mine.id,
    ),
  ).toBe(true);
});

test("without the turn's message, every message it did not hold counts, as before", () => {
  expect(turnDidWork(earlier, new Set<string>())).toBe(true);
});
