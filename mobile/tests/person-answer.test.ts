/**
 * On the phone, a person's answer to a Bot's question shows only what they said, as in the web app:
 * never the question it quotes, which is for the Bot (shared/person-answer.ts), nor, where a Bot can
 * ask for a file, the line naming it. The server serves the answer's text as the Bot reads it, and the
 * phone drew the quoted question on every answer. Each text is exactly as the server serves it.
 * The copy must match the original: when it doesn't, run `bun run mobile:shared` and commit it.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ConversationMessage } from "../src/api/generated/model";
import { filesOn } from "../src/shared-conversation/shared-files";
import { shownMessages } from "../src/shown-messages";

const LEAD = "In response to your question: ";
const QUESTION = "Which quarter's deck should I use?";
const NOTE =
  '[The person gave you a file: "x.csv" (text/csv). It is attached to this message.]';

const person = (id: string, text: string) =>
  ({
    id,
    role: "person",
    personId: "p-1",
    botId: null,
    text,
    status: "completed",
    createdAt: null,
  }) as ConversationMessage;

describe("an answer to a Bot's question on the phone", () => {
  for (const [kind, text, shown] of [
    ["written words", `${LEAD}${QUESTION}\n\nThe Q3 one.`, "The Q3 one."],
    ["a choice", `${LEAD}${QUESTION}\n\nQ3`, "Q3"],
    [
      "a questionnaire",
      `${LEAD}${QUESTION}\n\nQuarter: Q3\nFormat: PDF`,
      "Quarter: Q3\nFormat: PDF",
    ],
    ["a file with a note", `${LEAD}${QUESTION}\n\nHere.\n\n${NOTE}`, "Here."],
    ["a file alone", `${LEAD}${QUESTION}\n\n${NOTE}`, "x.csv"],
  ] as const)
    test(`shows only what the person said, for ${kind}`, () => {
      const [answer] = shownMessages([person("person-response:q-1", text)]);
      expect(answer?.text).toBe(shown);
      expect(answer?.text).not.toContain("In response to your question");
      expect(answer?.text).not.toContain("The person gave you a file");
    });

  test("a question of several paragraphs, served with its answer, is cut exactly", () => {
    const question = "Which deck?\n\nWe have two: Q3 and Q4.";
    const [answer] = shownMessages([
      {
        ...person(
          "person-response:q-2",
          `${LEAD}${question}\n\nThe Q3 one.\n\nThe long version.`,
        ),
        question,
      },
    ]);
    expect(answer?.text).toBe("The Q3 one.\n\nThe long version.");
  });

  test("a file answer the server lists its file on draws the file's chip and no words of the Bot's", () => {
    const file = {
      id: "att-1",
      name: "x.csv",
      mimeType: "text/csv",
      sizeBytes: 2048,
    };
    const [answer] = shownMessages([
      {
        ...person("person-response:q-1", `${LEAD}${QUESTION}\n\n${NOTE}`),
        files: [file],
      },
    ]);
    expect(answer?.text).toBe("");
    expect(filesOn(answer ?? {})).toEqual([
      { id: "att-1", name: "x.csv", size: expect.any(String) },
    ]);
  });

  test("any message a person sent a file with, in a chat with one Bot, draws the file's chip", () => {
    const file = {
      id: "att-2",
      name: "q3.pdf",
      mimeType: "application/pdf",
      sizeBytes: 1,
    };
    const [sent] = shownMessages([
      { ...person("m-2", "Totals?"), files: [file] },
    ]);
    expect(sent?.text).toBe("Totals?");
    expect(filesOn(sent ?? {}).map((one) => one.name)).toEqual(["q3.pdf"]);
  });

  test("leaves a message that is not an answer as it is", () => {
    const typed = person("m-1", `${LEAD}just what I typed`);
    expect(shownMessages([typed])).toEqual([typed]);
  });

  test("reads the answer with a copy of the web app's reader, word for word", () => {
    const root = join(import.meta.dir, "..", "..");
    const copy = readFileSync(
      join(root, "mobile", "src", "shared-copy", "person-answer.ts"),
      "utf8",
    );
    const original = readFileSync(
      join(root, "shared", "person-answer.ts"),
      "utf8",
    );
    expect(copy).toContain(original);
  });
});
