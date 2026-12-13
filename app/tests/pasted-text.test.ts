import { expect, test } from "bun:test";
import {
  attachesPaste,
  PASTE_ATTACH_CHARACTERS,
  pastedTextFile,
  pastedTextName,
  pastedTextOfFile,
} from "@/components/channels/composer/pasted-text";
import {
  DEFAULT_ATTACHMENT_LIMITS,
  MAX_ATTACHMENTS_PER_MESSAGE,
  MAX_EXTRACTED_CHARACTERS,
  mediaTypeOf,
} from "@/lib/channels/attachments";

/**
 * WHICH PASTES BECOME AN ATTACHMENT, against the kinds of text people paste.
 *
 * The rule (`pasted-text.ts`): a paste of 4,000 characters or more, Claude.ai's length, becomes a
 * "Pasted text" file, but only where the Bot then reads every word of it. Anything else is typed.
 */

const box = {
  canAttach: true,
  alreadyStaged: 0,
  limits: DEFAULT_ATTACHMENT_LIMITS,
  readsWhole: false,
};

/** A stack trace as a browser console prints one, about 7,000 characters. */
const STACK = [
  "TypeError: Cannot read properties of undefined (reading 'threadId')",
  ...Array.from(
    { length: 90 },
    (_, frame) =>
      `    at handleRunEvent (https://app.example.com/assets/index-${frame}a9f3.js:1:${48_211 + frame * 37})`,
  ),
].join("\n");

/** An email someone asks about: a few paragraphs, well under the line. */
const EMAIL = `Hi Sam,

Thanks for sending over the renewal terms. Two things before we sign: the seat count should be 140,
not 120, and the start date moves to January 6. Can you send a revised order form?

Best,
Priya`;

test("a stack trace is attached, and an email stays in the box", () => {
  expect(STACK.length).toBeGreaterThan(PASTE_ATTACH_CHARACTERS);
  expect(attachesPaste({ ...box, text: STACK })).toBe(true);
  expect(attachesPaste({ ...box, text: EMAIL })).toBe(false);
});

test("the line is 4,000 characters, as Claude.ai draws it", () => {
  expect(attachesPaste({ ...box, text: "a".repeat(3_999) })).toBe(false);
  expect(attachesPaste({ ...box, text: "a".repeat(4_000) })).toBe(true);
  // Whitespace alone is nothing to attach.
  expect(attachesPaste({ ...box, text: " \n".repeat(3_000) })).toBe(false);
});

test("a box that takes no files, or has no room for one, types the paste", () => {
  expect(attachesPaste({ ...box, text: STACK, canAttach: false })).toBe(false);
  expect(
    attachesPaste({
      ...box,
      text: STACK,
      alreadyStaged: MAX_ATTACHMENTS_PER_MESSAGE,
    }),
  ).toBe(false);
  expect(
    attachesPaste({
      ...box,
      text: STACK,
      alreadyStaged: MAX_ATTACHMENTS_PER_MESSAGE - 1,
    }),
  ).toBe(true);
});

test("text the Bot would be shown only the start of is typed, unless it reads files whole", () => {
  // A long export of a spreadsheet: past what a Bot is shown of a file.
  const rows = Array.from(
    { length: 3_000 },
    (_, row) =>
      `${row},Northwind Traders,2026-11-${(row % 28) + 1},1240.00,paid`,
  ).join("\n");
  expect(rows.length).toBeGreaterThan(MAX_EXTRACTED_CHARACTERS);
  expect(attachesPaste({ ...box, text: rows })).toBe(false);
  expect(attachesPaste({ ...box, text: rows, readsWhole: true })).toBe(true);
  // Larger than this OpenBot takes as a file: typed, whatever the Bot reads.
  const huge = "x".repeat(DEFAULT_ATTACHMENT_LIMITS.fileBytes + 1);
  expect(attachesPaste({ ...box, text: huge, readsWhole: true })).toBe(false);
});

test("bytes are counted, not characters: text in Japanese is three bytes a character", () => {
  // 40,001 characters fit under the Bot's 120,000 as characters and not as bytes.
  const japanese = "長".repeat(40_001);
  expect(attachesPaste({ ...box, text: japanese })).toBe(false);
  expect(attachesPaste({ ...box, text: "長".repeat(4_000) })).toBe(true);
});

test("a paste's file is called Pasted text, numbered after the first, and keeps its words", async () => {
  expect(pastedTextName(1)).toBe("Pasted text.txt");
  expect(pastedTextName(2)).toBe("Pasted text 2.txt");
  const file = pastedTextFile(STACK, 1);
  expect(file.name).toBe("Pasted text.txt");
  expect(mediaTypeOf(file.type)).toBe("text/plain");
  expect(await file.text()).toBe(STACK);
  expect(pastedTextOfFile(file)).toBe(STACK);
});
