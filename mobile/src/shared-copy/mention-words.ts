/**
 * Written by scripts/generate-mobile-shared.ts from shared/mention-words.ts, word for word. Do not edit: change shared/
 * and run `bun run mobile:shared`.
 */
/**
 * `@` IN THE NEW DESIGN: the words for it in a message box, and the one rule for finding who a sent
 * message tagged (prototype `syncBar`, `detectTrigger`, `people`, `mentionParts`).
 *
 * The `@` beside `+` is named for what a tag does there, and the list `@` opens is headed with the same
 * words (the design's `.pickHead`, over the people and Bots it offers):
 * - in a group it mentions someone in it: "Mention someone";
 * - in a Bot's main chat a tag asks that Bot to work with another one and report back: "Work with
 *   another Bot";
 * - anywhere else it brings a Bot in: "Mention a Bot".
 *
 * Said and used in the web app (app/src/lib/channels/message-box-words.ts, its composer's @ and @ list,
 * and every person's bubble through shared-chat/mention-text.tsx) and on the phone (its copy in
 * mobile/src/shared-copy/, written by `bun run mobile:shared`, for its @ list and its bubbles). It
 * imports nothing, so the phone's copy is this file word for word.
 */

/** Where the box is: a group (people or several Bots), a Bot's main chat, or any other conversation. */
export type MessageBoxPlace = "group" | "main" | "other";

/** The `@` button's name (its tooltip and what a screen reader says), and its list's heading, by place. */
export function mentionLabel(place: MessageBoxPlace): string {
  if (place === "group") return "Mention someone";
  if (place === "main") return "Work with another Bot";
  return "Mention a Bot";
}

/** Someone a message can name: a Bot or a person, by id and by the name the reader knows them by. */
export type MentionTarget = { id: string; name: string };

export type MentionPart =
  | { text: string }
  | { text: string; target: MentionTarget };

const WORD = /[\p{L}\p{N}_]/u;

/**
 * A message's words cut into plain runs and the names it mentions (`@Sales`), so each mention can be
 * drawn as the design's chip: the Bot's orb or the person's mark, and the name. One rule for every
 * bubble a person's words are drawn in, a Bot's main chat, its subthreads and groups, on the web and
 * on the phone.
 *
 * A sent message keeps only its words (`@Name` flattened by the composer): neither a conversation's
 * messages nor an AG-UI thread's carry who they named, so a mention is found by name: `@` at the start
 * or after a space or an opening bracket, then the longest name among `targets` that follows it,
 * ending at a word's end. "@Sales Ops" with a Bot named "Sales Ops" and another named "Sales" is the
 * first; "@Salesforce" is nobody. Names are matched as written, case and all: the composer wrote them
 * so. Matching by name has two limits: of two the reader knows by the same name, the first in
 * `targets` is drawn; and a tag of someone the reader doesn't know stays words.
 */
export function mentionParts<T extends MentionTarget>(
  text: string,
  targets: readonly T[],
): ({ text: string } | { text: string; target: T })[] {
  // A copy, sorted: `filter` makes a new array, so the caller's is never reordered.
  const named = targets
    .filter((target) => target.name.length > 0)
    .sort((a, b) => b.name.length - a.name.length);
  const parts: ({ text: string } | { text: string; target: T })[] = [];
  let plain = "";
  let index = 0;
  while (index < text.length) {
    const before = text[index - 1];
    const at =
      text[index] === "@" &&
      (before === undefined || /[\s([{"'“‘]/u.test(before));
    const found = at
      ? named.find((target) => {
          if (!text.startsWith(target.name, index + 1)) return false;
          const next = text[index + 1 + target.name.length];
          return next === undefined || !WORD.test(next);
        })
      : undefined;
    if (found) {
      if (plain) parts.push({ text: plain });
      plain = "";
      parts.push({ text: `@${found.name}`, target: found });
      index += 1 + found.name.length;
      continue;
    }
    plain += text[index];
    index += 1;
  }
  if (plain) parts.push({ text: plain });
  return parts;
}
