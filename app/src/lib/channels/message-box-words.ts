/**
 * THE NEW DESIGN'S WORDS FOR A CONVERSATION'S MESSAGE BOX, by where the box is (prototype `syncBar`).
 *
 * - The `@` beside `+` is named for what a tag does there: in a group it mentions someone in it; in a
 *   Bot's main chat a tag asks that Bot to work with another one and report back ("Work with another
 *   Bot", lib/main-chat/send-scope.ts); anywhere else
 *   it brings a Bot in ("Mention a Bot").
 * - The empty box says who the message goes to: "Message…" on Home, "Message {Bot}…" in a Bot's chat,
 *   a subthread or a new subthread's draft, "Message the group…" in a group. A screen reader hears the
 *   same words without the ellipsis.
 *
 * Both live in shared/ (mention-words.ts and message-box-words.ts), so the web app's boxes, the
 * phone's and the tests read the same words.
 */

export {
  type MessageBoxPlace,
  mentionLabel,
} from "@openbot/shared/mention-words";
export {
  GROUP_PROMPT,
  MESSAGE_PROMPT,
  type MessageBoxPrompt,
  messagePrompt,
} from "@openbot/shared/message-box-words";
