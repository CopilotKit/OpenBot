/**
 * THE NEW DESIGN'S WORDS FOR A CONVERSATION'S MESSAGE BOX, by where the box is (prototype `syncBar`).
 *
 * - The `@` beside `+` is named for what a tag does there: in a group it mentions someone in it; in a
 *   Bot's main chat a tag asks that Bot to work with another one and report back ("Work with another
 *   Bot", lib/main-chat/send-scope.ts); anywhere else
 *   it brings a Bot in ("Mention a Bot").
 * - The empty box says who the message goes to, "Message {Bot}…"; a group keeps "Message the group…".
 *   A screen reader hears the same words without the ellipsis.
 *
 * One place for both, so the conversation's box, a group's and the tests read the same words.
 */

/** Where the box is: a group (people or several Bots), a Bot's main chat, or any other conversation. */
export type MessageBoxPlace = "group" | "main" | "other";

/** The `@` button's name (its tooltip and what a screen reader says), by place (`#tagBot`). */
export function mentionLabel(place: MessageBoxPlace): string {
  if (place === "group") return "Mention someone";
  if (place === "main") return "Work with another Bot";
  return "Mention a Bot";
}

/** What the empty box says, and what a screen reader calls it, when the message goes to `botName`. */
export function messagePrompt(botName: string): {
  placeholder: string;
  label: string;
} {
  return { placeholder: `Message ${botName}…`, label: `Message ${botName}` };
}

/** A group's box, whoever is in it. */
export const GROUP_PROMPT = {
  placeholder: "Message the group…",
  label: "Message the group",
} as const;
