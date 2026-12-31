/**
 * Written by scripts/generate-mobile-shared.ts from shared/new-conversation-words.ts, word for word. Do not edit: change shared/
 * and run `bun run mobile:shared`.
 */
/**
 * What New chat says about a shared conversation it is about to start, in the web app
 * (app/src/routes/_authed/_app/channel/new.tsx) and on the phone (its copy in
 * mobile/src/shared-copy/, written by `bun run mobile:shared`). One sentence, said once: the phone
 * kept its own copy, which still said Bots there "can't use anyone's personal accounts" after the
 * web's note changed (FOUND FUSING 1.5).
 *
 * It imports nothing, so the phone's copy is this file word for word.
 */

/** What New chat says once To: holds people, so the conversation is shared. */
export const SHARED_NOTE =
  "A Bot here uses only your own accounts when you ask it, and shows you what it finds first. It doesn't use anyone's memory. To ask one, start a message with @ and its name.";

/** The conversation or group a shared conversation is started from, and how many of its Bots aren't the person's to share. */
export type StartedFromWords = {
  name: string;
  group: boolean;
  leftOut: number;
};

/** The line over New chat when it starts from another conversation's people and Bots. */
export function startedFromLine(from: StartedFromWords): string {
  const leftOut =
    from.leftOut > 0
      ? ` ${from.leftOut === 1 ? "One of its Bots isn't" : `${from.leftOut} of its Bots aren't`} yours to share, so ${from.leftOut === 1 ? "it's" : "they're"} left out.`
      : "";
  return `A new shared conversation with the people and Bots from ${from.name}. ${from.group ? "That group" : "That conversation"} stays as it is, and nothing said there is copied.${leftOut}`;
}
