/**
 * Written by scripts/generate-mobile-shared.ts from shared/mention-words.ts, word for word. Do not edit: change shared/
 * and run `bun run mobile:shared`.
 */
/**
 * THE NEW DESIGN'S WORDS FOR `@` IN A MESSAGE BOX, by where the box is (prototype `syncBar`,
 * `detectTrigger`, `people`).
 *
 * The `@` beside `+` is named for what a tag does there, and the list `@` opens is headed with the same
 * words (the design's `.pickHead`, over the people and Bots it offers):
 * - in a group it mentions someone in it: "Mention someone";
 * - in a Bot's main chat a tag starts a subthread with another Bot: "Work with another Bot";
 * - anywhere else it brings a Bot in: "Mention a Bot".
 *
 * Said in the web app (app/src/lib/channels/message-box-words.ts, its composer's @ and @ list) and on
 * the phone (its copy in mobile/src/shared-copy/, written by `bun run mobile:shared`, for its @ list in
 * a shared conversation). It imports nothing, so the phone's copy is this file word for word.
 */

/** Where the box is: a group (people or several Bots), a Bot's main chat, or any other conversation. */
export type MessageBoxPlace = "group" | "main" | "other";

/** The `@` button's name (its tooltip and what a screen reader says), and its list's heading, by place. */
export function mentionLabel(place: MessageBoxPlace): string {
  if (place === "group") return "Mention someone";
  if (place === "main") return "Work with another Bot";
  return "Mention a Bot";
}
