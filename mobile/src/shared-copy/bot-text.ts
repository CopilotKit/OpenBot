/**
 * Written by scripts/generate-mobile-shared.ts from shared/bot-text.ts, word for word. Do not edit: change shared/
 * and run `bun run mobile:shared`.
 */
/**
 * The text a Bot is made of, held to the server's own limits, in the words both apps show beside the field.
 *
 * The API says each limit (api/openapi/bots.yaml: BotName, BotTitle, BotRoleDescription, BotInstructions) and the
 * server holds a Bot to it once the text is trimmed, counting characters as a person reads them, one per code point
 * (an emoji is one, not the two UTF-16 units JavaScript's `length` counts). The web app's forms and the phone's read
 * both from here, the phone through its copy (mobile/src/shared-copy, `bun run mobile:shared`), so neither refuses
 * text the other saved: the phone held What it does and Instructions to 1000 characters after the web and the server
 * took 5000, so a phone save of a Bot written on the web was refused. mobile/tests/bot-text.test.ts holds every limit
 * here to the API's.
 *
 * Imports nothing, so the phone's copy is this file word for word.
 */

/** The text fields a Bot is made of. */
export type BotTextField =
  | "name"
  | "title"
  | "roleDescription"
  | "instructions";

/** The most characters each field takes once trimmed, as the API says it. */
export const BOT_TEXT_MOST: Readonly<Record<BotTextField, number>> = {
  name: 80,
  title: 120,
  roleDescription: 5000,
  instructions: 5000,
};

/** Whether a field may be left empty: only the title. */
const MAY_BE_EMPTY: Readonly<Record<BotTextField, boolean>> = {
  name: false,
  title: true,
  roleDescription: false,
  instructions: false,
};

/** What each field says when it is empty and may not be, and when it is too long. */
export const BOT_TEXT_WORDS: Readonly<
  Record<BotTextField, { empty: string; tooLong: string }>
> = {
  name: {
    empty: "Name is required.",
    tooLong: `Name must be ${BOT_TEXT_MOST.name} characters or fewer.`,
  },
  title: {
    empty: "",
    tooLong: `Title must be ${BOT_TEXT_MOST.title} characters or fewer.`,
  },
  roleDescription: {
    empty: "A description of what it does is required.",
    tooLong: `What it does must be ${BOT_TEXT_MOST.roleDescription} characters or fewer.`,
  },
  instructions: {
    empty: "Instructions are required.",
    tooLong: `Instructions must be ${BOT_TEXT_MOST.instructions} characters or fewer.`,
  },
};

/** How many characters a text is, as the server counts them: one per code point. */
export function characterCount(text: string): number {
  return Array.from(text).length;
}

/**
 * What a field says about the text typed into it, or null when the server takes it. The text is trimmed first,
 * as the server trims it.
 */
export function botTextProblem(
  field: BotTextField,
  text: string,
): string | null {
  const trimmed = text.trim();
  if (!trimmed) return MAY_BE_EMPTY[field] ? null : BOT_TEXT_WORDS[field].empty;
  return characterCount(trimmed) > BOT_TEXT_MOST[field]
    ? BOT_TEXT_WORDS[field].tooLong
    : null;
}
