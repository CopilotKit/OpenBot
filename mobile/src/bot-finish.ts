/**
 * A Bot's finish on the phone, for the screens that colour something by it beyond its orb (Send, a sent bubble, an
 * unread dot). The rule itself is the orb's, `botFinish` in ./orb-palette.ts, which matches the web app's: the finish
 * the Bot saved, else the one named like its seed's orb palette; a saved name the phone doesn't know is drawn as the
 * seed's and never written back.
 *
 * A finish's colours are a Bot's identity, like its orb, so a screen paints them with a style from here
 * (`finishPaint`), the one place a phone screen may: a class can't name a colour that depends on the Bot.
 */
import type { Finish, FinishPaint } from "./finishes";
import { type BotFinish, botFinish } from "./orb-palette";

export { type BotFinish, botFinish };

/** What a Bot needs to be drawn in its finish: its seed and its saved finish, as listBots and getBot give them. */
export type FinishedBot = {
  id: string;
  avatarSeed?: string | null;
  finish?: string | null;
};

/** A Bot's finish, from the Bot as the server sends it. */
export function finishOf(bot: FinishedBot): BotFinish {
  return botFinish(bot.avatarSeed || bot.id, bot.finish);
}

/** A finish's paints for the phone's light or dark scheme. */
export function finishPaint(
  finish: Finish,
  scheme: "light" | "dark" | null | undefined,
): FinishPaint {
  return scheme === "dark" ? finish.dark : finish.light;
}
