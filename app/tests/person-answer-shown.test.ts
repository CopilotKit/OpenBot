/**
 * A person's answer to a Bot's question shows only what they said, for every kind of answer: words,
 * a choice, a questionnaire, a file with a note, a file alone, and a question of several paragraphs.
 * The question it quotes and the line naming a file are for the Bot (shared/person-answer.ts), and
 * its copy keeps every byte. FOUND IN THE PRODUCT (1 Jan 2027): a file answer's bubble drew
 * '[The person gave you a file: "x.csv" (text/csv). It is attached to this message.]' under the
 * quoted question.
 *
 * Each message is exactly as the server stores it (the backend's `questionResponseMessage`, whose
 * own tests feed what it really writes through the same reader), read as the chat reads the
 * transcript: `transcript.map(shownAnswer)`.
 */

import { describe, expect, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import { ANSWER_LEAD, FILE_NOTE_OPENING } from "@openbot/shared/person-answer";
import { shownAnswer } from "@/components/approvals/question-notice";

const QUESTION = "Which quarter's deck should I use?";
const LONG_QUESTION =
  "I found two decks.\n\nOne is from Q2 and one from Q3. Which should I use?";

const asked = (question: string): Message => ({
  id: "asking",
  role: "assistant",
  content: "",
  toolCalls: [
    {
      id: "call-1",
      type: "function",
      function: {
        name: "ask_person",
        arguments: JSON.stringify({ question }),
      },
    },
  ],
});

const fileNote = (name: string, type: string) =>
  `[The person gave you a file: ${JSON.stringify(name)} (${type}). It is attached to this message.]`;

const document = {
  type: "document",
  source: {
    type: "url",
    value: "/api/v2/organizations/default/attachments/att-1",
    mimeType: "text/csv",
  },
  metadata: { attachmentId: "att-1", filename: "x.csv" },
};

type Case = {
  kind: string;
  question: string;
  content: Message["content"];
  words: string;
};

const cases: Case[] = [
  {
    kind: "written words",
    question: QUESTION,
    content: `${ANSWER_LEAD}${QUESTION}\n\nThe Q3 one, please.`,
    words: "The Q3 one, please.",
  },
  {
    kind: "a choice",
    question: QUESTION,
    content: `${ANSWER_LEAD}${QUESTION}\n\nQ3`,
    words: "Q3",
  },
  {
    kind: "a questionnaire",
    question: QUESTION,
    content: `${ANSWER_LEAD}${QUESTION}\n\nQuarter: Q3\nFormat: PDF`,
    words: "Quarter: Q3\nFormat: PDF",
  },
  {
    kind: "a question of several paragraphs",
    question: LONG_QUESTION,
    content: `${ANSWER_LEAD}${LONG_QUESTION}\n\nQ3`,
    words: "Q3",
  },
  {
    kind: "a file with a note",
    question: QUESTION,
    content: [
      {
        type: "text",
        text: `${ANSWER_LEAD}${QUESTION}\n\nHere it is.\n\n${fileNote("x.csv", "text/csv")}`,
      },
      document,
    ] as Message["content"],
    words: "Here it is.",
  },
  {
    kind: "a file alone",
    question: QUESTION,
    content: [
      {
        type: "text",
        text: `${ANSWER_LEAD}${QUESTION}\n\n${fileNote("x.csv", "text/csv")}`,
      },
      document,
    ] as Message["content"],
    words: "",
  },
];

const textOf = (message: Message): string => {
  const content: unknown = message.content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part: { type?: string; text?: string }) =>
      part.type === "text" ? (part.text ?? "") : "",
    )
    .join("");
};

describe("an answer to a Bot's question, as the person reads it", () => {
  for (const one of cases)
    test(`shows only what the person said, for ${one.kind}, and leaves the Bot's copy whole`, () => {
      const answer = {
        id: "person-response:q-1",
        role: "user",
        content: one.content,
      } as Message;
      const before = structuredClone(answer);
      const transcript = [asked(one.question), answer];
      const shown = transcript.map(shownAnswer)[1];
      if (!shown) throw new Error("no answer");
      const text = textOf(shown);
      expect(text).toBe(one.words);
      expect(text).not.toContain(ANSWER_LEAD.trim());
      expect(text).not.toContain(FILE_NOTE_OPENING.trim());
      expect(text).not.toContain("attached to this message");
      for (const line of one.question.split("\n\n"))
        expect(text).not.toContain(line);
      // The file is still there to draw, from its attachment part.
      if (Array.isArray(one.content))
        expect(Array.isArray(shown.content) && shown.content.at(-1)).toEqual(
          document,
        );
      // What the Bot reads is untouched.
      expect(answer).toEqual(before);
    });

  test("cuts each answer by its own question, when a Bot asked two in one turn and the first runs to two paragraphs", () => {
    const FORMAT = "PDF or slides?";
    const answer = (id: string, question: string, words: string) =>
      ({
        id: `person-response:${id}`,
        role: "user",
        content: `${ANSWER_LEAD}${question}\n\n${words}`,
      }) as Message;
    const call = (id: string, question: string) => ({
      id,
      type: "function" as const,
      function: { name: "ask_person", arguments: JSON.stringify({ question }) },
    });
    const transcript: Message[] = [
      {
        id: "asking-two",
        role: "assistant",
        content: "",
        toolCalls: [call("call-1", LONG_QUESTION), call("call-2", FORMAT)],
      },
      answer("q-format", FORMAT, "Slides"),
      // The older question, answered after the newer.
      answer("q-deck", LONG_QUESTION, "Q3"),
    ];
    const shown = transcript.map(shownAnswer).slice(1).map(textOf);
    expect(shown).toEqual(["Slides", "Q3"]);
  });

  test("leaves every other message of the person's as it is", () => {
    const words = {
      id: "m-1",
      role: "user",
      content: `${ANSWER_LEAD}this is just what I typed`,
    } as Message;
    expect(shownAnswer(words)).toBe(words);
  });
});
