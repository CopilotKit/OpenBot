/**
 * Written by scripts/generate-mobile-shared.ts from shared/way-back.ts, word for word. Do not edit: change shared/
 * and run `bun run mobile:shared`.
 */
/**
 * WHICH BOTS OF A CONVERSATION A READER MAY BE SHOWN, AND WHERE ITS BACK GOES: one rule, on the web
 * and on the phone.
 *
 * A conversation lists its Bots with the one it was started with first. Somebody else's conversation
 * can hold Bots the reader can't use (the owner's private Bot, the owner's own General Assistant):
 * naming one, or offering its main chat, sends the reader somewhere they can't open. So:
 *
 * - `botsReaderMayBeShown`: the conversation's Bots the reader can use, in its order. "Can use" is
 *   the reader's own Bot list (`usable`), narrowed by `shows` where a list leaves a Bot out.
 * - `wayBack`: every conversation a reader can open gives them a way back, and it only ever leads
 *   somewhere they can open. Its first Bot the reader can use (for whoever started it, the Bot it was
 *   started with); with none of its Bots theirs, where the reader came from (`came-from`), never a
 *   Bot they can't use. While their Bots are still being read, nothing yet (`reading`), so no Back
 *   names a Bot on a guess.
 *
 * Used by the web app's group head and options, and the phone's subthread bar, its menu and its
 * options sheet (its copy in mobile/src/shared-copy/, written by `bun run mobile:shared`). It imports
 * nothing, so the phone's copy is this file word for word.
 */
export function botsReaderMayBeShown(
  inIt: readonly string[],
  usable: readonly string[] | undefined,
  shows: (botId: string) => boolean = () => true,
): string[] | undefined {
  if (usable === undefined) return undefined;
  return inIt.filter((id) => usable.includes(id) && shows(id));
}

export type WayBack =
  /** The reader's own main chat with this Bot. */
  | { kind: "bot"; botId: string }
  /** None of its Bots is theirs: back where they came from (Home, or the list they opened it from). */
  | { kind: "came-from" }
  /** Their Bots are still being read. */
  | { kind: "reading" };

export function wayBack(
  inIt: readonly string[],
  usable: readonly string[] | undefined,
  shows?: (botId: string) => boolean,
): WayBack {
  const shown = botsReaderMayBeShown(inIt, usable, shows);
  if (shown === undefined) return { kind: "reading" };
  const botId = shown[0];
  return botId === undefined ? { kind: "came-from" } : { kind: "bot", botId };
}
