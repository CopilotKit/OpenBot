/**
 * Written by scripts/generate-mobile-shared.ts from shared/message-box-words.ts, word for word. Do not edit: change shared/
 * and run `bun run mobile:shared`.
 */
/**
 * THE NEW DESIGN'S WORDS FOR A MESSAGE BOX THAT IS EMPTY, by where the box is (prototype `syncBar`
 * and `resizeMessage`).
 *
 * - Home's box, and any box that isn't addressed to one Bot: "Message…".
 * - A Bot's main chat, a subthread and a new subthread's draft say who the message goes to:
 *   "Message {Bot}…".
 * - A group: "Message the group…".
 *
 * A screen reader hears the same words without the ellipsis (the design's `aria-label`), so the box's
 * accessible name stays "Message", "Message {Bot}" or "Message the group" whatever the box shows.
 *
 * Said in the web app (app/src/lib/channels/message-box-words.ts, its composer) and on the phone (its
 * copy in mobile/src/shared-copy/, written by `bun run mobile:shared`). It imports nothing, so the
 * phone's copy is this file word for word.
 */

/** What an empty box shows, and what a screen reader calls it. */
export type MessageBoxPrompt = { placeholder: string; label: string };

/** Home's box, and a box that goes to no one Bot in particular. */
export const MESSAGE_PROMPT: MessageBoxPrompt = {
  placeholder: "Message…",
  label: "Message",
};

/** The box, when the message goes to `botName`. */
export function messagePrompt(botName: string): MessageBoxPrompt {
  return { placeholder: `Message ${botName}…`, label: `Message ${botName}` };
}

/** A group's box, whoever is in it. */
export const GROUP_PROMPT: MessageBoxPrompt = {
  placeholder: "Message the group…",
  label: "Message the group",
};
